# RouteDeck Unified v1.3.0

[policy.js](policy.js) 将已经展开的 `proxies` 转换为一套固定的 Mihomo 分流配置。普通桌面不需要设备配置。脚本会**取代**订阅的规则、规则源和代理组，不保留上游端口、TUN、hosts 等设置。需要保留的内网出口、规则和 DNS 必须来自可信的本地层。

## 选择入口

- **桌面零配置**：将 `policy.js` 作为原始订阅的覆写脚本。`main(config)` 忽略客户端传入的第二个参数。输入不能是已转换过的结果，也不能有非空的 `proxy-providers`。
- **PC 已有准备脚本**：先清除订阅自带的 `x-routedeck-local`，再写入本机配置，最后调用公共策略。该键是接口，**不是身份认证**；不要把订阅提供的同名字段当作本机授权。无法保证来源时，可使用下述生成器封装公共模式。
- **设备定制或 Android 内置 Tailscale**：把 [离线生成页](device-generator.html) 和 [生成器](device-generator.js) 放在同一目录，直接打开 HTML。选择可信版本的 `policy.js`，填写设置或导入此前导出的设备 JSON，下载单个 JS 脚本。将该脚本绑定到原始订阅，不要再叠加公共脚本。

页面只拼接源码文本，不执行所选文件，也不验证其可信性。生成脚本运行时会用本机设置**替换**上游标记。设备 JSON 仅用于升级或恢复；它和生成的 JS 都可能包含私密信息，请勿公开。页面不联网、不写浏览器存储。策略在客户端运行后，内核仍需要获取远程规则并做健康检查。

## 分流结果

前三个组都是可手动切换的 `select`，默认选第一项，跳过空地区：

| 入口（按显示顺序） | 默认与候选顺序 |
| --- | --- |
| `🌐 日常代理` | SG → JP → US → TW → HK（含澳门）→ Other，不加入 DIRECT |
| `✨ Gemini·Google` | `⚡ 自动·Gemini优先` → SG → JP → US → TW → Other |
| `💬 ChatGPT·OpenAI` | `⚡ 自动·OpenAI优先` → US → SG → JP → TW → Other |

三个入口之后依次是原顺序的 `privateGroups`、非空地区组（🇸🇬 新加坡 → 🇯🇵 日本 → 🇺🇸 美国 → 🇹🇼 台湾 → 🇭🇰 香港 → 🌍 其他地区），最后是 Gemini、OpenAI 两个自动池。自动池设为 `hidden: true`，仍可从对应入口选择。它们按表中各自的地区顺序直接平铺公网节点，同地区保留输入顺序。

地区组和自动池使用 `fallback`，按需探测 `gstatic`（`lazy: true`）。Gemini 自动池间隔 180 秒，OpenAI 自动池和地区组间隔 300 秒。只有港澳节点时，两个 AI 入口和两个自动池均改为仅含 `RouteDeck-Terminal-Reject` 的 `select`，仍只隐藏自动池，日常代理可用。清洗后没有公网节点则报错。

节点按显示名分类。信息节点、显式排除项、不支持的协议、带 `dialer-proxy` 的公网节点及多主地区歧义项会跳过。重复或带逗号的流量提示不会中断转换，`0.5x流量`、`大流量`、`不限流量` 不会被当作提示。没有命中五个主地区时，先过滤禁用地区标记，再归入 Other；`德国 CN2 GIA` 不会被当成 CN。**名称和连通性不能证明出口地区、账号资格或模型可用性。** 不可信的节点可用精确名称或正则排除。所有节点均须有非空字符串名称；仅对保留的出站检查非法分隔符、重名和保留名冲突。

### 规则与出口

先匹配本机私有规则和 Tailscale 例外（合并去重、保留首次位置），再按下表从上到下匹配。Claude / Anthropic 不再单独分流，默认走日常代理。

| 规则或规则源 | 内容 | 出口 |
| --- | --- | --- |
| `RouteDeck-private` → `GEOIP,LAN` | 私有域名、局域网地址 | `DIRECT` |
| [RouteDeck-gemini](../../rules/gemini.yaml) | Gemini 等 18 条 | `✨ Gemini·Google` |
| [RouteDeck-google](../../rules/google.yaml) | 4 条 `DOMAIN-SUFFIX`：`google.com`、`googleapis.com`、`gstatic.com`、`googleusercontent.com` | `✨ Gemini·Google` |
| [RouteDeck-openai](../../rules/openai.yaml) | ChatGPT / OpenAI 4 条 | `💬 ChatGPT·OpenAI` |
| [RouteDeck-direct](../../rules/direct.yaml) | `api.deepseek.com` 1 条 | `DIRECT` |
| `RouteDeck-apple-cn` → `RouteDeck-microsoft-cn` → `RouteDeck-steam-cn` | 三家服务的国内 CDN，并非所有域名 | `DIRECT` |
| `RouteDeck-cn` → `RouteDeck-cn-ip` | 国内域名、国内 IP | `DIRECT` |
| `MATCH` | 其余流量 | `🌐 日常代理` |

10 个 HTTP 规则源经 `🌐 日常代理` 每 86400 秒检查，缓存位于 `./rules/routedeck/unified-v1/`。表中四个 YAML 源沿用 `stable/v1` 路径，策略内嵌对应规则；六个 MetaCubeX MRS 源没有内嵌副本，首次加载依赖远程可用性。

### 从旧版迁移

升级前手动检查本机 `privateRules` 和 `dns` 中的组名引用。将 `RouteDeck-Proxy`、`RouteDeck-Gemini`、`RouteDeck-OpenAI` 分别换成上表的日常、Gemini、OpenAI 入口全名（含图标）。`RouteDeck-US` 入口和 `RouteDeck-us` 规则源已移除，[us.yaml](../../rules/us.yaml) 仅供旧版使用。原 US 规则请按用途拆分或删除，不能用 Google 源替代 Claude 规则。策略不会自动改写旧名；使用生成器的设备请更新设备 JSON 后重新生成脚本。

### v1.1 的 Tailscale 路由

**桌面及普通模式**未设置 `local.tailscale` 时，在 `privateRules` 之后、`RouteDeck-private` 之前按顺序补入以下规则。已有相同规则只保留第一次出现的位置。无需填写设备名或私有 Tailnet 域名，实际连接由系统路由处理。

```text
DOMAIN-SUFFIX,ts.net,DIRECT
IP-CIDR,100.64.0.0/10,DIRECT,no-resolve
IP-CIDR6,fd7a:115c:a1e0::/48,DIRECT,no-resolve
```

**Android 内置 Tailscale** 设置 `local.tailscale` 后，Tailnet 域名和两个网段仍指向内置出站。即使从桌面导入了上述三条 `DIRECT` 规则，也会移除完全相同的条目；其余私有规则仍优先。

## 本地层与设备 JSON

`x-routedeck-local` 可省略。提供时必须声明 `version`。v1 支持 `excludeNodeNames`、`privateProxies`、`privateGroups`、`privateRules`、`dns`、`hosts`；`allowCurrentProfile` 可省略，显式拒绝时停止转换。v2 另支持 `excludePatterns`、`ipv6`、`tailscale`。设备 JSON 使用 v2 并额外带 `mode`，生成器在写入本地层前移除 `mode`。

公共模式示例：`{"version":2,"mode":"public","excludePatterns":["^Demo-","trial$"]}`。正则区分大小写，页面每行一条，不写两侧斜杠。附加设置栏只填额外字段组成的 JSON 对象，不重复填写模式、正则或 Tailscale。

Android 模式示例（仅合成数据，实际使用时复用现有身份）：

```json
{
  "version": 2,
  "mode": "android-tailscale",
  "tailscale": {
    "domain": "taildemo.ts.net",
    "proxy": {
      "name": "Local-Tail",
      "type": "tailscale",
      "hostname": "demo-phone",
      "state-dir": "./synthetic-state"
    }
  }
}
```

- 私有组必须列出静态成员。组成员与私有代理的 `dialer-proxy` 只引用本地出站或 `DIRECT`、`REJECT`、`REJECT-DROP`，不能成环。私有规则还可指向三个顶层入口，不允许 `MATCH` 或上游规则源。完整依赖校验在策略转换时执行。
- 普通模式默认 `ipv6: false`，不输出 DNS，交给客户端。显式提供本机 `dns` 时使用该对象，默认关闭 DNS IPv6。可用 `ipv6.global` 和 `ipv6.dns` 分别显式开关；单独设置 `ipv6.dns` 不会创建 DNS 配置。
- 内置 Tailscale 默认开启顶层 IPv6、关闭 DNS IPv6。优先使用本机 `dns`，否则复用输入 DNS，两者都无效则报错。Tailnet 域名通过 `ts://` 解析，域名和两个网段在 LAN 直连前路由到 Tailscale。可用 `tailscale.cidr4`、`tailscale.cidr6` 覆盖默认的 `100.64.0.0/10`、`fd7a:115c:a1e0::/48`。
- Fake-IP 黑名单添加域名例外；规则模式把真实 IP 例外放在首位；白名单转换为带 `MATCH,real-ip` 兜底的规则模式。无法安全转换的模式或通配符会报错。

## 本地合成验证

在仓库根目录执行。需要支持 `node:test` 和 `structuredClone` 的 Node.js、Python 3 及本机 Mihomo。优先使用 Clash Party 的内核，不存在或不可执行时回退到 Clash Verge 的内核。无需安装 npm 或 pip 包。

```sh
node --test routing/unified/v1/*.test.cjs
python3 -B routing/unified/v1/mihomo-check.py
```

[策略测试](policy.test.cjs) 对照仓库已有的四份 YAML；[生成器测试](device-generator.test.cjs) 用内存中的表单事件及合成配置验证脚本。[内核检查](mihomo-check.py) 在独立 `0700` 临时目录里分别解析桌面、PC v1、仅港澳、Android Tailscale 四个样本，检查规则数依次为 15、17、15、15，每份均保留 10 个规则源。内核只运行 `-t`，通过表示配置可解析，不代表已下载 MRS、验证 CDN 实际命中或登录 Tailscale。
