[English](README.md) | **简体中文**

<div align="center">

# edgetunnel-ipfilter

**edgetunnel 与按国家/地区筛选 Cloudflare 优选 IP 的筛选器，整合为一个单文件 Worker。**

部署一次，两件都有：完整的 edgetunnel 代理，外加内建的优选 IP 地区筛选——同一个域名直接输出按地区筛选的 IP 列表。

<p style="color: #ff4d4f; font-weight: bold;">
此项目完全公益性质，🚫 禁止商用，请遵守当地法律法规使用，建议绑定自定义域
</p>

</div>


[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/dukangalex/edgetunnel-ipfilter)

> 一键部署后请给 Worker 绑定自定义域名（Workers → 设置 → 域和路由）。默认 workers.dev 地址在部分账号上不可用。


## 快速开始

1. 选下面任意一种方式部署，并绑定自定义域名。
2. 打开 `https://<你的域名>/admin` 登录，密码是部署时设置的 `UUID` 变量（另设了 `ADMIN` 变量的用 ADMIN）。
3. 在后台打开「优选生成」，勾选想要的国家/地区。
4. 打开「订阅」复制订阅链接（或扫二维码），导入客户端并更新，能刷出节点即部署成功；后台概览页有四步上手清单。

## 整合了什么

| 组成 | 来源 | 说明 |
| --- | --- | --- |
| 代理主体 | [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel)（经 [dukangalex/edgetunnel](https://github.com/dukangalex/edgetunnel)，版本 2026-10-08） | 原有路由与行为不变；仅有四处外科式补丁（见下）负责接入筛选与优化热点路径 |
| 优选 IP 筛选模块（IPF） | [dukangalex/Cloudflare-Country-Specific-IP-Filter](https://github.com/dukangalex/Cloudflare-Country-Specific-IP-Filter)（优化版） | 以 `IPF_` 前缀隔离内嵌进同一个 `_worker.js`；模块异常时自动放行，绝不影响代理主功能 |
| 代理检测模块（CHK） | [dukangalex/CF-Workers-CheckSocks5](https://github.com/dukangalex/CF-Workers-CheckSocks5) | 整体包在 IIFE 内零符号泄漏，由后台登录把关；并为本部署自身服务（自有节点、已配置上游） |
| 订阅转换模块（CHN） | [dukangalex/subscription-chain-converter-cf](https://github.com/dukangalex/subscription-chain-converter-cf) | 本部署的订阅转换接口与默认转换器（六种格式全部进程内原生生成、含链式、零外部依赖） |

**原项目保持原样。** 四个来源项目各自独立、各自有仓库、各自继续开发；本仓库是一个独立的新项目，通过可复现的合并构建把它们的快照收进同一个 Worker——这里的一切都不改动原项目；原项目有改进时，下一次重建即同步进来。只需要其中某一件时请用它的原项目；想要四件共同作用于一个部署时，用这个。

筛选模块的数据层带有独立版的全部优化：上游列表（约 16k 行，来自 [zip.cm.edu.kg](https://zip.cm.edu.kg/all.txt)）只解析一次并缓存 5 分钟、随机抽样无偏、重复与无地区条目（`#Unknown` 等）被过滤、上游抖动时降级用上次数据。

代理主体的整合与优化补丁（均由 `merge.py` 以锚点补丁形式注入，上游结构变化会让构建直接报错，不会静默产出错版）：

1. 订阅生成在进程内展开优选列表中的 `ipf://` 条目；列表源只读一次 KV（原版读两次）。
2. 配置原文在 isolate 内缓存 30 秒，不再每请求（含每次代理握手）读一次 KV；后台保存配置时立即失效。
3. 订阅转换后端偶发失败时自动重试一次再报错。

## 筛选器用法

网页界面：打开 **`https://<你的域名>/ips-ui`**，点选地区即可生成并复制链接。

| 路由 | 格式 | 说明 |
| --- | --- | --- |
| `/ips/JP-US?limit=10` | `line`（默认，可用 `?format=` 覆盖） | 本项目原生路径 |
| `/edgetunnel/JP-US?limit=10` | `line` | 兼容筛选器旧链接 |
| `/CFnew/JP-US?limit=10` | `cf_line_short` | 同上，CFnew 风格 |
| `/?api=1&region=JP,US&format=cf_line_short&limit=10` | 按 `format` | 参数式接口 |
| `/?get_regions=1` | JSON | 全部地区代码（按 IP 数量降序） |

通用参数：`limit` 为单地区上限（0 不限制），`base64=1` 输出 base64。

格式：`line` · `cf_line` · `cf_line_short` · `cf_comma_short`——格式样例见筛选器仓库 README。

**让订阅直接吃本模块的筛选结果**：两个部分在进程内已经接好。在管理后台把自定义优选 IP 列表（KV 的 `ADD.txt`）填成 `ipf://` 条目，并关掉订阅生成的随机 IP 模式：

```text
ipf://JP-HK-SG-US?limit=10
```

此后每次生成 `/sub` 订阅，都会在进程内把该条目展开为本模块的国家筛选结果（地区用 `-` 连接，`limit` 为单地区上限）。全程不发 HTTP 自调用——Cloudflare 禁止 Worker 请求自身路由，所以"把本站筛选 URL 填进 ADD"这种旧接法在同部署内必然失败，`ipf://` 才是正解。一个部署即自包含：代理、筛选、订阅数据源全在同一个 `_worker.js` 里。

#### 地区与数量完全自选

`ipf://JP-HK-SG-US?limit=10` 只是出厂默认，代码里没有任何写死。它就是优选列表里的一行普通数据，每个部署者都能自由改。新装开箱即用：本项目已把随机 IP 模式的默认值改为关，未设置自定义列表时自动使用上面这条默认条目。

| 想要 | 写 |
| --- | --- |
| 只要日本 20 个 | `ipf://JP?limit=20` |
| 五个地区各 5 个 | `ipf://JP-HK-SG-TW-KR?limit=5` |
| 某地区不限量 | `ipf://DE?limit=0` |
| 不同组合不同量 | 两行：`ipf://JP?limit=20` + `ipf://US-DE?limit=5` |
| 筛选与手填混排 | 在 `ipf://` 行旁加 `1.2.3.4:443#我的节点` 这类普通行 |
| 伯乐优选（内置种子） | `ipf://bole?limit=15` |
| 伯乐只取某机房 | `ipf://bole?colo=HKG&limit=15` |
| 混合优选 | 两行：`ipf://bole?limit=15` + `ipf://JP-HK?limit=10` |

- **上游管理界面自托管 + 功能融合**：管理（`/admin`）与登录（`/login`）页为上游 EDT-Pages 页面，内嵌进 Worker 由部署自身下发（运行时不抓取 Pages 站点），上游用户的操作习惯与全部上游功能原样保留；本项目的加法融进功能本身：地区筛选是优选订阅生成模块的第四种模式（与生成器/随机/自定义并列，勾地区、填数量、模块自己的保存即落盘），链式入口是订阅转换模块里的一个普通字段。
- **伯乐优选（内置种子名单）**：一份维护方实测的优选 IP 种子名单随产品交付（`data/bole-seed.json`，含机房、延迟、成功率与测量视角标注，`/bole-seed.json` 可直接取阅）。后台优选订阅生成新增「伯乐优选」与「混合优选」两种模式：选数量保存，订阅直接生成优选入口节点（server 为优选 IP、host/SNI 保留部署域名），零额外工具、零导入；混合模式伯乐优先占位、地区优选补足。伯乐节点与地区节点同走活池探测与健康档案。种子由维护方多视角测量充实、随版本更新，不收集部署者任何数据。
- **活节点池**：订阅生成前逐个实测候选节点：死的剔除、快的优先，结果记入 KV 健康档案，池子在日常使用中自我修复（无定时任务、无配置）。卡片实时显示节点池活性。
- **内置订阅转换**：[subscription-chain-converter-cf](https://github.com/dukangalex/subscription-chain-converter-cf) 已整合为本部署的转换接口。六种格式齐全，**全部在进程内原生生成**（自整合 2.0 起）：Clash / Mihomo、sing-box、V2Ray、Surge、Loon 与 Quantumult X——含每种可表达格式的链式代理结构——**零外部依赖**，转换从不离开本部署。**内置转换器即默认**：edgetunnel 后台的订阅转换后端字段出厂为空，空即内置——只有想覆盖时才在那里填外部后端地址。已设置后端时可用 `订阅转换配置.内置转换: true` 强制内置；设置 `订阅转换配置.链式入口`（入口订阅 URL 或以 `|` 分隔的节点链接）可得到链式输出。登录页与转换页带本项目仓库与作者频道链接。转换页在 `/convert`，短链走 `POST /shorten` → `/m|s|c/<code>`，直连接口 `/conv`、`/chain`、`/sub?url=`。规则文件懒镜像进 KV 的 `/rules/…` 下；用带管理员认证的 `POST /rules-refresh` 可一次预热全部。六种格式齐全且全部原生生成（含链式）、零外部依赖；转换页 /convert、短链、规则懒镜像都在同一部署内。
- **内置代理检测**：[CF-Workers-CheckSocks5](https://github.com/dukangalex/CF-Workers-CheckSocks5) 已整合——页面在 `/socks5-ui`，检测 SOCKS5 / HTTP / HTTPS / TURN / SSTP 代理（单个与批量、出口 IP 信息、延迟）。与上游出厂无认证不同，这里每条检测路由都要求本部署的管理员登录。后台卡片里有入口；未登录访问会跳登录页、接口返回 401。
- **融为一体**：四个模块互相咬合：检测为本部署的节点与配置服务、转换时也能按国家筛选、节点池四方共用、状态一处可见。
- **独立视觉**：每一页的骨架都由本项目自建或重排（见 DESIGN.md）：管理台左侧栏、登录页品牌墙、筛选页双栏工作台（地区栏 + 结果区）、检测页单列工作区加顶部状态条、转换页双列表单加恢复右轨——没有一页与上游同构，青绿→蓝令牌系统贯穿全站。
- 全部 70 多个地区代码任选，可在 `/ips-ui` 图形化浏览，或用 `/?get_regions=1` 取全量列表。
- 改完下一次拉订阅即生效，无需重新部署。
- 想用回上游行为：在订阅生成设置里把随机 IP 模式打开即可，`ipf://` 条目会被绕过。

筛选界面预览：

<img src="https://raw.githubusercontent.com/dukangalex/Cloudflare-Country-Specific-IP-Filter/main/Image/Light.png" width="100%" style="border-radius: 10px;">

## 代理用法

与上游 edgetunnel 完全一致：设置 `ADMIN` 变量后进入 `/admin` 管理、按上游文档使用 `/sub` 订阅。完整手册见[上游 README](https://github.com/cmliu/edgetunnel#readme) 与本仓库 [CHANGELOG](CHANGELOG)。

本整合版另有两个可选部署变量（都默认关，不设时行为与从前完全一致）：

- **`XHTTP_CLASH=1`**——内置转换器生成 Clash/Mihomo 订阅时，XHTTP 节点保留原生形态（`network: xhttp` + 完整 `xhttp-opts`，含 xmux 连接复用设置），不再降级为 WebSocket。只有当你的用户使用带 XHTTP 支持的 Mihomo 内核时才开启（上游 2026 年 3 月合入，如 v1.19.27+；v1.19.34 已端到端实测）。旧内核读不了 xhttp 节点，所以默认关、显式开。sing-box 输出始终把 XHTTP 降级为 WebSocket（sing-box 无 XHTTP 传输）。
- **`FREECPU=1`**——Free CPU 保护：每条代理连接有一个双向共享预算，字节数 `FREECPU_BYTES`（默认 `33554432`＝32 MiB）与数据块数 `FREECPU_CHUNKS`（默认 `4096`），任一超限即断开该连接（重连重新计）。这是给免费档部署的保险丝——是流量/次数预算，**不承诺** CPU 绝不超限。开启时大文件下载与长连接会在预算处被切断重连，请按自己的部署调整两个数值。
- **XHTTP packet-up 服务端（3.1.31）**——实例传输协议设为 XHTTP 时，packet-up 会话由 Durable Object 承载，部署时 Worker 须绑名为 `PU_SESSION` 的 Durable Object 命名空间（类名 `IPF_PUSession`，并带一次性的 SQLite 类迁移）。本项目部署工具以 `--do-pu` 带上（首次加 `--do-pu-migrate`）；手动部署请在部署元数据里自行添加该绑定与迁移。缺绑定时 packet-up 请求回 503 明示，其余功能照常。stream 模式的 XHTTP 不需要这个绑定。

## 部署

部署和上游 edgetunnel 一样简单：同样的三条路、同样的两个收尾动作（`ADMIN` 变量 + 名为 `KV` 的 KV 绑定），筛选功能**零额外配置**，装好即用、订阅默认走内置国家筛选。仍然是单个 `_worker.js`（约 5.2 MB，gzip 约 1.1 MB，与上游同量级）。

### A. Pages 上传部署（推荐）

1. 下载本仓库 zip：[main.zip](https://github.com/dukangalex/edgetunnel-ipfilter/archive/refs/heads/main.zip)。
2. Cloudflare 控制台 → **Workers & Pages** → **Create** → **Pages** → **Upload assets**，取名、传 zip、部署站点。
3. 在设置里加变量 `ADMIN`（管理员密码，可选再加 `UUID`）。
4. 绑定 KV 命名空间，变量名必须填 `KV`。
5. 回部署页新建一次部署让变量生效，然后访问 `https://<your-project>.pages.dev/admin` 登录。

### B. Pages + GitHub

1. **Create → Pages → Connect to Git**，连接本仓库。
2. 构建设置：Production branch `main`，Framework preset `None`，Build command *（留空）*，Build output directory `/`——根目录 `_worker.js` 自动识别。
3. 同流程里加 `ADMIN` 变量后保存部署。
4. 绑定名为 `KV` 的 KV 后重试部署，访问 `/admin`。
5. 此后推送 `main` 自动重新部署。

### C. Workers

1. 新建 Worker，代码整体替换为 `_worker.js` 后部署。
2. 设置里加变量 `ADMIN`（可选 `UUID`）。
3. 加名为 `KV` 的 KV 绑定。
4. （可选）绑定自定义域名后访问 `/admin`。

> 小提示：文件约 5 MB，个别时候控制台编辑器保存大文件会卡，用 Pages 上传或 Wrangler 部署效果相同。

### D. Wrangler CLI

```bash
npx wrangler deploy   # wrangler.toml is included; add the ADMIN variable and KV binding afterwards
```

## 开发

```bash
npm test   # offline smoke tests: IPF routes + edgetunnel fallthrough, Node >= 18
```

整合方式可复现：IPF 模块即筛选器优化版的逻辑（符号统一加 `IPF_` 前缀），加一个挂在 edgetunnel 主路由之前的小分发器；分发器不命中时，请求与上游原版的处理完全一致。

## 鸣谢

本项目集成并受益于以下项目、数据与服务，凡引用到的都在这里列明。

**来源项目**

- [cmliu/edgetunnel](https://github.com/cmliu/edgetunnel)——代理主体。许可证：GPL-2.0（见 [LICENSE](LICENSE)，保留自上游）。
- [dukangalex/Cloudflare-Country-Specific-IP-Filter](https://github.com/dukangalex/Cloudflare-Country-Specific-IP-Filter)——国家优选筛选，其本身致谢 CM大佬（[cmliu/edgetunnel](https://github.com/cmliu/edgetunnel)）、Joey大佬（[byJoey/cfnew](https://github.com/byJoey/cfnew)）与 6佬（[666OS/ClashMac](https://github.com/666OS/ClashMac)）。
- [dukangalex/CF-Workers-CheckSocks5](https://github.com/dukangalex/CF-Workers-CheckSocks5)——代理检测，其本身基于 [ToiCF/CF-Workers-HTTPS](https://github.com/ToiCF/CF-Workers-HTTPS)、[ToiCF/CF-Workers-TURN](https://github.com/ToiCF/CF-Workers-TURN) 与 [ToiCF/CF-Workers-SoftEther](https://github.com/ToiCF/CF-Workers-SoftEther)，并使用 [iplocate.io](https://www.iplocate.io/) 做 IP 地理定位。
- [dukangalex/subscription-chain-converter-cf](https://github.com/dukangalex/subscription-chain-converter-cf)——订阅转换。

**后台页面**

- [EDT-Pages](https://edt-pages.github.io/)——整合版 2.1 及之前，后台与登录页面本体来自 EDT-Pages（下发时改写品牌与指向）；2.2 起两页已全部自研、不再取用 EDT-Pages，此致谢为使用过它的版本保留。

**数据与服务**

- 通过 zip.cm.edu.kg 提供的 Cloudflare 优选 IP 数据集（由 cmliu 维护）——优选 IP 数据集（筛选模块的候选池来源）。
- [VPNGate](https://www.vpngate.net/)（筑波大学）——后台可选的免费 SSTP 节点池，经 sub.cmliussss.net 提供。
- api.check.proxyip.cmliussss.net 的代理 IP 检测服务——后台反代检测所用服务。
- [cmliu/CF-Workers-UsagePanel](https://github.com/cmliu/CF-Workers-UsagePanel)——后台用量面板的可选配套，提供 Cloudflare UsageAPI 地址。
- [ACL4SSR](https://github.com/ACL4SSR/ACL4SSR)——外部转换后端流程引用的远程配置模板。

**规则集**

- [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)、[SagerNet/sing-geosite](https://github.com/SagerNet/sing-geosite) 与 [SagerNet/sing-geoip](https://github.com/SagerNet/sing-geoip)——`/rules/` 下规则镜像的来源。

**代码库与平台**

- [js-yaml](https://github.com/nodeca/js-yaml)（MIT）——内嵌于转换器核心。
- [EDT-Pages](https://github.com/cmliu/edgetunnel)——管理与登录页为上游项目的页面，内嵌进 Worker 自托管（运行时不抓取），并融合了本项目的模块。
- [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT，Kazuhiko Arase）——内嵌于管理后台，用于离线二维码。
- [Leaflet](https://leafletjs.com/)（BSD-2-Clause）与 [OpenStreetMap](https://www.openstreetmap.org/) 贡献者（ODbL）——检测页的地图。
- [Lucide](https://lucide.dev/) 图标（ISC）与 [Tailwind CSS](https://tailwindcss.com/)（MIT）——筛选页的图标与工具样式，构建时内联。
- [Cloudflare Workers](https://workers.cloudflare.com/)——运行时平台。

- 已开源，支持二创，二创请保留鸣谢链接。
