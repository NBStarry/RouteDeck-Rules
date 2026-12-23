'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {main, transform} = require('./policy.js');

const localKey = 'x-routedeck-local';
const terminal = 'RouteDeck-Terminal-Reject';
const daily = '🌐 日常代理', gemini = '✨ Gemini·Google', openai = '💬 ChatGPT·OpenAI';
const entries = [daily, gemini, openai];
const geminiAuto = '⚡ 自动·Gemini优先', openaiAuto = '⚡ 自动·OpenAI优先';
const region = {SG: '🇸🇬 新加坡', JP: '🇯🇵 日本', US: '🇺🇸 美国', TW: '🇹🇼 台湾', HK: '🇭🇰 香港', Other: '🌍 其他地区'};
const regions = Object.values(region);
const tsDirect = [
  'DOMAIN-SUFFIX,ts.net,DIRECT',
  'IP-CIDR,100.64.0.0/10,DIRECT,no-resolve',
  'IP-CIDR6,fd7a:115c:a1e0::/48,DIRECT,no-resolve'
];
const fixed = [
  'RULE-SET,RouteDeck-private,DIRECT', 'GEOIP,LAN,DIRECT,no-resolve',
  `RULE-SET,RouteDeck-gemini,${gemini}`, `RULE-SET,RouteDeck-google,${gemini}`,
  `RULE-SET,RouteDeck-openai,${openai}`, 'RULE-SET,RouteDeck-direct,DIRECT',
  'RULE-SET,RouteDeck-apple-cn,DIRECT', 'RULE-SET,RouteDeck-microsoft-cn,DIRECT',
  'RULE-SET,RouteDeck-steam-cn,DIRECT',
  'RULE-SET,RouteDeck-cn,DIRECT', 'RULE-SET,RouteDeck-cn-ip,DIRECT,no-resolve', `MATCH,${daily}`
];
const desktopRules = [...tsDirect, ...fixed];
const node = (name, type = 'vless') => ({name, type});
const input = (...names) => ({proxies: names.map(n => node(n))});
const local = (fields, other = {}) => ({...input('SG one'), ...other, [localKey]: {version: 2, ...fields}});
const groupNames = out => out['proxy-groups'].map(g => g.name);
const members = (out, name) => out['proxy-groups'].find(g => g.name === name).proxies;
const ts = () => ({domain: 'taildemo.ts.net', proxy: {name: 'Local-Tail', type: 'tailscale', hostname: 'demo-phone', 'state-dir': 'synthetic-state', udp: true}});
function rejects(config, pattern) {
  const before = structuredClone(config);
  assert.throws(() => main(config), pattern);
  assert.deepEqual(config, before);
}

test('ES2017 script entry works without CommonJS; profile name and upstream decisions are discarded', () => {
  const source = readFileSync(join(__dirname, 'policy.js'), 'utf8');
  assert.doesNotMatch(source, /\(\?<([=!])|\?\.|\?\?|\.flat(Map)?\(|\.at\(|Object\.fromEntries|\{\s*\.\.\.|\brequire\(/);
  const x = {...input('SG one'), ipv6: true, port: 1080, tun: {enable: true}, hosts: {unsafe: 'x'},
    dns: {enable: true}, rules: ['MATCH,DIRECT'], 'proxy-providers': {}, 'rule-providers': {bad: {}},
    'external-controller': 'ignored', 'proxy-groups': [{name: 'Upstream'}]};
  x.proxies[0].options = {nested: [1, 2]};
  const before = structuredClone(x);
  const out = main(x, 'profile-name');
  assert.deepEqual(out, transform(x));
  assert.deepEqual(JSON.parse(runInNewContext(source + '\nJSON.stringify(main(x, "profile"))', {x}, {timeout: 1000})), out);
  assert.deepEqual(Object.keys(out).sort(), ['ipv6', 'proxies', 'proxy-groups', 'rule-providers', 'rules']);
  assert.equal(out.ipv6, false);
  assert.deepEqual(out.rules, desktopRules);
  assert(!out['rule-providers'].bad && !out['proxy-groups'].some(g => g.name === 'Upstream'));
  out.proxies[0].options.nested.pop();
  assert.deepEqual(x, before);
});

test('reject malformed entries and enforce strict names for retained nodes', () => {
  for (const value of [null, {}, {proxies: {}}, ...[null, [], {bad: {}}].map(v => ({...input('JP'), 'proxy-providers': v}))]) {
    rejects(value, /configuration|proxies|proxy-providers/);
  }
  for (const name of ['', '  ', 'a\nb', 'a,b', 'a\rb', null, 'DIRECT', 'REJECT', 'REJECT-DROP', 'GLOBAL', 'PASS', 'COMPATIBLE',
    terminal, ...entries, ...regions, geminiAuto, openaiAuto]) {
    rejects(input('JP', name), /name/);
  }
  rejects({proxies: [node('JP'), null]}, /name/);
  rejects({proxies: [node('JP'), node('  ', 'socks5')]}, /name/);
  rejects(input('JP', 'JP'), /duplicate/);
  rejects(input(), /no usable public/);
  rejects(input('China', '通知', 'SG to JP'), /no usable public/);
});

test('skip duplicate banners with commas but keep traffic multiplier and quota labels', () => {
  const banner = '剩余流量：100GB, 套餐到期：2027-01-01';
  const good = ['🇺🇸 US 0.5x流量', 'US 大流量', 'US 不限流量'];
  const out = main(input(banner, banner, 'Traffic: bad', 'Traffic: bad', ...good));
  assert.deepEqual(out.proxies.slice(0, -1).map(p => p.name), good);
  assert.deepEqual(members(out, region.US), good);
  assert.deepEqual(members(out, openaiAuto), good);
});

test('filtered entries neither reserve names nor require outbound-safe delimiters', () => {
  const out = main(local({excludeNodeNames: ['skip,exact'], excludePatterns: ['^skip-']}, {proxies: [
    node('skip,exact'), node('skip-pattern,one'), node('DIRECT', 'wireguard'), node('JP', 'socks5'),
    {...node('JP'), 'dialer-proxy': 'DIRECT'}, node('JP')
  ]}));
  assert.deepEqual(out.proxies, [node('JP'), {name: terminal, type: 'reject'}]);
});

test('only supported single-hop public protocols survive; ignored junk never poisons a good subscription', () => {
  const protocols = ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'snell', 'mieru', 'anytls'];
  const good = protocols.map((type, i) => node('US ' + i, type));
  const junk = ['剩余流量', '已用流量', '流量重置', '距离下次重置', '套餐到期', '过期时间', '到期时间', '重置时间', '官网', '网址', 'Traffic:', 'Expire:', 'Reset',
    '客服', '联系', '更新订阅', '通知', '公告', '群组', '频道', 'manual-only', 'manual_only', 'Manual Only', 'manualonly', 'iKuuu'];
  const out = main({proxies: good.concat(junk.map(n => node('JP ' + n)), node('socks', 'socks5'), node('wg', 'wireguard'),
    {name: 'empty'}, {...node('HK'), 'dialer-proxy': 'DIRECT'}, {...node('TW'), 'dialer-proxy': ''})});
  assert.deepEqual(out.proxies, good.concat({name: terminal, type: 'reject'}));
  assert.deepEqual(members(out, region.US), good.map(n => n.name));
});

test('region boundaries and aliases, CN2 transit, banned destinations and ambiguous compact labels', () => {
  const byRegion = {
    HK: ['香港', '广港', '深港', '沪港', '🇭🇰', 'HK01', 'HongKong', '澳门', '澳門', 'MO-1', '🇲🇴', 'Macau', 'Macao', 'China Hong Kong'],
    TW: ['TW_2', '台灣', '台北', '高雄', 'Taiwan', '🇹🇼'], SG: ['SG01', '狮城', '獅城', 'Singapore', '🇸🇬'],
    JP: ['Jp1', '大阪', '东京', '東京', '埼玉', '札幌', 'Japan', '🇯🇵'],
    US: ['US02', 'USA-3', 'United States', '美國', '洛杉矶', '聖何塞', '硅谷', '西雅圖', '紐約', '達拉斯', '芝加哥', '鳳凰城', '🇺🇸'],
    Other: ['德国 CN2 GIA', 'AUS', 'Mobile', 'BUS-1', 'London', 'SGX', 'xJP', 'TWICE', 'RU2 transit']
  };
  const blocked = ['回国', '中国大陆', '大陆', 'China', '🇨🇳', 'CN', 'RU', '俄罗斯', '俄国', 'Russia', '🇷🇺', '白俄', 'Belarus', '🇧🇾',
    '伊朗', 'Iran', '🇮🇷', '朝鲜', '北韩', 'North Korea', '🇰🇵', '古巴', 'Cuba', '🇨🇺', '叙利亚', 'Syria', '🇸🇾',
    '港美专线', 'HK US', '香港-日本', 'TW to SG', 'USA 🇲🇴', '大阪新加坡'];
  const names = Object.values(byRegion).flat();
  const out = main(input(...names, ...blocked));
  for (const [r, list] of Object.entries(byRegion)) assert.deepEqual(members(out, region[r]), list);
  assert.deepEqual(out.proxies.slice(0, -1).map(p => p.name), names);
});

test('ordered flat fallback pools do not embed regions, DIRECT or terminal rejection', () => {
  const out = main(input('US 2', 'TW', 'HK', 'JP', 'SG 2', 'Berlin', 'US 1', 'SG 1', 'MO'));
  assert.deepEqual(groupNames(out), [...entries, ...regions, geminiAuto, openaiAuto]);
  assert.deepEqual(members(out, geminiAuto), ['SG 2', 'SG 1', 'JP', 'US 2', 'US 1', 'TW', 'Berlin']);
  assert.deepEqual(members(out, openaiAuto), ['US 2', 'US 1', 'SG 2', 'SG 1', 'JP', 'TW', 'Berlin']);
  assert.deepEqual(members(out, gemini), [geminiAuto, region.SG, region.JP, region.US, region.TW, region.Other]);
  assert.deepEqual(members(out, openai), [openaiAuto, region.US, region.SG, region.JP, region.TW, region.Other]);
  assert.deepEqual(members(out, daily), regions);
  for (const g of out['proxy-groups']) {
    assert(g.proxies.length && !g.proxies.includes('DIRECT') && !g.proxies.includes(terminal));
    assert.equal(g.hidden, [geminiAuto, openaiAuto].includes(g.name) ? true : undefined);
    if (!entries.includes(g.name)) {
      assert.deepEqual([g.type, g.url, g.interval, g.lazy], ['fallback', 'https://www.gstatic.com/generate_204', g.name === geminiAuto ? 180 : 300, true]);
    } else assert.equal(g.type, 'select');
  }
  const sparse = main(input('TW', 'HK'));
  assert.deepEqual(groupNames(sparse), [...entries, region.TW, region.HK, geminiAuto, openaiAuto]);
  assert.deepEqual(members(sparse, daily), [region.TW, region.HK]);
  for (const [entry, pool] of [[gemini, geminiAuto], [openai, openaiAuto]]) {
    assert.deepEqual(members(sparse, pool), ['TW']);
    assert.deepEqual(members(sparse, entry), [pool, region.TW]);
  }
});

test('HK/MO-only subscriptions reject each AI entry directly while Proxy stays usable', () => {
  const out = main(input('HK', 'MO'));
  assert.deepEqual(out['proxy-groups'], [
    {name: daily, type: 'select', proxies: [region.HK]},
    {name: gemini, type: 'select', proxies: [terminal]},
    {name: openai, type: 'select', proxies: [terminal]},
    {name: region.HK, type: 'fallback', proxies: ['HK', 'MO'], url: 'https://www.gstatic.com/generate_204', interval: 300, lazy: true},
    {name: geminiAuto, type: 'select', proxies: [terminal], hidden: true},
    {name: openaiAuto, type: 'select', proxies: [terminal], hidden: true}
  ]);
});

test('ten providers: exact URLs, safe cache paths, payloads and AI before domestic CDN rules', () => {
  const out = main(input('SG'));
  const providers = out['rule-providers'];
  const mrs = {
    private: 'geosite/private', 'apple-cn': 'geosite/apple-cn', 'microsoft-cn': 'geosite/microsoft@cn',
    'steam-cn': 'geosite/steam@cn', cn: 'geosite/cn', 'cn-ip': 'geoip/cn'
  };
  const counts = {gemini: 18, google: 4, openai: 4, direct: 1};
  assert.equal(Object.keys(providers).length, 10);
  assert.deepEqual(providers['RouteDeck-google'].payload, [
    'DOMAIN-SUFFIX,google.com', 'DOMAIN-SUFFIX,googleapis.com', 'DOMAIN-SUFFIX,gstatic.com', 'DOMAIN-SUFFIX,googleusercontent.com'
  ]);
  for (const key of Object.keys({...counts, ...mrs})) {
    const p = providers['RouteDeck-' + key];
    const format = mrs[key] ? 'mrs' : 'yaml';
    assert.deepEqual([p.type, p.format, p.behavior, p.interval, p.proxy], ['http', format, key === 'cn-ip' ? 'ipcidr' : mrs[key] ? 'domain' : 'classical', 86400, daily]);
    assert.equal(p.path, `./rules/routedeck/unified-v1/${key}.${format}`);
    if (mrs[key]) {
      assert.equal(p.url, 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/' + mrs[key] + '.mrs');
      assert(!('payload' in p));
    } else {
      assert.equal(p.url, `https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/stable/v1/routing/rules/${key}.yaml`);
      assert.equal(p.payload.length, counts[key]);
      assert.doesNotMatch(p.payload.join('\n'), /claude|anthropic/i);
      const yaml = readFileSync(join(__dirname, '../../rules', key + '.yaml'), 'utf8');
      assert.equal(yaml.trimEnd(), ['payload:', ...p.payload.map(rule => '- ' + rule)].join('\n'));
    }
  }
  assert.deepEqual(out.rules, desktopRules);
});

test('desktop inserts Tailscale DIRECT after private overrides and before the private rule set', () => {
  const office = `IP-CIDR,100.72.0.0/16,${daily},no-resolve`;
  assert.deepEqual(main(input('JP')).rules, desktopRules);
  assert.deepEqual(main(local({privateRules: [office]})).rules, [office, ...desktopRules]);
});

test('PC v1 retains the first occurrence of a pre-existing Tailscale DIRECT rule', () => {
  const office = 'DOMAIN,office.example,DIRECT';
  const privateRules = [tsDirect[1], office, tsDirect[1]];
  assert.deepEqual(main(local({version: 1, privateRules})).rules, [tsDirect[1], office, tsDirect[0], tsDirect[2], ...fixed]);
});

test('PC v1 private graph, optional authorization, priority de-duplication, DNS and hosts are detached', () => {
  const base = {version: 1, excludeNodeNames: ['JP'], privateProxies: [node('local', 'socks5')],
    privateGroups: [{name: 'office', type: 'select', proxies: ['local', 'DIRECT']}, {name: 'backup', type: 'select', proxies: ['office']}],
    privateRules: ['DOMAIN,office.example,office', 'IP-CIDR,192.0.2.0/24,local,no-resolve', 'DOMAIN,office.example,office'],
    dns: {ipv6: true, nameserver: ['192.0.2.1', 'https://dns.example/dns-query#RouteDeck-Proxy']}, hosts: {'office.example': '192.0.2.2'}};
  const x = local(base, input('JP', 'US'));
  const before = structuredClone(x);
  const out = main(x);
  assert.deepEqual(main(local({...base, allowCurrentProfile: true}, input('JP', 'US'))), out);
  assert.deepEqual(out.rules, [...base.privateRules.slice(0, 2), ...desktopRules]);
  assert.deepEqual(out.hosts, base.hosts);
  assert.deepEqual(out.dns, {...base.dns, ipv6: false});
  assert.deepEqual(groupNames(out), [...entries, 'office', 'backup', region.US, geminiAuto, openaiAuto]);
  assert.deepEqual(out['proxy-groups'].slice(3, 5), base.privateGroups);
  assert.deepEqual(members(out, openaiAuto), ['US']);
  assert(!Object.hasOwn(out, localKey));
  out.dns.nameserver.pop(); out.proxies[0].type = 'changed'; members(out, 'office').pop();
  assert.deepEqual(x, before);
  rejects(local({version: 1, allowCurrentProfile: false}), /authorized/);
});

test('v2 exclusions and independent IPv6 toggles; malformed local fields fail atomically', () => {
  const out = main(local({excludeNodeNames: ['US'], excludePatterns: ['^SG [0-9]+$', 'trial$'], ipv6: {global: true}}, input('US', 'US 1', 'SG 1', 'JP trial', 'SG test')));
  assert.deepEqual(members(out, geminiAuto), ['SG test', 'US 1']);
  assert.equal(out.ipv6, true); assert(!('dns' in out));
  const dns = main(local({dns: {enable: true}, ipv6: {dns: true}}));
  assert.equal(dns.ipv6, false); assert.equal(dns.dns.ipv6, true);
  for (const fields of [{version: 3}, {excludePatterns: ['[']}, {excludePatterns: ['']}, {excludePatterns: [1]}, {excludePatterns: ['(?<=a)b']}, {excludeNodeNames: 'x'},
    {ipv6: {dns: 'true'}}, {hosts: []}, {privateGroups: {}}, {dns: null}, {version: 1, tailscale: ts()}]) rejects(local(fields), /RouteDeck Unified/);
});

test('private targets and dependency closure reject collisions, dynamic sources, cycles and injected rules', () => {
  const g = (name, target) => ({name, type: 'select', proxies: [target]});
  for (const fields of [
    {privateGroups: [g('a', 'b'), g('b', 'a')]},
    {privateProxies: [{...node('a'), 'dialer-proxy': 'b'}], privateGroups: [g('b', 'a')]},
    {privateProxies: [{...node('a'), 'dialer-proxy': 'a', proxies: []}]}
  ]) rejects(local(fields), /cycle/);
  for (const fields of [
    {privateProxies: [node('SG one')]}, {privateGroups: [g(daily, 'DIRECT')]}, {privateGroups: [g('a', daily)]},
    {privateGroups: [g('a', 'SG one')]}, {privateGroups: [g('a', 'vendor')]},
    {privateGroups: [{...g('a', 'DIRECT'), 'include-all': true}]}, {privateGroups: [{...g('a', 'DIRECT'), use: ['x']}]},
    {privateProxies: [{...node('p'), 'dialer-proxy': 'vendor'}]}
  ]) rejects(local(fields), /duplicate|private/);
  for (const rule of ['MATCH,DIRECT', 'FAKE,x,DIRECT', 'DOMAIN,x,vendor', 'DOMAIN,x,SG one', 'DOMAIN,x,RouteDeck-Region-SG',
    'RULE-SET,unknown,DIRECT', 'DOMAIN,x,DIRECT,bad', 'DOMAIN,x\nMATCH,DIRECT', 'DOMAIN,,REJECT', 'DOMAIN,x,PASS']) {
    rejects(local({privateRules: [rule]}), /private rule/);
  }
  for (const target of [...regions, geminiAuto, openaiAuto, terminal, 'RouteDeck-Gemini', 'RouteDeck-OpenAI', 'RouteDeck-US', 'RouteDeck-Proxy']) {
    rejects(local({privateRules: ['DOMAIN,x,' + target]}), /private rule target/);
  }
  const rules = ['DIRECT', 'REJECT', 'REJECT-DROP', ...entries].map(t => 'DOMAIN,x.example,' + t);
  assert.deepEqual(main(local({privateRules: rules})).rules, [...rules, ...desktopRules]);
});

const tailRule = 'DOMAIN-SUFFIX,taildemo.ts.net,Local-Tail';
test('Android routes to the built-in Tailscale proxy even with imported desktop DIRECT rules', () => {
  const office = 'DOMAIN,office.example,DIRECT';
  for (const privateRules of [[office], [...tsDirect, office]]) {
    const {rules} = main(local({tailscale: ts(), dns: {enable: true}, privateRules}));
    assert.deepEqual(rules, [office, tailRule, 'IP-CIDR,100.64.0.0/10,Local-Tail,no-resolve',
      'IP-CIDR6,fd7a:115c:a1e0::/48,Local-Tail,no-resolve', ...fixed]);
  }
});

const exception = 'DOMAIN-SUFFIX,taildemo.ts.net,real-ip';
for (const mode of ['blacklist', 'rule', 'whitelist']) test('Tailnet preserves DNS semantics in ' + mode + ' mode', () => {
  const filters = mode === 'rule' ? ['MATCH,fake-ip', exception] : ['+.example.org', '*.example.net', '.example.com', 'geosite:cn,private', 'rule-set:RouteDeck-cn'];
  const dns = {enable: false, ipv6: true, nameserver: ['192.0.2.1'], 'nameserver-policy': {'+.keep.example': '192.0.2.2'},
    'fake-ip-filter-mode': mode, 'fake-ip-filter': filters};
  const x = local({tailscale: ts(), privateRules: ['DOMAIN,first.example,DIRECT', tailRule]}, {dns});
  const before = structuredClone(x);
  const out = main(x);
  assert.deepEqual(x, before);
  assert.equal(out.ipv6, true); assert.equal(out.dns.ipv6, false); assert.equal(out.dns.enable, true);
  assert.deepEqual(out.dns['nameserver-policy'], {'+.keep.example': '192.0.2.2', '+.taildemo.ts.net': 'ts://Local-Tail'});
  assert.deepEqual(out.proxies.find(n => n.type === 'tailscale'), ts().proxy);
  assert.deepEqual(out.rules, ['DOMAIN,first.example,DIRECT', tailRule, 'IP-CIDR,100.64.0.0/10,Local-Tail,no-resolve',
    'IP-CIDR6,fd7a:115c:a1e0::/48,Local-Tail,no-resolve', ...fixed]);
  const list = out.dns['fake-ip-filter'];
  if (mode === 'blacklist') assert.deepEqual(list, [...filters, '+.taildemo.ts.net']);
  if (mode === 'rule') assert.deepEqual(list, [exception, 'MATCH,fake-ip']);
  if (mode === 'whitelist') {
    assert.equal(out.dns['fake-ip-filter-mode'], 'rule'); assert.equal(list[0], exception);
    const matches = (index, name) => new RegExp(list[index].split(',')[1]).test(name);
    assert(matches(1, 'example.org') && matches(1, 'a.b.example.org'));
    assert(matches(2, 'a.example.net') && !matches(2, 'a.b.example.net') && !matches(2, 'example.net'));
    assert(matches(3, 'a.b.example.com') && !matches(3, 'example.com'));
    assert.deepEqual(list.slice(4), ['GEOSITE,cn,fake-ip', 'GEOSITE,private,fake-ip', 'RULE-SET,RouteDeck-cn,fake-ip', 'MATCH,real-ip']);
  }
});

test('Tailnet overrides CIDRs and both IPv6 switches, and requires a valid identity and DNS', () => {
  const tailscale = {...ts(), cidr4: '100.72.0.0/16', cidr6: 'fd00:42::/48'};
  const out = main(local({tailscale, dns: {nameserver: ['192.0.2.9']}, ipv6: {global: false, dns: true}}, {dns: {bad: true}}));
  assert.equal(out.ipv6, false); assert.equal(out.dns.ipv6, true); assert(!out.dns.bad);
  assert.deepEqual(out.rules.slice(1, 3), ['IP-CIDR,100.72.0.0/16,Local-Tail,no-resolve', 'IP-CIDR6,fd00:42::/48,Local-Tail,no-resolve']);
  assert(!out.rules.some(rule => tsDirect.includes(rule)));
  for (const dns of [undefined, null, [], {}, {'nameserver-policy': []}, {'fake-ip-filter-mode': 'unknown'},
    {'fake-ip-filter': 'not an array'}, {'fake-ip-filter-mode': 'whitelist', 'fake-ip-filter': ['bad*.example']}]) {
    rejects(local({tailscale}, {dns}), /DNS|filter|whitelist/);
  }
  for (const bad of [null, {...ts(), domain: 'x,DIRECT'}, {...ts(), cidr4: 'not-a-range'}, {...ts(), cidr6: 'fd00::/129'},
    {...ts(), cidr6: 'fd00:::1/64'}, {...ts(), cidr6: 'fd00::1::2/48'}, {...ts(), cidr6: 'fd00:1/48'},
    {...ts(), proxy: {...ts().proxy, name: 'SG one'}}, {...ts(), proxy: {...ts().proxy, 'state-dir': ''}}]) {
    rejects(local({tailscale: bad, dns: {enable: true}}), /tailscale|duplicate/);
  }
});
