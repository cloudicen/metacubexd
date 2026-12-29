import type {
  GatewayTelemetry,
  GatewayTopologySample,
  Network,
} from '@metacubexd/config-editor'
import type { Adapter, Snapshot } from './engine'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import {
  closeSync,
  constants,
  cpSync,
  existsSync,
  fchmodSync,
  fchownSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import {
  mihomoMode,
  openDocument,
  splitRuleFields,
} from '@metacubexd/config-editor'
import { parse } from 'yaml'
import { labTelemetry, labTopology } from './lab-telemetry'
import { compareScripts, readNetwork } from './network'
import { ensure, sha } from './policy'
import {
  fullStations,
  links,
  lookup,
  nftCounters,
  ospfNeighbors,
  ospfProtocols,
  otherQueries,
  primaryQueries,
  routeCounts,
  tableText,
  wireguard,
} from './telemetry'
import { collectTopology } from './topology'

const exec = promisify(execFile)
export function atomic(path: string, expected: string, raw: string) {
  const dir = dirname(path)
  const st = lstatSync(path)
  ensure(
    st.isFile() && st.nlink === 1 && path === realpathSync(path),
    '不允许链接或路径重定向',
  )
  const prev = readFileSync(path, 'utf8')
  if (prev === raw) return
  ensure(prev === expected, '外部修改冲突')
  const temp = join(dir, `.gateway-${randomUUID()}`)
  const fd = openSync(
    temp,
    constants.O_EXCL |
      constants.O_CREAT |
      constants.O_WRONLY |
      constants.O_NOFOLLOW,
    0o600,
  )
  try {
    writeFileSync(fd, raw)
    if (st.uid !== process.getuid?.() || st.gid !== process.getgid?.())
      fchownSync(fd, st.uid, st.gid)
    fchmodSync(fd, st.mode & 0o777)
    fsyncSync(fd)
    ensure(
      lstatSync(path).ino === st.ino && readFileSync(path, 'utf8') === expected,
      '外部修改冲突',
    )
    renameSync(temp, path)
    const parent = openSync(dir, 'r')
    try {
      fsyncSync(parent)
    } finally {
      closeSync(parent)
    }
  } finally {
    closeSync(fd)
    rmSync(temp, { force: true })
  }
}

export const sampleNetwork: Network = {
  tproxy: 7894,
  outbound: 666,
  redirect: 233,
  lookup: 100,
  localDevice: 'eth0',
  familyTable: 110,
  familyPriority: 32756,
  proxyPriority: 32761,
  dns: 9053,
  wgPorts: [42001, 42002, 42003],
  wgBypass: [42001, 42002, 42003],
  management: 'wg0',
  familyPaths: ['wg2', 'wg1'],
  privateBypass: true,
  neighbors: 2,
  chains: ['prerouting', 'clash_tproxy', 'output', 'forward'],
  ipv6Covered: false,
}
export const sample = JSON.stringify(
  {
    mode: 'rule',
    'interface-name': 'eth0',
    'routing-mark': 666,
    'tproxy-port': 7894,
    'mixed-port': 7892,
    dns: {
      enable: true,
      listen: '127.0.0.1:9053',
      'enhanced-mode': 'redir-host',
      nameserver: ['1.1.1.1'],
    },
    'proxy-groups': [
      { name: '出口', type: 'select', proxies: ['DIRECT', 'REJECT'] },
    ],
    rules: ['DOMAIN-SUFFIX,example.org,出口', 'MATCH,DIRECT'],
  },
  null,
  2,
)
export class Lab implements Adapter {
  mode = 'lab' as const
  network = structuredClone(sampleNetwork)
  identity = 'local-lab'
  path: string
  fault = ''
  constructor(
    public dir: string,
    public watchReady = () => true,
  ) {
    this.path = join(realpathSync(dir), 'lab.yaml')
    if (!existsSync(this.path))
      writeFileSync(this.path, sample, { flag: 'wx', mode: 0o600 })
  }
  async topology(): Promise<GatewayTopologySample> {
    return labTopology(this.network)
  }
  async inspect(details = false): Promise<Snapshot> {
    return {
      telemetry: details ? labTelemetry(this.network) : undefined,
      raw: readFileSync(this.path, 'utf8'),
      identity: this.identity,
      version: '模拟内核',
      network: structuredClone(this.network),
      scriptNotes: ['模拟样本无外部脚本，未执行任何主机命令'],
      fingerprint: 'lab',
      selections: {},
      issues: [],
    }
  }
  async validate(_s: Snapshot, raw: string) {
    const bin = process.env.MCXD_LAB_MIHOMO
    if (!bin) return ['本地模拟 · 未调用生产内核']
    const dir = mkdtempSync(join(tmpdir(), 'mcxd-test-'))
    try {
      const path = join(dir, 'config.yaml')
      writeFileSync(path, raw)
      await exec(bin, ['-t', '-d', dir, '-f', path], { timeout: 7500 })
      return ['本机测试内核 -t']
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  async replace(id: string, expected: string, raw: string) {
    ensure(id === this.identity, '容器身份改变')
    atomic(this.path, expected, raw)
  }
  async reload(_raw: string, _selections?: Record<string, string>) {
    if (this.fault === 'reload') {
      this.fault = ''
      throw new Error('Lab fault injection')
    }
  }
  async verify(raw: string) {
    ensure(readFileSync(this.path, 'utf8') === raw, '实际文件不匹配')
    if (this.fault === 'probe') {
      this.fault = ''
      throw new Error('Lab fault injection')
    }
  }
  async experiment(_before: Network, after: Network) {
    this.network = structuredClone(after)
    if (this.fault === 'after-network') throw new Error('Lab fault injection')
  }
  async restoreExperiment(n: Network) {
    this.network = structuredClone(n)
  }
}

const run = async (command: string, ...args: string[]) =>
  (
    await exec(command, args, {
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: '/usr/sbin:/usr/bin:/sbin:/bin',
        LANG: 'C',
        HOME: '/nonexistent',
      },
    })
  ).stdout.trim()
const docker = (...args: string[]) =>
  run('docker', '--host', 'unix:///var/run/docker.sock', ...args)
const inside = '/root/.config/mihomo'
const path = `${inside}/config.yaml`
export function matchesController(
  config: Record<string, unknown>,
  data: Record<string, unknown>,
) {
  return (
    mihomoMode(config.mode) === mihomoMode(data.mode) &&
    ['routing-mark', 'tproxy-port', 'interface-name', 'mixed-port'].every(
      (k) => config[k] === data[k],
    )
  )
}

export function supportedInvocation(bin: string, args: unknown) {
  if (!['/mihomo', '/bin/mihomo', '/usr/local/bin/mihomo'].includes(bin))
    return false
  if (!Array.isArray(args) || args.length % 2 !== 0 || args.length > 4)
    return false
  const seen = new Set<string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    if ((flag !== '-d' && flag !== '-f') || seen.has(flag)) return false
    if (args[i + 1] !== (flag === '-d' ? inside : path)) return false
    seen.add(flag)
  }
  return true
}
const digestNft = (s: string) =>
  s.replace(/counter packets \d+ bytes \d+/g, 'counter')
const env = process.env
function checkedTree(dir: string) {
  const files: string[] = []
  function walk(p: string) {
    const st = lstatSync(p)
    ensure(
      !st.isSymbolicLink() &&
        (st.isDirectory() || st.isFile()) &&
        !(st.mode & 0o022),
      '依赖路径或权限异常',
    )
    if (st.isDirectory())
      for (const name of readdirSync(p).sort()) walk(join(p, name))
    else if (!p.endsWith('/cache.db') && !p.endsWith('/config.yaml'))
      files.push(`${p}:${sha(readFileSync(p).toString('base64'))}`)
  }
  walk(dir)
  return sha(JSON.stringify(files))
}

export function localController(port: number, secret: string) {
  return async (suffix: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${suffix}`, {
      method: body ? 'PUT' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    ensure(res.ok, 'Mihomo API 异常')
    return res.status === 204 ? {} : ((await res.json()) as Record<string, any>)
  }
}
export class LinuxHost implements Adapter {
  mode: 'policy' | 'read-only'
  private dir: string
  private file: string
  private aghFile: string
  private apiPort: number
  private api: ReturnType<typeof localController>
  constructor(public watchReady: () => boolean) {
    this.mode = env.MCXD_MODE === 'policy' ? 'policy' : 'read-only'
    ensure(env.MCXD_MOUNT && env.MCXD_AGH, '未指定主机配置路径')
    this.dir = env.MCXD_MOUNT
    this.aghFile = env.MCXD_AGH
    this.file = join(this.dir, 'config.yaml')
    this.apiPort = Number(env.MCXD_PORT ?? 9090)
    this.api = localController(this.apiPort, env.MCXD_SECRET ?? '')
    ensure(
      process.platform === 'linux' &&
        this.dir === realpathSync(this.dir) &&
        this.aghFile === realpathSync(this.aghFile) &&
        realpathSync(this.file) === this.file,
      '主机路径异常',
    )
  }
  private topologyPending: Promise<GatewayTopologySample> | undefined
  async topology(): Promise<GatewayTopologySample> {
    if (!this.topologyPending) {
      this.topologyPending = collectTopology(run, docker, async () => {
        const response = await fetch(
          `http://127.0.0.1:${this.apiPort}/connections`,
          {
            method: 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
            headers: { Authorization: `Bearer ${env.MCXD_SECRET ?? ''}` },
          },
        )
        ensure(response.ok, 'Mihomo API 异常')
        return response.text()
      }).finally(() => {
        this.topologyPending = undefined
      })
    }
    return this.topologyPending
  }
  private async binding() {
    const item = JSON.parse(
      await docker('inspect', '--type', 'container', 'clash-meta'),
    )[0]
    const mount = item.Mounts.find(
      (m: { Destination: string }) => m.Destination === inside,
    )
    ensure(
      item.State.Running &&
        item.HostConfig.NetworkMode === 'host' &&
        mount?.Type === 'bind' &&
        mount.Source === this.dir &&
        !item.Mounts.some((m: { Destination: string }) =>
          m.Destination.startsWith(`${inside}/`),
        ),
      '容器或挂载不匹配',
    )
    const identity = sha(
      JSON.stringify([
        item.Id,
        item.Image,
        item.Path,
        item.Args,
        mount.Source,
        item.State.StartedAt,
      ]),
    )
    return {
      identity,
      image: String(item.Image),
      args: item.Args === null ? [] : (item.Args as string[]),
      bin: String(item.Path),
    }
  }
  private async network(details = false) {
    const { MCXD_ADMIN_IP: admin, MCXD_HOME_A: a, MCXD_HOME_B: b } = env
    const query = (...args: string[]) =>
      run('ip', '-4', 'route', 'get', ...args)
    const [listing, rules, local, paths, bird, ports] = await Promise.all([
      run('nft', '-n', '-a', 'list', 'table', 'ip', 'clash'),
      run('ip', '-4', 'rule', 'show'),
      run('ip', '-4', 'route', 'show', 'table', '100'),
      Promise.all(primaryQueries(admin, a, b).map((t) => lookup(t, query))),
      docker('exec', 'bird', 'birdc', 'show', 'ospf', 'neighbors').catch(
        () => null,
      ),
      Promise.all(
        links.map((i) =>
          run('wg', 'show', i, 'listen-port')
            .then(Number)
            .catch(() => 0),
        ),
      ),
    ])
    const sampledAt = Date.now()
    const nft = tableText(listing)
    const neighbors = ospfNeighbors(bird)
    const agh = parse(readFileSync(this.aghFile, 'utf8'))
    const upstream = (agh?.dns?.upstream_dns ?? []).filter(
      (v: string) => !v.trim().startsWith('#') && v.trim(),
    )
    const dns =
      upstream.length === 1
        ? Number(
            upstream[0].match(/^(?:localhost|127\.0\.0\.1):(\d+)$/)?.[1],
          ) || 0
        : 0
    const network = readNetwork(nft, rules, local, {
      management: paths[0]?.route?.device ?? '',
      familyPaths: paths.slice(1).map((p) => p.route?.device ?? ''),
      neighbors: fullStations(neighbors),
      wgPorts: ports,
      dns,
    })
    let telemetry: GatewayTelemetry | undefined
    if (details) {
      const [interfaces, protocols, table110] = await Promise.all([
        Promise.all(
          links.map(async (i, index) => {
            const [link, stamps] = await Promise.all([
              run('ip', '-j', 'link', 'show', 'dev', i).catch(() => null),
              run('wg', 'show', i, 'latest-handshakes').catch(() => null),
            ])
            return wireguard(i, ports[index]!, link, stamps)
          }),
        ),
        docker('exec', 'bird', 'birdc', 'show', 'protocols', 'all')
          .then(ospfProtocols)
          .catch(() => null),
        run('ip', '-4', 'route', 'show', 'table', '110')
          .then(routeCounts)
          .catch(() => null),
      ])
      const additional = otherQueries(
        admin,
        a,
        b,
        network.redirect,
        network.outbound,
        env.MCXD_ROUTE_IP,
        env.MCXD_EXTRA_ROUTES,
      )
      for (const task of additional) paths.push(await lookup(task, query))
      telemetry = {
        sampledAt,
        links: interfaces,
        neighbors,
        protocols,
        table110,
        paths,
        counters: nftCounters(listing),
      }
    }
    return {
      telemetry,
      network,
      nft,
      signature: sha([digestNft(nft), rules, local].join('\n')),
    }
  }
  async inspect(details = false): Promise<Snapshot> {
    const [{ identity, bin, args }, live, config, version, proxy] =
      await Promise.all([
        this.binding(),
        this.network(details),
        this.api('/configs'),
        this.api('/version'),
        this.api('/proxies'),
      ])
    const raw = readFileSync(this.file, 'utf8')
    const data = openDocument(raw).data
    const issues: string[] = []
    let files = ''
    try {
      files = checkedTree(this.dir)
    } catch {
      issues.push('配置树存在链接、特殊文件或过宽的写权限')
    }
    if (
      !env.MCXD_SECRET ||
      data.secret !== env.MCXD_SECRET ||
      !env.MCXD_APPROVED ||
      env.MCXD_APPROVED !== identity
    )
      issues.push('尚未核实控制密钥及固定容器身份')
    if (!supportedInvocation(bin, args)) issues.push('内核启动参数尚未适配')
    if (
      (data['external-controller'] as string)?.split(':').pop() !==
      String(this.apiPort)
    )
      issues.push('控制端口与已登记地址不一致')
    if (!matchesController(config, data))
      issues.push('控制器与配置文件关键字段不一致')
    if (!/^v?1\.19\.32(?:\b|$)/.test(version.version))
      issues.push('内核版本尚未适配')
    const selections: Record<string, string> = {}
    for (const [name, p] of Object.entries(proxy.proxies) as [
      string,
      { type: string; now: string },
    ][])
      if (p.type === 'Selector' && p.now) selections[name] = p.now
    const scripts: Record<string, string> = {}
    for (const name of [
      'clash-start.nft',
      'clash-stop.nft',
      'setup.sh',
      'down.sh',
    ]) {
      const file = join(this.dir, name)
      if (
        existsSync(file) &&
        lstatSync(file).isFile() &&
        lstatSync(file).size < 512000
      )
        scripts[name] = readFileSync(file, 'utf8')
    }
    return {
      raw,
      identity,
      network: live.network,
      telemetry: live.telemetry,
      version: version.version,
      selections,
      issues,
      scriptNotes: compareScripts(scripts, live.network),
      fingerprint: sha(live.signature + files),
    }
  }
  async validate(s: Snapshot, raw: string) {
    ensure(this.mode === 'policy', '只读模式禁止启动检查容器')
    const { image, identity, bin, args } = await this.binding()
    ensure(
      identity === s.identity && identity === env.MCXD_APPROVED,
      '容器已替换或未登记',
    )
    ensure(supportedInvocation(bin, args), '内核启动参数尚未适配')
    const { nft, network } = await this.network()
    const stage = env.MCXD_CHECK_DIR ?? tmpdir()
    ensure(stage && stage === realpathSync(stage), '未配置预检容器共享目录')
    const dir = mkdtempSync(join(stage, 'gateway-check-'))
    try {
      const batch = join(dir, 'check.nft')
      writeFileSync(batch, `delete table ip clash\n${nft}\n`)
      await run('nft', '-c', '-f', batch).catch(() =>
        ensure(false, '现网 nft 语法复核失败'),
      )
      await this.verifyPolicyRoute(network.redirect)
      const copy = join(dir, 'config')
      cpSync(this.dir, copy, {
        recursive: true,
        filter: (p) => !p.endsWith('/cache.db'),
      })
      checkedTree(copy)
      writeFileSync(join(copy, 'config.yaml'), raw)
      await docker(
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--read-only',
        '--memory=384m',
        '--pids-limit=64',
        '--cpus=1',
        '--mount',
        `type=bind,source=${copy},target=${inside},readonly`,
        '--entrypoint',
        bin,
        image,
        '-t',
        '-d',
        inside,
        '-f',
        path,
      ).catch(() => ensure(false, '同镜像 Mihomo 配置预检失败'))
      return ['相同镜像 mihomo -t', '现网 nft -c', '带标记流量选路复测']
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  async replace(identity: string, expected: string, raw: string) {
    ensure(
      this.mode === 'policy' &&
        identity === (await this.binding()).identity &&
        identity === env.MCXD_APPROVED,
      '拒绝写入未登记容器',
    )
    atomic(this.file, expected, raw)
  }
  async reload(_raw: string, selections?: Record<string, string>) {
    ensure(
      this.mode === 'policy' &&
        (await this.binding()).identity === env.MCXD_APPROVED,
      '容器身份变化',
    )
    await this.api('/configs', { path })
    if (selections) {
      const proxy = await this.api('/proxies')
      for (const [name, choice] of Object.entries(selections)) {
        if (proxy.proxies[name]?.now !== choice) {
          ensure(
            name !== '.' &&
              name !== '..' &&
              proxy.proxies[name]?.all?.includes(choice),
            '旧选项不可用',
          )
          await this.api(`/proxies/${encodeURIComponent(name)}`, {
            name: choice,
          })
        }
      }
    }
  }
  private async verifyPolicyRoute(mark: number) {
    const result = await run(
      'ip',
      '-4',
      'route',
      'get',
      env.MCXD_ROUTE_IP ?? '1.1.1.1',
      'mark',
      String(mark),
    )
    ensure(
      /^local .+\bdev lo\b.+\btable 100\b/m.test(result),
      '透明代理标记未选中表 100 的本地路由',
    )
  }
  async panelReachable() {
    const origin = env.MCXD_PANEL_ORIGIN
    if (!origin) return true
    try {
      const response = await fetch(origin, {
        redirect: 'error',
        signal: AbortSignal.timeout(1500),
      })
      await response.body?.cancel()
      return response.ok
    } catch {
      return false
    }
  }
  async verify(raw: string) {
    const data = openDocument(raw).data
    const { rules } = await this.api('/rules')
    const { proxies } = await this.api('/proxies')
    const expected = data.rules as string[]
    ensure(
      rules.length === expected.length &&
        expected.every((r, i) => {
          const parts = splitRuleFields(r)
          const target =
            parts.at(-1) === 'no-resolve' ? parts.at(-2) : parts.at(-1)
          return (
            rules[i]?.proxy === target &&
            (!['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR'].includes(
              parts[0]!,
            ) ||
              rules[i]?.payload === parts[1])
          )
        }),
      '活动规则不一致',
    )
    for (const g of data['proxy-groups'] as { name: string }[])
      ensure(Object.hasOwn(proxies, g.name), '代理组未生效')
    const sockets = await run(
      'ss',
      '-H',
      '-l',
      '-n',
      '-t',
      '-u',
      'sport',
      '=',
      `:${String(data['tproxy-port'])}`,
    )
    ensure(/\btcp\b/.test(sockets) && /\budp\b/.test(sockets), '透明代理未监听')
    const probe = env.MCXD_PROBE
    ensure(
      probe &&
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(probe),
      '缺少有效的连通性复测域名',
    )
    const { network } = await this.network()
    const mixedPort = Number(data['mixed-port'])
    ensure(
      Number.isInteger(mixedPort) && mixedPort > 0 && mixedPort <= 65535,
      '缺少有效的 Mixed 代理端口',
    )
    await Promise.all(
      [
        53,
        Number(
          String((data.dns as Record<string, string>).listen)
            .split(':')
            .pop(),
        ),
      ]
        .map(async (port) => {
          const r = new Resolver({ timeout: 2000, tries: 1 })
          r.setServers([`127.0.0.1:${port}`])
          await r
            .resolve4(probe)
            .catch(() => ensure(false, `DNS ${port} 复测失败`))
        })
        .concat([
          this.verifyPolicyRoute(network.redirect),
          run(
            'curl',
            '-q',
            '--silent',
            '--show-error',
            '--fail',
            '--head',
            '--output',
            '/dev/null',
            '--proto',
            '=https',
            '--connect-timeout',
            '4',
            '--max-time',
            '8',
            '--noproxy',
            '',
            '--proxy',
            `http://127.0.0.1:${mixedPort}`,
            `https://${probe}/`,
          )
            .then(() => undefined)
            .catch(() => ensure(false, 'Mixed 代理 HTTPS 复测失败')),
        ]),
    )
  }
}
