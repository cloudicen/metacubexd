import type {
  GatewayOperation,
  GatewayPlan,
  GatewayState,
  GatewayTelemetry,
  GatewayTopologySample,
  Network,
} from '@metacubexd/config-editor'
import type { Journal } from './store'
import { randomUUID } from 'node:crypto'
import { networkIssues, openDocument } from '@metacubexd/config-editor'
import { candidate, Denied, ensure, sha, visible } from './policy'

export interface Snapshot {
  telemetry?: GatewayTelemetry
  raw: string
  identity: string
  version: string
  network: Network
  fingerprint: string
  selections: Record<string, string>
  scriptNotes?: string[]
  issues: string[]
}
export interface Adapter {
  mode: GatewayState['mode']
  inspect: (includeTelemetry?: boolean) => Promise<Snapshot>
  topology?: () => Promise<GatewayTopologySample>
  validate: (snapshot: Snapshot, yaml: string) => Promise<string[]>
  replace: (identity: string, expected: string, yaml: string) => Promise<void>
  reload: (yaml: string, selections?: Record<string, string>) => Promise<void>
  verify: (yaml: string) => Promise<void>
  // Only the isolated lab implements network mutation.
  experiment?: (before: Network, after: Network) => Promise<void>
  restoreExperiment?: (network: Network) => Promise<void>
  watchReady: () => boolean
  panelReachable?: () => Promise<boolean>
}
export interface Actor {
  name: string
  role: 'reader' | 'editor' | 'publisher' | 'nft'
  peer: string
  connection: string
}
type Draft = NonNullable<GatewayState['draft']>
interface Plan extends GatewayPlan {
  base: string
  raw: string
  revision: string
  experiment?: Network
}
interface Entry {
  op: GatewayOperation
  before: Snapshot
  after: string
  peer: string
  connection: string
  experiment?: Network
  challenge?: string
}
const revision = (s: Snapshot) =>
  sha(
    JSON.stringify([
      s.raw,
      s.identity,
      s.version,
      s.network,
      s.fingerprint,
      s.selections,
    ]),
  )
const active = (e?: Entry) =>
  !!e && ['applying', 'pending', 'restoring', 'blocked'].includes(e.op.stage)
function issues(s: Snapshot) {
  return [...s.issues, ...networkIssues(s.network, openDocument(s.raw).data)]
}

export class Engine {
  private topologySample?: GatewayTopologySample
  private topologyPending?: Promise<GatewayTopologySample>
  private async sampleTopology() {
    ensure(this.adapter.topology, '当前执行器不支持实时拓扑')
    if (
      this.topologySample &&
      Date.now() - this.topologySample.sampledAt < 1000
    )
      return this.topologySample
    if (!this.topologyPending) {
      this.topologyPending = this.adapter
        .topology()
        .then((sample) => {
          this.topologySample = sample
          return sample
        })
        .finally(() => {
          this.topologyPending = undefined
        })
    }
    return this.topologyPending
  }

  constructor(
    private journal: Journal,
    private adapter: Adapter,
    private now = Date.now,
    private timeout = 120000,
  ) {}
  private list() {
    return this.journal.read<Entry[]>('history') ?? []
  }
  private save(e: Entry) {
    const list = this.list().filter((x) => x.op.id !== e.op.id)
    this.journal.write('history', [e, ...list].slice(0, 12))
  }
  private async restore(e: Entry, reason: string) {
    e.op.stage = 'restoring'
    e.op.reason = reason
    this.save(e)
    try {
      const s = e.before
      if (e.experiment) await this.adapter.restoreExperiment!(s.network)
      // compare-and-swap also recognizes the pre-write state after a crash
      await this.adapter.replace(s.identity, e.after, s.raw)
      await this.adapter.reload(s.raw, s.selections)
      await this.adapter.verify(s.raw)
      const live = await this.adapter.inspect()
      ensure(
        live.identity === s.identity &&
          live.raw === s.raw &&
          live.fingerprint === s.fingerprint &&
          Object.entries(s.selections).every(
            ([name, v]) => live.selections[name] === v,
          ) &&
          !issues(live).length,
        '恢复验证失败',
      )
      e.op.stage = 'restored'
    } catch {
      e.op.stage = 'blocked'
      e.op.reason += ' · 恢复出现冲突或复测失败，已停止写入'
    }
    this.save(e)
    return e.op
  }
  private panelProbe?: { id: string; failures: number }
  async recover(force = false) {
    const pending = this.list()[0]
    if (
      !force &&
      pending?.op.stage === 'pending' &&
      this.adapter.panelReachable &&
      this.now() < pending.op.deadline
    ) {
      const reachable = await this.adapter.panelReachable()
      const previous =
        this.panelProbe?.id === pending.op.id ? this.panelProbe.failures : 0
      this.panelProbe = {
        id: pending.op.id,
        failures: reachable ? 0 : previous + 1,
      }
    }
    return this.journal.exclusive(async () => {
      const e = this.list()[0]
      if (!e || !active(e)) return
      if (e.op.stage === 'blocked') return force ? e.op : undefined
      if (force || e.op.stage !== 'pending' || this.now() >= e.op.deadline)
        return this.restore(e, force ? '重新启动' : '未确认或执行中断')
      if (this.panelProbe?.id === e.op.id && this.panelProbe.failures >= 3)
        return this.restore(e, '连续三次面板探测失败')
    })
  }
  private inspectIssues(s: Snapshot) {
    const out = issues(s)
    if (this.adapter.mode === 'policy') {
      const latest = this.list()[0]
      const expected =
        latest?.op.stage === 'confirmed'
          ? sha(latest.after)
          : latest?.op.stage === 'restored'
            ? sha(latest.before.raw)
            : process.env.MCXD_BASE_SHA
      if (!active(latest) && sha(s.raw) !== expected)
        out.push('当前文件与登记的已验证基线不一致')
    }
    return out
  }
  private async check(
    s: Snapshot,
    draft: Draft,
    experiment?: Network,
    draftOnly = false,
  ): Promise<Plan> {
    const plan: Plan = {
      expires: this.now() + 300000,
      changes: [],
      errors: draftOnly ? [] : this.inspectIssues(s),
      warnings: draftOnly ? this.inspectIssues(s) : undefined,
      checks: [],
      raw: '',
      digest: '',
      base: revision(s),
      revision: draft.revision,
      experiment,
    }
    ensure(draft.base === plan.base, '现场已改变，请重新加载后校验')
    ensure(
      !experiment ||
        (this.adapter.mode === 'lab' &&
          this.adapter.experiment &&
          this.adapter.restoreExperiment),
      '不允许网络写入',
    )
    try {
      const result = candidate(s.raw, draft.yaml, experiment ?? s.network)
      plan.errors.push(...result.errors)
      plan.changes = result.changes
      plan.raw = result.raw
      if (!plan.errors.length) {
        plan.checks.push(
          'YAML 与引用',
          'TPROXY 与出站豁免',
          '表 100 / 110 与 WG',
          'DNS 上游',
        )
        if (!draftOnly) {
          plan.checks.push(...(await this.adapter.validate(s, result.raw)))
          plan.digest = sha(JSON.stringify([plan.base, result.raw, experiment]))
          plan.id = randomUUID()
        }
      }
    } catch (error) {
      plan.errors.push(
        error instanceof Denied ? error.message : '内核、网络或依赖校验失败',
      )
    }
    return plan
  }
  async request(
    actor: Actor,
    action: string,
    input: Record<string, unknown> = {},
  ): Promise<unknown> {
    const who = actor.name
    const editor = actor.role === 'editor' || actor.role === 'publisher'
    const publisher =
      actor.role === 'publisher' &&
      this.adapter.mode !== 'read-only' &&
      (this.adapter.mode === 'lab' ||
        actor.peer.replace(/^::ffff:/, '') === process.env.MCXD_ADMIN_IP)
    const draftKey = `draft:${who}`
    const planKey = `plan:${who}`
    if (action === 'topology') return this.sampleTopology()
    if (action === 'status') return this.list().map((e) => e.op)
    if (action === 'state') {
      const s = await this.adapter.inspect(true)
      const state: GatewayState = {
        telemetry: s.telemetry,
        mode: this.adapter.mode,
        identity: s.identity,
        version: s.version,
        revision: revision(s),
        network: s.network,
        scriptNotes: s.scriptNotes ?? [],
        yaml: editor ? visible(s.raw) : '',
        issues: this.inspectIssues(s),
        history: this.list().map((e) => e.op),
        draft: editor ? this.journal.read<Draft>(draftKey) : undefined,
        canEdit: editor,
        canPublish: publisher && this.adapter.watchReady(),
        now: this.now(),
      }
      return state
    }
    ensure(editor, '没有编辑权限')
    return this.journal.exclusive(async () => {
      const nft = this.journal.read<{ stage: string }>('nft-transaction')
      ensure(
        !nft ||
          !['applying', 'pending', 'restoring', 'blocked'].includes(nft.stage),
        'NFT 事务待处理',
      )
      const list = this.list()
      const e = list[0]
      if (action === 'version') {
        const item = list.find((x) => x.op.id === input.id)
        ensure(item, '版本不存在')
        return { yaml: visible(input.before ? item.before.raw : item.after) }
      }
      if (['confirm', 'rollback', 'challenge'].includes(action)) {
        ensure(
          publisher && e && e.op.id === input.id && e.op.stage === 'pending',
          '没有待确认的变更',
        )
        if (action === 'rollback' || this.now() >= e.op.deadline)
          return this.restore(
            e,
            action === 'rollback' ? '手动撤销' : '确认超时',
          )
        ensure(
          e.op.actor === who &&
            actor.peer === e.peer &&
            actor.connection !== e.connection,
          '请从原管理路径重新连接',
        )
        if (action === 'challenge') {
          e.challenge = randomUUID()
          this.save(e)
          return { nonce: e.challenge }
        }
        ensure(
          !!e.challenge && e.challenge === input.nonce,
          '请重新获取确认凭证',
        )
        try {
          await this.adapter.verify(e.after)
          const live = await this.adapter.inspect()
          ensure(
            live.raw === e.after &&
              live.identity === e.before.identity &&
              !issues(live).length &&
              (e.experiment || live.fingerprint === e.before.fingerprint) &&
              this.now() < e.op.deadline,
            '连通性未通过',
          )
        } catch {
          return this.restore(e, '确认时复测未通过')
        }
        e.op.stage = 'confirmed'
        this.save(e)
        this.journal.write(draftKey, null)
        return e.op
      }
      if (action === 'apply' && publisher) {
        const prior = list.find(
          (x) => x.op.id === input.id && x.op.actor === who,
        )
        if (prior) return prior.op
      }
      ensure(!active(e), '请先解决上一笔变更')
      const draft = this.journal.read<Draft>(draftKey)
      if (action === 'draft') {
        if (input.discard === true) {
          ensure(input.revision === draft?.revision, '草稿版本已失效')
          this.journal.write(draftKey, null)
          return null
        }
        ensure(
          input.revision === (draft?.revision ?? '') &&
            typeof input.yaml === 'string' &&
            input.yaml.length <= 512000 &&
            typeof input.base === 'string',
          '草稿冲突或过大',
        )
        const next = {
          revision: randomUUID(),
          yaml: input.yaml,
          base: input.base,
        }
        this.journal.write(draftKey, next)
        return next
      }
      ensure(draft && input.revision === draft.revision, '草稿版本已失效')
      if (action === 'plan') {
        const plan = await this.check(
          await this.adapter.inspect(),
          draft,
          input.experiment as Network | undefined,
          !publisher,
        )
        this.journal.write(planKey, plan)
        const { id, expires, errors, warnings, changes, checks, digest } = plan
        return { id, expires, errors, warnings, changes, checks, digest }
      }
      ensure(action === 'apply' && publisher, '没有发布权限')
      const p = this.journal.read<Plan>(planKey)
      ensure(
        p?.id &&
          p.id === input.id &&
          p.revision === draft.revision &&
          p.expires > this.now() &&
          p.digest === input.digest,
        '发布计划已失效',
      )
      const before = await this.adapter.inspect()
      const checked = await this.check(before, draft, p.experiment)
      ensure(
        checked.id && checked.digest === p.digest && checked.raw === p.raw,
        '复核失败',
      )
      await this.adapter.verify(before.raw)
      ensure(
        revision(await this.adapter.inspect()) === p.base &&
          this.adapter.watchReady() &&
          this.now() < p.expires,
        '现场变化或恢复服务不可用',
      )
      const started = this.now()
      const entry: Entry = {
        before,
        after: p.raw,
        experiment: p.experiment,
        peer: actor.peer,
        connection: actor.connection,
        op: {
          id: p.id,
          actor: who,
          stage: 'applying',
          changes: p.changes,
          started,
          deadline: started + this.timeout,
          reason: '',
        },
      }
      this.save(entry)
      ensure(this.list()[0]?.op.id === p.id, '恢复点不可用')
      try {
        await this.adapter.replace(before.identity, before.raw, p.raw)
        await this.adapter.reload(p.raw)
        if (p.experiment)
          await this.adapter.experiment!(before.network, p.experiment)
        await this.adapter.verify(p.raw)
        const live = await this.adapter.inspect()
        ensure(
          this.now() < entry.op.deadline &&
            live.identity === before.identity &&
            live.raw === p.raw &&
            !issues(live).length &&
            (p.experiment || live.fingerprint === before.fingerprint),
          '生效复测失败',
        )
        entry.op.stage = 'pending'
        this.save(entry)
        return entry.op
      } catch {
        return this.restore(entry, '应用或健康检查失败')
      }
    })
  }
}
