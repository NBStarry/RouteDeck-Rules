#!/usr/bin/env python3
"""Probe an explicitly approved, expanded local node export. No subscription fetching.

Output is JSON; jq -r .whitelist_regex extracts the literal RE2 filter. Root HTTP
reachability is not account authorization or a successful model request.
"""
import argparse
from base64 import b64encode
from collections import Counter
from contextlib import contextmanager
from html.parser import HTMLParser
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import time

import yaml


TARGETS = {
    'ipv4': ('api4.ipify.org', '/'),
    'terms': ('policies.google.com', '/terms?hl=en'),
    'ag': ('daily-cloudcode-pa.googleapis.com', '/'),
    'aicode': ('aicode.googleapis.com', '/'),
    'gemini_api': ('generativelanguage.googleapis.com', '/'),
    'web': ('gemini.google.com', '/app'),
}
BLOCKED = {'China', 'Hong Kong', 'Russia'}
# Only canonical, recognized UI values may enter the report. Unknown UI fails closed.
COUNTRIES = {s.casefold(): s for s in (
    'Japan|United States|Taiwan|Singapore|Hong Kong|China|Russia|South Korea|United Kingdom|'
    'Germany|France|Canada|Australia|Netherlands|Switzerland|India|Indonesia|Malaysia|'
    'Thailand|Vietnam|Philippines|New Zealand|Brazil|Mexico|Argentina|Italy|Spain|Portugal|'
    'Ireland|Austria|Belgium|Finland|Sweden|Norway|Denmark|Poland|Czechia|Romania|'
    'South Africa|Israel|Türkiye|United Arab Emirates|Ukraine|Iceland|Luxembourg|Hungary'
).split('|')}
COUNTRIES.update({'hong kong sar china': 'Hong Kong', 'hong kong sar': 'Hong Kong',
                  'russian federation': 'Russia', "people's republic of china": 'China'})
EXCLUDED = re.compile(r'剩余流量|距离下次重置|套餐到期|官网|traffic:|expire:|manual[-_ ]?only|ikuuu', re.I)
REGION = (r'Japan|日本|东京|東京|JP|United States|USA?|美国|美國|Taiwan|台湾|台灣|TW|Singapore|新加坡|SG|'
          r'Hong Kong|香港|HK|Korea|韩国|韓國|KR|Germany|德国|DE|England|英国|UK|France|法国|FR|'
          r'Canada|加拿大|CA|Australia|澳大利亚|AU|Netherlands|荷兰|NL|India|印度|IN')
TAG = r'(?:BGP|IEPL|IPLC|HY2|VLESS|专线|流媒体)'
SAFE_NAME = re.compile(r'(?:[🇦-🇿]{2} *)?(?:V[ _-]?)?(?:' + REGION + r')(?:[ _-]?' + TAG + r')?'
                       r'(?:[ _-]?V?[0-9]{1,3})?(?: *\| *' + TAG + r' *){0,3}\|?', re.I | re.ASCII)


def safe_name(name):
    return (isinstance(name, str) and len(name) <= 64 and name == name.strip()
            and not EXCLUDED.search(name)
            and SAFE_NAME.fullmatch(name) is not None)


def whitelist(names):
    if not all(map(safe_name, names)):
        raise ValueError('unsafe name')
    # Only pipe, among regex metacharacters, occurs in the accepted name grammar.
    return '^(' + '|'.join(n.replace('|', r'\|') for n in names) + ')$' if names else '^a^'


class _GoogleTermsParser(HTMLParser):
    """Capture only a local, visibly labelled country UI; never scan page text."""
    VOID = set('area base br col embed hr img input link meta param source track wbr'.split())
    SKIP = {'footer', 'nav', 'script', 'style', 'option', 'select', 'template', 'noscript', 'ul', 'ol'}

    def __init__(self):
        super().__init__()
        self.stack = []
        self.values = set()

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            return
        attrs = dict(attrs)
        hints = ' '.join(attrs.get(k) or '' for k in ('role', 'class', 'id', 'aria-label')).lower()
        hidden = ('hidden' in attrs or attrs.get('aria-hidden') == 'true' or tag in self.SKIP
                  or any(h in hints for h in ('footer', 'language', 'listbox', 'menuitem', 'option'))
                  or (self.stack and self.stack[-1][1]))
        self.stack.append([tag, bool(hidden), ''])

    def handle_data(self, data):
        if self.stack and not self.stack[-1][1]:
            # Restrict capture to small UI controls, not sibling sections/the whole page.
            for frame in self.stack[-3:]:
                if len(frame[2]) <= 160:
                    frame[2] += data

    def handle_endtag(self, tag):
        if not self.stack or self.stack[-1][0] != tag:
            return
        tag, hidden, text = self.stack.pop()
        if hidden or tag not in {'div', 'span', 'p', 'button', 'a', 'label', 'li'}:
            return
        match = re.fullmatch(r'Country version\s*:\s*(.{1,60})', ' '.join(text.split()), re.I)
        if match:
            self.values.add(COUNTRIES.get(match[1].casefold()))

    def country(self):
        return next(iter(self.values)) if len(self.values) == 1 else None


class NodeLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        result = super().construct_mapping(node, deep)
        if len(result) != len(node.value):
            raise ValueError('duplicate key')
        return result


def read_nodes(path):
    if EXCLUDED.search(str(path)) or EXCLUDED.search(str(path.resolve())) or not path.is_file():
        raise ValueError('invalid source')
    with path.open('rb') as f:
        data = f.read(8 * 1024 * 1024 + 1)
    if len(data) > 8 * 1024 * 1024:
        raise ValueError('oversize input')
    doc = yaml.load(data, Loader=NodeLoader)
    if not isinstance(doc, dict) or not isinstance(doc.get('proxies'), list) or doc.get('proxy-providers'):
        raise ValueError('expanded proxies required')
    return doc['proxies']


ALLOWED = set('name type server port udp tfo fast-open password uuid sni servername skip-cert-verify '
              'tls client-fingerprint fingerprint alpn flow network reality-opts grpc-opts ws-opts '
              'obfs obfs-password up down ports mport hop-interval packet-encoding xudp encryption'.split())
SUBKEYS = {'reality-opts': {'public-key', 'short-id', 'support-x25519mlkem768'}, 'grpc-opts': {'grpc-service-name'},
           'ws-opts': {'path', 'headers', 'max-early-data', 'early-data-header-name'}}


def valid_ports(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 256:
        return False
    for item in value.split(','):
        if not re.fullmatch(r'[1-9][0-9]{0,4}(?:-[1-9][0-9]{0,4})?', item):
            return False
        bounds = list(map(int, item.split('-')))
        if not bounds[0] <= bounds[-1] <= 65535:
            return False
    return True


def allowed_node(node, allow_node_insecure=False):
    skip = node.get('skip-cert-verify', False)
    if (node.get('type') not in ('hysteria2', 'vless') or set(node) - ALLOWED
            or type(skip) is not bool or (skip and not allow_node_insecure)
            or ('encryption' in node and (node['type'] != 'vless' or node['encryption'] != 'none'))
            or ('mport' in node and 'ports' in node and node['mport'] != node['ports'])
            or not isinstance(node.get('server'), str) or not node['server']
            or type(node.get('port')) is not int or not 1 <= node['port'] <= 65535):
        return False
    for k, v in node.items():
        if k in SUBKEYS:
            if not isinstance(v, dict) or v.keys() - SUBKEYS[k]:
                return False
            for sub, value in v.items():
                if sub == 'headers':
                    if not isinstance(value, dict) or set(value) - {'Host'} or not isinstance(value.get('Host'), str):
                        return False
                elif sub == 'support-x25519mlkem768':
                    if node['type'] != 'vless' or type(value) is not bool:
                        return False
                elif type(value) not in (str, int):
                    return False
        elif k in ('mport', 'ports'):
            if (node['type'] != 'hysteria2' or not valid_ports(v)
                    or (k == 'mport' and (',' in v or '-' not in v))):
                return False
        elif k == 'alpn':
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                return False
        elif type(v) not in (str, int, bool):
            return False
    return True


def core_binary():
    path = shutil.which('mihomo') or '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo'
    if not os.access(path, os.X_OK):
        raise OSError('missing core')
    return os.path.abspath(path)


def free_port():
    while True:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
            if port != 7897:
                return port


def private_config(node, port, auth):
    return {'port': port, 'allow-lan': False, 'bind-address': '127.0.0.1', 'ipv6': False,
            'tun': {'enable': False}, 'dns': {'enable': False}, 'mode': 'rule',
            'external-controller': '', 'log-level': 'silent', 'geo-auto-update': False,
            'authentication': ['probe:' + auth], 'skip-auth-prefixes': [],
            'proxies': [dict(node, name='ProbeExit')],
            'rules': ['DOMAIN,' + h + ',ProbeExit' for h, _ in TARGETS.values()] + ['MATCH,REJECT']}


@contextmanager
def private_core(node, check):
    binary = core_binary()
    lsof = shutil.which('lsof')
    if not lsof:
        raise OSError('listener verification unavailable')
    port, auth = free_port(), secrets.token_urlsafe(24)
    with tempfile.TemporaryDirectory(prefix='gemini-probe-') as folder:
        env = {'HOME': folder, 'TMPDIR': folder, 'XDG_CONFIG_HOME': folder, 'PATH': os.defpath}
        cfg = Path(folder, 'config.yaml')
        with open(os.open(cfg, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600), 'w') as f:
            yaml.safe_dump(private_config(node, port, auth), f)
        proc = subprocess.Popen([binary, '-d', folder, '-f', str(cfg)], cwd=folder,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env=env,
            umask=0o077, start_new_session=True)
        try:
            until = time.monotonic() + 8
            while proc.poll() is None and time.monotonic() < until:
                check()
                # Check only our child; never query a live controller or shared listener.
                res = subprocess.run([lsof, '-nP', '-a', '-p', str(proc.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
                                     capture_output=True, timeout=2, cwd=folder, env=env)
                listeners = [x for x in res.stdout.splitlines() if x.startswith(b'n')]
                if listeners == [f'n127.0.0.1:{port}'.encode()]:
                    yield port, auth, proc
                    return
                time.sleep(.05)
            raise OSError('isolated listener unavailable')
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def request(core, label, context):
    host, path = TARGETS[label]
    port, auth, proc = core
    if proc.poll() is not None:
        raise OSError('core exited')
    limit = {'ipv4': 64, 'terms': 2 * 1024 * 1024}.get(label, 0)
    conn = http.client.HTTPSConnection('127.0.0.1', port, timeout=8, context=context)
    conn.set_tunnel(host, 443, headers={'Proxy-Authorization': 'Basic ' + b64encode(('probe:' + auth).encode()).decode()})
    started = time.monotonic()
    result = {'tls': False, 'http': None, 'state': 'connect_failed'}
    body = b''
    try:
        conn.connect()  # TLS hostname verification uses the CONNECT target, never loopback.
        result.update(tls=True, state='http_failed')
        conn.request('GET', path, headers={'Host': host, 'Accept-Encoding': 'identity', 'Connection': 'close'})
        with conn.getresponse() as response:
            status = response.status
            result.update(http=status, state='http_unexpected')
            if status in (401, 403):
                result['state'] = 'auth_denied'
            elif label in ('ag', 'aicode', 'gemini_api') and (200 <= status < 300 or status == 404):
                result['state'] = 'root_reached'
            elif status == 200:
                result['state'] = 'web_200' if label == 'web' else 'ok'
                if limit:
                    body = response.read(limit + 1)
                    if len(body) > limit:
                        body = b''
                        result['state'] = 'body_invalid'
    except ssl.SSLError:
        result['state'] = 'tls_failed'
    except (OSError, http.client.HTTPException, ValueError):
        result['state'] = 'http_failed' if result['tls'] else 'connect_failed'
    finally:
        conn.close()
    result['ms'] = round((time.monotonic() - started) * 1000)
    return result, body


def observe_ipv4(body):
    try:
        addr = ipaddress.IPv4Address(body.strip().decode('ascii'))
        return addr if addr.is_global and not addr.is_multicast else None
    except ValueError:
        return None


def inspect_node(fetch, rounds, check):
    baseline_ip = baseline_country = None
    history, reasons = [], set()
    for _ in range(rounds):
        row = {}
        for label in TARGETS:
            check()
            status, body = fetch(label)
            row[label] = status
            if status['state'] not in ('ok', 'root_reached', 'web_200'):
                reasons.add(label + '_failed')
            if label == 'ipv4':
                ip = observe_ipv4(body) if status['state'] == 'ok' else None
                if ip is None:
                    reasons.add('ipv4_unknown')
                elif baseline_ip is not None and ip != baseline_ip:
                    reasons.add('ipv4_drift')
                baseline_ip = baseline_ip or ip
            elif label == 'terms':
                parser = _GoogleTermsParser()
                try:
                    parser.feed(body.decode('utf-8') if status['state'] == 'ok' else '')
                    parser.close()
                    country = parser.country()
                except (UnicodeError, ValueError, AssertionError):
                    country = None
                row['country'] = country
                if not country or country in BLOCKED:
                    reasons.add('country_unknown' if not country else 'country_blocked')
                if country and baseline_country and country != baseline_country:
                    reasons.add('country_drift')
                baseline_country = baseline_country or country
        history.append(row)
    return {'rounds': history, 'reasons': sorted(reasons), 'qualified': not reasons}


def report(nodes, rounds, check, allow_node_insecure=False):
    counts = Counter(n['name'] for n in nodes if isinstance(n, dict) and isinstance(n.get('name'), str))
    qualified, rows, skipped = [], [], Counter()
    unverified_transports = 0
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)  # No SSLKEYLOGFILE from the environment.
    context.load_default_certs()
    for ordinal, node in enumerate(nodes, 1):
        check()
        name = node.get('name') if isinstance(node, dict) else None
        if not safe_name(name):
            skipped['filtered_or_unsafe'] += 1
        elif counts[name] != 1:
            skipped['duplicate'] += 1
        elif not allowed_node(node, allow_node_insecure):
            skipped['unsupported_options'] += 1
        else:
            unverified_transports += int(node.get('skip-cert-verify', False))
            try:
                with private_core(node, check) as core:
                    row = inspect_node(lambda key: request(core, key, context), rounds, check)
            except (OSError, subprocess.SubprocessError):
                row = {'rounds': [], 'qualified': False, 'reasons': ['core_unavailable']}
            if row['qualified']:
                qualified.append(name)
            rows.append(dict(row, ordinal=ordinal))
    return {'rounds_requested': rounds, 'skipped': dict(skipped), 'nodes': rows,
            'unverified_node_transports_attempted': unverified_transports,
            'qualified_names': qualified, 'whitelist_regex': whitelist(qualified)}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, 'Invalid arguments; see --help.\n')  # Never echo a path/URL.


def main():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument('nodes', type=Path, help='local expanded YAML from an approved source')
    parser.add_argument('--rounds', type=int, default=3, help='rounds per node (default 3)')
    parser.add_argument('--allow-node-insecure', action='store_true',
        help='accept original node transport without certificate verification; target HTTPS always verified')
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error('rounds')
    interrupted = 0

    def stop(signum, frame):
        nonlocal interrupted
        interrupted = signum  # Do not interrupt Popen-before-assignment or resource cleanup.

    def check():
        if interrupted:
            raise KeyboardInterrupt

    old = {s: signal.signal(s, stop) for s in (signal.SIGINT, signal.SIGTERM)}
    try:
        result = report(read_nodes(args.nodes), args.rounds, check, args.allow_node_insecure)
        check()
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    except KeyboardInterrupt:
        return 128 + (interrupted or signal.SIGINT)
    except Exception:  # Parser errors may contain node secrets: no exception text or traceback.
        print('Invalid local input or unavailable runtime.', file=sys.stderr)
        return 2
    finally:
        for s, previous in old.items():
            signal.signal(s, previous)


if __name__ == '__main__':
    sys.exit(main())
