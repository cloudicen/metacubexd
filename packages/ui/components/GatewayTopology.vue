<script setup lang="ts">
import type { GatewayTopologySample, Network } from '@metacubexd/config-editor'
import {
  IconArrowsMaximize,
  IconFilter,
  IconMinus,
  IconPlus,
} from '@tabler/icons-vue'

const props = defineProps<{
  data?: GatewayTopologySample
  previous?: GatewayTopologySample
  network: Network
  paused?: boolean
  error?: string
}>()

type Kind =
  | 'interface'
  | 'peer'
  | 'kernel'
  | 'firewall'
  | 'route'
  | 'clash'
  | 'docker'
  | 'container'
  | 'service'
type Direction = 'rx' | 'tx' | 'configured'
interface Node {
  id: string
  label: string
  subtitle: string
  kind: Kind
  x: number
  y: number
  rx?: number | null
  tx?: number | null
}
interface Edge {
  id: string
  from: string
  to: string
  direction: Direction
  rate?: number | null
  reverseRate?: number | null
  reverseDirection?: Direction
  label?: string
  emphasis?: boolean
  fromPort?: number
  toPort?: number
}
const filter = ref<'all' | 'wireguard' | 'docker' | 'clash' | 'firewall'>('all')
const filters = [
  ['all', '全部'],
  ['wireguard', 'WireGuard'],
  ['docker', 'Docker'],
  ['clash', 'Mihomo'],
  ['firewall', 'nftables'],
] as const
const selected = ref('kernel')
const showVeth = ref(false)
const expandedChains = ref<string[]>([])
const hookDetails = ref<HTMLElement>()
const zoom = ref(1)
const search = ref('')
const activeOnly = ref(false)
const nftTable = ref('')
const nftChain = ref('')
const viewport = ref<HTMLElement>()
const drag = ref<{
  pointer: number
  x: number
  y: number
  left: number
  top: number
}>()
const span = computed(() =>
  props.data && props.previous
    ? (props.data.sampledAt - props.previous.sampledAt) / 1000
    : 0,
)
function amount(value: string | number | null | undefined) {
  if (value == null) return '—'
  try {
    return BigInt(value).toLocaleString('zh-CN')
  } catch {
    return '—'
  }
}
function humanBytes(value: string | number | null | undefined) {
  if (value == null) return '—'
  let n = Number(value)
  if (!Number.isFinite(n) || n < 0) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i ? (n < 10 ? 2 : 1) : 0)} ${units[i]}`
}
function delta(value?: string | number | null, prior?: string | number | null) {
  if (value == null || prior == null || span.value <= 0) return null
  try {
    const diff = BigInt(value) - BigInt(prior)
    return diff < 0 ? null : diff.toString()
  } catch {
    return null
  }
}
function rate(value?: string | number | null, prior?: string | number | null) {
  const diff = delta(value, prior)
  return diff == null ? null : Number(diff) / span.value
}
function speed(value?: number | null) {
  return value == null ? '—' : `${humanBytes(value)}/s`
}
function setZoom(value: number) {
  zoom.value = Math.min(1.8, Math.max(0.45, value))
}
function panStart(event: PointerEvent) {
  if (
    !viewport.value ||
    event.button !== 0 ||
    (event.target as Element).closest('[data-graph-node], [data-graph-edge]')
  )
    return
  drag.value = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    left: viewport.value.scrollLeft,
    top: viewport.value.scrollTop,
  }
  viewport.value.setPointerCapture(event.pointerId)
}
function panMove(event: PointerEvent) {
  if (!drag.value || !viewport.value) return
  viewport.value.scrollLeft = drag.value.left - event.clientX + drag.value.x
  viewport.value.scrollTop = drag.value.top - event.clientY + drag.value.y
}
function panEnd(event: PointerEvent) {
  if (drag.value?.pointer === event.pointerId) drag.value = undefined
}
function fit() {
  if (!viewport.value) return
  setZoom((viewport.value.clientWidth - 6) / graphWidth)
  viewport.value.scrollTo({ top: 0, left: 0 })
}
const graphWidth = 1350
const nodeWidth = 178
const nodeHeight = 64
const colors: Record<Kind, string> = {
  interface: '#18609e',
  peer: '#14778a',
  kernel: '#243b54',
  firewall: '#aa6831',
  route: '#6e57a2',
  clash: '#0e8273',
  docker: '#316cbb',
  container: '#4c718b',
  service: '#0e8273',
}
const labels: Record<Kind, string> = {
  interface: '接口',
  peer: 'WireGuard Peer',
  kernel: 'Linux 网络栈',
  firewall: '防火墙',
  route: '策略路由',
  clash: 'Mihomo',
  docker: 'Docker 网络',
  container: '容器',
  service: '服务',
}
const edgeColor = (edge: Edge) =>
  edge.direction === 'rx'
    ? '#2985bc'
    : edge.direction === 'tx'
      ? '#139e83'
      : '#8797aa'
interface Point {
  x: number
  y: number
}
function edgePath(edge: Edge, index: Record<string, Node>) {
  const a = index[edge.from]!
  const b = index[edge.to]!
  const forward = a.x <= b.x
  const sameColumn = a.x === b.x
  const start = {
    x: a.x + (forward ? nodeWidth : 0),
    y: a.y + nodeHeight / 2 + (edge.fromPort ?? 0),
  }
  const end = {
    x: b.x + (sameColumn || !forward ? nodeWidth : 0),
    y: b.y + nodeHeight / 2 + (edge.toPort ?? 0),
  }
  const p = { x: start.x + (forward ? 12 : -12), y: start.y }
  const q = { x: end.x + (sameColumn || !forward ? 12 : -12), y: end.y }
  const obstacles = Object.values(index).map((node) => ({
    left: node.x - 5,
    right: node.x + nodeWidth + 5,
    top: node.y - 5,
    bottom: node.y + nodeHeight + 5,
  }))
  function clear(u: Point, v: Point) {
    return obstacles.every((box) => {
      if (u.x === v.x)
        return (
          u.x <= box.left ||
          u.x >= box.right ||
          Math.max(u.y, v.y) <= box.top ||
          Math.min(u.y, v.y) >= box.bottom
        )
      return (
        u.y <= box.top ||
        u.y >= box.bottom ||
        Math.max(u.x, v.x) <= box.left ||
        Math.min(u.x, v.x) >= box.right
      )
    })
  }
  const middle = (p.x + q.x) / 2
  const xLanes = [middle, p.x, q.x].sort(
    (x, y) => Math.abs(x - middle) - Math.abs(y - middle),
  )
  const yLanes = [
    50,
    ...obstacles.flatMap((box) => [box.top - 5, box.bottom + 5]),
  ].sort(
    (y, z) =>
      Math.abs(y - p.y) +
      Math.abs(y - q.y) -
      Math.abs(z - p.y) -
      Math.abs(z - q.y),
  )
  const options: Point[][] = [
    ...xLanes.map((x) => [p, { x, y: p.y }, { x, y: q.y }, q]),
    ...yLanes.map((y) => [p, { x: p.x, y }, { x: q.x, y }, q]),
  ]
  const route = options.find((points) =>
    points.every((v, i) => i === 0 || clear(points[i - 1]!, v)),
  ) ?? [p, { x: p.x, y: 50 }, { x: q.x, y: 50 }, q]
  return [start, ...route, end]
    .map((point, i) => `${i === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
    .join(' ')
}
function edgeWidth(edge: Edge) {
  const peak = Math.max(edge.rate ?? 0, edge.reverseRate ?? 0)
  return edge.direction === 'configured'
    ? 0.9
    : Math.min(1.7, 0.9 + Math.log10(1 + peak) / 10)
}
function edgeSummary(edge: Edge) {
  if (edge.direction === 'configured') return edge.label || '配置关系'
  return `${speed(edge.rate)} → · ← ${speed(edge.reverseRate)}`
}
function truncate(value: string, length = 23) {
  return value.length > length ? `${value.slice(0, length - 1)}…` : value
}
const interfaces = computed(() => props.data?.interfaces ?? [])
const priorInterfaces = computed(
  () => new Map((props.previous?.interfaces ?? []).map((i) => [i.index, i])),
)
const interfaceRows = computed(() =>
  interfaces.value.map((i) => {
    const prior = priorInterfaces.value.get(i.index)
    const old = prior?.name === i.name ? prior : undefined
    return {
      ...i,
      rx: rate(i.rxBytes, old?.rxBytes),
      tx: rate(i.txBytes, old?.txBytes),
      rxPps: rate(i.rxPackets, old?.rxPackets),
      txPps: rate(i.txPackets, old?.txPackets),
    }
  }),
)
const peerRows = computed(() =>
  (props.data?.peers ?? []).map((p) => {
    const old = props.previous?.peers?.find(
      (x) => x.device === p.device && x.id === p.id,
    )
    return {
      ...p,
      rx: rate(p.rxBytes, old?.rxBytes),
      tx: rate(p.txBytes, old?.txBytes),
    }
  }),
)
const mihomo = computed(() => props.data?.mihomo)
const clashRx = computed(() =>
  rate(mihomo.value?.download, props.previous?.mihomo?.download),
)
const clashTx = computed(() =>
  rate(mihomo.value?.upload, props.previous?.mihomo?.upload),
)
const nftTables = computed(() => props.data?.nft ?? [])
const tableKey = (t: { family: string; name: string }) =>
  `${t.family} ${t.name}`
const nftRows = computed(() =>
  nftTables.value.flatMap((table) =>
    table.chains.flatMap((chain) =>
      chain.rules.map((rule) => {
        const prior = props.previous?.nft
          ?.find((t) => tableKey(t) === tableKey(table))
          ?.chains.find((c) => c.name === chain.name)
          ?.rules.find(
            (r) => r.handle === rule.handle && r.signature === rule.signature,
          )
        return {
          ...rule,
          table: tableKey(table),
          chain: chain.name,
          hook: chain.hook,
          pps: rate(rule.packets, prior?.packets),
          traffic: rate(rule.bytes, prior?.bytes),
          added: delta(rule.packets, prior?.packets),
        }
      }),
    ),
  ),
)
const currentChains = computed(() =>
  nftTables.value
    .filter((t) => !nftTable.value || tableKey(t) === nftTable.value)
    .flatMap((t) =>
      t.chains.map((c) => ({
        ...c,
        table: tableKey(t),
        key: `${tableKey(t)}/${c.name}`,
      })),
    ),
)
const shownRules = computed(() =>
  nftRows.value.filter(
    (r) =>
      (!nftTable.value || r.table === nftTable.value) &&
      (!nftChain.value || `${r.table}/${r.chain}` === nftChain.value) &&
      (!activeOnly.value || !!r.pps) &&
      `${r.table} ${r.chain} ${r.handle} ${r.expression}`
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
  ),
)
watch(nftTable, () => {
  nftChain.value = ''
})
const graph = computed(() => {
  const nodes: Node[] = []
  const edges: Edge[] = []
  const add = (node: Node) => nodes.push(node)
  function connect(
    from: string,
    to: string,
    direction: Direction = 'configured',
    value?: number | null,
    label?: string,
  ) {
    if (direction !== 'configured') {
      const reverse = edges.find(
        (edge) =>
          edge.from === to &&
          edge.to === from &&
          edge.direction !== 'configured',
      )
      if (reverse) {
        reverse.reverseRate = value
        reverse.reverseDirection = direction
        return
      }
    }
    edges.push({
      id: `${from}/${to}/${direction}`,
      from,
      to,
      direction,
      rate: value,
      label,
    })
  }
  const hooks = ['prerouting', 'input', 'forward', 'output', 'postrouting']
  // These arrows describe the configured forwarding paths. The measured arrows
  // attached to interfaces report the interface totals, not attribution by hook.
  add({
    id: 'kernel',
    label: 'Linux 网络栈',
    subtitle: '收 / 发 / 转发',
    kind: 'kernel',
    x: 465,
    y: 250,
  })
  hooks.forEach((hook, i) => {
    const count = nftTables.value
      .flatMap((t) => t.chains)
      .filter((c) => c.hook === hook).length
    add({
      id: `hook:${hook}`,
      label: hook.toUpperCase(),
      subtitle: props.data?.nft == null ? '链读取失败' : `${count} 条基础链`,
      kind: 'firewall',
      x: 695,
      y: 74 + 97 * i,
    })
    if (hook === 'prerouting' || hook === 'output')
      connect('kernel', `hook:${hook}`)
  })
  connect('hook:prerouting', 'hook:input', 'configured', undefined, '本地投递')
  connect('hook:prerouting', 'hook:forward', 'configured', undefined, '转发')
  connect('hook:forward', 'hook:postrouting')
  connect('hook:output', 'hook:postrouting', 'configured', undefined, '出站')
  add({
    id: 'route:100',
    label: `路由表 ${props.network.lookup || '100'}`,
    subtitle: `mark ${props.network.redirect || 233} · local`,
    kind: 'route',
    x: 920,
    y: 92,
  })
  add({
    id: 'route:110',
    label: `路由表 ${props.network.familyTable || '110'}`,
    subtitle: '家庭站点转发',
    kind: 'route',
    x: 920,
    y: 268,
  })
  add({
    id: 'route:main',
    label: 'main',
    subtitle: '默认出站路由',
    kind: 'route',
    x: 920,
    y: 445,
  })
  add({
    id: 'clash',
    label: 'Mihomo',
    subtitle: `TPROXY :${props.network.tproxy || '—'}`,
    kind: 'clash',
    x: 1150,
    y: 92,
    rx: clashRx.value,
    tx: clashTx.value,
  })
  add({
    id: 'egress',
    label: '代理 / 直连出站',
    subtitle: `mark ${props.network.outbound || '—'}`,
    kind: 'service',
    x: 1150,
    y: 445,
  })
  connect('hook:prerouting', 'route:100', 'configured', undefined, '拦截')
  connect('hook:output', 'route:100', 'configured', undefined, '重路由')
  connect('route:100', 'clash')
  connect('hook:forward', 'route:110')
  connect('hook:postrouting', 'route:main')
  connect('route:main', 'egress')
  connect('clash', 'egress', 'configured', undefined, '策略 / 豁免')
  let y = 74
  const interfaceIds = new Map<string, string>()
  const ordered = interfaceRows.value
    .filter((row) => showVeth.value || row.kind !== 'veth')
    .sort((a, b) => {
      const rank = (name: string) =>
        name === 'eth0' ? 0 : name.startsWith('wg') ? 1 : name === 'lo' ? 2 : 3
      return rank(a.name) - rank(b.name) || a.index - b.index
    })
  for (const row of ordered) {
    const id = `if:${row.index}`
    interfaceIds.set(row.name, id)
    const peerList = peerRows.value.filter((p) => p.device === row.name)
    const height = Math.max(nodeHeight + 28, peerList.length * 86)
    add({
      id,
      label: row.name,
      subtitle: `${row.kind || 'link'} · ${row.up ? 'UP' : 'DOWN'}`,
      kind: 'interface',
      x: 237,
      y: y + (height - nodeHeight) / 2,
      rx: row.rx,
      tx: row.tx,
    })
    connect(id, 'kernel', 'rx', row.rx, 'RX')
    connect('kernel', id, 'tx', row.tx, 'TX')
    peerList.forEach((p, i) => {
      const peerId = `peer:${p.device}:${p.id}`
      add({
        id: peerId,
        label: `Peer ${i + 1}`,
        subtitle: `${row.name} · ${truncate(p.id, 12)}`,
        kind: 'peer',
        x: 12,
        y: y + i * 86,
        rx: p.rx,
        tx: p.tx,
      })
      connect(peerId, id, 'rx', p.rx, 'RX')
      connect(id, peerId, 'tx', p.tx, 'TX')
    })
    y += height
  }
  // Bridge membership is discovered by Linux. It describes a link relationship,
  // not the amount of forwarding between the two interfaces.
  interfaceRows.value.forEach((i) => {
    const id = interfaceIds.get(i.name)
    const master = i.master && interfaceIds.get(i.master)
    if (id && master) connect(id, master, 'configured', undefined, 'bridge')
  })
  let dockerY = 610
  for (const docker of props.data?.docker ?? []) {
    const id = `docker:${docker.id}`
    const height = Math.max(92, docker.containers.length * 86)
    add({
      id,
      label: docker.name,
      subtitle: `${docker.driver} · ${docker.containers.length} 容器`,
      kind: 'docker',
      x: 920,
      y: dockerY + (height - nodeHeight) / 2,
    })
    const bridge = docker.bridge && interfaceIds.get(docker.bridge)
    connect(
      bridge || 'kernel',
      id,
      'configured',
      undefined,
      bridge ? 'bridge' : 'network',
    )
    docker.containers.forEach((container, i) => {
      const cid = `${id}/container:${container.id}`
      const hostInterface =
        container.interfaceSource === 'fdb'
          ? interfaceRows.value.find((i) => i.name === container.interface)
          : undefined
      const hostId = hostInterface && interfaceIds.get(hostInterface.name)
      add({
        id: cid,
        label: container.name,
        subtitle: hostInterface
          ? `${docker.name} · ${hostInterface.name}`
          : docker.name,
        kind: 'container',
        x: 1150,
        y: dockerY + i * 86,
        rx: hostInterface?.tx,
        tx: hostInterface?.rx,
      })
      if (hostInterface && !showVeth.value) {
        // Expose the container directly while using its confirmed host-side veth counters.
        connect(cid, id, 'rx', hostInterface.rx, '容器发出')
        connect(id, cid, 'tx', hostInterface.tx, '容器接收')
      } else connect(id, cid, 'configured', undefined, '成员')
      if (hostInterface && hostId) {
        // FDB pairs the host veth and container. Container RX is the host TX.
        connect(cid, hostId, 'rx', hostInterface.rx, '宿主机 RX / 容器 TX')
        connect(hostId, cid, 'tx', hostInterface.tx, '宿主机 TX / 容器 RX')
      }
    })
    dockerY += height + 12
  }
  const index = Object.fromEntries(nodes.map((n) => [n.id, n]))
  // Give each interface a separate pair of ports on the network stack, avoiding
  // the visually merged bundle produced by letting all edges share one anchor.
  const kernelEdges = edges.filter(
    (e) =>
      (e.from === 'kernel' || e.to === 'kernel') &&
      e.direction !== 'configured',
  )
  const kernelPeers = [
    ...new Set(kernelEdges.map((e) => (e.from === 'kernel' ? e.to : e.from))),
  ].sort((a, b) => (index[a]?.y ?? 0) - (index[b]?.y ?? 0))
  const spacing = Math.min(12, 48 / Math.max(1, kernelPeers.length - 1))
  for (const edge of kernelEdges) {
    const peer = edge.from === 'kernel' ? edge.to : edge.from
    const port =
      (kernelPeers.indexOf(peer) - (kernelPeers.length - 1) / 2) * spacing
    if (edge.from === 'kernel') edge.fromPort = port
    else edge.toPort = port
  }
  return { nodes, edges, index, height: Math.max(600, y + 30, dockerY + 14) }
})
const visibleNodes = computed(() => {
  if (filter.value === 'all') return new Set(graph.value.nodes.map((n) => n.id))
  const ids = new Set(['kernel'])
  for (const n of graph.value.nodes) {
    if (
      filter.value === 'wireguard' &&
      (n.kind === 'peer' ||
        (n.kind === 'interface' && n.label.startsWith('wg')) ||
        n.kind === 'route' ||
        n.kind === 'firewall')
    )
      ids.add(n.id)
    if (
      filter.value === 'docker' &&
      (n.kind === 'docker' ||
        n.kind === 'container' ||
        (n.kind === 'interface' &&
          (interfaces.value.find((i) => i.name === n.label)?.master ||
            ['veth', 'bridge'].includes(
              interfaces.value.find((i) => i.name === n.label)?.kind || '',
            ))))
    )
      ids.add(n.id)
    if (
      filter.value === 'clash' &&
      (n.kind === 'clash' ||
        n.kind === 'firewall' ||
        n.kind === 'route' ||
        n.kind === 'service' ||
        (n.kind === 'interface' && ['eth0', 'lo'].includes(n.label)))
    )
      ids.add(n.id)
    if (
      filter.value === 'firewall' &&
      (n.kind === 'firewall' ||
        n.kind === 'route' ||
        n.kind === 'clash' ||
        n.kind === 'service')
    )
      ids.add(n.id)
  }
  return ids
})
const renderedEdges = computed(() =>
  graph.value.edges.map((edge) => ({
    ...edge,
    path: edgePath(edge, graph.value.index),
  })),
)
const details = computed(() => graph.value.index[selected.value])
const selectedInterface = computed(() =>
  interfaceRows.value.find((i) => `if:${i.index}` === selected.value),
)
const selectedPeer = computed(() =>
  peerRows.value.find((p) => `peer:${p.device}:${p.id}` === selected.value),
)
const selectedDocker = computed(() =>
  props.data?.docker?.find(
    (d) =>
      selected.value === `docker:${d.id}` ||
      selected.value.startsWith(`docker:${d.id}/container:`),
  ),
)
const selectedContainer = computed(() =>
  selectedDocker.value?.containers.find(
    (container) =>
      selected.value ===
      `docker:${selectedDocker.value?.id}/container:${container.id}`,
  ),
)
const containerInterface = computed(() =>
  selectedContainer.value?.interfaceSource === 'fdb'
    ? interfaceRows.value.find(
        (row) => row.name === selectedContainer.value?.interface,
      )
    : undefined,
)
const selectedHook = computed(() =>
  selected.value.startsWith('hook:') ? selected.value.slice(5) : undefined,
)
const hookChains = computed(() =>
  nftTables.value.flatMap((table) => {
    const initial = table.chains.filter(
      (chain) => chain.hook === selectedHook.value,
    )
    const found = new Set(initial.map((chain) => chain.name))
    const queue = [...initial]
    for (const chain of queue) {
      for (const rule of chain.rules) {
        let targets: string[] = []
        try {
          const expressions = JSON.parse(rule.expression)
          if (Array.isArray(expressions))
            targets = expressions.flatMap((expr) =>
              [expr.jump?.target, expr.goto?.target].filter(
                (target): target is string => typeof target === 'string',
              ),
            )
        } catch {
          targets = Array.from(
            rule.expression.matchAll(/\b(?:jump|goto)\s+([\w.-]+)/g),
            (match) => match[1]!,
          )
        }
        for (const target of targets) {
          const next = table.chains.find(
            (candidate) => candidate.name === target,
          )
          if (next && !found.has(target)) {
            found.add(target)
            queue.push(next)
          }
        }
      }
    }
    return queue.map((chain) => ({
      ...chain,
      table: tableKey(table),
      key: `${tableKey(table)}/${chain.name}`,
      rows: nftRows.value.filter(
        (row) => row.table === tableKey(table) && row.chain === chain.name,
      ),
    }))
  }),
)
function toggleChain(key: string) {
  expandedChains.value = expandedChains.value.includes(key)
    ? expandedChains.value.filter((item) => item !== key)
    : [...expandedChains.value, key]
}
function pick(id: string) {
  selected.value = id
  if (id.startsWith('hook:')) {
    nftTable.value = ''
    nftChain.value = ''
    expandedChains.value = hookChains.value
      .slice(0, 1)
      .map((chain) => chain.key)
    nextTick(() =>
      hookDetails.value?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth',
      }),
    )
  }
}
const hoveredEdge = ref<string>()
const edgeDetail = computed(() =>
  graph.value.edges.find((e) => e.id === hoveredEdge.value),
)
watch(filter, async (value) => {
  if (value === 'docker') {
    await nextTick()
    const first = graph.value.nodes.find((n) => n.kind === 'docker')
    if (first)
      viewport.value?.scrollTo({
        top: Math.max(0, (first.y - 90) * zoom.value),
      })
  } else viewport.value?.scrollTo({ top: 0 })
})
onMounted(() =>
  setZoom(
    Math.min(1, (viewport.value?.clientWidth || graphWidth) / graphWidth),
  ),
)
watch(
  () => !!props.data,
  async (available) => {
    if (!available) return
    await nextTick()
    setZoom(
      Math.min(1, (viewport.value?.clientWidth || graphWidth) / graphWidth),
    )
  },
  { immediate: true },
)
</script>

<template>
  <div class="topology-page">
    <section v-if="!data" class="topology-box waiting" data-topology-waiting>
      <h2>等待拓扑采样</h2>
      <p>{{ error || '正在读取实时网络状态…' }}</p>
    </section>
    <template v-else>
      <section class="topology-box topology-metrics">
        <article>
          <span>网络接口</span
          ><strong>{{ data.interfaces?.length ?? '—' }}</strong
          ><small>{{ interfaceRows.filter((i) => i.up).length }} 个 UP</small>
        </article>
        <article>
          <span>WireGuard Peer</span
          ><strong>{{ data.peers?.length ?? '—' }}</strong
          ><small
            >{{ new Set(peerRows.map((p) => p.device)).size }} 个接口</small
          >
        </article>
        <article>
          <span>Docker 网络</span
          ><strong>{{ data.docker?.length ?? '—' }}</strong
          ><small
            >{{
              data.docker
                ? new Set(
                    data.docker.flatMap((n) => n.containers.map((c) => c.id)),
                  ).size
                : '—'
            }}
            个容器</small
          >
        </article>
        <article>
          <span>Mihomo 活跃连接</span
          ><strong>{{ mihomo?.connections ?? '—' }}</strong
          ><small>↑ {{ speed(clashTx) }} · ↓ {{ speed(clashRx) }}</small>
        </article>
        <article>
          <span>nftables 规则</span
          ><strong>{{ data.nft ? nftRows.length : '—' }}</strong
          ><small
            >{{ data.nft?.length ?? '—' }} 张表 ·
            {{ nftRows.filter((r) => !!r.pps).length }} 条命中</small
          >
        </article>
      </section>
      <section class="topology-box graph-panel">
        <header class="panel-title">
          <div>
            <h2>实时网络拓扑</h2>
            <p>
              {{
                new Date(data.sampledAt).toLocaleTimeString('zh-CN', {
                  hour12: false,
                })
              }}
              ·
              {{
                span > 0
                  ? `${span.toFixed(1)} 秒区间`
                  : '等待下一次采样计算速率'
              }}
            </p>
          </div>
          <div class="zoom-tools">
            <button
              class="compact"
              title="缩小"
              aria-label="缩小网络拓扑"
              @click="setZoom(zoom - 0.15)"
            >
              <IconMinus :size="16" /></button
            ><b>{{ Math.round(zoom * 100) }}%</b
            ><button
              class="compact"
              title="放大"
              aria-label="放大网络拓扑"
              @click="setZoom(zoom + 0.15)"
            >
              <IconPlus :size="16" /></button
            ><button
              class="compact"
              title="适应窗口"
              aria-label="适应网络拓扑窗口"
              @click="fit"
            >
              <IconArrowsMaximize :size="16" />
            </button>
          </div>
        </header>
        <nav class="topology-filters" aria-label="拓扑筛选">
          <button
            v-for="[value, label] in filters"
            :key="value"
            :class="{ active: filter === value }"
            :aria-pressed="filter === value"
            @click="filter = value"
          >
            {{ label }}
          </button>
          <label class="veth-toggle"
            ><input v-model="showVeth" type="checkbox" /> 显示 veth</label
          >
        </nav>
        <div class="graph-legend">
          <span><i class="swatch rx" /> RX 入站</span
          ><span><i class="swatch tx" /> TX 出站</span
          ><span><i class="swatch route" /> 配置路径 / 网络成员关系</span
          ><span>拖动画布 · 点击节点查看详情</span>
        </div>
        <div
          v-if="
            !data.interfaces ||
            !data.peers ||
            !data.docker ||
            !data.mihomo ||
            !data.nft
          "
          class="partial-note"
          role="status"
        >
          采样存在缺失：{{
            [
              !data.interfaces && '网络接口',
              !data.peers && 'WireGuard',
              !data.docker && 'Docker',
              !data.mihomo && 'Mihomo',
              !data.nft && 'nftables',
            ]
              .filter(Boolean)
              .join('、')
          }}
        </div>
        <div
          ref="viewport"
          class="graph-viewport"
          :class="{ dragging: !!drag }"
          @pointerdown="panStart"
          @pointermove="panMove"
          @pointerup="panEnd"
          @pointercancel="panEnd"
        >
          <svg
            :width="graphWidth * zoom"
            :height="graph.height * zoom"
            :viewBox="`0 0 ${graphWidth} ${graph.height}`"
            class="graph-svg"
            aria-label="网关实时流量及配置路径拓扑"
            role="img"
            data-topology-graph
          >
            <defs>
              <marker
                v-for="[kind, color] in [
                  ['rx', '#2985bc'],
                  ['tx', '#139e83'],
                  ['configured', '#8797aa'],
                ]"
                :id="`topology-arrow-${kind}`"
                :key="kind"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1 L 9 5 L 1 9 z" :fill="color" />
              </marker>
            </defs>
            <g
              class="column-labels"
              fill="#718496"
              font-size="13"
              font-weight="600"
            >
              <text x="12" y="35">对端</text>
              <text x="237" y="35">接口 · 实测 RX / TX</text>
              <text x="465" y="35">网络栈</text>
              <text x="695" y="35">nftables Hook</text>
              <text x="920" y="35">路由 / 容器网络</text>
              <text x="1150" y="35">服务 / 容器</text>
            </g>
            <g
              v-for="edge in renderedEdges"
              v-show="visibleNodes.has(edge.from) && visibleNodes.has(edge.to)"
              :key="edge.id"
              :data-graph-edge="edge.id"
              :data-edge-from="edge.from"
              :data-edge-to="edge.to"
              class="edge"
              :class="{
                highlighted: edge.from === selected || edge.to === selected,
              }"
              @mouseenter="hoveredEdge = edge.id"
              @mouseleave="hoveredEdge = undefined"
            >
              <path
                :d="edge.path"
                fill="none"
                :stroke="edge.reverseDirection ? '#829eac' : edgeColor(edge)"
                :stroke-width="edgeWidth(edge)"
                :stroke-dasharray="
                  edge.direction === 'configured' ||
                  (edge.rate == null && edge.reverseRate == null)
                    ? '6 5'
                    : undefined
                "
                :marker-end="
                  edge.direction === 'configured'
                    ? 'url(#topology-arrow-configured)'
                    : undefined
                "
                :opacity="
                  edge.direction !== 'configured' &&
                  edge.rate === 0 &&
                  (edge.reverseRate ?? 0) === 0
                    ? 0.4
                    : 0.85
                "
              />
              <circle
                v-if="
                  edge.direction !== 'configured' &&
                  (edge.rate ?? 0) > 0 &&
                  !paused
                "
                r="2.7"
                :fill="edgeColor(edge)"
                class="flow-dot"
              >
                <animateMotion
                  :path="edge.path"
                  dur="2.4s"
                  repeatCount="indefinite"
                  calcMode="linear"
                />
              </circle>
              <circle
                v-if="
                  edge.reverseDirection &&
                  (edge.reverseRate ?? 0) > 0 &&
                  !paused
                "
                r="2.7"
                :fill="edge.reverseDirection === 'rx' ? '#2985bc' : '#139e83'"
                class="flow-dot"
              >
                <animateMotion
                  :path="edge.path"
                  dur="3s"
                  repeatCount="indefinite"
                  keyPoints="1;0"
                  keyTimes="0;1"
                  calcMode="linear"
                />
              </circle>
              <path
                :d="edge.path"
                fill="none"
                stroke="transparent"
                stroke-width="10"
              />
              <title>
                {{ graph.index[edge.from]?.label }} →
                {{ graph.index[edge.to]?.label }} ·
                {{ edgeSummary(edge) }}
              </title>
            </g>
            <g
              v-for="node in graph.nodes"
              v-show="visibleNodes.has(node.id)"
              :key="node.id"
              :transform="`translate(${node.x}, ${node.y})`"
              class="graph-node"
              :class="{ selected: selected === node.id }"
              :data-graph-node="node.id"
              :data-node-kind="node.kind"
              role="button"
              :tabindex="visibleNodes.has(node.id) ? 0 : -1"
              :aria-label="`${node.label} · ${node.subtitle}`"
              @click="pick(node.id)"
              @keydown.enter="pick(node.id)"
              @keydown.space.prevent="pick(node.id)"
            >
              <rect
                width="178"
                height="64"
                rx="10"
                fill="#fff"
                stroke="#c9d8df"
                stroke-width="1.3"
              />
              <rect
                width="5"
                height="38"
                x="0"
                y="13"
                rx="2.5"
                :fill="colors[node.kind]"
              />
              <text
                x="14"
                y="19"
                font-size="12"
                font-weight="700"
                fill="#1a3548"
              >
                {{ truncate(node.label, 18) }}
              </text>
              <text x="14" y="34" font-size="10" fill="#6a8191">
                {{ truncate(node.subtitle, 26) }}
              </text>
              <template v-if="node.rx !== undefined || node.tx !== undefined">
                <text x="14" y="51" font-size="10" fill="#2985bc">
                  ↓ {{ speed(node.rx) }}
                </text>
                <text x="94" y="51" font-size="10" fill="#078c74">
                  ↑ {{ speed(node.tx) }}
                </text>
              </template>
              <title>{{ node.label }} · {{ node.subtitle }}</title>
            </g>
          </svg>
        </div>
        <div class="graph-footer">
          <span v-if="edgeDetail"
            >{{ graph.index[edgeDetail.from]?.label }} →
            {{ graph.index[edgeDetail.to]?.label }} ·
            {{
              edgeDetail.direction === 'configured'
                ? `${edgeDetail.label || '配置关系'}（无独立计数）`
                : edgeSummary(edgeDetail)
            }}</span
          ><span v-else
            >蓝色和绿色移动点分别表示 RX、TX
            的实测方向；虚线表示配置关系。</span
          ><span>内层及外层 WireGuard 流量、nft 多条规则可能重复计数。</span>
        </div>
      </section>
      <section
        ref="hookDetails"
        class="topology-box detail-panel"
        data-topology-details
      >
        <header class="panel-title">
          <div>
            <h2>{{ details?.label || '节点详情' }}</h2>
            <p>
              {{ details ? labels[details.kind] : '点击拓扑节点查看详情'
              }}{{ details?.subtitle ? ` · ${details.subtitle}` : '' }}
            </p>
          </div>
          <span class="small-pill">{{
            details?.kind === 'interface' ||
            details?.kind === 'peer' ||
            details?.kind === 'clash'
              ? '实测计数'
              : '结构 / 规则'
          }}</span>
        </header>
        <div v-if="selectedInterface" class="detail-grid">
          <div
            v-for="[label, value] in [
              ['RX 字节速率', speed(selectedInterface.rx)],
              ['TX 字节速率', speed(selectedInterface.tx)],
              [
                'RX 包速率',
                selectedInterface.rxPps == null
                  ? '—'
                  : `${selectedInterface.rxPps.toFixed(1)} pps`,
              ],
              [
                'TX 包速率',
                selectedInterface.txPps == null
                  ? '—'
                  : `${selectedInterface.txPps.toFixed(1)} pps`,
              ],
              ['累计 RX', humanBytes(selectedInterface.rxBytes)],
              ['累计 TX', humanBytes(selectedInterface.txBytes)],
              ['接口索引', selectedInterface.index],
              ['桥接主接口', selectedInterface.master || '—'],
              ['Peer ifindex', selectedInterface.peerIndex ?? '—'],
            ]"
            :key="label"
          >
            <span>{{ label }}</span><b>{{ value }}</b>
          </div>
        </div>
        <p v-if="selectedInterface?.kind === 'veth'" class="detail-note">
          从宿主机 veth 视角，RX 通常对应容器发出，TX
          对应传入容器。网络成员关系和 ifindex 不必然能唯一识别容器端。
        </p>
        <div v-else-if="selectedPeer" class="detail-grid">
          <div>
            <span>RX 字节速率</span><b>{{ speed(selectedPeer.rx) }}</b>
          </div>
          <div>
            <span>TX 字节速率</span><b>{{ speed(selectedPeer.tx) }}</b>
          </div>
          <div>
            <span>累计 RX</span><b>{{ humanBytes(selectedPeer.rxBytes) }}</b>
          </div>
          <div>
            <span>累计 TX</span><b>{{ humanBytes(selectedPeer.txBytes) }}</b>
          </div>
        </div>
        <div v-else-if="selectedContainer" class="detail-grid">
          <div>
            <span>容器</span><b>{{ selectedContainer.name }}</b>
          </div>
          <div>
            <span>Docker 网络</span><b>{{ selectedDocker?.name }}</b>
          </div>
          <div>
            <span>接收速率</span><b>{{ speed(containerInterface?.tx) }}</b>
          </div>
          <div>
            <span>发送速率</span><b>{{ speed(containerInterface?.rx) }}</b>
          </div>
          <div>
            <span>累计接收</span
            ><b>{{ humanBytes(containerInterface?.txBytes) }}</b>
          </div>
          <div>
            <span>累计发送</span
            ><b>{{ humanBytes(containerInterface?.rxBytes) }}</b>
          </div>
          <div>
            <span>已确认宿主机接口</span
            ><b>{{ containerInterface?.name || '未取得唯一映射' }}</b>
          </div>
        </div>
        <template v-else-if="selectedDocker"
          ><div class="detail-grid">
            <div>
              <span>网络</span><b>{{ selectedDocker.name }}</b>
            </div>
            <div>
              <span>驱动</span><b>{{ selectedDocker.driver }}</b>
            </div>
            <div>
              <span>桥接接口</span><b>{{ selectedDocker.bridge || '—' }}</b>
            </div>
            <div>
              <span>容器数</span><b>{{ selectedDocker.containers.length }}</b>
            </div>
          </div>
          <div class="member-list">
            <span
              v-for="member in selectedDocker.containers"
              :key="member.id"
              class="small-pill"
              >{{ member.name
              }}{{
                member.interfaceSource === 'fdb'
                  ? ` · ${member.interface} (FDB)`
                  : ''
              }}</span
            >
          </div>
          <p class="detail-note">
            成员关系来自 Docker 网络状态。没有唯一 veth
            对应关系时，请使用接口列表中的实际计数。
          </p></template
        >
        <template v-else-if="selected === 'clash'"
          ><div class="detail-grid">
            <div>
              <span>累计下行</span><b>{{ humanBytes(mihomo?.download) }}</b>
            </div>
            <div>
              <span>累计上行</span><b>{{ humanBytes(mihomo?.upload) }}</b>
            </div>
            <div>
              <span>下行速率</span><b>{{ speed(clashRx) }}</b>
            </div>
            <div>
              <span>上行速率</span><b>{{ speed(clashTx) }}</b>
            </div>
          </div>
          <p class="detail-note">
            详细的活跃连接聚合见下方。活跃快照中的累计字节可能随连接关闭而减少。
          </p></template
        >
        <template v-else-if="selectedHook">
          <div class="chain-summary">
            <div
              v-for="chain in hookChains"
              :key="chain.key"
              class="hook-chain"
            >
              <button
                :aria-expanded="expandedChains.includes(chain.key)"
                @click="toggleChain(chain.key)"
              >
                <strong
                  >{{ expandedChains.includes(chain.key) ? '▾' : '▸' }}
                  {{ chain.table }} / {{ chain.name }}</strong
                >
                <span
                  >{{ chain.hook ? '基础链' : '跳转链' }} · priority
                  {{ chain.priority ?? '—' }} · {{ chain.policy || '—' }} ·
                  {{ chain.rules.length }} 条规则 ·
                  {{ chain.rows.filter((r) => (r.pps ?? 0) > 0).length }}
                  条实时命中</span
                >
              </button>
              <div
                v-if="expandedChains.includes(chain.key)"
                class="table-scroll hook-rule-table"
              >
                <table class="live-table">
                  <thead>
                    <tr>
                      <th>规则</th>
                      <th>累计包</th>
                      <th>累计字节</th>
                      <th>新增包</th>
                      <th>包/s</th>
                      <th>字节/s</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="row in chain.rows"
                      :key="row.handle"
                      :data-hook-rule="row.handle"
                    >
                      <td>
                        <small>#{{ row.handle }}</small
                        ><br /><code>{{ row.expression }}</code>
                      </td>
                      <td>{{ amount(row.packets) }}</td>
                      <td>{{ humanBytes(row.bytes) }}</td>
                      <td>{{ amount(row.added) }}</td>
                      <td>{{ row.pps?.toFixed(1) ?? '—' }}</td>
                      <td>{{ speed(row.traffic) }}</td>
                    </tr>
                  </tbody>
                </table>
                <p v-if="!chain.rows.length" class="detail-note">
                  该链当前没有规则。
                </p>
              </div>
            </div>
            <span v-if="!hookChains.length" class="detail-note"
              >该 Hook 当前无匹配基础链，或规则采样缺失。</span
            >
          </div>
          <p class="detail-note">
            显示基础链和可达的 jump/goto
            链。每条规则独立计数，同一数据包可能命中多条规则。
          </p>
        </template>
        <p v-else class="detail-note">
          {{
            selected === 'route:100'
              ? `标记 ${network.redirect} 查表 ${network.lookup}，本地投递到 TPROXY 监听端口。`
              : selected === 'route:110'
                ? `家庭目标查表 ${network.familyTable}，通过 OSPF / WG 路由转发。`
                : selected === 'route:main' || selected === 'egress'
                  ? `默认出口与 Mihomo 出站标记 ${network.outbound} 的豁免路径。`
                  : '按左侧接口 RX/TX、WireGuard Peer、Mihomo 连接和 nft 计数观察网络活动。转发与本地投递关系由现有配置表示。'
          }}
        </p>
      </section>
      <GatewayTrafficMatrix :data="data" :previous="previous" />
      <section class="topology-box">
        <header class="panel-title">
          <div>
            <h2>接口流量</h2>
            <p>按接口计数器计算，不跨接口合计</p>
          </div>
        </header>
        <div class="table-scroll">
          <table class="live-table">
            <thead>
              <tr>
                <th>接口</th>
                <th>状态 / 类型</th>
                <th>RX</th>
                <th>TX</th>
                <th>RX 包/s</th>
                <th>TX 包/s</th>
                <th>累计 RX</th>
                <th>累计 TX</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="i in interfaceRows"
                :key="i.index"
                :data-topology-interface="i.name"
              >
                <td>
                  <button class="text-button" @click="pick(`if:${i.index}`)">
                    {{ i.name }}
                  </button>
                </td>
                <td>
                  <span :class="{ down: !i.up, up: i.up }">{{
                    i.up ? 'UP' : 'DOWN'
                  }}</span>
                  · {{ i.kind }}
                </td>
                <td class="rx-text">{{ speed(i.rx) }}</td>
                <td class="tx-text">{{ speed(i.tx) }}</td>
                <td>{{ i.rxPps?.toFixed(1) ?? '—' }}</td>
                <td>{{ i.txPps?.toFixed(1) ?? '—' }}</td>
                <td>{{ humanBytes(i.rxBytes) }}</td>
                <td>{{ humanBytes(i.txBytes) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!data.interfaces" class="detail-note">接口采样不可用。</p>
        </div>
      </section>
      <section class="topology-box">
        <header class="panel-title">
          <div>
            <h2>Mihomo 连接导向</h2>
            <p>当前活跃连接按入站和代理链聚合 · 累计字节 / 当前连接数</p>
          </div>
        </header>
        <div class="table-scroll">
          <table class="live-table">
            <thead>
              <tr>
                <th>入站</th>
                <th>代理链</th>
                <th>传输</th>
                <th>活跃连接</th>
                <th>累计上传</th>
                <th>累计下载</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(f, i) in mihomo?.flows"
                :key="`${f.inbound}/${f.chain.join('/')}/${f.network}/${i}`"
              >
                <td>{{ f.inbound }}</td>
                <td>{{ f.chain.join(' ← ') || '—' }}</td>
                <td>{{ f.network }}</td>
                <td>{{ f.connections }}</td>
                <td class="tx-text">{{ humanBytes(f.upload) }}</td>
                <td class="rx-text">{{ humanBytes(f.download) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!mihomo?.flows.length" class="detail-note">
            {{ mihomo ? '当前没有活跃连接。' : '无法读取 Mihomo 流量。' }}
          </p>
        </div>
      </section>
      <section class="topology-box nft-panel" data-topology-nft>
        <header class="panel-title">
          <div>
            <h2>nftables 规则实时状态</h2>
            <p>
              family / table / chain / handle
              精确对照；同一数据包可能命中多个规则。
            </p>
          </div>
          <span class="small-pill"
            >{{ shownRules.length }} / {{ nftRows.length }} 条</span
          >
        </header>
        <div class="rule-tools">
          <label
            ><span>表</span
            ><select v-model="nftTable" aria-label="nft 表">
              <option value="">全部表</option>
              <option
                v-for="t in nftTables"
                :key="tableKey(t)"
                :value="tableKey(t)"
              >
                {{ tableKey(t) }}
              </option>
            </select></label
          ><label
            ><span>链</span
            ><select v-model="nftChain" aria-label="nft 链">
              <option value="">全部链</option>
              <option v-for="c in currentChains" :key="c.key" :value="c.key">
                {{ c.table }}/{{ c.name }}{{ c.hook ? ` [${c.hook}]` : '' }}
              </option>
            </select></label
          ><label class="rule-search"
            ><IconFilter :size="16" /><input
              v-model="search"
              type="search"
              placeholder="搜索规则或句柄"
              aria-label="搜索 nft 规则" /></label
          ><label class="active-check"
            ><input
              v-model="activeOnly"
              type="checkbox"
              :disabled="span <= 0"
            />只看新增命中</label
          >
        </div>
        <div class="chain-metadata">
          <span
            v-for="c in currentChains.filter(
              (c) => !nftChain || c.key === nftChain,
            )"
            :key="c.key"
            ><b>{{ c.table }}/{{ c.name }}</b> · {{ c.hook || '普通链' }} ·
            priority {{ c.priority ?? '—' }} · {{ c.policy || '—' }}</span
          >
        </div>
        <div class="table-scroll rule-table">
          <table class="live-table">
            <thead>
              <tr>
                <th>表 / 链 / 句柄</th>
                <th>规则表达式</th>
                <th>累计包</th>
                <th>累计字节</th>
                <th>新增包</th>
                <th>包/s</th>
                <th>字节/s</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in shownRules"
                :key="`${r.table}/${r.chain}/${r.handle}`"
                :data-topology-rule="`${r.table}/${r.chain}/${r.handle}`"
              >
                <td>
                  <b>{{ r.table }}</b><br />{{ r.chain }} #{{ r.handle }}
                </td>
                <td>
                  <code>{{ r.expression }}</code><small v-if="r.packets == null"
                    >无独立计数器</small
                  >
                </td>
                <td>{{ amount(r.packets) }}</td>
                <td>{{ humanBytes(r.bytes) }}</td>
                <td :class="{ 'tx-text': !!r.pps }">
                  {{ r.added == null ? '—' : `+${amount(r.added)}` }}
                </td>
                <td>{{ r.pps?.toFixed(1) ?? '—' }}</td>
                <td>{{ speed(r.traffic) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-if="!shownRules.length" class="detail-note">
            {{ data.nft ? '无符合筛选条件的规则。' : 'nftables 采样不可用。' }}
          </p>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.topology-page {
  display: grid;
  gap: 16px;
  min-width: 0;
  color: #193c4d;
}
.topology-box {
  background: #fff;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  padding: 18px;
  min-width: 0;
}
.topology-box h2 {
  font-size: 17px;
  font-weight: 650;
  color: #193747;
  line-height: 1.4;
}
.topology-box p {
  font-size: 12px;
  color: #587687;
  margin: 4px 0 0;
  line-height: 1.65;
}
.topology-metrics {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 9px;
  padding: 12px;
  background: #f7fafb;
}
.topology-metrics article {
  background: #fff;
  border: 1px solid #e2eaf0;
  border-radius: 10px;
  padding: 11px 12px;
  display: grid;
  gap: 2px;
  min-width: 0;
}
.topology-metrics article span,
.topology-metrics article small {
  font-size: 11px;
  color: #5b7485;
  overflow-wrap: anywhere;
}
.topology-metrics article strong {
  font-size: 22px;
  line-height: 1.4;
  color: #123b49;
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
}
.panel-title {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.zoom-tools {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #567282;
  font-size: 12px;
}
.zoom-tools b {
  font-variant-numeric: tabular-nums;
  min-width: 42px;
  text-align: center;
}
.compact {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid #cedde5;
  border-radius: 8px;
  background: white;
  color: #36586e;
  cursor: pointer;
}
.compact:hover,
.compact:focus-visible {
  background: #e4f4f1;
  outline: 2px solid #2d8e81;
  outline-offset: 1px;
}
.topology-filters {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  padding: 0 0 10px;
  border-bottom: 1px solid #eff3f5;
}
.topology-filters button {
  padding: 7px 13px;
  border: 1px solid #d8e4e9;
  border-radius: 8px;
  background: #f4f8f9;
  color: #426374;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}
.topology-filters .active {
  background: #0c766d;
  color: white;
  border-color: #0c766d;
}
.graph-legend {
  display: flex;
  align-items: center;
  gap: 13px;
  flex-wrap: wrap;
  padding: 12px 0 8px;
  color: #587687;
  font-size: 11px;
}
.graph-legend span {
  display: flex;
  align-items: center;
  gap: 5px;
}
.swatch {
  display: inline-block;
  width: 24px;
  height: 0;
  border-top: 3px solid #2985bc;
}
.swatch.tx {
  border-color: #139e83;
}
.swatch.route {
  border-top: 2px dashed #8797aa;
}
.graph-viewport {
  height: min(70vh, 610px);
  min-height: 320px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid #d9e5eb;
  border-radius: 12px;
  cursor: grab;
  background-color: #f8fbfc;
  background-image: radial-gradient(circle, #dce6eb 1px, transparent 1px);
  background-size: 16px 16px;
  touch-action: pan-x pan-y;
  scrollbar-color: #b6cbd2 #f2f6f7;
}
.graph-viewport.dragging {
  cursor: grabbing;
  user-select: none;
}
.graph-svg {
  display: block;
  max-width: none;
  max-height: none;
  flex: none;
}
.graph-node {
  cursor: pointer;
  outline: none;
}
.graph-node > rect:first-child {
  filter: drop-shadow(0 2px 3px #67859b1c);
  transition: stroke 0.16s ease;
}
.graph-node:hover > rect:first-child,
.graph-node:focus-visible > rect:first-child,
.graph-node.selected > rect:first-child {
  stroke: #0b8e78;
  stroke-width: 2.5;
  fill: #f7fffc;
}
.graph-node.selected > rect:first-child {
  filter: drop-shadow(0 1px 6px #158c6940);
}
.graph-node text {
  pointer-events: none;
}
.edge.highlighted path:first-child {
  opacity: 1;
}
.flow-dot {
  pointer-events: none;
  opacity: 0.95;
}
@media (prefers-reduced-motion: reduce) {
  .flow-dot {
    display: none;
  }
}
.veth-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: 12px;
}
.hook-chain {
  min-width: 0;
  width: 100%;
}
.hook-chain button {
  width: 100%;
}
.hook-rule-table {
  max-height: 420px;
  margin: 8px 0 12px;
}
.hook-rule-table code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.edge path {
  stroke-linejoin: round;
  stroke-linecap: round;
}
.graph-footer {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  color: #617c8c;
  font-size: 11px;
  line-height: 1.6;
  padding-top: 10px;
}
.partial-note {
  font-size: 12px;
  color: #9a611e;
  background: #fff7e3;
  border: 1px solid #f3d89b;
  border-radius: 8px;
  padding: 7px 10px;
  margin: 6px 0 9px;
}
.detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(144px, 1fr));
  gap: 9px;
}
.detail-grid > div {
  background: #f5f9fa;
  border: 1px solid #e2ebef;
  border-radius: 9px;
  padding: 9px 12px;
  display: grid;
  gap: 4px;
  min-width: 0;
}
.detail-grid span,
.detail-note {
  color: #64808f;
  font-size: 12px;
}
.detail-grid b {
  font-size: 14px;
  color: #1e5264;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.small-pill {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 7px;
  background: #eaf4f3;
  color: #237669;
  font-size: 11px;
  white-space: nowrap;
}
.member-list,
.chain-summary {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin: 10px 0;
}
.chain-summary button {
  display: grid;
  text-align: left;
  gap: 5px;
  padding: 8px 10px;
  background: #f6fafb;
  border: 1px solid #dce7ec;
  border-radius: 8px;
  cursor: pointer;
}
.chain-summary button strong {
  font-size: 12px;
  color: #205167;
}
.chain-summary button span {
  font-size: 11px;
  color: #5b778a;
}
.table-scroll {
  overflow: auto;
  max-width: 100%;
  border: 1px solid #e1e9ed;
  border-radius: 10px;
}
.live-table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  color: #285165;
}
.live-table th,
.live-table td {
  padding: 9px 11px;
  text-align: left;
  border-bottom: 1px solid #e9f0f3;
  vertical-align: middle;
}
.live-table th {
  font-size: 11px;
  color: #648190;
  background: #f5f9fa;
  font-weight: 600;
  position: sticky;
  top: 0;
  z-index: 1;
}
.live-table tbody tr:nth-child(even) {
  background: #fafcfd;
}
.live-table tbody tr:hover {
  background: #f2f9f8;
}
.live-table tbody tr:last-child td {
  border-bottom: 0;
}
.text-button {
  color: #136e8b;
  font-family: ui-monospace, monospace;
  font-weight: 650;
  text-decoration: underline;
  text-decoration-color: #b5d2df;
  text-underline-offset: 3px;
  cursor: pointer;
}
.up {
  color: #147b61;
  font-weight: 650;
}
.down {
  color: #a45b25;
  font-weight: 650;
}
.rx-text {
  color: #2571ad;
  font-weight: 650;
}
.tx-text {
  color: #088574;
  font-weight: 650;
}
.rule-tools {
  display: flex;
  gap: 8px;
  align-items: end;
  flex-wrap: wrap;
  padding: 4px 0 10px;
}
.rule-tools label {
  display: grid;
  gap: 4px;
  font-size: 11px;
  color: #66818f;
  min-width: 0;
}
.rule-tools select,
.rule-search {
  border: 1px solid #cfdfe5;
  background: white;
  border-radius: 8px;
  padding: 7px 9px;
  font-size: 12px;
  color: #35566b;
  max-width: 240px;
  height: 34px;
}
.rule-tools .rule-search {
  display: flex;
  align-items: center;
  gap: 5px;
  align-self: end;
  flex: 1;
  min-width: 140px;
}
.rule-search input {
  outline: none;
  min-width: 0;
  width: 100%;
  background: transparent;
}
.rule-tools .active-check {
  display: flex;
  align-items: center;
  align-self: center;
  gap: 5px;
  white-space: nowrap;
  padding-top: 10px;
}
.active-check input {
  accent-color: #0d8b79;
}
.chain-metadata {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  max-height: 90px;
  overflow: auto;
  margin: 0 0 9px;
  color: #647d8b;
  font-size: 10px;
}
.chain-metadata span {
  border-radius: 5px;
  background: #f3f7f8;
  padding: 4px 6px;
}
.chain-metadata b {
  color: #355e70;
}
.rule-table {
  max-height: 480px;
}
.rule-table td:first-child {
  font-size: 11px;
  color: #4b6879;
}
.rule-table td:nth-child(2) {
  white-space: normal;
  min-width: 260px;
  max-width: 500px;
  overflow-wrap: anywhere;
}
.rule-table code {
  font-family: ui-monospace, monospace;
  font-size: 11px;
}
.rule-table small {
  display: block;
  color: #91774d;
  margin-top: 3px;
}
.waiting {
  text-align: center;
  padding: 40px 20px;
}
@media (max-width: 980px) {
  .topology-metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .topology-box {
    padding: 14px;
  }
  .graph-viewport {
    height: 500px;
  }
}
@media (max-width: 620px) {
  .topology-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .topology-metrics article strong {
    font-size: 20px;
  }
  .topology-metrics article {
    padding: 9px;
  }
  .topology-box {
    padding: 12px;
  }
  .graph-viewport {
    height: 430px;
  }
  .detail-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .panel-title {
    gap: 7px;
  }
  .rule-tools select {
    max-width: 155px;
  }
  .graph-legend {
    gap: 8px;
  }
  .live-table th,
  .live-table td {
    padding: 8px 9px;
  }
}
</style>
