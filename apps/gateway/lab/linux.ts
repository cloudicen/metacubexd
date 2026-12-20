import type {
  GatewayPlan,
  GatewayState,
  Network,
} from '../../../packages/config-editor/src/gateway'
// Only bundled by the standalone lab target. No production worker imports this file.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { Lab } from '../../../packages/agent/src/gateway/adapters'
import { Engine } from '../../../packages/agent/src/gateway/engine'
import { readNetwork } from '../../../packages/agent/src/gateway/network'
import { Journal } from '../../../packages/agent/src/gateway/store'

const ip = (...args: string[]) => execFileSync('ip', args, { encoding: 'utf8' })
const nft = (input: string, check = false) =>
  execFileSync('nft', [...(check ? ['-c'] : []), '-f', '-'], {
    input,
    encoding: 'utf8',
    stdio: 'pipe',
  })
const table = () =>
  execFileSync('nft', ['-n', 'list', 'table', 'ip', 'clash'], {
    encoding: 'utf8',
  })
const rule = (op: string, mark: number) =>
  ip('rule', op, 'pref', '32761', 'fwmark', String(mark), 'lookup', '100')
const batch = (mark: number) => `delete table ip clash\n${fixture(mark)}`
function fixture(mark: number) {
  return [
    'table ip clash {',
    'set private_address_set { type ipv4_addr; flags interval; elements = { 192.168.0.0/16 } }',
    'chain clash_tproxy {',
    `ip protocol { tcp, udp } tproxy to :7894 meta mark set ${mark}`,
    '}',
    'chain prerouting { type filter hook prerouting priority filter; policy accept;',
    `meta mark ${mark} goto clash_tproxy`,
    'ip daddr @private_address_set accept',
    '}',
    'chain output { type route hook output priority filter; policy accept;',
    'meta mark 666 accept',
    'udp sport { 42001,42002,42003 } accept',
    'ip daddr @private_address_set accept',
    `ip protocol { tcp, udp } meta mark set ${mark}`,
    '}',
    'chain forward { type filter hook forward priority filter; policy accept; }',
    '}',
    '',
  ].join('\n')
}
class KernelLab extends Lab {
  step = ''
  override async inspect() {
    const s = await super.inspect()
    s.network = readNetwork(
      table(),
      ip('rule'),
      ip('route', 'show', 'table', '100'),
      s.network,
    )
    return s
  }
  override async experiment(before: Network, after: Network) {
    nft(batch(after.redirect), true)
    rule('add', after.redirect)
    rule('del', before.redirect)
    assert.match(ip('rule'), /fwmark 0xea lookup 100/)
    this.step = 'after-route'
    if (this.fault === 'after-route')
      nft('delete table ip clash\nthis is not valid nft\n')
    nft(batch(after.redirect))
    assert.match(
      ip('route', 'get', '192.0.2.1', 'mark', String(after.redirect)),
      /local .*table 100/,
    )
    this.step = 'after-network'
    if (this.fault === 'after-network')
      throw new Error('injected post-switch failure')
  }
  override async restoreExperiment(n: Network) {
    if (!ip('rule').includes('fwmark 0xe9 ')) rule('add', n.redirect)
    nft(batch(n.redirect))
    if (ip('rule').includes('fwmark 0xea ')) rule('del', 234)
  }
}
async function main() {
  assert.ok(existsSync('/.dockerenv') && !existsSync('/var/run/docker.sock'))
  assert.deepEqual(
    JSON.parse(ip('-j', 'link', 'show', 'up'))
      .map((i: { ifname: string }) => i.ifname)
      .filter(Boolean),
    ['lo'],
  )
  assert.equal(ip('route', 'show', 'default'), '')
  assert.ok(!ip('rule').includes('32761:'))
  ip('route', 'add', 'local', 'default', 'dev', 'lo', 'table', '100')
  ip('rule', 'add', 'pref', '32756', 'to', '192.168.0.0/16', 'lookup', '110')
  rule('add', 233)
  nft(fixture(233))
  nft('table ip unrelated {\n chain keep { }\n}\n')
  const baseline = [ip('rule'), table(), ip('route', 'show', 'table', '100')]
  const dir = mkdtempSync('/tmp/gateway-')
  const adapter = new KernelLab(dir)
  const original = readFileSync(adapter.path, 'utf8')
  const store = new Journal(dir, Buffer.alloc(32, 1))
  let now = 10
  const engine = new Engine(store, adapter, () => now)
  const who = {
    name: 'lab',
    role: 'publisher' as const,
    peer: 'local',
    connection: 'one',
  }
  const req = (action: string, input = {}) => engine.request(who, action, input)
  for (const fault of ['after-route', 'after-network', 'deadline']) {
    const s = (await req('state')) as GatewayState
    nft(`delete table ip clash\n${table()}\n`, true)
    assert.deepEqual(s.issues, [])
    const draft = (await req('draft', {
      base: s.revision,
      revision: s.draft?.revision ?? '',
      yaml: s.yaml.replace('example.org', 'example.net'),
    })) as { revision: string }
    const plan = (await req('plan', {
      revision: draft.revision,
      experiment: { ...s.network, redirect: 234 },
    })) as GatewayPlan
    assert.deepEqual(plan.errors, [])
    adapter.step = ''
    adapter.fault = fault
    const result = (await req('apply', {
      id: plan.id,
      digest: plan.digest,
      revision: draft.revision,
    })) as { stage: string }
    assert.equal(
      adapter.step,
      fault === 'after-route' ? 'after-route' : 'after-network',
    )
    if (fault === 'deadline') {
      assert.equal(result.stage, 'pending')
      assert.equal((await adapter.inspect()).network.redirect, 234)
      now += 120001
      assert.equal((await engine.recover())?.stage, 'restored')
    } else assert.equal(result.stage, 'restored')
    assert.deepEqual(
      [ip('rule'), table(), ip('route', 'show', 'table', '100')],
      baseline,
    )
    assert.equal(readFileSync(adapter.path, 'utf8'), original)
    assert.ok(
      execFileSync('nft', ['list', 'table', 'ip', 'unrelated'], {
        encoding: 'utf8',
      }).includes('keep'),
    )
    console.log(
      'PASS',
      fault,
      'nft + ip rule + local route + YAML restored, unrelated table intact',
    )
  }
  store.close()
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
