#!/usr/bin/env python3
"""Parse four synthetic Unified configurations. Never start a proxy or load a profile."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent
CORES = (Path('/Applications/Clash Party.app/Contents/Resources/sidecar/mihomo'),
         Path('/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo'))
CORE = next((p for p in CORES if p.is_file() and os.access(p, os.X_OK)), None)
RULE_COUNTS = {'desktop': 15, 'pc-v1': 17, 'hk-only': 15, 'android-tailscale': 15}
TS_DIRECT = ['DOMAIN-SUFFIX,ts.net,DIRECT', 'IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
             'IP-CIDR6,fd7a:115c:a1e0::/48,DIRECT,no-resolve']
NODE = """
const {main} = require(process.argv[1]);
const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(main(input, 'synthetic')));
"""


def cases():
    def subscription(*names):
        return {'proxies': [{'name': name, 'type': 'ss', 'server': '192.0.2.1', 'port': 443,
                             'cipher': 'aes-128-gcm', 'password': 'synthetic-only'} for name in names]}

    yield 'desktop', subscription('US demo', 'SG demo', 'JP demo', 'TW demo', 'HK demo', 'DE CN2 GIA')
    pc = subscription('JP demo', 'US demo')
    pc['x-routedeck-local'] = {
        'version': 1, 'allowCurrentProfile': True, 'excludeNodeNames': ['JP demo'],
        'privateProxies': [{'name': 'OfficeExit', 'type': 'socks5', 'server': '192.0.2.2', 'port': 1080}],
        'privateGroups': [{'name': 'Office', 'type': 'select', 'proxies': ['OfficeExit']}],
        'privateRules': ['DOMAIN,office.example,Office', TS_DIRECT[1], 'IP-CIDR,192.0.2.0/24,DIRECT,no-resolve'],
        'hosts': {'office.example': '192.0.2.3'}, 'dns': {'enable': True, 'nameserver': ['192.0.2.53']}
    }
    yield 'pc-v1', pc
    yield 'hk-only', subscription('HK demo', 'Macau demo')
    android = subscription('SG demo', 'JP trial')
    android['dns'] = {'nameserver': ['192.0.2.53'], 'enhanced-mode': 'fake-ip',
                      'fake-ip-filter-mode': 'whitelist', 'fake-ip-filter': ['+.example.org', '*.example.net']}
    android['x-routedeck-local'] = {
        'version': 2, 'excludePatterns': ['trial$'],
        'tailscale': {'domain': 'taildemo.ts.net', 'proxy': {
            'name': 'Local-Tail', 'type': 'tailscale', 'hostname': 'synthetic-phone', 'state-dir': './synthetic-state'}}
    }
    yield 'android-tailscale', android


def check(label, profile, node):
    with tempfile.TemporaryDirectory(prefix='routedeck-unified-') as temp:
        home = Path(temp).resolve()
        home.chmod(0o700)
        env = {'HOME': str(home), 'TMPDIR': str(home), 'XDG_CONFIG_HOME': str(home), 'PATH': os.defpath}
        result = subprocess.run([node, '-e', NODE, str(HERE / 'policy.js')], input=json.dumps(profile),
                                text=True, stdout=subprocess.PIPE, cwd=home, env=env, timeout=10, check=True)
        config = json.loads(result.stdout)
        if set(config) - {'proxies', 'proxy-groups', 'rule-providers', 'rules', 'dns', 'hosts', 'ipv6'}:
            raise ValueError(f'{label}: unexpected top-level settings')
        providers = len(config['rule-providers'])
        rules = len(config['rules'])
        if providers != 10 or rules != RULE_COUNTS[label] or config['rules'][-1] != 'MATCH,🌐 日常代理':
            raise ValueError(f'{label}: unexpected rule chain ({rules} rules, {providers} providers)')
        groups = config['proxy-groups']
        if [g['name'] for g in groups[:3]] != ['🌐 日常代理', '✨ Gemini·Google', '💬 ChatGPT·OpenAI']:
            raise ValueError(f'{label}: unexpected entry group order')
        if ([g['name'] for g in groups[-2:]] != ['⚡ 自动·Gemini优先', '⚡ 自动·OpenAI优先'] or
                any(g.get('hidden') is not True for g in groups[-2:])):
            raise ValueError(f'{label}: expected two hidden automatic groups at the end')
        local = profile.get('x-routedeck-local', {})
        if 'tailscale' in local:
            prefix = ['DOMAIN-SUFFIX,taildemo.ts.net,Local-Tail', 'IP-CIDR,100.64.0.0/10,Local-Tail,no-resolve',
                      'IP-CIDR6,fd7a:115c:a1e0::/48,Local-Tail,no-resolve']
            if any(rule in config['rules'] for rule in TS_DIRECT):
                raise ValueError(f'{label}: desktop DIRECT rules bypass built-in Tailscale')
        else:
            prefix = list(dict.fromkeys(local.get('privateRules', []) + TS_DIRECT))
        if config['rules'][:len(prefix) + 1] != prefix + ['RULE-SET,RouteDeck-private,DIRECT']:
            raise ValueError(f'{label}: unexpected private/Tailscale rule order')
        # JSON is valid YAML. Keep every generated provider, payload, proxy and rule intact.
        path = home / 'config.yaml'
        with path.open('x', encoding='utf-8') as f:
            os.fchmod(f.fileno(), 0o600)
            f.write(result.stdout)
        parsed = subprocess.run([str(CORE), '-t', '-d', str(home), '-f', str(path)], cwd=home,
                                env=env, timeout=20, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if parsed.returncode:
            raise SystemExit(f'{label}: {CORE.name} -t exit {parsed.returncode}\n{parsed.stdout.strip()}')
        print(f'{label}: {CORE.name} -t exit 0; {len(groups)} groups, '
              f'{rules} rules, {providers} providers')


if __name__ == '__main__':
    node = shutil.which('node')
    if not node or CORE is None:
        raise SystemExit('Require Node.js and Mihomo from Clash Party or Clash Verge.')
    for label, profile in cases():
        check(label, profile, node)
