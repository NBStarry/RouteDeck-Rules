# RouteDeck Rules

RouteDeck Unified 使用你自己的订阅节点，让桌面和 Android 通过同一份 JavaScript 脚本为 AI 服务、国内站点和内网分流。

**[固定版 v1.2.0（推荐）](https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/unified-v1.2.0/routing/unified/v1/policy.js)** · [滚动版 main](https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/main/routing/unified/v1/policy.js)（刷新覆写时获取最新代码）。二选一，固定版地址可直接复制：

```text
https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/unified-v1.2.0/routing/unified/v1/policy.js
```

**订阅链接和脚本链接要分开填。** 请使用可信的原始订阅，节点须已展开为 `proxies`，不支持非空 `proxy-providers`。脚本会重建策略组、规则和规则源；已有内网配置请先备份。

## 桌面端：macOS / Windows / Linux

### Clash Party：两条链接，三步配置

1. **导入订阅。** 在「订阅」中添加自己的机场订阅链接，更新后确认能看到节点。
2. **添加远程 JS 覆写。** 在「覆写」中新建远程 JavaScript，名称填 `RouteDeck Unified`，地址粘贴上方固定版链接，保存并更新。
3. **绑定并启用。** 编辑第 1 步的订阅，绑定 `RouteDeck Unified`，保存并重新应用。选择「规则」模式，在客户端关闭 IPv6、开启系统代理。到「代理」页确认出现 `RouteDeck-Gemini` 等策略组。

**迁移提示：** 从 Clash Verge 等客户端迁移到 Clash Party 时，请让 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 的端口与混合端口一致（如统一用 `7890` 或 `7897`），并在 `NO_PROXY` 中保留局域网和 Tailscale 例外（如 `localhost,127.0.0.1,::1,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,*.ts.net,100.64.0.0/10`），避免 CLI、Electron 应用或 Syncthing 继续连接旧端口或让内网流量走代理。在 Windows 上修改系统环境变量后，请重启受影响的应用或刷新桌面会话使其生效。

> 如果还要运行本地私有准备脚本，**务必关闭远程覆写和本地脚本的「全局」开关**，只在目标订阅按 `[本地脚本, RouteDeck Unified]` 的顺序绑定。不要让公共脚本执行两次。

**系统级 Tailscale：** v1.2.0 在本地私有规则之后自动加入三条 `DIRECT` 规则：域名后缀 `ts.net`、IPv4 网段 `100.64.0.0/10`、IPv6 网段 `fd7a:115c:a1e0::/48`。无需填写私有域名。使用系统级 Tailscale 时，在系统代理绕过列表中保留 `*.ts.net` 和 `100.64.0.0/10`。

**Clash Verge Rev：** 支持订阅「扩展脚本」的版本可使用同一份 JS。导入原始订阅，右键该订阅 →「扩展脚本」，粘贴固定版 `policy.js` 的完整源码（不是 URL），保存并重新激活订阅，再按第 3 步启用规则模式和系统代理。

## 手机端：Android / FlClash

在支持 JS 脚本的 FlClash 中导入原始订阅，选择「规则」模式。以下两种方式只选一种；方式 B 还要求客户端内核支持内置 Tailscale。

### A. 只访问公网

下载上方固定版 `policy.js`，在 FlClash 的脚本管理中导入，给原始订阅绑定这一份脚本。保存并重新应用，然后启动连接。无需生成设备脚本。

### B. 使用 FlClash 内置 Tailscale

1. 将 [device-generator.html](https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/unified-v1.2.0/routing/unified/v1/device-generator.html)、[device-generator.js](https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/unified-v1.2.0/routing/unified/v1/device-generator.js) 和 [policy.js](https://raw.githubusercontent.com/NBStarry/RouteDeck-Rules/unified-v1.2.0/routing/unified/v1/policy.js) 另存到**同一目录**，保留原文件名和扩展名。可在电脑上离线打开 `device-generator.html`。
2. 在「公共脚本」中选择 `policy.js`，使用模式选「Android · FlClash 内置 Tailscale」（`android-tailscale`）。按下表填写自己的配置。已有身份请沿用原值，尤其不要随意改动身份目录。

   | 表单字段 | 合成示例，使用前替换 |
   | --- | --- |
   | Tailnet 完整域名 | `taildemo.ts.net` |
   | 出站名称 `name` | `Local-Tail` |
   | 主机名 `hostname` | `demo-phone` |
   | 身份目录 `state-dir` | `./synthetic-state` |

3. 展开「私有出站、DNS 与 IPv6」。订阅已有可用 DNS 时，「附加设置」可保留 `{}`；否则须提供完整的本机 `dns` 对象。若还要用短名访问内网，可按下例添加 `hosts` 和 `privateRules`，将 `demo-nas`、完整域名及出站名称换成自己的值：

   ```json
   {
     "hosts": {"demo-nas": "demo-nas.taildemo.ts.net"},
     "privateRules": ["DOMAIN,demo-nas,Local-Tail"]
   }
   ```

4. 点击「生成并下载脚本」，将 `routedeck-unified-device.js` 安全传到手机，导入 FlClash 并**只绑定这一份**，不再叠加公共 `policy.js`。重新应用订阅并启动连接，按客户端提示完成登录。此模式的 Tailnet 域名和网段走内置出站，不套用桌面的三条直连规则。

生成的 JS 和导出的设备 JSON 可能包含私有配置，**不要上传或公开**。JSON 仅供下次导入生成器，不能代替 JS 绑定到订阅。

## 进阶：桌面端保留私有内网规则

在 Clash Party 新建本地 JS 覆写，粘贴下面的 v2 模板。将示例域名替换为本机需要直连的域名。先删除订阅携带的同名字段，再写入可信的本地设置。

```js
function main(config) {
  delete config['x-routedeck-local'];
  config['x-routedeck-local'] = {
    version: 2,
    privateRules: ['DOMAIN-SUFFIX,corp.example.invalid,DIRECT']
  };
  return config;
}
```

两层覆写都关闭「全局」，按 `[本地脚本, RouteDeck Unified]` 绑定到同一订阅并重新应用。`privateRules` 优先匹配，相同规则只保留首次出现的位置。

## 默认分流与策略组速查

| 策略组或规则 | 默认行为 |
| --- | --- |
| `RouteDeck-Gemini` | Gemini、AI Studio 等。自动回退顺序 SG → JP → US → TW → Other，按需探测间隔 180 秒 |
| `RouteDeck-OpenAI` / `RouteDeck-US` | 前者用于 ChatGPT、OpenAI，后者用于 Claude 等。共用 US → SG → JP → TW → Other，按需探测间隔 300 秒 |
| `RouteDeck-direct` | 规则源，非可选策略组；`api.deepseek.com` 走 `DIRECT` |
| `RouteDeck-apple-cn` / `RouteDeck-microsoft-cn` / `RouteDeck-steam-cn` | 命中这些规则的 Apple / Microsoft / Steam 国内更新与下载 CDN 流量默认走 `DIRECT` |
| 私网 / LAN / CN | 私网域名、局域网、中国大陆域名和 IP 默认直连 |
| `RouteDeck-Proxy` | 其余流量兜底。默认选首个非空地区：SG → JP → US → TW → HK（含澳门）→ Other，不回退到 `DIRECT` |

AI 策略组排除港澳。若只剩港澳节点，三个 AI 入口会指向 `RouteDeck-Terminal-Reject`，普通代理仍可用。节点未命中主要地区时，策略先过滤中国大陆、俄罗斯等受限地区标记，再归入 Other。节点名不能证明实际出口。

普通模式默认关闭 IPv6；Android 内置 Tailscale 默认开启顶层 IPv6，DNS IPv6 仍关闭。

## 30 秒生效自检

- [ ] 「代理」页能看到 `RouteDeck-Gemini`、`RouteDeck-OpenAI`、`RouteDeck-US`、`RouteDeck-Proxy` 四个入口。
- [ ] 「规则源」中有 10 个以 `RouteDeck-` 开头的条目，v1.2.0 内置的 `RouteDeck-gemini` 有 18 条规则。
- [ ] 用经过代理的浏览器打开 [Google Terms](https://policies.google.com/terms?hl=en)，查看 `Country version` 是否为非受限地区。这只是判区参考，不保证账号或模型可用。
- [ ] 打开国内站点，在客户端「连接」中找到该请求，确认命中 `DIRECT`。

看不到策略组？先检查绑定的订阅、覆写顺序和「规则」模式，再刷新覆写并重新应用订阅。只刷新订阅不会更新远程 JS。

## 仓库目录

- [Unified v1 技术规范与本地验证](routing/unified/v1/README.md)
- [公共规则源](routing/rules/)
- 历史版本归档：[Clash Party v1](routing/party/v1/) · [早期桌面方案](routing/README.md)。新配置请按本页操作，不要混用旧版覆写。
