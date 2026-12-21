import type {
  GatewayTopologySample,
  TopologyDockerNetwork,
  TopologyInterface,
  TopologyMihomo,
  TopologyNftTable,
  TopologyPeer,
} from '@metacubexd/config-editor'
import { createHash } from 'node:crypto'

// Preserve uint64 counters before the JSON parser converts numbers to IEEE-754.
export function parseCounterJson(text: string) {
  return JSON.parse(
    text.replace(
      /(?<!\\)"(bytes|packets|upload|download|uploadTotal|downloadTotal)"\s*:\s*(\d+)(?=\s*[,}])/g,
      '"$1":"$2"',
    ),
  )
}

function counter(value: unknown): string {
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    return String(value)
  throw new Error('invalid counter')
}

type Raw = Record<string, any>

export function interfaceCounters(text: string): TopologyInterface[] {
  const links = parseCounterJson(text) as Raw[]
  return links.map((link) => {
    const stats = link.stats64 ?? link.stats
    return {
      name: String(link.ifname),
      index: Number(link.ifindex),
      kind: link.linkinfo?.info_kind ?? link.link_type ?? 'unknown',
      master: typeof link.master === 'string' ? link.master : undefined,
      peerIndex:
        typeof link.link_index === 'number' ? link.link_index : undefined,
      up: link.flags?.includes('UP') === true,
      rxBytes: counter(stats?.rx?.bytes),
      txBytes: counter(stats?.tx?.bytes),
      rxPackets: counter(stats?.rx?.packets),
      txPackets: counter(stats?.tx?.packets),
    }
  })
}

export function dockerTopology(
  networks: string,
  containers: string,
  links: TopologyInterface[] | null = null,
  fdb: Raw[] = [],
): TopologyDockerNetwork[] {
  const memberships = containers
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, name, networks = ''] = line.split('\t')
      return { id: id!, name: name!, networks: networks.split(',') }
    })
  return networks
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, name, driver, bridgeName, endpointText = ''] = line.split('\t')
      if (!id || !name || !driver) throw new Error('invalid network')
      const bridge =
        driver === 'bridge'
          ? bridgeName && bridgeName !== '<no value>'
            ? bridgeName
            : name === 'bridge'
              ? 'docker0'
              : `br-${id.slice(0, 12)}`
          : undefined
      const macs = new Map(
        endpointText
          .split(',')
          .filter(Boolean)
          .map((entry) => {
            const [id, mac] = entry.split('=')
            return [id, mac?.toLowerCase()]
          }),
      )
      return {
        id,
        name,
        driver,
        bridge,
        containers: memberships
          .filter((c) => c.networks.includes(name))
          .map(({ id, name }) => {
            const mac = macs.get(id)
            const matches =
              mac && bridge && links
                ? [
                    ...new Set(
                      fdb
                        .filter(
                          (entry) =>
                            entry.mac?.toLowerCase() === mac &&
                            entry.master === bridge,
                        )
                        .map((entry) => entry.ifname ?? entry.dev)
                        .filter((device) =>
                          links.some(
                            (link) =>
                              link.name === device &&
                              link.master === bridge &&
                              link.kind === 'veth',
                          ),
                        ),
                    ),
                  ]
                : []
            return matches.length === 1
              ? {
                  id,
                  name,
                  interface: matches[0],
                  interfaceSource: 'fdb' as const,
                }
              : { id, name }
          }),
      }
    })
}

export function wireguardCounters(text: string): TopologyPeer[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [device, key, rx, tx] = row.trim().split(/\s+/)
      if (!device || !key || !rx || !tx) throw new Error('invalid peer')
      return {
        device,
        id: createHash('sha256')
          .update(device)
          .update(':')
          .update(key)
          .digest('hex')
          .slice(0, 16),
        rxBytes: counter(rx),
        txBytes: counter(tx),
      }
    })
}

export function mihomoCounters(data: Raw): TopologyMihomo {
  const flows = new Map<string, TopologyMihomo['flows'][number]>()
  const connections = data.connections ?? []
  if (!Array.isArray(connections)) throw new TypeError('invalid connections')
  for (const connection of connections) {
    const inbound = String(
      connection.metadata?.inboundName ||
        connection.metadata?.type ||
        'unknown',
    )
    const network = String(connection.metadata?.network || 'unknown')
    const chain = Array.isArray(connection.chains)
      ? connection.chains.filter((n: unknown) => typeof n === 'string')
      : []
    const key = JSON.stringify([inbound, network, chain])
    const row = flows.get(key) ?? {
      inbound,
      chain,
      network,
      connections: 0,
      upload: '0',
      download: '0',
    }
    row.connections++
    row.upload = String(BigInt(row.upload) + BigInt(counter(connection.upload)))
    row.download = String(
      BigInt(row.download) + BigInt(counter(connection.download)),
    )
    flows.set(key, row)
  }
  return {
    upload: counter(data.uploadTotal),
    download: counter(data.downloadTotal),
    connections: connections.length,
    flows: [...flows.values()],
  }
}

export function nftTopology(text: string): TopologyNftTable[] {
  const { nftables } = parseCounterJson(text) as { nftables: Raw[] }
  const tables = new Map<string, TopologyNftTable>()
  const chains = new Map<string, TopologyNftTable['chains'][number]>()
  for (const entry of nftables) {
    if (entry.table) {
      const { family, name } = entry.table
      tables.set(JSON.stringify([family, name]), { family, name, chains: [] })
    } else if (entry.chain) {
      const { family, table, name, hook, type, prio, policy } = entry.chain
      const chain = { name, hook, type, priority: prio, policy, rules: [] }
      chains.set(JSON.stringify([family, table, name]), chain)
      tables.get(JSON.stringify([family, table]))?.chains.push(chain)
    } else if (entry.rule) {
      const { family, table, chain, handle, expr } = entry.rule
      const anonymous = expr.find(
        (x: Raw) =>
          x.counter && typeof x.counter === 'object' && 'packets' in x.counter,
      )?.counter
      // Comments can contain credentials or unrelated user-specific metadata.
      // A named counter describes a shared object, not a rule's own hit count.
      const expression = JSON.stringify(
        expr
          .filter((x: Raw) => !('comment' in x))
          .map((x: Raw) =>
            x.counter && typeof x.counter === 'object' && 'packets' in x.counter
              ? { counter: null }
              : x,
          ),
      )
      chains.get(JSON.stringify([family, table, chain]))?.rules.push({
        handle: String(handle),
        signature: createHash('sha256').update(expression).digest('hex'),
        expression,
        packets: anonymous ? counter(anonymous.packets) : null,
        bytes: anonymous ? counter(anonymous.bytes) : null,
      })
    }
  }
  return [...tables.values()]
}

type Command = (command: string, ...args: string[]) => Promise<string>
type Docker = (...args: string[]) => Promise<string>

export async function collectTopology(
  run: Command,
  docker: Docker,
  connections: () => Promise<string>,
): Promise<GatewayTopologySample> {
  // Independent optional sources keep a temporary failure from hiding the others.
  const interfaceProbe = run('ip', '-j', '-d', '-s', 'link', 'show')
    .then(interfaceCounters)
    .catch(() => null)
  const [interfaces, networks, peers, mihomo, nft] = await Promise.all([
    interfaceProbe,
    (async () => {
      const ids = (await docker('network', 'ls', '-q', '--no-trunc'))
        .split('\n')
        .filter(Boolean)
      if (ids.some((id) => !/^[a-f0-9]{12,64}$/.test(id)))
        throw new Error('invalid network id')
      if (!ids.length) return []
      const [networks, containers, interfaces, fdb] = await Promise.all([
        docker(
          'network',
          'inspect',
          '--format',
          '{{.Id}}\t{{.Name}}\t{{.Driver}}\t{{index .Options "com.docker.network.bridge.name"}}\t{{range $id, $c := .Containers}}{{$id}}={{$c.MacAddress}},{{end}}',
          ...ids,
        ),
        docker(
          'ps',
          '--no-trunc',
          '--format',
          '{{.ID}}\t{{.Names}}\t{{.Networks}}',
        ),
        interfaceProbe,
        run('bridge', '-j', 'fdb', 'show')
          .then((raw) => JSON.parse(raw) as Raw[])
          .catch(() => []),
      ])
      return dockerTopology(networks, containers, interfaces, fdb)
    })().catch(() => null),
    run('wg', 'show', 'all', 'transfer')
      .then(wireguardCounters)
      .catch(() => null),
    connections()
      .then(parseCounterJson)
      .then(mihomoCounters)
      .catch(() => null),
    run('nft', '-j', 'list', 'ruleset')
      .then(nftTopology)
      .catch(() => null),
  ])
  return {
    sampledAt: Date.now(),
    interfaces,
    docker: networks,
    peers,
    mihomo,
    nft,
  }
}
