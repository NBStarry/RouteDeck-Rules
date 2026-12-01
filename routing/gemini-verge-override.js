// Local options example (synthetic names; choose one source mode per pool):
// {fast: ['Example Fast 01'], backup: [{provider: 'localB', name: 'Example Backup 01', type: 'vless'}],
//  us: [{provider: 'localB', name: 'Example US 01', type: 'vless'}]}
// Pass these only from your private wrapper. Empty lists reject; do not publish real options.
function main(config) {
  return applyGeminiOverride(config);
}

function applyGeminiOverride(config, options = {}) {
  const fail = message => { throw new Error('RouteDeck Gemini: ' + message); };
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const list = v => Array.isArray(v) ? v : fail('expected a list');
  const dict = v => object(v) ? v : fail('expected a mapping');
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const out = JSON.parse(JSON.stringify(dict(config)));
  dict(options);
  const [fast, backup, us, failover, selector] = ['Gemini-Fast', 'Gemini-Backup', 'US-Failover', 'Gemini-Failover', 'Gemini-Antigravity'];
  const leaves = [fast, backup, us];
  const key = 'RouteDeck-gemini';
  const rule = `RULE-SET,${key},${selector}`;
  const exact = ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com', 'aicode.googleapis.com', 'generativelanguage.googleapis.com', 'antigravity-pa.googleapis.com', 'oauthaccountmanager.googleapis.com', 'oauth2.googleapis.com', 'play.googleapis.com', 'www.googleapis.com', 'clients4.google.com'];
  const suffix = ['gemini.google.com', 'aistudio.google.com', 'ai.google.dev', 'deepmind.com', 'deepmind.google', 'makersuite.google.com', 'gvt2.com', 'policies.google.com'];
  // The specified URL returned 404 at integration time. Keep both that URL and its embedded bootstrap payload.
  const policy = {type: 'http', behavior: 'classical', format: 'yaml', interval: 86400,
    url: 'https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/stable/v1/routing/rules/gemini.yaml',
    path: './rules/routedeck/v1/gemini.yaml', payload: exact.map(d => 'DOMAIN,' + d).concat(suffix.map(d => 'DOMAIN-SUFFIX,' + d))};
  // Compare mappings independent of YAML key order; never silently claim a foreign provider or group.
  function same(a, b) {
    if (a === b) return true;
    if (Array.isArray(b)) return Array.isArray(a) && a.length === b.length && b.every((v, i) => same(a[i], v));
    return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every(k => own(a, k) && same(a[k], b[k]));
  }
  const ruleProviders = dict(out['rule-providers'] ?? {});
  if (own(ruleProviders, key) && !same(ruleProviders[key], policy)) fail('rule provider collision');
  const proxyProviders = dict(out['proxy-providers'] ?? {});
  const normalizePath = p => {
    const parts = [];
    for (const s of p.split('/')) {
      if (s === '..' && parts.length && parts[parts.length - 1] !== '..') parts.pop();
      else if (s && s !== '.') parts.push(s);
    }
    return (p.startsWith('/') ? '/' : '') + parts.join('/');
  };
  for (const p of [...Object.entries(ruleProviders).filter(([k]) => k !== key).map(([, v]) => v), ...Object.values(proxyProviders)]) {
    if (typeof p.path === 'string' && normalizePath(p.path) === normalizePath(policy.path)) fail('provider cache path collision');
  }
  ruleProviders[key] = policy;
  out['rule-providers'] = ruleProviders;

  const groups = list(out['proxy-groups'] ?? []);
  const proxies = list(out.proxies ?? []);
  const names = new Set();
  for (const item of [...proxies, ...groups]) {
    if (!object(item) || typeof item.name !== 'string' || !item.name.trim() || names.has(item.name)) fail('invalid or duplicate outbound name');
    names.add(item.name);
  }
  const info = /剩余流量|距离下次重置|套餐到期|官网|Traffic:|Expire:/i;
  const blocked = n => typeof n !== 'string' || !n.trim() || /[\r\n\0]/.test(n) || info.test(n) || /manual[-_ ]?only|ikuuu|^(?:DIRECT|REJECT(?:-DROP)?|PASS|COMPATIBLE|GLOBAL)$/i.test(n);
  const removed = new Set(proxies.filter(n => info.test(n.name)).map(n => n.name));
  if (removed.size) out.proxies = proxies.filter(n => !removed.has(n.name));
  const expanded = new Map(proxies.map(n => [n.name, n]));
  // gstatic reachability (even in a nested fallback) is not proof of Gemini account/region availability.
  const fallback = (name, fields) => ({name, type: 'fallback', ...fields,
    url: 'https://www.gstatic.com/generate_204', interval: 120, lazy: false});

  // fast / backup / us: ordered names or {name,source,type} for expanded nodes; or {provider,name,type}
  // for locally verified file providers (raw names, unique within each file, no credentials). Do not mix modes in a pool.
  // fastFilter / backupFilter are explicit, anchored regex strings for EXPANDED nodes only.
  // us never accepts a region regex. Its order and membership come only from the exact local list.
  function pool(name, allow, protocol, filter) {
    const members = [];
    const patterns = [], prefixes = new Map();
    let entries = list(allow ?? []);
    if (filter !== undefined) {
      if (entries.length || typeof filter !== 'string' || (!filter.endsWith('$') && filter !== '^a^') || !filter.startsWith('^')) fail('expected an anchored expanded-node filter instead of a list');
      const regex = new RegExp('^(?:' + filter + ')$');
      entries = proxies.filter(p => regex.test(p.name)).map(p => p.name);
    }
    for (const entry of entries) {
      const spec = typeof entry === 'string' ? {name: entry} : dict(entry);
      if (blocked(spec.name) || (spec.type !== undefined && spec.type !== protocol)) continue;
      if (spec.provider !== undefined) {
        if (blocked(spec.provider)) continue;
        if (!own(proxyProviders, spec.provider) || spec.type !== protocol) fail('expected a verified file provider and protocol');
        const p = proxyProviders[spec.provider], prefix = p.override?.['additional-prefix'];
        if (p.type !== 'file' || typeof p.path !== 'string' || !p.path.trim() || blocked(prefix) || p.override?.['additional-suffix'] || p.override?.['proxy-name'] || p.override?.['dialer-proxy']) fail('unsupported file provider, prefix or override');
        const effective = prefix + spec.name;
        if (blocked(effective) || effective.includes('`') || names.has(effective)) fail('unsafe or conflicting provider member name');
        for (const [other, otherPrefix] of prefixes) {
          if (other !== spec.provider && (prefix.startsWith(otherPrefix) || otherPrefix.startsWith(prefix))) fail('overlapping provider prefixes');
        }
        prefixes.set(spec.provider, prefix);
        const pattern = '^' + effective.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
        if (!patterns.includes(pattern)) patterns.push(pattern);
        continue;
      }
      const node = expanded.get(spec.name);
      if (!node || node.type !== protocol || node['dialer-proxy'] ||
          [node.source, node.provider].some(s => s !== undefined && blocked(s)) ||
          (spec.source !== undefined && (node.source ?? node.provider) !== spec.source)) continue;
      if (!members.includes(node.name)) members.push(node.name);
    }
    if (!patterns.length) return fallback(name, {proxies: members.length ? members : ['REJECT']});
    if (members.length) fail('cannot preserve order across file and expanded members in one pool');
    // v1.19.29 constant/adapters.go: include-type is ignored; recheck AdapterType.String() before upgrading.
    const coreTypes = 'Direct Reject RejectDrop Compatible Pass PassRule Rematch Dns Shadowsocks ShadowsocksR Snell Socks5 Http Vmess Vless Trojan Hysteria Hysteria2 WireGuard Tuic Ssh Mieru AnyTLS Sudoku Masque TrustTunnel ShadowQuic OpenVPN Tailscale GostRelay Relay Selector Fallback URLTest LoadBalance Unknown'.split(' ');
    // Backtick-separated filters are ordered. No matches would otherwise mean COMPATIBLE.
    return fallback(name, {use: [...prefixes.keys()], filter: patterns.join('`'), 'empty-fallback': 'REJECT',
      'exclude-type': coreTypes.filter(t => t.toLowerCase() !== protocol).join('|')});
  }
  if (options.usFilter !== undefined) fail('US requires an exact allowlist');
  const managed = [pool(fast, options.fast, 'hysteria2', options.fastFilter), pool(backup, options.backup, 'vless', options.backupFilter), pool(us, options.us, 'vless'),
    fallback(failover, {proxies: [...leaves, 'REJECT']}), {name: selector, type: 'select', proxies: [failover, ...leaves]}];
  for (const group of managed) {
    if (expanded.has(group.name)) fail('managed group/proxy name collision');
    const old = groups.find(g => g.name === group.name);
    if (old && group.name !== us && !same(group, old)) fail('managed group collision');
  }
  const kept = groups.filter(g => !managed.some(m => m.name === g.name));
  for (const g of kept) {
    const auto = ['节点选择', '自动选择'].includes(g.name);
    const dynamic = g.use?.length || g['include-all'] || g['include-all-providers'] || g['include-all-proxies'];
    if (Array.isArray(g.proxies)) {
      const remaining = g.proxies.filter(n => !removed.has(n) && !(auto && info.test(n)));
      if (remaining.length !== g.proxies.length) g.proxies = remaining.length || dynamic ? remaining : ['REJECT'];
    }
    if (auto && dynamic) {
      const exclusion = '(?i:' + info.source + ')';
      if (!g['exclude-filter']) g['exclude-filter'] = exclusion;
      else if (!g['exclude-filter'].endsWith('|' + exclusion) && g['exclude-filter'] !== exclusion) g['exclude-filter'] += '|' + exclusion;
    }
  }
  out['proxy-groups'] = kept.concat(managed);

  const rules = [];
  let anchor = -1;
  for (const line of list(out.rules ?? [])) {
    if (typeof line !== 'string') fail('invalid rule');
    const [kind, value, target] = line.split(',').map(s => s.trim());
    if (kind === 'RULE-SET' && value === key) {
      if (target !== selector || line.split(',').length !== 3) fail('managed rule collision');
      continue; // Normalize old copies to the current insertion point.
    }
    const google = (kind === 'RULE-SET' && value === 'google') || (['DOMAIN', 'DOMAIN-SUFFIX'].includes(kind) && ['googleapis.cn', 'google.cn'].includes(value));
    const broad = (kind === 'RULE-SET' && ['overseas-ai', 'google', 'cn'].includes(value)) || (['GEOIP', 'GEOSITE'].includes(kind) && value.toLowerCase() === 'cn');
    // If existing anchor/exception order is inconsistent, do not silently move the user's rules.
    if (anchor >= 0 && ['RULE-SET', 'GEOSITE'].includes(kind) && /^(?:routedeck-)?(?:openai|claude|anthropic|private|lan)$/i.test(value)) fail('rule ordering conflict: protected exception after insertion anchor');
    if (anchor < 0 && (broad || kind === 'MATCH')) anchor = rules.length;
    if (google && target === '节点选择') {
      const fields = line.split(',');
      fields[2] = fields[2].replace('节点选择', selector);
      rules.push(fields.join(','));
    } else rules.push(line);
  }
  rules.splice(anchor < 0 ? rules.length : anchor, 0, rule);
  out.rules = rules;
  out.ipv6 = false;
  if (out.dns !== undefined) {
    dict(out.dns).ipv6 = false;
    if (out.dns.nameserver !== undefined) out.dns.nameserver = list(out.dns.nameserver).map(s => typeof s === 'string' ? s.replace(/#节点选择(?=&|$)/, '#' + selector) : s);
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) module.exports = {applyGeminiOverride, main};
