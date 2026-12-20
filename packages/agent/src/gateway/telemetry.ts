import type {
  ForwardingLookup,
  GatewayTelemetry,
  NftHit,
  OspfNeighbor,
  WireGuardLink,
} from '@metacubexd/config-editor'
import { createHash } from 'node:crypto'
import { isIPv4 } from 'node:net'

export const stations = ['wg1', 'wg2']
export const links = ['wg0', ...stations]

/** Immediately discard peer keys. Missing samples differ from a link with zero peers. */
export function wireguard(
  name: string,
  port: number,
  link: string | null,
  peers: string | null,
): WireGuardLink {
  const result: WireGuardLink = {
    name,
    port,
    up: null,
    mtu: null,
    handshakes: null,
  }
  if (link) {
    try {
      const [info] = JSON.parse(link)
      if (info?.ifname === name && Array.isArray(info.flags)) {
        result.up = info.flags.includes('UP')
        if (Number.isInteger(info.mtu) && info.mtu > 0) result.mtu = info.mtu
      }
    } catch {
      /* A failed optional probe leaves the rest of the dashboard available. */
    }
  }
  if (peers !== null) {
    const stamps = peers.trim()
      ? peers
          .trim()
          .split('\n')
          .map((s) => {
            const match = s.match(/^\S+\s+(\d+)\s*$/)
            return match ? Number(match[1]) : Number.NaN
          })
      : []
    if (stamps.every((t) => Number.isSafeInteger(t) && t >= 0))
      result.handshakes = stamps.sort((a, b) => b - a)
  }
  return result
}

export function ospfNeighbors(text: string | null): OspfNeighbor[] | null {
  if (!text?.trim()) return null
  const rows: OspfNeighbor[] = []
  let instance = ''
  let known = false
  for (const line of text.split('\n')) {
    const header = line.trim().match(/^([\w.-]+):$/)
    if (header) {
      instance = header[1]!
      continue
    }
    if (/Router ID\s+Pri\s+State\s+DTime\s+Interface/.test(line)) {
      known = true
      continue
    }
    const [router, , state, dead, device, address] = line.trim().split(/\s+/)
    if (
      instance &&
      router &&
      isIPv4(router) &&
      state &&
      dead &&
      device &&
      address &&
      isIPv4(address)
    ) {
      rows.push({ instance, router, state, dead, device, address })
    }
  }
  return known || rows.length ? rows : null
}

export function fullStations(rows: OspfNeighbor[] | null) {
  if (rows === null) return null
  const full = new Set(
    rows.filter((row) => /^Full\/PtP$/i.test(row.state)).map((r) => r.device),
  )
  return stations.filter((device) => full.has(device)).length
}

export function ospfProtocols(
  text: string | null,
): GatewayTelemetry['protocols'] {
  if (!text?.trim()) return null
  const results: NonNullable<GatewayTelemetry['protocols']> = []
  let row: (typeof results)[number] | undefined
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      row = undefined
      const [name, protocol, , state, , info] = line.split(/\s+/)
      if (name && protocol === 'OSPF' && state) {
        row = { name, state, info: info || '', imported: null, exported: null }
        results.push(row)
      }
    }
    if (row && /^\s+Routes:/.test(line)) {
      const imported = line.match(/(\d+) imported/)
      const exported = line.match(/(\d+) exported/)
      row.imported = imported ? Number(imported[1]) : null
      row.exported = exported ? Number(exported[1]) : null
    }
  }
  return results.length ? results : null
}

// Count installed routes by device. Other sources can also use proto bird.
export function routeCounts(text: string | null): GatewayTelemetry['table110'] {
  if (text === null) return null
  const devices = new Map<string, number>()
  let bird = 0
  let total = 0
  for (const line of text.split('\n')) {
    if (!line.trim() || /^\s+nexthop /.test(line)) continue
    const device = line.match(/\bdev (\S+)/)?.[1] ?? '—'
    devices.set(device, (devices.get(device) ?? 0) + 1)
    total++
    if (/\bproto bird\b/.test(line)) bird++
  }
  return { total, bird, devices: Object.fromEntries(devices) }
}

// Handles identify counters only. They must not enter the structural digest
// or the batch used by nft -c. Keep uint64 values as decimal strings.
export function tableText(nft: string) {
  return nft.replace(/[ \t]+# handle \d+[ \t]*$/gm, '')
}
export function nftCounters(nft: string): NftHit[] {
  const rows: NftHit[] = []
  let chain = ''
  for (const raw of nft.split('\n')) {
    const line = raw.trim()
    const start = line.match(/^chain ([\w.-]+) \{/)
    if (start) {
      chain = start[1]!
      continue
    }
    if (line.startsWith('}')) chain = ''
    if (!chain) continue
    const stripped = line
      .replace(/\bcomment "(?:\\.|[^"\\])*"/g, '')
      .replace(/"(?:\\.|[^"\\])*"/g, (s) => (s === '"eth0"' ? s : '"<…>"'))
    const counts = stripped.match(/\bcounter packets (\d+) bytes (\d+)\b/)
    if (!counts) continue
    const handle = stripped.match(/# handle (\d+)$/)?.[1] ?? ''
    const expression = tableText(stripped)
      .replace(counts[0], '')
      .replaceAll(/\s+/g, ' ')
      .trim()
    const signature = createHash('sha256')
      .update(line.replace(counts[0], 'counter'))
      .digest('hex')
    rows.push({
      chain,
      handle,
      expression,
      signature,
      packets: counts[1]!,
      bytes: counts[2]!,
    })
  }
  return rows
}

type Task = Omit<ForwardingLookup, 'route'>
export function primaryQueries(admin = '', a = '', b = ''): Task[] {
  return [
    { label: '管理回程', target: admin },
    { label: '家庭 A → B', target: b, from: a, input: 'wg1' },
    { label: '家庭 B → A', target: a, from: b, input: 'wg2' },
  ]
}

export function otherQueries(
  admin: string | undefined,
  a: string | undefined,
  b: string | undefined,
  redirect: number,
  outbound: number,
  target = '192.0.2.1',
  extras = '',
): Task[] {
  return [
    { label: '管理端 → A', target: a ?? '', from: admin ?? '', input: 'wg0' },
    { label: '管理端 → B', target: b ?? '', from: admin ?? '', input: 'wg0' },
    { label: '本机默认', target },
    { label: '本机拦截', target, mark: redirect },
    { label: '内核出站', target, mark: outbound },
    { label: 'WG 拦截', target, from: a ?? '', input: 'wg1', mark: redirect },
    ...extras
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 8)
      .map((ip) => ({ label: '补充目标', target: isIPv4(ip) ? ip : '' })),
  ]
}

// All inputs are fixed by the host. Never pass free-form browser text to ip.
export async function lookup(
  task: Task,
  read: (...args: string[]) => Promise<string>,
): Promise<ForwardingLookup> {
  const { target, from, input, mark } = task
  const absent = { ...task, route: null }
  if (
    !isIPv4(target) ||
    (input && (!links.includes(input) || !from || !isIPv4(from))) ||
    (mark !== undefined &&
      (!Number.isSafeInteger(mark) || mark < 1 || mark > 0xffffffff))
  )
    return absent
  const args = [target]
  if (from && input) args.push('from', from, 'iif', input)
  if (mark) args.push('mark', String(mark))
  const line = (await read(...args).catch(() => '')).split('\n')[0] ?? ''
  const device = line.match(/\bdev (\S+)/)?.[1]
  if (!device) return absent
  return {
    ...task,
    route: {
      device,
      via: line.match(/\bvia (\S+)/)?.[1],
      source: line.match(/\bsrc (\S+)/)?.[1],
      table: line.match(/\btable (\S+)/)?.[1] ?? 'main',
      local: line.startsWith('local '),
    },
  }
}
