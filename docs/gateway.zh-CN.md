# 管理现有 Mihomo 网关

这套模式面向一台已经通过 Docker 运行 Mihomo、并在 Linux 宿主机使用 IPv4 TPROXY 的网关。当前交付涵盖接入与观测、统一草稿与校验、Mihomo 策略发布与回退。系统默认不开启网关模式。本仓库没有附带真实主机配置、账号、密钥或订阅。

## 本地体验

使用 Node.js 24、仓库声明的 pnpm 版本和干净的依赖目录。从仓库根目录运行以下命令。构建网关专用 UI 时关闭 PWA，避免旧静态页面缓存。

```sh
pnpm install --frozen-lockfile
MCXD_DISABLE_PWA=true pnpm build:ui
pnpm --filter @metacubexd/server run build
pnpm --filter @metacubexd/agent run build:gateway
node packages/ui/scripts/gateway-smoke.mjs --demo
```

最后一条命令在回环地址随机端口启动临时面板，并在当前终端打印临时操作员令牌。它只使用合成的 lab 配置和单独的临时数据库，不需要 Docker 或主机网络权限。按 Ctrl+C 退出并清理。可选变量 `MCXD_LAB_MIHOMO` 指向本机测试程序的绝对路径，启用真实的 `-t` 检查。未设置时界面明确显示模拟检查。

- 进入「策略编辑」修改首条规则，或改动分组、DNS。表单和 Monaco 共享同一份裁剪后的 YAML，原始配置里的控制口、密钥、订阅、监听器、路径和脚本不能通过草稿指定。
- 选择「联合校验」查看当前与候选配置。校验结果绑定当前用户、容器、网络、依赖、文件、草稿修订号和候选摘要，有效期五分钟。动态计数器不参与比较。
- 选择「应用并等待确认」。模拟演示的确认期为 120 秒。点击「立即回滚」或让它超时，观察策略恢复。也可显式确认后从「变更中心」载入历史版本，作为新草稿重新校验。
- 「选路检查」展示代表性转发路径与四份旧脚本中的关键常量和删除动作。首版仅支持约定链和规则形态，不解析任意 shell。模拟视图不会实际发包。

## 可重复的验证

```sh
TEST_MIHOMO_BIN=/absolute/path/to/test-mihomo pnpm --filter @metacubexd/agent test
MCXD_LAB_MIHOMO=/absolute/path/to/test-mihomo node packages/ui/scripts/gateway-smoke.mjs
```

安装本地 Chrome 后可运行第二项。浏览器测试使用独立配置文件、一次性用户和缩短至 7 秒的确认窗口。它覆盖登录与来源限制、旧接口关闭、移动端宽度、编辑与 Monaco、手动恢复、确认，以及强制终止本次测试的执行进程并关闭 UI 后的独立超时恢复。代理内核的独立测试在临时目录中启动本地回环控制器，验证同一进程加载及恢复规则。测试不会使用日常运行的内核或个人配置。

### Linux 故障实验

以下目标只在本地 Docker 引擎运行。容器采用全新的网络命名空间，禁止外部网络和主机目录挂载。只给一次性实验容器添加 NET_ADMIN，勿将网络模式改为 host。生产执行程序不导入这份测试入口。

```sh
pnpm --filter @metacubexd/agent run build:gateway-lab
docker build -t mcxd-gateway-lab:local apps/gateway/lab
docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --cap-add NET_ADMIN --security-opt no-new-privileges mcxd-gateway-lab:local
```

实验用真实 nftables 和 iproute2 建立隔离表及规则，保留一个无关表，预检现网副本及候选批次。在修改 fwmark 查表规则后提交异常 nft 批次、切换后注入故障、或让未确认变更过期。逐项断言 YAML、nft 表、规则和 local 路由恢复，并核对无关表。实验中表 100 用 lo，真实主机只读获取实际设备，不会改写为 lo。实验使用模拟的 WG、OSPF、AGH、Mihomo 数据。该用例验证控制流程与 Linux 规则恢复，未进行真实站点和外部出口的端到端流量测试。

## 守护进程与权限边界

| 进程 | 作用 |
|---|---|
| Nitro + UI | 非特权。只转发同源 JSON POST 到受限 Unix socket，不挂 Docker socket，不启动内置内核，不注入控制密钥，不启用旧接口和定时任务 |
| executor.cjs serve | 主机本地执行器。验证操作员身份、角色和授权字段，访问固定容器、配置挂载及只读 Linux 状态 |
| executor.cjs watch | 独立进程，每 1.5 秒检查恢复记录和心跳。进程退出会令后续发布失去授权。执行器异常退出后可独立取得操作锁 |
| executor.cjs inspect | 本机打印容器身份、配置哈希与诊断，供核实初始基线，不输出原始配置 |
| executor.cjs recover | 本机运维命令。强制恢复当前未确认事务，不覆盖第三方版本。遇到 blocked 以非零状态退出 |

[systemd 模板](../apps/gateway/systemd) 展示推荐的进程分离方式，未安装或启用。服务账号 mcxd 仅能访问组权限为 0660 的套接字，无权修改执行程序、主机环境文件或数据库。两个 host worker 共用 root 专属的环境文件与数据目录。执行器可访问 Docker daemon，应按主机管理员权限保护。控制台、主机服务及临时校验容器分别使用独立环境。控制台不能读取执行器的环境。

### 运行参数

| 变量 | 使用方与含义 |
|---|---|
| MCXD_GATEWAY | Nitro 设为 1。使用单独的网关控制台，入口为 `/#/gateway` |
| HOST、PORT、MCXD_ORIGIN | Nitro 监听的管理地址和端口，及浏览器完整来源（含协议及非默认端口，不含路径）。限制到受信管理通道 |
| MCXD_SOCKET | 控制台和执行器共用的 Unix socket 路径，如 `/run/mcxd/worker.sock` |
| MCXD_MODE | 执行器及恢复服务必须一致。lab、read-only 或 policy，必须显式选择 |
| MCXD_STORE、MCXD_KEY | 私有目录如 `/var/lib/mcxd`，及 32 字节随机密钥的 64 位十六进制编码。需安全保管。lab 与真实目录隔离 |
| MCXD_USERS | 只给执行器的 JSON 对象，按操作员名称映射到 `{ "role": "publisher", "token": "…" }`。为每位操作员生成独立高熵令牌，至少 32 字符。reader 看状态，editor 可存草稿和校验，publisher 可发布与撤回 |
| MCXD_ADMIN_IP、MCXD_HOME_A、MCXD_HOME_B | WG 管理终端和两个站点的代表性 IPv4 目标。由操作员从站点内选定。管理回程要求 wg0，站点方向要求 wg2 和 wg1 |
| MCXD_ROUTE_IP、MCXD_EXTRA_ROUTES | 只读选路的 IPv4 目标（默认 `192.0.2.1`）及可选补充目标（最多 8 个，逗号分隔）。只从主机环境读取，面板不接受任意命令或地址 |
| MCXD_MOUNT、MCXD_AGH | 主机上的 Mihomo 配置目录和 AdGuard Home YAML 文件绝对路径。固定容器名 clash-meta，目录挂载到 `/root/.config/mihomo` |
| MCXD_PORT、MCXD_SECRET | 回环控制器端口（默认 9090）与控制器密钥，仅主机执行器使用 |
| MCXD_APPROVED、MCXD_BASE_SHA | 核实可工作的挂载、容器身份、文件与运行配置后，分别登记 inspect 给出的 identity 和 configHash。容器重启或重建后需要重新登记身份。后续文件以最近确认或成功恢复的版本为准 |
| MCXD_PROBE | 具有 A 记录并提供 HTTPS 的健康检查域名。通过 AdGuard Home、Mihomo DNS 和 Mixed 代理复测 |
| MCXD_CHECK_DIR | 预检使用的私有目录。容器部署时，宿主机与 worker 必须按同一绝对路径挂载，供 Docker 将候选副本只读挂载给预检容器 |
| MCXD_PANEL_ORIGIN | 独立守护进程复测的面板地址，例如 `http://10.252.1.1:19080` |

主机接入前需核实控制口、旧反代与管理来源，收紧挂载目录写权限，保留独立控制台和已验证恢复点。首次只读接入不会启动预检容器。只有 policy 模式允许发布，且只接受来自已登记 WG 管理端 IP 的操作。按直接连接设计，不能用经普通反代或 SSH 转发后的地址冒充原管理终端。禁止只凭请求头信任真实来源。不要将入口暴露到公网。

## 只读状态与选路

在网关页面点击右上角刷新按钮采样。模拟环境显示样本。草稿尚未保存时，先保存或放弃编辑再刷新。只有读取状态时才采集详细数据。握手时间、OSPF 倒计时、统计数字和 nft 句柄均不参与配置版本计算或回滚存档。

- **站点状态** 按接口显示 UP 标志、UDP 监听端口、MTU、Peer 数和最近握手。展开可查看按时间排序的握手记录，公钥和公网端点不发给浏览器。UP 只反映接口管理状态。握手较早可能是终端空闲。读取失败、无 Peer 与从未握手分别显示。
- **OSPF** 分别检查 wg1 和 wg2 是否各有 Full/PtP 邻接。协议导入和导出取自 BIRD，表 110 取自 Linux IPv4 路由。proto bird 可能含静态路由，不能用作 OSPF 导入数。缺少可选观测数据时页面保留其他结果，关键邻接无法核实时仍阻止发布。
- **nft 命中** 按链和句柄展示 ip clash 的匿名计数器，支持搜索、按链过滤和只看有新增的规则。将两次采样中同一容器、同一链、句柄及规则内容的计数相减，计数下降时不显示增量。重建后如句柄和内容相同且计数已追平，无法从两个样本识别重置。同一包可经过多条规则，请勿相加作为总流量。
- **选路检查** 显示 `ip -4 route get` 的源地址、入口、目标、标记、表号、设备及下一跳。检查管理回程、两家互访、管理端访问两家、普通出站、拦截和豁免等场景。查询不发送探测包，也不经过 nft 或 Mihomo。未显示表号的常规单播结果按 main 展示。下方的典型路径推演根据规则解释顺序，不能证明应用可达。

仅模式字段忽略大小写。允许的容器入口为 `/mihomo`、`/bin/mihomo`、`/usr/local/bin/mihomo`。支持无参数，或各一次的 `-d /root/.config/mihomo` 和 `-f /root/.config/mihomo/config.yaml`。写入仍要求身份、密钥、配置树权限和基线等独立检查通过。

## 发布保护与边界

1. 当前适配器约束为 Ubuntu/Linux、Mihomo v1.19.32、host 网络、规则模式、TUN 关闭、eth0、IPv4 表 ip clash、TPROXY 表 100、家庭目的策略表 110。固定的 BIRD 容器 bird 需可执行 birdc。未知形态会阻止写入。
2. 候选由服务端从原文和允许的策略字段重建。订阅及控制字段不进入编辑器。带有隐私信息的 DNS 地址使用保密引用。只允许直接输入简单的 DoH 地址或其他受支持的无凭据解析器。Fake-IP 过滤规则可随 DNS 策略编辑。网络标记和监听端口受保护。
3. 复核代理引用、规则顺序、DNS 回环、WG 外层豁免、OSPF 邻居、关键路由、TPROXY 与出站标记。执行 nft -c 检查内核规则的副本。用相同镜像 ID 和只读副本在无网、无附加能力的临时容器内运行 mihomo -t。绝不自动拉取缺失依赖。
4. 存储采用加密的 SQLite 记录，保留最近 12 笔操作。独立数据库的排他事务用作进程间写锁。写前记录恢复意图，在同一目录原子替换文件，经回环控制器重载，检查规则、代理组、DNS、监听、带标记的选路与 Mixed 代理 HTTPS。120 秒确认期包含应用与健康检查耗时，必须以新连接取得一次性挑战并显式确认。
5. 确认超时、面板连续三次探测失败、健康检查失败或主动撤销会恢复旧文件、重新加载并尝试恢复选择器。若容器身份、文件、依赖有冲突或复测失败，进入 blocked，暂停发布并保留证据。此时应在独立控制台核实运行状态。不会自动重建容器或循环重启。
6. 本阶段不写主机 nft、策略路由、WG、BIRD、AGH 或 Docker 配置。内核状态、DNS 缓存、已发生流量和外部订阅变化不在回滚范围内。两个进程都退出、进程挂起持锁、宿主机重启及 Docker 抢先启动时不保证自动恢复。开机前恢复、跨系统在线改端口与正式网络写入属于后续阶段。
