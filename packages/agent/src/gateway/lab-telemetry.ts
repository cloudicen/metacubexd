import type {
  GatewayTelemetry,
  GatewayTopologySample,
  Network,
} from '@metacubexd/config-editor'
import { links, otherQueries, primaryQueries, stations } from './telemetry'

// Static documentation addresses. No network access in lab mode.
export function labTelemetry(n: Network): GatewayTelemetry {
  const now = Date.now()
  const sites = ['192.0.2.2', '192.0.2.101', '192.0.2.102'] as const
  const queries = [
    ...primaryQueries(...sites),
    ...otherQueries(...sites, n.redirect, n.outbound, '203.0.113.1'),
  ]
  const counters = [
    ['prerouting', 'ip daddr @private_address_set accept'],
    ['prerouting', 'goto clash_tproxy'],
    ['clash_tproxy', 'ip protocol { 6, 17 } tproxy to :7894 meta mark set 233'],
    ['output', 'meta mark 666 accept'],
    ['output', 'ip protocol { 6, 17 } meta mark set 233'],
    ['forward', 'ip daddr @private_address_set accept'],
  ]
  return {
    sampledAt: now,
    links: links.map((name, i) => ({
      name,
      up: true,
      mtu: i ? 1360 : 1280,
      port: n.wgPorts[i]!,
      handshakes: [
        Math.floor(now / 1000) - 32 - i * 20,
        ...(i === 0 ? [0] : []),
      ],
    })),
    neighbors: stations.map((device, i) => ({
      instance: 'labOSPF',
      router: `192.0.2.${i + 10}`,
      address: `198.51.100.${i + 1}`,
      device,
      state: 'Full/PtP',
      dead: '00:35',
    })),
    protocols: [
      {
        name: 'labOSPF',
        state: 'up',
        info: 'Running',
        imported: 4,
        exported: 100,
      },
    ],
    table110: { total: 106, bird: 104, devices: { eth0: 100, wg1: 3, wg2: 3 } },
    paths: queries.map((q) => {
      const local = q.mark === n.redirect
      const site = sites.indexOf(q.target as (typeof sites)[number])
      const device = local ? 'lo' : site >= 0 ? links[site]! : 'eth0'
      return {
        ...q,
        route: {
          device,
          local,
          table: local ? '100' : site > 0 ? '110' : 'main',
          via: site > 0 ? `198.51.100.${site}` : undefined,
        },
      }
    }),
    counters: counters.map(([chain, expression], i) => {
      const total = (Math.floor(now / 1000) - 1500000000) * (i + 1)
      return {
        chain: chain!,
        expression: expression!,
        handle: String(100 + i),
        packets: String(total),
        bytes: String(total * 870),
      }
    }),
  }
}

// Synthetic counters increase with time and never reach the production host.
export function labTopology(n: Network): GatewayTopologySample {
  const sampledAt = Date.now()
  const elapsed = Math.floor(sampledAt / 1000) - 1500000000
  const packets = (rate: number) => String(elapsed * rate)
  const bytes = (rate: number) => String(elapsed * rate * 700)
  const descriptors = [
    { name: 'eth0', kind: 'ether', rx: 45, tx: 38 },
    { name: 'lo', kind: 'loopback', rx: 13, tx: 13 },
    { name: 'wg0', kind: 'wireguard', rx: 10, tx: 9 },
    { name: 'wg1', kind: 'wireguard', rx: 16, tx: 18 },
    { name: 'wg2', kind: 'wireguard', rx: 12, tx: 15 },
    { name: 'docker0', kind: 'bridge', rx: 6, tx: 8 },
    { name: 'vethdemo', kind: 'veth', master: 'docker0', rx: 8, tx: 6 },
  ]
  const flowPaths = [
    ['input', 'ipv4', 'wg0', null, 6],
    ['output', 'ipv4', null, 'eth0', 38],
    ['forward', 'ipv4', 'wg1', 'wg2', 10],
    ['forward', 'ipv4', 'wg2', 'wg1', 6],
    ['forward', 'ipv6', 'docker0', 'eth0', 2],
    ['forward', 'l2', 'vethdemo', 'docker0', 4],
    ['tproxy', 'ipv4', 'wg1', null, 7],
    ['redirected_output', 'ipv4', null, 'lo', 3],
  ] as const
  const rows = flowPaths.map(([category, family, iif, oif, rate]) => ({
    category,
    family,
    iif,
    oif,
    packets: packets(rate),
    bytes: bytes(rate),
  }))
  const totals = [
    ...new Set(rows.map((row) => `${row.category}:${row.family}`)),
  ].map((key) => {
    const matches = rows.filter(
      (row) => `${row.category}:${row.family}` === key,
    )
    const packets = String(
      matches.reduce((total, row) => total + BigInt(row.packets), 0n),
    )
    const bytes = String(
      matches.reduce((total, row) => total + BigInt(row.bytes), 0n),
    )
    return {
      category: matches[0]!.category,
      family: matches[0]!.family,
      packets,
      bytes,
      accountedPackets: packets,
      accountedBytes: bytes,
    }
  })
  const sample = labTelemetry(n)
  const nft = [
    {
      family: 'ip',
      name: 'clash',
      chains: [...new Set(sample.counters.map((r) => r.chain))].map((name) => ({
        name,
        hook: name === 'clash_tproxy' ? undefined : name,
        policy: name === 'clash_tproxy' ? undefined : 'accept',
        rules: sample.counters
          .filter((r) => r.chain === name)
          .map((r) => ({
            handle: r.handle,
            signature: r.expression,
            expression: r.expression,
            packets: r.packets,
            bytes: r.bytes,
          })),
      })),
    },
  ]
  return {
    sampledAt,
    matrix: { epoch: 'simulated', rows, totals },
    interfaces: descriptors.map(({ name, kind, master, rx, tx }, index) => ({
      name,
      kind,
      master,
      index: index + 1,
      up: true,
      rxBytes: bytes(rx),
      rxPackets: packets(rx),
      txBytes: bytes(tx),
      txPackets: packets(tx),
    })),
    docker: [
      {
        id: 'bridge-lab',
        name: 'bridge',
        driver: 'bridge',
        bridge: 'docker0',
        containers: [{ id: 'demo', name: 'demo-service' }],
      },
      {
        id: 'host-lab',
        name: 'host',
        driver: 'host',
        containers: [{ id: 'clash', name: 'clash-meta' }],
      },
    ],
    peers: links.flatMap((device, i) => [
      {
        device,
        id: `sim-peer-${i + 1}`,
        rxBytes: bytes(8 + i),
        txBytes: bytes(9 + i),
      },
    ]),
    mihomo: {
      upload: bytes(15),
      download: bytes(23),
      connections: 24,
      flows: [
        {
          inbound: 'DEFAULT-TPROXY',
          chain: ['模拟出口', '代理'],
          network: 'tcp',
          connections: 12,
          upload: bytes(8),
          download: bytes(12),
        },
        {
          inbound: 'DEFAULT-MIXED',
          chain: ['DIRECT'],
          network: 'tcp',
          connections: 12,
          upload: bytes(7),
          download: bytes(11),
        },
      ],
    },
    nft,
  }
}
