'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {validateDeviceConfig, buildDeviceScript} = require('./device-generator.js');
const read = name => readFileSync(join(__dirname, name), 'utf8');
const policy = read('policy.js');
const generator = read('device-generator.js');
const html = read('device-generator.html');
const publicMode = {version: 2, mode: 'public'};
const android = () => ({version: 2, mode: 'android-tailscale', excludePatterns: ['^JP\\d+ trial$'],
  tailscale: {domain: 'taildemo.ts.net', cidr4: '100.72.0.0/16', proxy: {name: 'Tail', type: 'tailscale', hostname: 'demo-phone',
    'state-dir': 'synthetic-state', udp: true, 'accept-routes': false, custom: {nested: [1, 2]}}}});
const subscription = () => ({proxies: [{name: 'SG', type: 'ss'}, {name: 'JP2 trial', type: 'vless'}], rules: ['MATCH,DIRECT'],
  'x-routedeck-local': {version: 2, privateRules: ['MATCH,DIRECT'], hosts: {bad: 'supplier'}},
  dns: {nameserver: ['192.0.2.53'], 'fake-ip-filter-mode': 'blacklist'}});
// Only run scripts built from the checked-in policy, never arbitrary uploaded content.
const run = (device, input) => JSON.parse(runInNewContext(buildDeviceScript(policy, device) +
  '\nJSON.stringify(main(config, "profile"))', {config: input}, {timeout: 1000}));

test('page uses one local script, enforces offline CSP and has no source execution, storage or network APIs', () => {
  assert.deepEqual([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map(m => m[1]), ['device-generator.js']);
  assert.match(html, /default-src 'none'; script-src 'self';[^\"]*connect-src 'none'/);
  assert.doesNotMatch(html, /(?:src|href)="(?:https?:|\/\/)|@import|\bon(?:click|load|change)=|unsafe-eval/i);
  assert.doesNotMatch(generator, /\beval\s*\(|\bFunction\s*\(|\.innerHTML|localStorage|sessionStorage|indexedDB|XMLHttpRequest|\bfetch\s*\(|WebSocket|sendBeacon/);
  const inert = 'throw new Error("must not execute");\nfunction main() {}';
  assert(buildDeviceScript(inert, publicMode).includes(inert));
  assert.throws(() => buildDeviceScript(' ', publicMode), /policy\.js/);
});

test('public wrapper ignores the subscription marker, preserves input and enforces expanded nodes', () => {
  const input = subscription();
  const before = structuredClone(input);
  const out = run(publicMode, input);
  assert.deepEqual(input, before);
  assert(!('x-routedeck-local' in out) && !('hosts' in out) && !('dns' in out));
  assert.equal(out.ipv6, false);
  assert.equal(out.proxies.length, 3);
  assert.equal(out.rules.at(-1), 'MATCH,🌐 日常代理');
  input['proxy-providers'] = {invalid: {}};
  assert.throws(() => run(publicMode, input), /proxy-providers/);
});

test('single-file Android output preserves identity, v2 exclusions, custom CIDR, DNS, hosts and private exceptions', () => {
  const device = {...android(), privateProxies: [{name: 'Office', type: 'socks5'}],
    privateGroups: [{name: 'Local', type: 'select', proxies: ['Office']}], privateRules: ['DOMAIN,office.example,Local'],
    dns: {nameserver: ['192.0.2.1', 'https://dns.example/dns-query#RouteDeck-Proxy']}, hosts: {'office.example': '192.0.2.2'}, ipv6: {global: true, dns: false}};
  const before = structuredClone(device);
  const input = subscription(), original = structuredClone(input);
  const out = run(device, input);
  assert.deepEqual(device, before); assert.deepEqual(input, original);
  assert.deepEqual(out.proxies.find(p => p.type === 'tailscale'), device.tailscale.proxy);
  assert.deepEqual(out['proxy-groups'].map(g => g.name), ['🌐 日常代理', '✨ Gemini·Google', '💬 ChatGPT·OpenAI', 'Local',
    '🇸🇬 新加坡', '⚡ 自动·Gemini优先', '⚡ 自动·OpenAI优先']);
  assert.equal(out.dns['nameserver-policy']['+.taildemo.ts.net'], 'ts://Tail');
  assert.deepEqual(out.dns.nameserver, device.dns.nameserver);
  assert.deepEqual(out.hosts, device.hosts);
  assert.deepEqual([out.ipv6, out.dns.ipv6], [true, false]);
  assert.deepEqual(out.rules.slice(0, 3), ['DOMAIN,office.example,Local', 'DOMAIN-SUFFIX,taildemo.ts.net,Tail', 'IP-CIDR,100.72.0.0/16,Tail,no-resolve']);
  assert(!out.proxies.some(p => p.name.includes('trial')));
  assert.deepEqual(run(JSON.parse(JSON.stringify(validateDeviceConfig(device))), input), out);
});

test('quoted strings, data keys and ES2017 line separators stay data in the generated file', () => {
  const d = android();
  const extra = JSON.parse('{"__proto__":{"flag":true}}');
  extra.data = '"}; throw new Error("injected"); //\u2028\u2029\\';
  d.tailscale.proxy.extra = extra;
  assert.doesNotMatch(buildDeviceScript(policy, d), /[\u2028\u2029]/);
  assert.deepEqual(run(d, subscription()).proxies.find(p => p.type === 'tailscale').extra, extra);
});

test('invalid device data, stale Android identity in public mode and missing Android DNS fail closed', () => {
  for (const invalid of [null, {version: 1, mode: 'public'}, {version: 2, mode: 'android'}, {...android(), mode: 'public'},
    {...publicMode, excludePatterns: ['[']}, {...publicMode, excludePatterns: ['(?<=a)b']}, {...publicMode, excludePatterns: ['a\nb']}, {...publicMode, dns: {}},
    {...publicMode, ipv6: {dns: 'yes'}}, {...publicMode, unknown: true}, {...android(), tailscale: {domain: 'x,DIRECT'}},
    {...android(), tailscale: {...android().tailscale, proxy: {...android().tailscale.proxy, 'state-dir': ''}}}]) {
    assert.throws(() => buildDeviceScript(policy, invalid), /设备配置/);
  }
  const input = subscription(); delete input.dns;
  assert.throws(() => run(android(), input), /DNS/);
  assert.throws(() => run({...publicMode, privateRules: ['DOMAIN,x,missing']}, input), /private rule target/);
});

// Bind the actual listeners to the IDs in the shipped HTML and capture local Blob downloads.
function page() {
  const elements = new Map(), downloads = [];
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
    assert(!elements.has(id), 'duplicate id: ' + id);
    elements.set(id, {listeners: {}, value: '', textContent: '', focus() {}, addEventListener(type, cb) { this.listeners[type] = cb; }});
  }
  const element = id => { assert(elements.has(id), 'unknown control: ' + id); return elements.get(id); };
  const document = {getElementById: element, createElement(tag) {
    assert.equal(tag, 'a');
    return {click() { downloads.push({name: this.download, blob: this.href}); }};
  }};
  runInNewContext(generator, {document, Blob, URL: {createObjectURL: b => b, revokeObjectURL() {}}, setTimeout() {}}, {timeout: 1000});
  const load = (id, data) => element(id).listeners.change({target: {files: [{text: async () => data}]}});
  const click = id => element(id).listeners.click();
  return {element, load, click, downloads};
}

test('page exports the edited identity, retains additional settings and strips Tailnet on mode change', async () => {
  const {element, load, click, downloads} = page();
  const device = {...android(), excludeNodeNames: ['US'], ipv6: {global: true}, hosts: {'demo.example': '192.0.2.20'}};
  assert.equal(element('generate').disabled, true);
  await load('public-source', policy);
  await load('device-json', JSON.stringify(device));
  assert.equal(element('tailscale-fields').hidden, false);
  element('ts-hostname').value = 'renamed';
  click('export-config');
  device.tailscale.proxy.hostname = 'renamed';
  const exported = JSON.parse(await downloads[0].blob.text());
  assert.deepEqual(exported, device);
  click('generate');
  const downloaded = await downloads[1].blob.text();
  assert.equal(downloaded, buildDeviceScript(policy, exported));
  assert.equal(downloaded, element('output').textContent);
  assert.equal(downloads[1].name.endsWith('.js'), true);
  element('mode').value = 'public'; element('mode').listeners.change();
  assert.equal(element('tailscale-fields').hidden, true);
  assert.equal(element('output').textContent, '');
  click('generate');
  assert(!(await downloads[2].blob.text()).includes('synthetic-state'));
  element('extra').value = '{"tailscale":{}}'; click('generate');
  assert.equal(downloads.length, 3); assert.match(element('status').textContent, /附加设置/);
});

test('invalid and pending imports block stale downloads; clear cancels pending policy and device reads', async () => {
  const {element, load, click, downloads} = page();
  await load('public-source', policy);
  await load('device-json', JSON.stringify(android()));
  click('generate'); assert.equal(downloads.length, 1);
  await load('device-json', '{bad');
  await load('public-source', policy);
  assert(element('generate').disabled && element('export-config').disabled);
  assert.equal(element('output').textContent, '');
  assert.match(element('status').textContent, /不是合法 JSON/);
  click('export-config'); click('generate'); assert.equal(downloads.length, 1);
  await load('device-json', JSON.stringify(publicMode));
  click('generate'); assert.equal(downloads.length, 2);
  let resolveDevice, resolveSource;
  const pending = load('device-json', new Promise(resolve => { resolveDevice = resolve; }));
  const pendingSource = load('public-source', new Promise(resolve => { resolveSource = resolve; }));
  click('generate'); click('export-config'); assert.equal(downloads.length, 2);
  click('clear'); resolveDevice(JSON.stringify(android())); resolveSource(policy);
  await Promise.all([pending, pendingSource]);
  assert.equal(element('mode').value, 'public'); assert.equal(element('output').textContent, '');
  assert.equal(element('ts-state').value, ''); assert(element('generate').disabled);
  click('generate'); assert.equal(downloads.length, 2);
});
