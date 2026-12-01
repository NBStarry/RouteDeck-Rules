#!/usr/bin/env python3
"""Offline only. Run: python3 -B routing/gemini-probe.test.py -v"""
from contextlib import nullcontext
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import ssl
import sys
import tempfile
import unittest
from unittest import mock

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('gemini_probe', Path(__file__).with_name('gemini-probe.py'))
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
NOOP = lambda: None
NODE = {'name': 'JP-91', 'server': '127.0.0.1', 'port': 1, 'type': 'vless',
        'uuid': '00000000-0000-4000-8000-000000000001'}


def parse(html):
    parser = p._GoogleTermsParser()
    parser.feed(html)
    parser.close()
    return parser.country()


def ui(country):
    return f'<div><span>Country version:</span> <a>{country}</a></div>'


def fixture(label, ip=b'1.1.1.1', country='Japan'):
    if label == 'ipv4':
        return {'state': 'ok', 'tls': True, 'http': 200}, ip
    if label == 'terms':
        return {'state': 'ok', 'tls': True, 'http': 200}, ui(country).encode()
    if label == 'web':
        return {'state': 'web_200', 'tls': True, 'http': 200}, b''
    return {'state': 'root_reached', 'tls': True, 'http': 404}, b''


class ProbeTests(unittest.TestCase):
    def test_explicit_terms_ui_only(self):
        self.assertEqual(parse(ui('United States')), 'United States')
        for html in ['<p>Japan</p>', '<p>Country version: unknown</p>',
                     '<p>See Country version: Japan</p>', '<footer>'+ui('Japan')+'</footer>',
                     '<select><option>Country version: Japan</option></select>',
                     '<div>Country version:<ul><li>Japan</li></ul></div>',
                     '<div>Country version:<button aria-label="Language">Japan</button></div>',
                     '<div role="listbox">'+ui('Japan')+'</div>',
                     '<p hidden>Country version: Japan</p>', ui('Japan')+ui('China')]:
            self.assertIsNone(parse(html))
        self.assertEqual(parse(ui('Taiwan')+'<footer>'+ui('Japan')+'</footer>'), 'Taiwan')

    def test_filter_and_exact_whitelist(self):
        names = ['🇯🇵 日本 91 |BGP|', 'V 美国 91', '🇸🇬 Singapore-V92', '台湾专线 93|流媒体|']
        for name in names:
            self.assertTrue(p.safe_name(name))
        rx = p.whitelist(names)
        for name in names:
            self.assertTrue(re.fullmatch(rx, name))
            self.assertIsNone(re.search(rx, name+'x'))
            self.assertIsNone(re.search(rx, 'x'+name))
        for text in ('', 'a', 'Japan', '^a^', '\n'):
            self.assertIsNone(re.search(p.whitelist([]), text))
        for hint in ('剩余流量', '距离下次重置', '套餐到期', '官网', 'traffic:', 'Expire:', 'manual_only', 'iKuuu'):
            self.assertTrue(p.EXCLUDED.search('JP '+hint))
            self.assertFalse(p.safe_name('JP '+hint))
        for unsafe in ('JP example.invalid', 'JP-127.0.0.1', 'JP-secret', 'JP\n91',
                       'JP-0000000', 'JP-.*', 'JP https://example.invalid', 'JP-'+NODE['uuid']):
            with self.assertRaises(ValueError):
                p.whitelist([unsafe])

    def test_local_yaml_only_no_remote_or_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, 'nodes.yaml')
            with open(os.open(path, os.O_WRONLY|os.O_CREAT, 0o600), 'w') as f:
                f.write('proxies: []\n')
            self.assertEqual(p.read_nodes(path), [])
            for text in ('proxies: []\nproxies: []', 'proxies: []\nproxy-providers: {x: {}}', '[]'):
                path.write_text(text)
                with self.assertRaises(ValueError):
                    p.read_nodes(path)
            with self.assertRaises(ValueError):
                p.read_nodes(Path(tmp, 'manual-only.yaml'))

    def test_proxies_are_single_hop_and_whitelisted(self):
        self.assertTrue(p.allowed_node(NODE))
        self.assertTrue(p.allowed_node(dict(NODE, type='hysteria2', password='synthetic')))
        for changes in [{'type':'direct'}, {'dialer-proxy':'DIRECT'}, {'skip-cert-verify':True},
                        {'plugin':'custom'}, {'certificate':'/unsafe'}, {'ws-opts':{'unexpected':True}}]:
            self.assertFalse(p.allowed_node(dict(NODE, **changes)))
        cfg = p.private_config(NODE, 30001, 'synthetic')
        self.assertEqual(cfg['proxies'], [dict(NODE, name='ProbeExit')])
        self.assertFalse(cfg['dns']['enable'] or cfg['tun']['enable'] or cfg['allow-lan'] or cfg['ipv6'])
        self.assertEqual(cfg['external-controller'], '')
        self.assertEqual(cfg['rules'], ['DOMAIN,'+h+',ProbeExit' for h, _ in p.TARGETS.values()]+['MATCH,REJECT'])

    def test_encryption_and_native_port_ranges(self):
        self.assertTrue(p.allowed_node(dict(NODE, encryption='none')))
        self.assertFalse(p.allowed_node(dict(NODE, encryption='arbitrary')))
        key = 'support-x25519mlkem768'
        for value in (True, False, 'true', 'false', 1, 0, None):
            reality = {'reality-opts': {key: value}}
            self.assertEqual(p.allowed_node(dict(NODE, **reality)), type(value) is bool)
            self.assertFalse(p.allowed_node(dict(NODE, type='hysteria2', **reality)))
        self.assertFalse(p.allowed_node(dict(NODE, **{'reality-opts': {key: True, 'unknown': False}})))
        node = dict(NODE, type='hysteria2', mport='20000-20010')
        self.assertTrue(p.allowed_node(node))
        self.assertFalse(p.allowed_node(dict(node, ports='40000-40010')))
        outbound = p.private_config(node, 30001, 'synthetic')['proxies'][0]
        self.assertEqual(outbound, dict(node, name='ProbeExit'))
        self.assertNotIn('ports', node)
        for invalid in ['', 443, '443', '443-444,445', '0', '65536', '443:500', '2-1', '1,,2', '01', '４４３', '3\n']:
            self.assertFalse(p.allowed_node(dict(node, mport=invalid)))

    def test_explicit_opt_in_never_weakens_target_tls(self):
        node = dict(NODE, type='hysteria2', **{'skip-cert-verify':True})
        self.assertFalse(p.allowed_node(node))
        self.assertFalse(p.allowed_node(dict(node, **{'skip-cert-verify':'true'}), True))
        def request(core, label, context):
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            return fixture(label)
        with mock.patch.object(p, 'private_core', return_value=nullcontext('private')) as private, mock.patch.object(p, 'request', request):
            self.assertEqual(p.report([node], 1, NOOP)['qualified_names'], [])
            private.assert_not_called()
            out = p.report([node], 1, NOOP, True)
            private.assert_called_once_with(node, NOOP)
        self.assertEqual(out['qualified_names'], [NODE['name']])
        self.assertNotIn('skip-cert-verify', json.dumps(out))
        self.assertEqual(out['unverified_node_transports_attempted'], 1)

    def test_order_three_rounds_redaction_and_no_selector(self):
        keys = []
        def request(core, label, context):
            self.assertEqual(core, 'single process')
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            keys.append(label)
            return fixture(label)
        private = mock.Mock(return_value=nullcontext('single process'))
        unsafe_name = 'JP secret-field'
        nodes = [NODE, dict(NODE, name=unsafe_name), dict(NODE, name='SG 98'), dict(NODE, name='SG 98')]
        with mock.patch.object(p, 'private_core', private), mock.patch.object(p, 'request', request):
            out = p.report(nodes, 3, NOOP)
        private.assert_called_once_with(NODE, NOOP)
        self.assertEqual(keys, list(p.TARGETS)*3)
        self.assertEqual(out['qualified_names'], [NODE['name']])
        self.assertEqual(out['skipped'], {'filtered_or_unsafe': 1, 'duplicate':2})
        for secret in (unsafe_name, NODE['server'], NODE['uuid'], '1.1.1.1', 'googleapis.com', 'https:', 'SG 98'):
            self.assertNotIn(secret, json.dumps(out))

    def test_drift_unknown_and_endpoint_failure(self):
        for ip, country, fail, expected in [
            (b'8.8.8.8','Japan',None,'ipv4_drift'), (b'1.1.1.1','Taiwan',None,'country_drift'),
            (b'127.0.0.1','Japan',None,'ipv4_unknown'), (b'invalid','unknown',None,'country_unknown'),
            *((b'1.1.1.1',c,None,'country_blocked') for c in ('Russia','China','Hong Kong')),
            *((b'1.1.1.1','Japan',k,k+'_failed') for k in p.TARGETS)]:
            keys=[]
            def fetch(label):
                keys.append(label)
                if len(keys) <= 6:
                    return fixture(label)
                if label == fail:
                    return {'state':'auth_denied','tls':True,'http':403}, b'never echo this'
                return fixture(label, ip, country)
            out = p.inspect_node(fetch, 2, NOOP)
            self.assertFalse(out['qualified'])
            self.assertIn(expected, out['reasons'])
            self.assertNotIn('never echo', json.dumps(out))

    def test_verified_https_statuses_no_redirects_or_auth(self):
        for label, code, state in [('ag',404,'root_reached'),('ag',204,'root_reached'),
                ('ag',401,'auth_denied'),('aicode',403,'auth_denied'),('gemini_api',429,'http_unexpected'),
                ('web',200,'web_200'),('web',302,'http_unexpected'),('terms',404,'http_unexpected')]:
            with mock.patch.object(p.http.client, 'HTTPSConnection') as cls:
                conn = cls.return_value
                response = conn.getresponse.return_value.__enter__.return_value
                response.status = code
                context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                out, body = p.request((30001,'synthetic', mock.Mock(poll=lambda:None)), label, context)
                self.assertEqual((out['state'],out['http'],out['tls'],body),(state,code,True,b''))
                cls.assert_called_once_with('127.0.0.1', 30001, timeout=8, context=context)
                self.assertEqual(conn.set_tunnel.call_args.args, (p.TARGETS[label][0],443))
                self.assertEqual(conn.request.call_args.args, ('GET',p.TARGETS[label][1]))
                self.assertNotIn('Authorization', conn.request.call_args.kwargs['headers'])
                self.assertNotIn('Proxy-Authorization', conn.request.call_args.kwargs['headers'])
                response.read.assert_not_called()
                conn.close.assert_called_once()
        with mock.patch.object(p.http.client, 'HTTPSConnection') as cls:
            cls.return_value.connect.side_effect=ssl.SSLError('do not echo')
            out, body=p.request((30001,'synthetic',mock.Mock(poll=lambda:None)),'web',context)
            self.assertEqual((out['state'],out['tls'],out['http'],body),('tls_failed',False,None,b''))
            self.assertNotIn('do not echo',str(out))

    def test_cli_default_and_signals_during_cleanup(self):
        for sig in (signal.SIGINT,signal.SIGTERM):
            captured=[]
            opt = ['--allow-node-insecure'] if sig == signal.SIGTERM else []
            def interrupt(nodes, rounds, check, allow_node_insecure):
                captured.append((rounds,allow_node_insecure))
                os.kill(os.getpid(), sig)
                check()
                self.fail('interrupt ignored')
            old = signal.getsignal(sig)
            with mock.patch.object(sys,'argv',['probe','local.yaml',*opt]), mock.patch.object(p,'read_nodes',return_value=[]), mock.patch.object(p,'report',interrupt):
                self.assertEqual(p.main(), 128+sig)
            self.assertEqual(captured,[(3,bool(opt))])
            self.assertIs(signal.getsignal(sig),old)

    def test_native_private_core_cleanup_no_external_requests(self):
        try:
            p.core_binary()
        except OSError:
            self.skipTest('existing Mihomo not installed')
        if not p.shutil.which('lsof'):
            self.skipTest('lsof not installed')
        with self.assertRaises(KeyboardInterrupt):
            with p.private_core(NODE, NOOP) as (port, _, proc):
                folder = Path(proc.args[2])
                self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
                self.assertEqual((folder/'config.yaml').stat().st_mode & 0o777, 0o600)
                self.assertNotEqual(port,7897)
                self.assertIsNone(proc.poll())
                raise KeyboardInterrupt
        self.assertIsNotNone(proc.poll())
        self.assertFalse(folder.exists())


if __name__ == '__main__':
    unittest.main()
