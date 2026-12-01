const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {main, applyGeminiOverride: apply} = require('./gemini-verge-override.js');
const sel = 'Gemini-Antigravity', parent = 'Gemini-Failover';
const leaves = ['Gemini-Fast', 'Gemini-Backup', 'US-Failover'];
const rule = 'RULE-SET,RouteDeck-gemini,' + sel;
const group = (out, name) => out['proxy-groups'].find(g => g.name === name);
const node = (name, type = 'vless', source = 'Synthetic') => ({name, type, source});

test('public pinned classical payload equals the checked-in 18 ordered entries', () => {
  const p = main({})['rule-providers']['RouteDeck-gemini'];
  const rows = readFileSync(join(__dirname, 'rules/gemini.yaml'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(rows, ['payload:', ...p.payload.map(s => '- ' + s)]);
  assert.equal(new Set(p.payload).size, 18);
  assert(p.payload.slice(0, 10).every(v => v.startsWith('DOMAIN,')));
  assert(p.payload.slice(10).every(v => v.startsWith('DOMAIN-SUFFIX,')));
  assert.equal(p.url, 'https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/stable/v1/routing/rules/gemini.yaml');
  assert.deepEqual([p.type, p.format, p.behavior, p.interval], ['http', 'yaml', 'classical', 86400]);
  assert.match(p.path, /^\.\/rules\//);
});

test('plain Verge main ignores profile name; empty allowlists reject rather than auto-import', () => {
  const input = {proxies: [node('US Demo')]};
  const source = readFileSync(join(__dirname, 'gemini-verge-override.js'), 'utf8');
  const out = JSON.parse(JSON.stringify(runInNewContext(source + ';main(input,"profile")', {input})));
  assert.deepEqual(out, main(input));
  for (const name of leaves) assert.deepEqual(group(out, name).proxies, ['REJECT']);
  assert.deepEqual(group(out, parent).proxies, [...leaves, 'REJECT']);
  assert.deepEqual(group(out, sel), {name: sel, type: 'select', proxies: [parent, ...leaves]});
  for (const name of [...leaves, parent]) {
    const g = group(out, name);
    assert.deepEqual([g.type, g.url, g.interval, g.lazy], ['fallback', 'https://www.gstatic.com/generate_204', 120, false]);
    assert(!g.use && !g['include-all']);
  }
  assert.equal(out.ipv6, false);
  assert(!('dns' in out));
});

test('only exact approved expanded nodes of the right source/protocol enter, in listed order', () => {
  const fast = ['F4', 'F1', 'F3', 'F2'], backup = Array.from({length: 10}, (_, i) => 'B' + i), us = ['U5', 'U3', 'U1', 'U4', 'U2'];
  const input = {proxies: [...fast.map(n => node(n, 'hysteria2')), ...[...backup, ...us, 'U1+', 'US-other', 'manual-only Q', 'direct-test', 'Q1'].map(n => node(n)),
    node('local endpoint', 'socks5'), node('Q2', 'vless', 'manual-only source'), node('iKuuu placeholder'), {name: 'indirect', type: 'vless', 'dialer-proxy': 'DIRECT'}].reverse(),
    'proxy-groups': [{name: 'Local', type: 'select', proxies: ['DIRECT']}, {name: leaves[2], type: 'select', proxies: ['Local']}]};
  const options = {fast: [...fast, ...backup], backup: [...backup, ...fast, 'Local', 'local endpoint', 'Q2', 'indirect', 'DIRECT', 'iKuuu placeholder'],
    us: [...us.map(name => ({name, source: 'Synthetic', type: 'vless'})), us[0], 'manual-only Q', {name: 'Q1', source: 'Other'}, {name: 'Q1', type: 'hysteria2'}]};
  const orig = structuredClone(input), out = apply(input, options);
  assert.deepEqual(input, orig);
  assert.deepEqual(leaves.map(n => group(out, n).proxies), [fast, backup, us]);
  assert.deepEqual(apply(out, options), out);
});

test('minimal DNS, Google and info-node edits; unrelated fields, policies and order survive', () => {
  const privateRules = ['DOMAIN,office.example,Private', 'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'RULE-SET,openai,Private', 'RULE-SET,claude,Private'];
  const suffix = ['RULE-SET,overseas-ai,Private', 'RULE-SET,google,节点选择', 'DOMAIN,googleapis.cn,节点选择', 'DOMAIN-SUFFIX,google.cn,节点选择,no-resolve', 'DOMAIN,google.com,节点选择', 'RULE-SET,google,Other', 'GEOIP,CN,DIRECT', 'MATCH,节点选择'];
  const info = ['剩余流量 99%', '距离下次重置 1', '套餐到期 xx', '官网 xx', 'TRAFFIC: 123', 'expire: soon'];
  const input = {proxies: [node('kept'), ...info.map(n => node(n))],
    'proxy-groups': [{name: '节点选择', type: 'select', proxies: ['自动选择', ...info, 'DIRECT'], use: ['P'], 'exclude-filter': '^old$'},
      {name: '自动选择', type: 'url-test', proxies: info}, {name: 'Private', type: 'select', proxies: ['kept']}],
    rules: [...privateRules, ...suffix], ipv6: true,
    dns: {ipv6: true, nameserver: ['https://d.example/x#节点选择&h3=true', 'https://d.example/x#节点选择2', 'system'], 'proxy-server-nameserver': ['https://d.example/x#节点选择']},
    tun: {enable: false}, custom: {value: 'untouched'}, 'proxy-providers': {P: {type: 'file', path: './P.yaml'}}};
  const orig = structuredClone(input), out = main(input);
  assert.deepEqual(input, orig);
  assert.deepEqual(out.rules, [...privateRules, rule, ...suffix.map((r, i) => [1, 2, 3].includes(i) ? r.replace('节点选择', sel) : r)]);
  assert.deepEqual(out.proxies, [node('kept')]);
  assert.deepEqual(group(out, '节点选择').proxies, ['自动选择', 'DIRECT']);
  assert.match(group(out, '节点选择')['exclude-filter'], /^\^old\$\|/);
  assert.deepEqual(group(out, '自动选择').proxies, ['REJECT']);
  for (const k of ['custom', 'tun', 'proxy-providers']) assert.deepEqual(out[k], input[k]);
  assert.deepEqual(group(out, 'Private'), group(input, 'Private'));
  assert.deepEqual(out.dns, {...input.dns, ipv6: false, nameserver: ['https://d.example/x#' + sel + '&h3=true', ...input.dns.nameserver.slice(1)]});
  assert.deepEqual(main(out), out);
});

test('expanded filter is an explicit alternative, never broadens US or bypasses protocol/source exclusions', () => {
  const input = {proxies: [node('F.1', 'hysteria2'), node('F.2'), node('F.3', 'hysteria2', 'iKuuu source'), node('other', 'hysteria2')]};
  const out = apply(input, {fastFilter: '^(F\\.1|F\\.2|F\\.3)$', backupFilter: '^a^'});
  assert.deepEqual(group(out, leaves[0]).proxies, ['F.1']);
  assert.deepEqual(group(out, leaves[1]).proxies, ['REJECT']);
  assert.throws(() => apply(input, {fastFilter: 'F.*'}), /anchored/);
  assert.throws(() => apply(input, {usFilter: '^US.*$'}), /exact/);
});

test('old misplaced copies coalesce before first anchor, else immediately before MATCH or at end', () => {
  const prior = 'DOMAIN,intranet.example,DIRECT';
  for (const target of ['RULE-SET,overseas-ai,Other', 'RULE-SET,google,Other', 'RULE-SET,cn,DIRECT', 'GEOIP,CN,DIRECT', 'MATCH,Other']) {
    assert.deepEqual(main({rules: [rule, prior, target, rule]}).rules, [prior, rule, target]);
  }
  assert.deepEqual(main({rules: [prior]}).rules, [prior, rule]);
  assert.throws(() => main({rules: ['RULE-SET,overseas-ai,Other', 'RULE-SET,openai,Special']}), /ordering conflict/);
});

test('Google domain exceptions before LAN stay in place without becoming Gemini insertion anchors', () => {
  const old = ['DOMAIN-SUFFIX,googleapis.cn, Other ', 'DOMAIN-SUFFIX,google.cn,Other'];
  const lan = 'RULE-SET,lan,DIRECT', tail = ['GEOIP,CN,DIRECT', 'MATCH,Other'];
  const out = main({rules: [...old, 'DOMAIN,google.cn,节点选择', lan, ...tail]});
  assert.deepEqual(out.rules, [...old, 'DOMAIN,google.cn,' + sel, lan, rule, ...tail]);
  assert.deepEqual(main(out).rules, out.rules);
  for (const key of ['openai', 'claude', 'lan']) {
    assert.throws(() => main({rules: ['RULE-SET,google,Other', `RULE-SET,${key},Other`]}), /ordering conflict/);
  }
});

test('file providers: only approved prefixed literal names, in requested order; runtime-empty rejects', () => {
  const file = prefix => ({type: 'file', path: './demo.yaml', override: {'additional-prefix': prefix}});
  const input = {'proxy-providers': {X: file('X: '), Y: file('Y: '), Z: file('Z: ')}};
  const item = (provider, name) => ({provider, name, type: 'vless'});
  const opts = {us: [item('Y', '[2]'), item('X', 'a.b|c'), item('Y', '(3)'), item('Y', '[2]'), item('Z', 'manual-only x')]};
  const out = apply(input, opts), g = group(out, leaves[2]);
  assert.deepEqual(g.use, ['Y', 'X']);
  const regexes = g.filter.split('`').map(p => new RegExp(p));
  const candidates = ['X: aXb', 'Y: a.b|c', 'Y: (3)', 'X: a.b|c', 'Z: (3)', 'Y: [2]', 'X: [2]', 'Y: [2] extra'];
  assert.deepEqual(regexes.flatMap(r => candidates.filter(n => r.test(n))), ['Y: [2]', 'X: a.b|c', 'Y: (3)']);
  assert.equal(g['empty-fallback'], 'REJECT');
  for (const t of ['Direct', 'Reject', 'Compatible', 'Hysteria2', 'PassRule', 'ShadowQuic', 'Unknown']) assert(g['exclude-type'].split('|').includes(t));
  assert(!g['exclude-type'].split('|').includes('Vless'));
  const flip = group(apply(input, {fast: [{provider: 'X', name: 'Q', type: 'hysteria2'}]}), leaves[0]);
  assert(flip['exclude-type'].split('|').includes('Vless'));
  assert(!flip['exclude-type'].split('|').includes('Hysteria2'));
  assert(!('proxies' in g));
  assert.deepEqual(apply(out, opts), out);
  assert.deepEqual(out['proxy-providers'], input['proxy-providers']);
  for (const provider of ['missing', 'toString']) assert.throws(() => apply(input, {us: [item(provider, 'Q')]}), /verified file/);
  assert.throws(() => apply(input, {us: [item('Y', 'a`b')]}), /unsafe/);
  for (const config of [file(''), {...file('X: '), type: 'http'}, {...file('X: '), override: {'additional-prefix': 'X: ', 'additional-suffix': 'tail'}}]) {
    assert.throws(() => apply({'proxy-providers': {X: config}}, {us: [item('X', 'Q')]}), /unsupported/);
  }
  assert.throws(() => apply({'proxy-providers': {Y: file('X: prefix'), X: file('X: ')}}, opts), /overlap/);
  assert.throws(() => apply({...input, proxies: [node('static')]}, {us: ['static', item('Y', 'Q')]}), /mixed|preserve order/);
});

test('conflicts fail atomically instead of overwriting an unrelated group, rule or cache', () => {
  const inputs = [ {proxies: [node(sel)]}, {'proxy-groups': [{name: leaves[0], type: 'select', proxies: ['DIRECT']}]},
    {rules: ['RULE-SET,RouteDeck-gemini,DIRECT']}, {'rule-providers': {'RouteDeck-gemini': {type: 'file'}}},
    {'rule-providers': {Other: {path: './rules//x/../routedeck/v1/gemini.yaml'}}}, {proxies: [node('dup'), node('dup')]} ];
  for (const input of inputs) {
    const before = structuredClone(input);
    assert.throws(() => main(input), /collision|duplicate/);
    assert.deepEqual(input, before);
  }
});
