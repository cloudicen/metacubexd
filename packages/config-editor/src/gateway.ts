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
export interface GatewayState {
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
    data.mode !== 'rule' ||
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
  return [
    ...steps,
    `mark ${n.redirect}`,
    `表 ${n.lookup}`,
    `TPROXY :${n.tproxy}`,
  ]
}
