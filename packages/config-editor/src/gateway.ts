// Serializable contract shared by the unprivileged console and the host worker.
import type { ConfigObject } from './types'
export interface Network {
  tproxy: number
  outbound: number
  redirect: number
  lookup: number
  localDevice: string
  familyTable: number
  familyPriority: number
  proxyPriority: number
  dns: number
  wgPorts: number[]
  wgBypass: number[]
  management: string
  familyPaths: string[]
  privateBypass: boolean
  chains: string[]
  neighbors: number | null
  ipv6Covered: boolean
}

export interface GatewayOperation {
  id: string
  stage:
    'applying' | 'pending' | 'confirmed' | 'restoring' | 'restored' | 'blocked'
  reason: string
  started: number
  deadline: number
  actor: string
  changes: string[]
}
/** Transient observations have no place in a publication digest or rollback journal. */
export interface WireGuardLink {
  name: string
  up: boolean | null
  mtu: number | null
  port: number
  // Sorted epoch seconds, zero denotes a peer that has never handshaken.
  handshakes: number[] | null
}
export interface OspfNeighbor {
  instance: string
  router: string
  address: string
  device: string
  state: string
  dead: string
}
export interface ForwardingLookup {
  label: string
  target: string
  from?: string
  input?: string
  mark?: number
  route: {
    device: string
    via?: string
    source?: string
    table: string
    local: boolean
  } | null
}
export interface NftHit {
  chain: string
  handle: string
  expression: string
  signature?: string
  packets: string
  bytes: string
}
/** Cumulative measurements, sampled only by the read-only topology action. */
export interface TopologyInterface {
  name: string
  index: number
  kind: string
  master?: string
  peerIndex?: number
  up: boolean
  rxBytes: string
  txBytes: string
  rxPackets: string
  txPackets: string
}

export interface TopologyDockerNetwork {
  id: string
  name: string
  driver: string
  bridge?: string
  containers: {
    id: string
    name: string
    interface?: string
    interfaceSource?: 'fdb'
  }[]
}

export interface TopologyPeer {
  device: string
  id: string
  rxBytes: string
  txBytes: string
}

export interface TopologyMihomo {
  upload: string
  download: string
  connections: number
  // Bytes belong to current connections only; this aggregate can decrease.
  flows: {
    inbound: string
    chain: string[]
    network: string
    connections: number
    upload: string
    download: string
  }[]
}

export interface TopologyNftTable {
  family: string
  name: string
  chains: {
    name: string
    hook?: string
    type?: string
    priority?: number
    policy?: string
    rules: {
      handle: string
      signature: string
      expression: string
      packets: string | null
      bytes: string | null
    }[]
  }[]
}

export type TopologyFlowCategory =
  'input' | 'output' | 'forward' | 'tproxy' | 'redirected_output'

export type TopologyFlowFamily = 'ipv4' | 'ipv6' | 'l2'

export interface TopologyFlowCounter {
  category: TopologyFlowCategory
  family: TopologyFlowFamily
  iif: string | null
  oif: string | null
  packets: string
  bytes: string
}

/** Aggregate rule totals include packets even when a dynamic set is full. */
export interface TopologyFlowTotal {
  category: TopologyFlowCategory
  family: TopologyFlowFamily
  packets: string
  bytes: string
  accountedPackets: string
  accountedBytes: string
}

export interface TopologyFlowMatrix {
  epoch: string
  rows: TopologyFlowCounter[]
  totals: TopologyFlowTotal[]
}

export interface GatewayTopologySample {
  sampledAt: number
  matrix?: TopologyFlowMatrix | null
  interfaces: TopologyInterface[] | null
  docker: TopologyDockerNetwork[] | null
  peers: TopologyPeer[] | null
  mihomo: TopologyMihomo | null
  nft: TopologyNftTable[] | null
}

export interface GatewayTelemetry {
  sampledAt: number
  links: WireGuardLink[]
  neighbors: OspfNeighbor[] | null
  protocols:
    | {
        name: string
        state: string
        info: string
        imported: number | null
        exported: number | null
      }[]
    | null
  table110: {
    total: number
    bird: number
    devices: Record<string, number>
  } | null
  paths: ForwardingLookup[]
  counters: NftHit[]
}

// Both the runtime/disk comparison and the TUN compatibility test use this.
// Other keys (including interface names) must keep exact comparisons.
export function mihomoMode(value: unknown) {
  return typeof value === 'string' ? value.toLowerCase() : undefined
}

export function hitDelta(now: NftHit, previous?: NftHit) {
  if (
    !previous ||
    !now.handle ||
    now.handle !== previous.handle ||
    now.chain !== previous.chain ||
    now.expression !== previous.expression ||
    now.signature !== previous.signature
  )
    return null
  const packets = BigInt(now.packets) - BigInt(previous.packets)
  const bytes = BigInt(now.bytes) - BigInt(previous.bytes)
  if (packets < 0 || bytes < 0) return null
  return { packets: String(packets), bytes: String(bytes) }
}

export interface GatewayState {
  telemetry?: GatewayTelemetry
  mode: 'lab' | 'read-only' | 'policy'
  identity: string
  revision: string
  version: string
  network: Network
  yaml: string
  issues: string[]
  scriptNotes: string[]
  history: GatewayOperation[]
  draft?: { yaml: string; revision: string; base: string }
  canPublish: boolean
  canEdit: boolean
  now: number
}
export interface GatewayPlan {
  id?: string
  expires: number
  errors: string[]
  warnings?: string[]
  changes: string[]
  checks: string[]
  digest: string
}

export function networkIssues(n: Network, data: ConfigObject) {
  const issues: string[] = []
  const dns = data.dns as ConfigObject | undefined
  const port = Number(String(dns?.listen).split(':').pop())
  if (!n.tproxy || n.tproxy !== data['tproxy-port'])
    issues.push('TPROXY · TCP/UDP 监听与 nft 目标端口不一致')
  if (
    !n.outbound ||
    n.outbound !== data['routing-mark'] ||
    n.redirect === n.outbound
  )
    issues.push('OUTPUT · Mihomo 出站标记未在重新打标前豁免')
  if (!n.redirect || n.lookup !== 100 || !n.localDevice || n.proxyPriority <= 0)
    issues.push('RPDB · 拦截标记必须精确查询表 100 并本地投递')
  if (
    n.familyTable !== 110 ||
    !n.familyPriority ||
    n.familyPriority >= n.proxyPriority ||
    !n.privateBypass
  )
    issues.push('家庭网络 · 私网豁免或优先查表 110 的规则缺失')
  if (
    n.management !== 'wg0' ||
    n.familyPaths.join(',') !== 'wg2,wg1' ||
    n.neighbors !== 2
  )
    issues.push('WireGuard · 管理回程、双向家庭选路或 OSPF 邻居异常')
  if (
    n.wgPorts.length !== 3 ||
    n.wgPorts.some((p) => !(p > 0 && p <= 65535) || !n.wgBypass.includes(p))
  )
    issues.push('WireGuard · 外层 UDP 源端口缺少豁免')
  if (!dns?.enable || !port || port !== n.dns || port === 53)
    issues.push('DNS · 监听与 AdGuard Home 上游不匹配')
  if (dns?.['enhanced-mode'] !== 'redir-host')
    issues.push('DNS · 尚未验证家庭地址池选路，禁止切换 Fake-IP')
  if (
    mihomoMode(data.mode) !== 'rule' ||
    (data.tun as ConfigObject)?.enable ||
    data['interface-name'] !== 'eth0'
  )
    issues.push('内核 · 当前适配器仅支持 eth0 上的规则模式且关闭 TUN')
  if (
    ['prerouting', 'clash_tproxy', 'output', 'forward'].some(
      (c) => !n.chains.includes(c),
    )
  )
    issues.push('nft · ip clash 缺少必要的链')
  return issues
}

export function tracePath(
  n: Network,
  source: 'wg' | 'host' | 'mihomo' | 'family',
  protocol: string,
  port: number,
) {
  if (source === 'family')
    return [
      '家庭入站',
      n.privateBypass ? '跳过透明代理' : '缺少豁免',
      `表 ${n.familyTable || '?'}`,
      n.familyPaths.join(' / '),
    ]
  if (source === 'mihomo')
    return [
      'Mihomo',
      `mark ${n.outbound}`,
      n.outbound && n.outbound !== n.redirect ? 'OUTPUT 豁免' : '可能回环',
    ]
  const steps = source === 'host' ? ['OUTPUT'] : ['PREROUTING']
  if (port === 53 && (source === 'wg' || protocol === 'UDP'))
    return [...steps, 'dport 53 豁免']
  if (source === 'wg')
    return [
      ...steps,
      `TPROXY :${n.tproxy}`,
      `mark ${n.redirect}`,
      `表 ${n.lookup} 本地投递`,
    ]
  return [
    ...steps,
    `mark ${n.redirect}`,
    `表 ${n.lookup}`,
    'PREROUTING',
    `TPROXY :${n.tproxy}`,
  ]
}
