import { hitDelta, networkIssues, tracePath } from '@metacubexd/config-editor'
import { expect, it, vi } from 'vitest'
import {
  matchesController,
  sampleNetwork as n,
  sample,
  supportedInvocation,
} from './adapters'
import {
  fullStations,
  lookup,
  nftCounters,
  ospfNeighbors,
  ospfProtocols,
  otherQueries,
  routeCounts,
  tableText,
  wireguard,
} from './telemetry'

it('compares the mode without case while keeping the other safety checks strict', () => {
  const disk = JSON.parse(sample)
  for (const mode of ['RULE', 'Rule', 'rule']) {
    expect(matchesController(disk, { ...disk, mode })).toBe(true)
    expect(networkIssues(n, { ...disk, mode })).toEqual([])
  }
  for (const change of [
    { mode: 'global' },
    { mode: ' rule' },
    { mode: 1 },
    { 'interface-name': 'ETH0' },
    { 'routing-mark': '666' },
    { 'mixed-port': 1 },
    { 'tproxy-port': 0 },
  ]) {
    expect(matchesController(disk, { ...disk, ...change })).toBe(false)
  }
  for (const change of [
    { mode: 'global' },
    { tun: { enable: true } },
    { 'interface-name': 'ETH0' },
  ])
    expect(networkIssues(n, { ...disk, ...change }).join()).toContain('TUN')
})

it('accepts exact Mihomo executables and only the registered config locations', () => {
  const dir = '/root/.config/mihomo'
  const file = `${dir}/config.yaml`
  for (const bin of ['/mihomo', '/bin/mihomo', '/usr/local/bin/mihomo']) {
    for (const args of [[], ['-f', file], ['-d', dir], ['-f', file, '-d', dir]])
      expect(supportedInvocation(bin, args)).toBe(true)
  }
  for (const bin of [
    '/usr/bin/mihomo',
    'mihomo',
    '/tmp/mihomo',
    '/mihomo.old',
    '/bin/sh',
  ])
    expect(supportedInvocation(bin, [])).toBe(false)
  for (const args of [
    false,
    ['-d'],
    ['-f', '../config.yaml'],
    ['-d', dir, '-d', dir],
    ['-f', file, '--secret', 'x'],
  ])
    expect(supportedInvocation('/mihomo', args)).toBe(false)
})

it('never serializes peer keys and distinguishes unavailable, empty and never', () => {
  const state = wireguard(
    'wg0',
    1234,
    '[{"ifname":"wg0","flags":["UP"],"mtu":1280}]',
    'secret1\t2\nsecret2 0\nsecret3 3',
  )
  expect(state).toEqual({
    name: 'wg0',
    port: 1234,
    mtu: 1280,
    up: true,
    handshakes: [3, 2, 0],
  })
  expect(wireguard('wg0', 0, '[]', '').handshakes).toEqual([])
  expect(wireguard('wg0', 0, '{', 'malformed')).toMatchObject({
    up: null,
    mtu: null,
    handshakes: null,
  })
  expect(
    wireguard('wg0', 0, '[{"ifname":"wg0","flags":[]}]', null),
  ).toMatchObject({ up: false, handshakes: null })
})

it('checks full adjacency per household instead of counting matching rows', () => {
  const header =
    'BIRD 1.6.3 ready.\nmyOSPF:\nRouter ID   Pri State DTime Interface Router IP\n'
  const first = '192.0.2.1 128 Full/PtP 00:30 wg1 198.51.100.1\n'
  const second = '192.0.2.2 128 Full/PtP 00:32 wg2 198.51.100.2\n'
  const read = (s: string) => fullStations(ospfNeighbors(header + s))
  expect(read(first + second)).toBe(2)
  expect(read(first + second.replace('wg2', 'wg1'))).toBe(1)
  expect(read(first + second.replace('Full', 'Init'))).toBe(1)
  expect(read('')).toBe(0)
  expect(fullStations(ospfNeighbors('BIRD unavailable'))).toBeNull()
  expect(ospfNeighbors(header + first)?.[0]).toMatchObject({
    dead: '00:30',
    instance: 'myOSPF',
    device: 'wg1',
  })
})
it('keeps BIRD protocol statistics separate from installed IPv4 routes', () => {
  expect(
    ospfProtocols(
      'myOSPF   OSPF master up 2026-05-07 Running\n    Routes: 14 imported, 11651 exported, 14 preferred\nstatic1 Static master up 2026-01-02\n    Routes: 99 imported, 2 exported',
    ),
  ).toEqual([
    {
      name: 'myOSPF',
      state: 'up',
      info: 'Running',
      imported: 14,
      exported: 11651,
    },
  ])
  expect(
    routeCounts(
      '192.0.2.0/24 dev wg1 proto bird\n198.51.100.0/24 dev wg2 proto kernel\ndefault dev wg1 proto bird',
    ),
  ).toEqual({ bird: 2, total: 3, devices: { wg1: 2, wg2: 1 } })
  expect(routeCounts(null)).toBeNull()
  expect(ospfProtocols(null)).toBeNull()
})

it('queries the kernel with validated inputs only and keeps the returned local device', async () => {
  const target = '203.0.113.1'
  const from = '192.0.2.2'
  const label = 'WG'
  const input = 'wg1'
  const mark = 233
  const query = vi.fn(
    async (..._args: string[]) =>
      'local 203.0.113.1 from 192.0.2.2 dev lo table 100 mark 0xe9\n   cache <local> iif wg1',
  )
  const task = { target, from, label, input, mark }
  for (const bad of [
    { target: '-j' },
    { target: '1.2.3.256' },
    { input: 'eth0' },
    { from: '' },
    { mark: 0 },
    { mark: 1.5 },
  ]) {
    expect((await lookup({ ...task, ...bad }, query)).route).toBeNull()
  }
  expect(query).not.toHaveBeenCalled()
  expect((await lookup(task, query)).route).toMatchObject({
    device: 'lo',
    table: '100',
    local: true,
  })
  expect(query).toHaveBeenCalledWith(
    target,
    'from',
    from,
    'iif',
    'wg1',
    'mark',
    '233',
  )
  expect(
    (
      await lookup(
        { target, label },
        async () => '203.0.113.1 via 192.0.2.1 dev eth0 src 192.0.2.10',
      )
    ).route,
  ).toMatchObject({ source: '192.0.2.10', via: '192.0.2.1', table: 'main' })
  expect(
    (
      await lookup(task, async () => {
        throw new Error('unreachable')
      })
    ).route,
  ).toBeNull()
  expect(
    otherQueries(from, from, from, 233, 666, target, `${target},`.repeat(20)),
  ).toHaveLength(14)
})

it('preserves uint64 counters and ignores handles in the configuration', () => {
  const text =
    'chain output { # handle 1\n  oifname "private" counter packets 9007199254740993 bytes 18446744073709551610 accept comment "confidential" # handle 42\n}'
  const prev = nftCounters(text)[0]!
  const next = nftCounters(text.replace('993', '994').replace('610', '615'))[0]!
  expect(tableText(text)).not.toContain('handle')
  expect(prev).toMatchObject({
    chain: 'output',
    handle: '42',
    packets: '9007199254740993',
  })
  expect(JSON.stringify(prev)).not.toMatch(/confidential|private/)
  expect(hitDelta(next, prev)).toEqual({ packets: '1', bytes: '5' })
  expect(hitDelta(prev, next)).toBeNull()
  expect(hitDelta(next)).toBeNull()
  expect(
    hitDelta(next, nftCounters(text.replace('private', 'other'))[0]),
  ).toBeNull()
  for (const change of [
    { chain: 'input' },
    { handle: '' },
    { handle: '41' },
    { expression: 'other' },
    { bytes: '1' },
  ])
    expect(hitDelta({ ...next, ...change }, prev)).toBeNull()
})
it('distinguishes the order of TPROXY and route lookup on WG and local traffic', () => {
  expect(tracePath(n, 'wg', 'TCP', 443)).toEqual([
    'PREROUTING',
    'TPROXY :7894',
    'mark 233',
    '表 100 本地投递',
  ])
  expect(tracePath(n, 'host', 'TCP', 443)).toEqual([
    'OUTPUT',
    'mark 233',
    '表 100',
    'PREROUTING',
    'TPROXY :7894',
  ])
  expect(tracePath(n, 'host', 'UDP', 53)).toContain('dport 53 豁免')
})
