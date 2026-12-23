// RouteDeck Unified v1.3.0. A local marker must come from a trusted preparation step.
function main(config) {
  return transform(config);
}

function transform(config) {
  'use strict';
  const fail = message => { throw new Error('RouteDeck Unified: ' + message); };
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const nonempty = x => typeof x === 'string' && x.trim().length > 0;
  const nameOK = x => nonempty(x) && !/[\r\n,]/.test(x);
  if (!object(config)) fail('expected a configuration object');
  const input = JSON.parse(JSON.stringify(config));
  const providers = input['proxy-providers'];
  if (providers !== undefined && (!object(providers) || Object.keys(providers).length)) {
    fail('proxy-providers unsupported; expand the subscription first');
  }
  if (!Array.isArray(input.proxies)) fail('proxies must be an array');

  const marker = input['x-routedeck-local'];
  const local = marker === undefined ? {version: 2} : marker;
  if (!object(local) || ![1, 2].includes(local.version)) fail('invalid local version');
  if (local.allowCurrentProfile !== undefined && local.allowCurrentProfile !== true) fail('profile not authorized');
  if (local.version === 1 && ['excludePatterns', 'ipv6', 'tailscale'].some(k => local[k] !== undefined)) {
    fail('excludePatterns, ipv6 and tailscale require local version 2');
  }
  function list(key) {
    if (local[key] === undefined) return [];
    if (!Array.isArray(local[key])) fail('invalid local ' + key);
    return local[key];
  }
  const excluded = new Set(list('excludeNodeNames'));
  for (const n of excluded) if (!nonempty(n)) fail('invalid exclusion name');
  const patterns = list('excludePatterns').map(source => {
    if (typeof source !== 'string' || !source.trim() || /\(\?<[!=]/.test(source)) fail('invalid ES2017 excludePatterns entry');
    try { return new RegExp(source); } catch (_) { fail('invalid excludePatterns regex'); }
  });

  const regions = {SG: '🇸🇬 新加坡', JP: '🇯🇵 日本', US: '🇺🇸 美国', TW: '🇹🇼 台湾', HK: '🇭🇰 香港', Other: '🌍 其他地区'};
  const regional = r => regions[r];
  const daily = '🌐 日常代理', gemini = '✨ Gemini·Google', openai = '💬 ChatGPT·OpenAI';
  const selectors = [daily, gemini, openai];
  const geminiAuto = '⚡ 自动·Gemini优先', openaiAuto = '⚡ 自动·OpenAI优先';
  const terminal = 'RouteDeck-Terminal-Reject';
  const builtins = ['DIRECT', 'REJECT', 'REJECT-DROP'];
  const reserved = new Set(builtins.concat(selectors, Object.values(regions),
    'GLOBAL', 'PASS', 'COMPATIBLE', terminal, geminiAuto, openaiAuto));
  function register(item) {
    if (!object(item) || !nameOK(item.name) || reserved.has(item.name)) fail('invalid or duplicate outbound name');
    reserved.add(item.name);
  }

  const match = {
    HK: /🇭🇰|香港|广港|深港|沪港|Hong\s?Kong|🇲🇴|澳门|澳門|Macau|Macao|(?:^|[^A-Za-z])(?:HK|MO)(?=$|[^A-Za-z])/i,
    TW: /🇹🇼|台湾|台灣|台北|高雄|Taiwan|(?:^|[^A-Za-z])TW(?=$|[^A-Za-z])/i,
    SG: /🇸🇬|新加坡|狮城|獅城|Singapore|(?:^|[^A-Za-z])SG(?=$|[^A-Za-z])/i,
    JP: /🇯🇵|日本|东京|東京|大阪|埼玉|札幌|Japan|(?:^|[^A-Za-z])JP(?=$|[^A-Za-z])/i,
    US: /🇺🇸|美国|美國|洛杉矶|洛杉磯|圣何塞|聖何塞|硅谷|西雅图|西雅圖|纽约|紐約|达拉斯|達拉斯|芝加哥|凤凰城|鳳凰城|United\s+States|(?:^|[^A-Za-z])(?:US|USA)(?=$|[^A-Za-z])/i
  };
  const blocked = /回国|中国大陆|大陆|China|🇨🇳|(?:^|[^A-Za-z])CN(?=$|[^A-Za-z0-9])|俄罗斯|俄国|Russia|🇷🇺|(?:^|[^A-Za-z])RU(?=$|[^A-Za-z0-9])|白俄|Belarus|🇧🇾|伊朗|Iran|🇮🇷|朝鲜|北韩|North\s+Korea|🇰🇵|古巴|Cuba|🇨🇺|叙利亚|Syria|🇸🇾/i;
  const info = /剩余流量|已用流量|流量重置|距离下次重置|套餐到期|过期时间|到期时间|重置时间|官网|网址|Traffic:|Expire:|Reset|客服|联系|更新订阅|通知|公告|群组|频道|manual[-_ ]?only|ikuuu/i;
  const protocols = ['ss', 'ssr', 'vmess', 'vless', 'trojan', 'hysteria', 'hysteria2', 'tuic', 'snell', 'mieru', 'anytls'];
  const members = {SG: [], JP: [], US: [], TW: [], HK: [], Other: []};
  const nodes = [];
  for (const node of input.proxies) {
    if (!object(node) || !nonempty(node.name)) fail('invalid outbound name');
    const name = node.name;
    if (info.test(name) || excluded.has(name) || patterns.some(p => p.test(name)) ||
        !protocols.includes(node.type) || node['dialer-proxy'] !== undefined) continue;
    const hits = Object.keys(match).filter(r => match[r].test(name));
    // Compact 港美 labels contain neither 香港 nor 美国. Never treat them as Other.
    if (hits.length > 1 || /港美|美港/.test(name)) continue;
    if (!hits.length && blocked.test(name)) continue;
    register(node);
    members[hits[0] || 'Other'].push(name);
    nodes.push(node);
  }
  if (!nodes.length) fail('no usable public nodes after filtering');

  const privateProxies = list('privateProxies');
  const privateGroups = list('privateGroups');
  const ts = local.tailscale;
  const defaultV4 = '100.64.0.0/10', defaultV6 = 'fd7a:115c:a1e0::/48';
  const tsDirect = ['DOMAIN-SUFFIX,ts.net,DIRECT', `IP-CIDR,${defaultV4},DIRECT,no-resolve`,
    `IP-CIDR6,${defaultV6},DIRECT,no-resolve`];
  const tsRules = [];
  if (ts !== undefined) {
    if (!object(ts) || typeof ts.domain !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(ts.domain) ||
        !object(ts.proxy) || ts.proxy.type !== 'tailscale' || !['name', 'hostname', 'state-dir'].every(k => nameOK(ts.proxy[k]))) {
      fail('invalid tailscale domain or proxy identity');
    }
    const v4 = ts.cidr4 === undefined ? defaultV4 : ts.cidr4;
    const v6 = ts.cidr6 === undefined ? defaultV6 : ts.cidr6;
    if (typeof v4 !== 'string' || !/^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(v4) ||
        v4.split('/')[0].split('.').some(o => Number(o) > 255 || /^0\d/.test(o)) || Number(v4.split('/')[1]) > 32 ||
        typeof v6 !== 'string' || !/^[0-9a-f:]+\/\d{1,3}$/i.test(v6) || Number(v6.split('/')[1]) > 128) {
      fail('invalid tailscale CIDR');
    }
    const halves = v6.split('/')[0].split('::');
    const words = [].concat(...halves.filter(Boolean).map(half => half.split(':')));
    if (halves.length > 2 || (halves.length === 1 ? words.length !== 8 : words.length >= 8) ||
        words.some(word => !word.length || word.length > 4)) fail('invalid tailscale IPv6 CIDR');
    privateProxies.push(ts.proxy);
    const name = ts.proxy.name;
    tsRules.push(`DOMAIN-SUFFIX,${ts.domain},${name}`, `IP-CIDR,${v4},${name},no-resolve`, `IP-CIDR6,${v6},${name},no-resolve`);
  }

  // Private dependencies form a closed graph: neither upstream groups nor public nodes are targets.
  const edges = new Map();
  for (const p of privateProxies) {
    register(p);
    if (!nameOK(p.type)) fail('invalid private proxy type');
    edges.set(p.name, p['dialer-proxy'] === undefined ? [] : [p['dialer-proxy']]);
  }
  for (const g of privateGroups) {
    register(g);
    if (!['select', 'fallback', 'url-test', 'load-balance'].includes(g.type) || !Array.isArray(g.proxies) || !g.proxies.length ||
        g.use !== undefined || g['include-all'] || g['include-all-proxies'] || g['include-all-providers'] || g['dialer-proxy'] !== undefined) {
      fail('invalid or dynamic private group');
    }
    edges.set(g.name, g.proxies);
  }
  const visiting = new Set(), done = new Set();
  function visit(name) {
    if (builtins.includes(name) || done.has(name)) return;
    if (!edges.has(name)) fail('unknown private outbound reference');
    if (visiting.has(name)) fail('private dependency cycle');
    visiting.add(name);
    edges.get(name).forEach(visit);
    visiting.delete(name);
    done.add(name);
  }
  for (const name of edges.keys()) visit(name);

  function select(name, proxies) {
    return {name, type: 'select', proxies: proxies.length ? proxies : [terminal]};
  }
  function fallback(name, proxies, interval) {
    return {name, type: 'fallback', proxies, url: 'https://www.gstatic.com/generate_204', interval, lazy: true};
  }
  const active = Object.keys(regions).filter(r => members[r].length);
  const pools = [];
  function aiSelector(name, auto, order, interval) {
    const available = order.filter(r => members[r].length);
    const proxies = [].concat(...available.map(r => members[r]));
    const pool = proxies.length ? fallback(auto, proxies, interval) : select(auto, []);
    pool.hidden = true;
    pools.push(pool);
    return select(name, available.length ? [auto].concat(available.map(regional)) : []);
  }
  const groups = [
    select(daily, active.map(regional)),
    aiSelector(gemini, geminiAuto, ['SG', 'JP', 'US', 'TW', 'Other'], 180),
    aiSelector(openai, openaiAuto, ['US', 'SG', 'JP', 'TW', 'Other'], 300)
  ].concat(privateGroups, active.map(r => fallback(regional(r), members[r], 300)), pools);

  const suffixes = domains => domains.map(d => 'DOMAIN-SUFFIX,' + d);
  const payloads = {
    gemini: ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com', 'aicode.googleapis.com',
      'generativelanguage.googleapis.com', 'antigravity-pa.googleapis.com', 'oauthaccountmanager.googleapis.com',
      'oauth2.googleapis.com', 'play.googleapis.com', 'www.googleapis.com', 'clients4.google.com'].map(d => 'DOMAIN,' + d)
      .concat(suffixes(['gemini.google.com', 'aistudio.google.com', 'ai.google.dev', 'deepmind.com', 'deepmind.google', 'makersuite.google.com', 'gvt2.com', 'policies.google.com'])),
    google: suffixes(['google.com', 'googleapis.com', 'gstatic.com', 'googleusercontent.com']),
    openai: suffixes(['chatgpt.com', 'openai.com', 'oaistatic.com', 'oaiusercontent.com']),
    direct: ['DOMAIN,api.deepseek.com']
  };
  const ruleProviders = {};
  const raw = 'https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/stable/v1/routing/rules/';
  const geo = 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/';
  function provider(key, behavior, format, url) {
    const p = {type: 'http', behavior, format, url, path: './rules/routedeck/unified-v1/' + key + '.' + format,
      interval: 86400, proxy: daily};
    if (payloads[key]) p.payload = payloads[key];
    ruleProviders['RouteDeck-' + key] = p;
  }
  for (const key of Object.keys(payloads)) provider(key, 'classical', 'yaml', raw + key + '.yaml');
  provider('private', 'domain', 'mrs', geo + 'geosite/private.mrs');
  provider('apple-cn', 'domain', 'mrs', geo + 'geosite/apple-cn.mrs');
  provider('microsoft-cn', 'domain', 'mrs', geo + 'geosite/microsoft@cn.mrs');
  provider('steam-cn', 'domain', 'mrs', geo + 'geosite/steam@cn.mrs');
  provider('cn', 'domain', 'mrs', geo + 'geosite/cn.mrs');
  provider('cn-ip', 'ipcidr', 'mrs', geo + 'geoip/cn.mrs');

  const exceptions = list('privateRules');
  const kinds = ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'SRC-IP-CIDR',
    'DST-PORT', 'SRC-PORT', 'PROCESS-NAME', 'PROCESS-PATH', 'GEOIP', 'GEOSITE', 'RULE-SET'];
  for (const line of exceptions) {
    if (typeof line !== 'string' || /[\r\n]/.test(line)) fail('invalid private rule');
    const parts = line.split(',');
    const [kind, value, target] = parts;
    if (!kinds.includes(kind) || !value || !value.trim() || (parts.length !== 3 && !(parts.length === 4 && parts[3] === 'no-resolve')) ||
        (kind === 'RULE-SET' && !Object.prototype.hasOwnProperty.call(ruleProviders, value))) fail('unsupported private rule');
    if (!edges.has(target) && !builtins.includes(target) && !selectors.includes(target)) fail('unknown private rule target');
  }
  const priority = new Set(exceptions.concat(ts ? tsRules : tsDirect));
  // A desktop import must not bypass the built-in Tailscale outbound.
  if (ts) tsDirect.forEach(rule => priority.delete(rule));
  const rules = Array.from(priority).concat([
    'RULE-SET,RouteDeck-private,DIRECT',
    'GEOIP,LAN,DIRECT,no-resolve',
    `RULE-SET,RouteDeck-gemini,${gemini}`,
    `RULE-SET,RouteDeck-google,${gemini}`,
    `RULE-SET,RouteDeck-openai,${openai}`,
    'RULE-SET,RouteDeck-direct,DIRECT',
    'RULE-SET,RouteDeck-apple-cn,DIRECT',
    'RULE-SET,RouteDeck-microsoft-cn,DIRECT',
    'RULE-SET,RouteDeck-steam-cn,DIRECT',
    'RULE-SET,RouteDeck-cn,DIRECT',
    'RULE-SET,RouteDeck-cn-ip,DIRECT,no-resolve',
    `MATCH,${daily}`
  ]);
  const ipv6 = local.ipv6 === undefined ? {} : local.ipv6;
  if (!object(ipv6) || ['global', 'dns'].some(k => ipv6[k] !== undefined && typeof ipv6[k] !== 'boolean')) fail('invalid local ipv6');
  const out = {
    ipv6: ts ? ipv6.global !== false : ipv6.global === true,
    proxies: privateProxies.concat(nodes, {name: terminal, type: 'reject'}),
    'proxy-groups': groups, 'rule-providers': ruleProviders, rules
  };
  if (local.hosts !== undefined) {
    if (!object(local.hosts)) fail('invalid local hosts');
    out.hosts = local.hosts;
  }
  if (local.dns !== undefined || ts) {
    const dns = local.dns === undefined ? input.dns : local.dns;
    if (!object(dns) || (ts && !Object.keys(dns).length)) fail('provide a valid DNS object');
    dns.ipv6 = ipv6.dns === true;
    if (ts) configureTailnetDNS(dns, ts);
    out.dns = dns;
  }
  return out;

  function configureTailnetDNS(dns, tailnet) {
    dns.enable = true;
    const key = '+.' + tailnet.domain;
    if (dns['nameserver-policy'] === undefined) dns['nameserver-policy'] = {};
    if (!object(dns['nameserver-policy'])) fail('invalid DNS nameserver-policy');
    dns['nameserver-policy'][key] = 'ts://' + tailnet.proxy.name;
    const mode = dns['fake-ip-filter-mode'] === undefined ? 'blacklist' : dns['fake-ip-filter-mode'];
    const filters = dns['fake-ip-filter'] === undefined ? [] : dns['fake-ip-filter'];
    if (!Array.isArray(filters) || filters.some(s => typeof s !== 'string' || !s.trim() || /[\r\n]/.test(s))) fail('invalid fake-IP filters');
    const exception = 'DOMAIN-SUFFIX,' + tailnet.domain + ',real-ip';
    if (mode === 'blacklist') dns['fake-ip-filter'] = Array.from(new Set(filters.concat(key)));
    else if (mode === 'rule') dns['fake-ip-filter'] = [exception].concat(filters.filter(s => s !== exception));
    else if (mode === 'whitelist') {
      // A real-IP exception must win even over an existing wildcard that matches the tailnet.
      const converted = [exception];
      for (const pattern of filters) {
        if (/^(geosite|rule-set):/.test(pattern)) {
          const split = pattern.indexOf(':');
          for (const value of pattern.slice(split + 1).split(',')) {
            if (!value || /\s/.test(value)) fail('unsupported whitelist pattern');
            converted.push(pattern.slice(0, split).toUpperCase() + ',' + value + ',fake-ip');
          }
          continue;
        }
        const prefix = pattern.startsWith('+.') ? '(?:[^.]+\\.)*' : pattern.startsWith('.') ? '(?:[^.]+\\.)+' : '';
        const labels = pattern.replace(/^\+?\./, '').toLowerCase().split('.');
        if (/[,\s:]/.test(pattern) || labels.some(l => !l || l.includes('+') || (l.includes('*') && l !== '*'))) fail('unsupported whitelist pattern');
        const body = labels.map(l => l === '*' ? '[^.]+' : l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\.');
        converted.push('DOMAIN-REGEX,^' + prefix + body + '$,fake-ip');
      }
      dns['fake-ip-filter-mode'] = 'rule';
      dns['fake-ip-filter'] = converted.concat('MATCH,real-ip');
    } else fail('unsupported fake-IP filter mode');
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { main, transform };
