import type { GatewayTelemetry, Network } from '@metacubexd/config-editor'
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
