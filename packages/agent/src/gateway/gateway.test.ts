import type {
  GatewayOperation,
  GatewayPlan,
  GatewayState,
  Network,
} from '@metacubexd/config-editor'
import { Buffer } from 'node:buffer'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDocument } from '@metacubexd/config-editor'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Lab, sample, sampleNetwork } from './adapters'
import { Engine } from './engine'
import { compareScripts } from './network'
import { candidate, visible } from './policy'
import { Journal } from './store'

let dir: string, lab: Lab, journal: Journal, engine: Engine, now: number
const key = Buffer.alloc(32, 2)
const actor = {
  role: 'publisher' as const,
  name: 'tester',
  connection: 'initial',
  peer: 'lab',
}
const fresh = { ...actor, connection: 'other' }
const req = (action: string, data = {}) => engine.request(actor, action, data)
const state = () => req('state') as Promise<GatewayState>
async function setup(planData = {}) {
  const s = await state()
  const draft = (await req('draft', {
    base: s.revision,
    revision: s.draft?.revision ?? '',
    yaml: s.yaml.replace('example.org', 'example.net'),
  })) as { revision: string }
  const plan = (await req('plan', {
    revision: draft.revision,
    ...planData,
  })) as GatewayPlan
  return { ...plan, revision: draft.revision }
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcxd-unit-'))
  now = 10000
  lab = new Lab(dir)
  journal = new Journal(dir, key)
  engine = new Engine(journal, lab, () => now)
})
afterEach(() => {
  journal.close()
  rmSync(dir, { force: true, recursive: true })
})

it.each([
  { lookup: 233 },
  { familyTable: 0 },
  { familyPriority: 32762 },
  { outbound: 233 },
  { redirect: 0 },
  { tproxy: 8080 },
  { wgBypass: [] },
  { management: 'eth0' },
  { dns: 53 },
  { privateBypass: false },
  { familyPaths: ['eth0'] },
  { neighbors: null },
])('blocks network conflict %j before writes', async (bad) => {
  const plan = await setup({ experiment: { ...sampleNetwork, ...bad } })
  expect(plan.errors.length).toBeGreaterThan(0)
  expect(plan.id).toBeUndefined()
  await expect(req('apply', plan)).rejects.toThrow()
  expect((await lab.inspect()).raw).toBe(sample)
})
it('only round trips managed values and opaque DNS entries', () => {
  const raw = JSON.stringify({
    ...JSON.parse(sample),
    secret: 'controller-password',
    'proxy-providers': { a: { url: 'https://secret/token' } },
    dns: {
      ...JSON.parse(sample).dns,
      nameserver: ['https://doh.example/hidden'],
    },
    'proxy-groups': [
      {
        name: '出口',
        type: 'select',
        proxies: ['DIRECT'],
        url: 'https://hidden/',
      },
    ],
  })
  const yaml = visible(raw)
  expect(yaml).not.toMatch(/secret|hidden|password/)
  const out = candidate(
    raw,
    yaml.replace('example.org', 'example.net'),
    sampleNetwork,
  )
  expect(out.errors).toEqual([])
  expect(openDocument(out.raw).data.dns).toEqual(JSON.parse(raw).dns)
  expect(openDocument(out.raw).data['proxy-groups']).toEqual(
    JSON.parse(raw)['proxy-groups'],
  )
  expect(() =>
    candidate(raw, `${yaml}\nsecret: injected`, sampleNetwork),
  ).toThrow()
  expect(() => candidate(raw, `${yaml}\nrules: []`, sampleNetwork)).toThrow()
  expect(
    candidate(
      raw,
      yaml.replace('example.org,出口', 'example.org,missing'),
      sampleNetwork,
    ).errors.length,
  ).toBeGreaterThan(0)
})
it('requires matching revisions, role and controller identity', async () => {
  const plan = await setup()
  await expect(
    engine.request({ ...actor, role: 'editor' }, 'apply', plan),
  ).rejects.toThrow()
  await expect(
    req('draft', { revision: 'stale', yaml: '', base: '' }),
  ).rejects.toThrow()
  await expect(req('apply', { ...plan, digest: 'bad' })).rejects.toThrow()
  lab.identity = 'replacement'
  await expect(req('apply', plan)).rejects.toThrow()
  expect((await lab.inspect()).raw).toBe(sample)
})
it('blocks stale plans and missing watchdog', async () => {
  const plan = await setup()
  lab.watchReady = () => false
  await expect(req('apply', plan)).rejects.toThrow()
  lab.watchReady = () => true
  now += 301000
  await expect(req('apply', plan)).rejects.toThrow()
})
it('requires a new connection and matching one-use confirmation', async () => {
  const p = await setup()
  const result = await req('apply', p)
  expect(result).toMatchObject({ stage: 'pending' })
  expect(await req('apply', p)).toEqual(result)
  await expect(req('challenge', p)).rejects.toThrow()
  await expect(
    engine.request({ ...fresh, peer: 'other' }, 'challenge', p),
  ).rejects.toThrow()
  const data = (await engine.request(fresh, 'challenge', p)) as {
    nonce: string
  }
  await expect(
    engine.request(fresh, 'confirm', { ...p, nonce: 'bad' }),
  ).rejects.toThrow()
  expect(
    await engine.request(fresh, 'confirm', { ...p, ...data }),
  ).toMatchObject({ stage: 'confirmed' })
  await expect(
    engine.request(fresh, 'confirm', { ...p, ...data }),
  ).rejects.toThrow()
  now += 120001
  expect(await engine.recover()).toBeUndefined()
  expect((await lab.inspect()).raw).toContain('example.net')
})
it('restores after restart with a separate journal handle', async () => {
  const plan = await setup()
  await req('apply', plan)
  expect(
    readFileSync(join(dir, 'events.db')).includes(Buffer.from('example.org')),
  ).toBe(false)
  journal.close()
  journal = new Journal(dir, key)
  now += 120001
  expect(await new Engine(journal, lab, () => now).recover()).toMatchObject({
    stage: 'restored',
  })
  expect((await lab.inspect()).raw).toBe(sample)
})
it('can recover manually and does not overwrite a third version', async () => {
  const p = await setup()
  await req('apply', p)
  expect(await req('rollback', p)).toMatchObject({ stage: 'restored' })
  const q = await setup()
  await req('apply', q)
  writeFileSync(lab.path, `${sample}\n# third version`)
  expect(await req('rollback', q)).toMatchObject({ stage: 'blocked' })
  expect((await lab.inspect()).raw).toContain('third version')
  await expect(setup()).rejects.toThrow()
})
it.each(['reload', 'after-network', 'probe'])(
  'reverses partial changes after %s',
  async (fault) => {
    const next: Network = { ...sampleNetwork, redirect: 234 }
    const p = await setup({ experiment: next })
    if (fault === 'probe') {
      const original = lab.reload.bind(lab)
      lab.reload = async (raw, s) => {
        await original(raw, s)
        if (!s) lab.fault = 'probe'
      }
    } else lab.fault = fault
    const op = (await req('apply', p)) as GatewayOperation
    expect(op.stage).toBe('restored')
    expect((await lab.inspect()).raw).toBe(sample)
    expect(lab.network).toEqual(sampleNetwork)
  },
)
it('a concurrent writer cannot acquire the same journal', async () => {
  const other = new Journal(dir, key)
  try {
    await journal.exclusive(async () => {
      await expect(other.exclusive(async () => 1)).rejects.toThrow()
    })
  } finally {
    other.close()
  }
})

it('detects script deletions without replaying shell', () => {
  const notes = compareScripts(
    {
      'setup.sh': 'ip rule del from all fwmark 0xe9 lookup 100',
      'down.sh': 'ip rule del from all to 192.168.0.0/16 table 110',
    },
    sampleNetwork,
  )
  expect(notes.join(' ')).toContain('删除家庭查表规则')
  expect(notes.join(' ')).toContain('删除当前透明代理查表规则')
})
it('denies readers the private policy and draft', async () => {
  const reader = { ...actor, role: 'reader' as const }
  expect(await engine.request(reader, 'state')).toMatchObject({
    canPublish: false,
    canEdit: false,
    yaml: '',
  })
  const [topology, concurrent] = await Promise.all([
    engine.request(reader, 'topology'),
    engine.request(reader, 'topology'),
  ])
  expect(topology).toMatchObject({ sampledAt: expect.any(Number) })
  expect(concurrent).toEqual(topology)
  await expect(engine.request(reader, 'draft')).rejects.toThrow()
})
it('keeps unrelated protected values intact during DNS and group edits', () => {
  const view = visible(sample)
  const result = candidate(
    sample,
    view.replace('1.1.1.1', '9.9.9.9').replace('select', 'fallback'),
    sampleNetwork,
  )
  expect(result.changes).toEqual(['proxy-groups', 'dns'])
  expect(openDocument(result.raw).data['tproxy-port']).toBe(7894)
  expect(openDocument(result.raw).data['mixed-port']).toBe(7892)
  expect(() =>
    candidate(
      sample,
      view.replace('nameserver:', 'listen: ":8888"\n  nameserver:'),
      sampleNetwork,
    ),
  ).toThrow()
})

it('blocks selector cycles and resolver loops and validates plain DoH', () => {
  const view = visible(sample)
  expect(() =>
    candidate(sample, view.replace('- DIRECT', '- 出口'), sampleNetwork),
  ).toThrow(/循环/)
  expect(() =>
    candidate(
      sample,
      view.replace('1.1.1.1', 'udp://127.0.0.1:53'),
      sampleNetwork,
    ),
  ).toThrow(/回环/)
  expect(
    candidate(
      sample,
      view.replace('1.1.1.1', 'https://dns.example.org/dns-query'),
      sampleNetwork,
    ).errors,
  ).toEqual([])
})

it('collects transient samples only for state, independently of the approved revision', async () => {
  const inspect = lab.inspect.bind(lab)
  let serial = 0
  lab.inspect = async (details = false) => {
    const snap = await inspect(details)
    if (snap.telemetry) snap.telemetry.sampledAt = ++serial
    return snap
  }
  const a = await state()
  const b = await state()
  expect(a.telemetry?.sampledAt).toBe(1)
  expect(b.telemetry?.sampledAt).toBe(2)
  expect(a.revision).toBe(b.revision)
  expect((await lab.inspect()).telemetry).toBeUndefined()
})

it('lets a read-only host editor validate and discard private drafts without issuing a publish plan', async () => {
  const validate = async () => {
    throw new Error(
      'isolated runtime validation must not start in read-only mode',
    )
  }
  engine = new Engine(
    journal,
    {
      mode: 'read-only',
      inspect: async () => ({
        ...(await lab.inspect()),
        issues: ['发布环境待核实'],
      }),
      validate,
      replace: lab.replace.bind(lab),
      reload: lab.reload.bind(lab),
      verify: lab.verify.bind(lab),
      watchReady: () => true,
    },
    () => now,
  )
  const editor = { ...actor, role: 'editor' as const }
  const reader = { ...actor, role: 'reader' as const }
  const initial = (await engine.request(editor, 'state')) as GatewayState
  expect(initial).toMatchObject({ canEdit: true, canPublish: false })
  const input = {
    base: initial.revision,
    revision: '',
    yaml: initial.yaml.replace('example.org', 'example.net'),
  }
  await expect(engine.request(reader, 'draft', input)).rejects.toThrow()
  const draft = (await engine.request(editor, 'draft', input)) as {
    revision: string
  }
  const plan = (await engine.request(editor, 'plan', {
    revision: draft.revision,
  })) as GatewayPlan
  expect(plan.errors).toEqual([])
  expect(plan.checks).toContain('YAML 与引用')
  expect(plan.warnings).toEqual(['发布环境待核实'])
  expect(plan.id).toBeUndefined()
  await expect(
    engine.request(editor, 'apply', { revision: draft.revision }),
  ).rejects.toThrow('没有发布权限')
  await expect(
    engine.request(editor, 'draft', { discard: true, revision: 'stale' }),
  ).rejects.toThrow()
  await engine.request(editor, 'draft', {
    discard: true,
    revision: draft.revision,
  })
  expect(
    ((await engine.request(editor, 'state')) as GatewayState).draft,
  ).toBeFalsy()
  expect((await lab.inspect()).raw).toBe(sample)
})

it('waits for consecutive independent panel failures before early rollback', async () => {
  class PanelLab extends Lab {
    reachable = true
    async panelReachable() {
      return this.reachable
    }
  }
  const adapter = new PanelLab(dir)
  engine = new Engine(journal, adapter, () => now)
  const plan = await setup()
  expect(await req('apply', plan)).toMatchObject({ stage: 'pending' })
  adapter.reachable = false
  expect(await engine.recover()).toBeUndefined()
  adapter.reachable = true
  expect(await engine.recover()).toBeUndefined()
  adapter.reachable = false
  expect(await engine.recover()).toBeUndefined()
  expect(await engine.recover()).toBeUndefined()
  expect(await engine.recover()).toMatchObject({
    stage: 'restored',
    reason: '连续三次面板探测失败',
  })
  expect((await adapter.inspect()).raw).toBe(sample)
})

it('prevents a policy-mode editor from invoking the runtime validator', async () => {
  const adapter = new Lab(dir)
  adapter.validate = async () => {
    throw new Error('must not start a preflight container')
  }
  engine = new Engine(journal, adapter, () => now)
  const editor = { ...actor, role: 'editor' as const }
  const current = (await engine.request(editor, 'state')) as GatewayState
  const draft = (await engine.request(editor, 'draft', {
    base: current.revision,
    revision: '',
    yaml: current.yaml.replace('example.org', 'example.net'),
  })) as { revision: string }
  const plan = (await engine.request(editor, 'plan', draft)) as GatewayPlan
  expect(plan.errors).toEqual([])
  expect(plan.id).toBeUndefined()
})
