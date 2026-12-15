'use strict';

// These fields are passed to the policy unchanged, not interpreted as page settings.
const extraFields = ['excludeNodeNames', 'privateProxies', 'privateGroups', 'privateRules', 'dns', 'hosts', 'ipv6'];
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateDeviceConfig(value) {
  const fail = message => { throw new Error('设备配置：' + message); };
  if (!isObject(value) || value.version !== 2 || !['public', 'android-tailscale'].includes(value.mode)) {
    fail('需要 version: 2 和 public 或 android-tailscale 模式。');
  }
  const device = JSON.parse(JSON.stringify(value));
  const fields = extraFields.concat('version', 'mode', 'excludePatterns', 'tailscale');
  if (Object.keys(device).some(k => !fields.includes(k))) fail('存在不支持的字段。');
  for (const key of ['excludeNodeNames', 'excludePatterns', 'privateRules', 'privateGroups', 'privateProxies']) {
    if (device[key] !== undefined && !Array.isArray(device[key])) fail(key + ' 必须是数组。');
  }
  for (const key of ['excludeNodeNames', 'excludePatterns', 'privateRules']) {
    if ((device[key] || []).some(s => typeof s !== 'string' || !s.trim() || /[\r\n]/.test(s))) fail(key + ' 必须是非空单行字符串列表。');
  }
  for (const source of device.excludePatterns || []) {
    if (/\(\?<[!=]/.test(source)) fail('excludePatterns 不支持后行断言，请使用 ES2017 正则表达式。');
    try { new RegExp(source); } catch (_) { fail('excludePatterns 中有无效的正则表达式。'); }
  }
  for (const key of ['dns', 'hosts', 'ipv6']) {
    if (device[key] !== undefined && !isObject(device[key])) fail(key + ' 必须是对象。');
  }
  if (device.dns && !Object.keys(device.dns).length) fail('请提供完整 dns 或省略该字段。');
  if (device.ipv6 && Object.keys(device.ipv6).some(k => !['global', 'dns'].includes(k) || typeof device.ipv6[k] !== 'boolean')) {
    fail('ipv6 仅支持 global 和 dns 两个布尔开关。');
  }
  const ts = device.tailscale;
  if (device.mode === 'public') {
    if (ts !== undefined) fail('公共模式不能包含 tailscale。');
  } else {
    if (!isObject(ts) || typeof ts.domain !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(ts.domain)) {
      fail('请填写完整的 Tailnet 域名。');
    }
    const p = ts.proxy;
    if (!isObject(p) || p.type !== 'tailscale' || ['name', 'hostname', 'state-dir'].some(k =>
      typeof p[k] !== 'string' || !p[k].trim() || /[\r\n,]/.test(p[k]))) fail('请核对 Tailscale 的 name、hostname 和 state-dir。');
  }
  return device;
}

function buildDeviceScript(source, value) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('请先选择可信的 policy.js。');
  const local = validateDeviceConfig(value);
  delete local.mode;
  // JSON.parse preserves data keys such as __proto__; escape line separators for ES2017.
  const literal = JSON.stringify(JSON.stringify(local)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return '// RouteDeck Unified v1 — private device script. Do not publish.\n' +
    'const unifiedMain = (function (module) {\n' + source + '\n;return main;\n})();\n' +
    'function main(config) {\n' +
    "  return unifiedMain({proxies: config.proxies, 'proxy-providers': config['proxy-providers'],\n" +
    "    dns: config.dns, 'x-routedeck-local': JSON.parse(" + literal + ')});\n}\n';
}

if (typeof module !== 'undefined' && module.exports) module.exports = {validateDeviceConfig, buildDeviceScript};

if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const tsInputs = {'ts-name': 'name', 'ts-hostname': 'hostname', 'ts-state': 'state-dir'};
  let source = '', importedTailnet, sourceRead = 0, deviceRead = 0;
  const status = (text, error = false) => {
    $('status').textContent = text;
    $('status').className = error ? 'error' : '';
    if (error) $('status').focus();
  };
  function blockDevice(blocked) {
    $('settings').disabled = blocked;
    $('export-config').disabled = blocked;
    $('generate').disabled = blocked || !source;
  }
  function renderMode() {
    $('tailscale-fields').hidden = $('mode').value !== 'android-tailscale';
    $('output').textContent = '';
  }
  function populate(device) {
    $('mode').value = device.mode;
    $('patterns').value = (device.excludePatterns || []).join('\n');
    importedTailnet = device.tailscale;
    const ts = importedTailnet || {proxy: {}};
    $('ts-domain').value = ts.domain || '';
    for (const [id, key] of Object.entries(tsInputs)) $(id).value = ts.proxy[key] || '';
    const extra = {};
    for (const key of extraFields) if (device[key] !== undefined) extra[key] = device[key];
    $('extra').value = JSON.stringify(extra, null, 2);
    renderMode();
    blockDevice(false);
  }
  function collect() {
    let device;
    try { device = JSON.parse($('extra').value.trim() || '{}'); }
    catch (_) { throw new Error('附加设置不是合法 JSON，请检查括号和引号。'); }
    if (!isObject(device) || Object.keys(device).some(k => !extraFields.includes(k))) {
      throw new Error('附加设置只接受下方列出的字段，请勿重复填写模式或 Tailscale。');
    }
    device.version = 2;
    device.mode = $('mode').value;
    const patterns = $('patterns').value.split(/\r?\n/).filter(s => s.trim());
    if (patterns.length) device.excludePatterns = patterns;
    if (device.mode === 'android-tailscale') {
      const ts = importedTailnet ? JSON.parse(JSON.stringify(importedTailnet)) : {proxy: {type: 'tailscale'}};
      ts.domain = $('ts-domain').value.trim();
      for (const [id, key] of Object.entries(tsInputs)) ts.proxy[key] = $(id).value;
      device.tailscale = ts;
    }
    return validateDeviceConfig(device);
  }
  function download(text, name, type) {
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], {type}));
    link.href = url;
    link.download = name;
    try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  $('public-source').addEventListener('change', async event => {
    const ticket = ++sourceRead;
    const file = event.target.files[0];
    source = '';
    $('output').textContent = '';
    $('generate').disabled = true;
    if (!$('settings').disabled) status(file ? '正在读取公共脚本…' : '请选择 policy.js。');
    if (!file) return;
    try {
      const text = await file.text();
      if (ticket !== sourceRead) return;
      if (!text.trim()) throw new Error();
      source = text;
      $('generate').disabled = $('settings').disabled;
      if (!$('settings').disabled) status('已读取公共脚本。请确认来源可信，再生成设备脚本。');
    } catch (_) {
      if (ticket === sourceRead && !$('settings').disabled) status('公共脚本为空或无法读取，请重新选择。', true);
    }
  });
  $('device-json').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    const ticket = ++deviceRead;
    blockDevice(true);
    $('output').textContent = '';
    status('正在读取设备 JSON…');
    try {
      const text = await file.text();
      if (ticket !== deviceRead) return;
      populate(validateDeviceConfig(JSON.parse(text)));
      status('设备配置已载入。生成前请核对本机设置。');
    } catch (error) {
      if (ticket !== deviceRead) return;
      const reason = error instanceof SyntaxError ? '设备文件不是合法 JSON。' : error.message;
      status(reason + ' 请重新导入有效文件，或清空后重新填写。', true);
    }
  });
  $('mode').addEventListener('change', renderMode);
  $('settings').addEventListener('input', () => { $('output').textContent = ''; status('配置已修改，请重新生成。'); });
  $('generate').addEventListener('click', () => {
    if ($('generate').disabled) return;
    $('output').textContent = '';
    try {
      const script = buildDeviceScript(source, collect());
      download(script, 'routedeck-unified-device.js', 'text/javascript');
      $('output').textContent = script;
      status('已生成单文件脚本。下载内容含设备配置，请勿公开。');
    } catch (error) { status(error.message, true); }
  });
  $('export-config').addEventListener('click', () => {
    if ($('export-config').disabled) return;
    try {
      download(JSON.stringify(collect(), null, 2) + '\n', 'routedeck-unified-device.json', 'application/json');
      status('已导出设备 JSON。请留在本机，用于下次升级。');
    } catch (error) { status(error.message, true); }
  });
  $('clear').addEventListener('click', () => {
    ++sourceRead;
    ++deviceRead;
    source = '';
    $('public-source').value = $('device-json').value = '';
    populate({version: 2, mode: 'public'});
    status('已清空页面输入，下载文件不受影响。');
  });
  populate({version: 2, mode: 'public'});
}
