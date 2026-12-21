import { describe, expect, it } from 'vitest'
import {
  collectTopology,
  dockerTopology,
  interfaceCounters,
  mihomoCounters,
  nftTopology,
  parseCounterJson,
  wireguardCounters,
} from './topology'

describe('live topology source parsing', () => {
  const links =
    '[{"ifindex":12,"ifname":"vethA","master":"br-ex","link_index":2,"linkinfo":{"info_kind":"veth"},"flags":["UP"],"stats64":{"rx":{"bytes":18446744073709551615,"packets":100},"tx":{"bytes":101,"packets":200}}}]'

  it('retains exact 64-bit interface counters and link relationships', () => {
    expect(interfaceCounters(links)).toEqual([
      {
        name: 'vethA',
        index: 12,
        kind: 'veth',
        master: 'br-ex',
        peerIndex: 2,
        up: true,
        rxBytes: '18446744073709551615',
        txBytes: '101',
        rxPackets: '100',
        txPackets: '200',
      },
    ])
  })

  it('correlates only uniquely observed Docker endpoint MACs with veth links', () => {
    const docker = dockerTopology(
      '0123456789ab\tnet\tbridge\tbr-ex\ta=aa:bb:cc:dd:ee:ff,\nhost-id\thost\thost\t',
      'a\tcontainer-a\tnet\nb\tcontainer-b\tnet\nc\tcontainer-c\thost',
      interfaceCounters(links),
      [{ mac: 'aa:bb:cc:dd:ee:ff', ifname: 'vethA', master: 'br-ex' }],
    )
    expect(docker[0]?.containers).toEqual([
      {
        id: 'a',
        name: 'container-a',
        interface: 'vethA',
        interfaceSource: 'fdb',
      },
      { id: 'b', name: 'container-b' },
    ])
    expect(docker[1]?.containers).toEqual([{ id: 'c', name: 'container-c' }])
    expect(JSON.stringify(docker)).not.toContain('aa:bb')
  })

  it('aliases WireGuard peers consistently without returning public keys', () => {
    const first = wireguardCounters(
      'wg0\tSAMPLE_PEER_KEY=\t18446744073709551615\t1',
    )
    const later = wireguardCounters(
      'wg0\tSAMPLE_PEER_KEY=\t18446744073709551615\t9',
    )
    expect(first[0]?.id).toBe(later[0]?.id)
    expect(later[0]?.txBytes).toBe('9')
    expect(JSON.stringify(later)).not.toContain('SAMPLE_PEER_KEY')
  })

  it('aggregates current Mihomo connection bytes by inbound, protocol and chain without destinations', () => {
    const data = parseCounterJson(
      '{"uploadTotal":18446744073709551615,"downloadTotal":12000,"connections":[{"metadata":{"inboundName":"TPROXY","network":"tcp","host":"private.example"},"chains":["proxy","出口"],"upload":18446744073709551614,"download":3},{"metadata":{"inboundName":"TPROXY","network":"tcp","destinationIP":"192.0.2.22"},"chains":["proxy","出口"],"upload":1,"download":4}]}',
    )
    expect(mihomoCounters(data)).toEqual({
      upload: '18446744073709551615',
      download: '12000',
      connections: 2,
      flows: [
        {
          inbound: 'TPROXY',
          network: 'tcp',
          chain: ['proxy', '出口'],
          connections: 2,
          upload: '18446744073709551615',
          download: '7',
        },
      ],
    })
    expect(JSON.stringify(mihomoCounters(data))).not.toContain(
      'private.example',
    )
  })

  it('includes every nft table and rules without counters, separates equal handles across tables', () => {
    const text =
      '{"nftables":[{"table":{"family":"ip","name":"clash"}},{"chain":{"family":"ip","table":"clash","name":"output","hook":"output","prio":0,"policy":"accept"}},{"rule":{"family":"ip","table":"clash","chain":"output","handle":2,"expr":[{"counter":{"packets":18446744073709551615,"bytes":33}},{"accept":null}],"comment":"private"}},{"table":{"family":"ip6","name":"filter"}},{"chain":{"family":"ip6","table":"filter","name":"output"}},{"rule":{"family":"ip6","table":"filter","chain":"output","handle":2,"expr":[{"drop":null}]}}]}'
    const result = nftTopology(text)
    expect(result[0]?.chains[0]?.hook).toBe('output')
    expect(result[0]?.chains[0]?.rules[0]?.packets).toBe('18446744073709551615')
    expect(result[1]?.chains[0]?.rules[0]?.packets).toBeNull()
    expect(JSON.stringify(result)).not.toContain('private')
    const next = nftTopology(text.replace('"bytes":33', '"bytes":99'))
    expect(next[0]?.chains[0]?.rules[0]?.signature).toBe(
      result[0]?.chains[0]?.rules[0]?.signature,
    )
  })

  it('keeps working sources when another probe fails', async () => {
    const sample = await collectTopology(
      async (command) => {
        if (command === 'ip') return links
        if (command === 'wg') return ''
        throw new Error('source unavailable')
      },
      async () => {
        throw new Error('Docker unavailable')
      },
      async () => '{"uploadTotal":0,"downloadTotal":0,"connections":[]}',
    )
    expect(sample.interfaces).toHaveLength(1)
    expect(sample.peers).toEqual([])
    expect(sample.docker).toBeNull()
    expect(sample.nft).toBeNull()
    expect(sample.mihomo?.connections).toBe(0)
  })
})
