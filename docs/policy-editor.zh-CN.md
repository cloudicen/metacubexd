# 分流、策略组与 DNS 编辑器

这个分支同时修改了 WebUI 和 Control Agent。请使用同一分支构建的两个组件。普通静态面板连接 Mihomo 的外部控制端口时，无法通过该接口读取并持久化整份配置。

## 在 Ubuntu 上独立试用

需要 Git、Docker Compose v2 和 OpenSSL。示例会启动独立的 Mihomo，使用单独的数据卷，管理端口只绑定到服务器回环地址。不会接管宿主机上正在运行的 Mihomo。不要把生产数据目录挂进试用容器。

```sh
git clone --depth 1 --branch codex/policy-editor https://github.com/cloudicen/metacubexd.git
cd metacubexd
umask 077
if [ ! -e .env.policy ]; then
  printf 'CONTROL_TOKEN=%s\nCLASH_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env.policy
fi
docker compose --env-file .env.policy -f apps/server/compose.policy.yaml up -d --build
docker compose --env-file .env.policy -f apps/server/compose.policy.yaml ps
```

从自己的电脑建立端口转发，将 `user@server` 换成服务器登录地址。

```sh
ssh -N -L 127.0.0.1:18080:127.0.0.1:18080 -L 127.0.0.1:19090:127.0.0.1:19090 user@server
```

在浏览器打开 [本地面板](http://127.0.0.1:18080)，连接地址填 `http://127.0.0.1:19090`，密钥使用服务器 `.env.policy` 中的 `CLASH_SECRET`。上游服务端通过 `/config.js` 向面板传递管理令牌。能访问面板的人也能管理配置，请勿将管理端口直接暴露到公网或把令牌写入仓库。

[Compose 文件](../apps/server/compose.policy.yaml) 从源码构建并指定 [Mihomo v1.19.35](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35)。它只发布面板和控制接口，未发布 DNS、代理端口或启用 TUN。试用后可用以下命令停止，保留数据卷。

```sh
docker compose --env-file .env.policy -f apps/server/compose.policy.yaml down
```

## 一次编辑多项策略

1. 在「配置文件」中新建本地配置或导入订阅。使用「可视化编辑」或「YAML」进入同一份草稿。粘贴现有配置时，先使用副本，并确认依赖的规则文件在新环境可用。
2. 在「策略组」创建组，选择类型，按顺序添加节点、其他组或内置策略。订阅提供者通过 `use` 关联。组名改动后请同步检查引用。
3. 在「分流规则」中搜索、编辑、调序或删除条目。新增条目放在首个 `MATCH` 前。搜索时禁用移动，清空搜索可恢复排序。复杂规则可用「原始规则」逐行编辑。
4. 在「DNS 策略」启用 DNS，设置上游、增强模式、Fake-IP 和 `nameserver-policy`。切换过滤模式会保留原始条目，请检查旧条目是否适合新模式。
5. 用「校验并预览」检查合成结果，核对后再应用。应用到非活动配置会切换当前档案。远程订阅的修改作为独立覆盖保存。编辑器按配置值生成补丁，纯注释或排版改动不会单独保存，变更过的 YAML 区块可能重新排版。
6. 预览中可能包含订阅地址和密钥。不要公开截图或日志。

### 只给选定域名返回 Fake-IP

下面的示例中，`example.org` 及其子域匹配第一条，其他域名匹配最后一条。域名选择上游 DNS 与选择返回 Fake-IP 是两项独立策略。

```yaml
mode: rule
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver: [1.1.1.1]
  fake-ip-filter-mode: rule
  fake-ip-filter:
    - DOMAIN-SUFFIX,example.org,fake-ip
    - MATCH,real-ip
  nameserver-policy:
    '+.example.org': [1.1.1.1, 9.9.9.9]
proxy-groups:
  - name: Target
    type: select
    proxies: [DIRECT, REJECT]
rules:
  - DOMAIN-SUFFIX,example.org,Target
  - MATCH,DIRECT
```

此示例仅演示规则结构。启用 Fake-IP 前，需确认客户端到地址池的路由会回到分配地址的同一实例。依赖真实 DNS 应答生成路由的系统，应单独验证缓存、地址池和分流行为。本分支不修改外部 DNS 或路由守护进程。

## 校验与恢复

- 浏览器检查 YAML、重复键、空配置、规则结构、组引用、循环、DNS 地址池和过滤动作。错误会阻止提交，警告会保留在预览中。
- Agent 合并覆盖和脚本，对候选文件运行 `mihomo -t`。预览不改活动配置。应用时重做校验并比对预览摘要、源文件、覆盖和最终合成内容。失败、超时或冲突时请修正草稿或重新加载再预览。初次校验可能需要下载地理数据库。
- 新内核无法通过就绪检查时，Agent 尝试还原之前的配置文件、覆盖和活动状态，重启旧配置。恢复也失败时会报告错误。该流程针对配置编辑器的应用操作，无法保证零中断，也不能验证上游可达性、路由正确性或断电后的恢复。请保留独立备份和管理通道。

## 开发验证

```sh
pnpm --filter '!@metacubexd/desktop' install --frozen-lockfile
pnpm --filter @metacubexd/config-editor test
TEST_MIHOMO_BIN=/absolute/path/to/mihomo pnpm --filter @metacubexd/agent test
pnpm --filter @metacubexd/ui test:unit
pnpm --filter @metacubexd/server test
pnpm --filter @metacubexd/ui build
PLAYWRIGHT_CHANNEL=chrome pnpm --filter @metacubexd/ui exec vitest run e2e/dns-settings.spec.ts
```

真实内核测试使用临时目录与回环端口。未设置 `TEST_MIHOMO_BIN` 时会跳过该项。浏览器测试使用模拟 API。若已安装 Playwright Chromium，可省略 `PLAYWRIGHT_CHANNEL=chrome`。
