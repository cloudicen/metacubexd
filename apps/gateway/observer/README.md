# 实时转发观察计数器

专用 nftables 表 `inet mcxd_observer` 和 `bridge mcxd_observer` 只执行计数。基链使用 priority 100，位于现网 Clash、Docker、UFW 的常规 filter 与 route output 链之后。链的 policy 为 accept，没有包修改、主动放行规则、拒绝、DNAT、mark 修改或 TPROXY 动作。其他基链仍有独立决定权。安装使用 `create table`，避免误覆盖已存在的表。

## 计量口径

| 集合 | 方向 | 分类 |
|---|---|---|
| input4 / input6 | 入接口 → 主机 | INPUT，IPv4 排除 mark 233 |
| output4 / output6 | 主机 → 出接口 | OUTPUT，IPv4 排除 mark 233 |
| forward4 / forward6 | 入接口 → 出接口 | FORWARD，逐包的接口对 |
| tproxy4 | 入接口 → Mihomo 本机投递 | IPv4 INPUT mark 233，依据部署中的 mark 233 本机路由约定 |
| redirected_output4 | 主机 → OUTPUT 钩子所见出接口 | IPv4 OUTPUT mark 233，诊断用途，内核可保留重定向前的接口名 |
| forward_l2 (bridge) | 入 bridge 端口 → 出 bridge 端口 | 二层 FORWARD，包含非 IP 的以太帧 |

每个集合元素具有独立累积 bytes 与 packets 计数器，动态键为 `ifname` 或 `ifname . ifname`，容量为 4096/16384，无时间淘汰。每条规则前置普通 counter 可将元素计数合计与规则总量核对，检测动态集合容量或安装异常。在任何观测链前已丢弃的包不计入该链。L3 计数基于内核 skb，分段或聚合可能使包数和物理网卡计数有差异。

TPROXY 分类以当前网关 mark 233 约定为依据。OUTPUT mark 233 计数表示本机流量被打标后的重定向路径，OUTPUT 的接口元数据可仍指向原路由出接口（实际实验中为 rright），同一个 skb 可能随后进入 tproxy4 本地投递计数，不能将两者相加。bridge 计数为独立二层视角。当 br_netfilter 生效时，一个 skb 还可能出现在 L3 链中，不可跨层简单相加。本方案无需修改 br_netfilter 或 conntrack sysctl。

动态集合按接口名归因，设备名称复用时同名累计计数继续累积。每次重新创建观察表使用随机代次标识 `mcxd-observer-v1:<set-name>:<16hex>`，UI 跨代次必须清除速率基线。高频采样读取 JSON 数据，使用 64 位计数字符串。

## 安装与回滚

现网已有独立网络管理项目，观察器使用另一个 Compose 项目。它仅使用 host 网络、CAP_NET_ADMIN、只读挂载和只读根文件系统，不接受面板请求。

1. 备份并检查现有与观察表相关的 nftables 情况、系统路由、应用状态。检查 IPv4 mark 233 的本地投递约定、IPv6 与 bridge hook 支持。
2. 将本目录文件复制到专用 Compose 安装目录，使用已经在本机验证并已存在于主机的 Node+nftables 镜像，设置 `MCXD_OBSERVER_IMAGE` 为本机固定标签。禁止替换已有同名观察表。
3. 先执行 `docker compose run --rm observer dry-run`，nftables 执行批处理语法检查。之后启动 `docker compose up -d`，查看健康状态。若观察表已存在，验证对象名称、hook、policy、priority、所有权 marker 与代次后保持原计数，缺失的表以原子批处理补齐。
4. 核对生产流量、规则、路由与配置基线。必要时停止观察器服务，再执行 `docker compose run --rm observer remove`，仅删除经验证的两个专用表。compose 服务停止与删除表分别操作，避免自动重建。生产网关 worker 或 UI 重启均不管理观察表。

## 本地实验

见 `lab.cjs`，只允许在独立 Linux 容器网络命名空间中运行。需要 Node、nft、ip、ping，NET_ADMIN，创建额外 network namespace 所需权限，以及独立命名空间的 IPv4/IPv6 forwarding 设置。测试通过 veth 路由与 bridge 二层流量验证同一 key 多次增长、IPv4/IPv6 方向、已有防火墙 drop、mark 233 路由和回入、幂等安装及卸载后的转发。

## nft 工具版本兼容性

现网 Ubuntu nftables 1.0.9 已通过原生批处理语法检查，但在包含动态接口对计数集合时，执行完整规则集 dump 可能发生 SIGSEGV，包含 terse 模式。当前 Worker 在 nftables 1.1.6 下完成采样和完整规则结构核验，本地隔离实验使用 nftables 1.1.7。现有单表查询（如 ip clash）和内核转发行为可独立验证。维护时可通过已有 Worker 查看完整规则集：

```sh
sudo docker exec metacubexd-gateway-worker-1 nft -n list ruleset
```

观察服务仅启动时安装或验证两个专用表，健康检查验证对象版本。显式卸载请使用前述 stop、remove 顺序。
