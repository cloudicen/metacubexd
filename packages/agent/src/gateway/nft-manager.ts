import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Actor } from './engine'
import type { Journal } from './store'
import { ensure, sha } from './policy'

const exec = promisify(execFile)
const families = ['inet', 'ip', 'ip6', 'bridge', 'arp', 'netdev']
export interface NftKey {
  family: string
  name: string
}
interface Table extends NftKey {
  text: string
  enabled: boolean
  managed: boolean
  persistentEnabled?: boolean
  base: string
}
interface Plan {
  id: string
  actor: string
  key: NftKey
  before: string | null
  after: string | null
  definition: string
  expires: number
  bootId?: string
}
interface Transaction extends Plan {
  stage:
    'applying' | 'pending' | 'restoring' | 'confirmed' | 'restored' | 'blocked'
  deadline: number
  connection: string
  peer: string
  reason?: string
  applied?: string | null
}

export function tableKey(key: NftKey) {
  ensure(
    families.includes(key.family) &&
      /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(key.name),
    '无效表名或地址族',
  )
  return `${key.family} ${key.name}`
}
const own = (key: NftKey) =>
  key.name.startsWith('mcxd_user_') && key.name.length > 10
// One complete table declaration is the only permitted text input. Reject
// preprocessing and additional top-level commands, including after a closing brace.
export function validateTable(key: NftKey, text: string) {
  tableKey(key)
  ensure(own(key), '仅管理 mcxd_user_ 开头的专用表')
  ensure(
    typeof text === 'string' && text.length > 0 && text.length <= 128_000,
    '规则文本为空或过大',
  )
  const tokens =
    text
      .match(/"(?:\\.|[^"\\])*"|#[^\n]*|[{};]|[^\s{};"#]+/g)
      ?.filter((t) => !t.startsWith('#')) ?? []
  ensure(
    tokens[0] === 'table' &&
      tokens[1] === key.family &&
      tokens[2] === key.name &&
      tokens[3] === '{',
    '必须是选定表的完整 table 定义',
  )
  let depth = 0
  for (let i = 3; i < tokens.length; i++) {
    const token = tokens[i]!
    ensure(
      !['include', 'define', 'undefine', 'redefine'].includes(token) &&
        !token.startsWith('$'),
      '禁止预处理指令或外部引用',
    )
    if (token === '{') depth++
    if (token === '}') {
      depth--
      ensure(
        depth >= 0 && (depth !== 0 || i === tokens.length - 1),
        '仅允许一个表定义',
      )
    }
  }
  ensure(depth === 0 && tokens.at(-1) === '}', '表定义括号不完整')
}

export interface NftBackend {
  list(): Promise<NftKey[]>
  read(key: NftKey): Promise<string | null>
  check(key: NftKey, before: string | null, after: string | null): Promise<void>
  apply(key: NftKey, before: string | null, after: string | null): Promise<void>
}

export class HostNft implements NftBackend {
  private async run(args: string[], input?: string) {
    // nft reads batch text from stdin via a private pipe (never shell-expanded).
    if (input !== undefined) {
      const { spawn } = await import('node:child_process')
      return new Promise<string>((resolve, reject) => {
        const p = spawn('nft', args, { stdio: ['pipe', 'pipe', 'pipe'] })
        let out = '',
          err = ''
        const timer = setTimeout(() => p.kill('SIGKILL'), 10_000)
        p.stdout.on('data', (x) => {
          out += x
          if (out.length > 4_000_000) p.kill('SIGKILL')
        })
        p.stderr.on('data', (x) => {
          if (err.length < 8000) err += x
        })
        p.stdin.on('error', () => {})
        p.on('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        p.on('close', (code) => {
          clearTimeout(timer)
          if (code === 0) resolve(out)
          else reject(new Error(err.slice(0, 1000) || 'nft 执行失败或超时'))
        })
        p.stdin.end(input)
      })
    }
    return (
      await exec('nft', args, { timeout: 10000, maxBuffer: 4 * 1024 * 1024 })
    ).stdout
  }
  async list(): Promise<NftKey[]> {
    const result = JSON.parse(await this.run(['-j', 'list', 'tables']))
    return result.nftables.flatMap((entry: { table?: NftKey }) =>
      entry.table
        ? [{ family: entry.table.family, name: entry.table.name }]
        : [],
    )
  }
  async read(key: NftKey) {
    if (
      !(await this.list()).some(
        (t) => t.family === key.family && t.name === key.name,
      )
    )
      return null
    return (
      await this.run(['-n', '-s', 'list', 'table', key.family, key.name])
    ).trim()
  }
  private batch(key: NftKey, before: string | null, after: string | null) {
    ensure(own(key), '仅允许管理专用表')
    if (after) validateTable(key, after)
    return (
      [
        before !== null ? `delete table ${tableKey(key)}` : '',
        after ? `create table ${tableKey(key)}` : '',
        after ?? '',
      ]
        .filter(Boolean)
        .join('\n') + '\n'
    )
  }
  async check(key: NftKey, before: string | null, after: string | null) {
    try {
      await this.run(['-c', '-f', '-'], this.batch(key, before, after))
    } catch (error) {
      ensure(
        false,
        'nft 语法校验未通过 · ' +
          (error instanceof Error ? error.message : String(error)).slice(
            0,
            900,
          ),
      )
    }
  }
  async apply(key: NftKey, before: string | null, after: string | null) {
    ensure((await this.read(key)) === before, '规则表已被其他操作修改')
    await this.run(['-f', '-'], this.batch(key, before, after))
  }
}

export class LabNft implements NftBackend {
  constructor(private journal: Journal) {}
  private all() {
    return this.journal.read<Record<string, string>>('nft-lab') ?? {}
  }
  async list() {
    return Object.keys(this.all()).map((k) => {
      const [family, name] = k.split(' ')
      return { family: family!, name: name! }
    })
  }
  async read(key: NftKey) {
    return this.all()[tableKey(key)] ?? null
  }
  async check(key: NftKey, _before: string | null, after: string | null) {
    if (after) validateTable(key, after)
  }
  async apply(key: NftKey, before: string | null, after: string | null) {
    ensure((await this.read(key)) === before, '规则表已被修改')
    const all = this.all()
    if (after === null) delete all[tableKey(key)]
    else all[tableKey(key)] = after
    this.journal.write('nft-lab', all)
  }
}

interface Definition {
  text: string
  base: string
  enabled?: boolean
}
interface Startup {
  bootId: string
  stage: 'restoring' | 'ready' | 'failed'
  failures: string[]
}

export class NftManager {
  constructor(
    private journal: Journal,
    private backend: NftBackend,
    private ready: () => boolean,
    private enabled: boolean,
    private lab = false,
    private now = Date.now,
    private timeout = 120000,
    private bootId = 'lab',
  ) {}
  private current() {
    return this.journal.read<Transaction>('nft-transaction')
  }
  private definitions() {
    return (
      this.journal.read<Record<string, Definition>>('nft-definitions') ?? {}
    )
  }
  private startupStatus() {
    const status = this.journal.read<Startup>('nft-startup')
    return status?.bootId === this.bootId
      ? status
      : { bootId: this.bootId, stage: 'restoring' as const, failures: [] }
  }
  private startupReady() {
    return this.startupStatus().stage === 'ready'
  }
  private busy(t?: Transaction) {
    return (
      t && ['applying', 'pending', 'restoring', 'blocked'].includes(t.stage)
    )
  }
  private put(t: Transaction) {
    this.journal.write('nft-transaction', t)
    return t
  }
  private writable(actor: Actor) {
    return (
      this.enabled &&
      (this.lab ? actor.role === 'publisher' : actor.role === 'nft') &&
      this.ready() &&
      this.startupReady()
    )
  }
  private async restore(t: Transaction, reason: string) {
    this.put({ ...t, stage: 'restoring', reason })
    try {
      const current = await this.backend.read(t.key)
      if (current !== t.before)
        await this.backend.apply(t.key, current, t.before)
      ensure((await this.backend.read(t.key)) === t.before, '回滚复核失败')
      return this.put({ ...t, stage: 'restored', reason })
    } catch {
      return this.put({
        ...t,
        stage: 'blocked',
        reason: '回滚失败，请通过独立管理通道检查',
      })
    }
  }
  // Reconcile only once per kernel boot, using the confirmed definitions.
  // A failed restore is retried by the watchdog, including if an interface
  // needed by a rule is created later during boot.
  async startup() {
    if (!this.enabled || this.startupReady()) return
    await this.journal.exclusive(async () => {
      if (this.startupReady()) return
      const status: Startup = {
        bootId: this.bootId,
        stage: 'restoring',
        failures: [],
      }
      this.journal.write('nft-startup', status)
      const t = this.current()
      if (t && this.busy(t)) {
        const restored = await this.restore(t, '宿主机重启，撤销未确认事务')
        if (restored.stage === 'blocked') {
          status.failures.push(tableKey(t.key) + ' 未确认事务回滚失败')
        }
      }
      if (!status.failures.length) {
        const definitions = this.definitions()
        for (const [id, definition] of Object.entries(definitions)) {
          const [family, name] = id.split(' ')
          const key = { family: family!, name: name! }
          try {
            validateTable(key, definition.text)
            // Legacy definitions encoded disabled state as the hash of an
            // absent table. Migrate this to an explicit persisted flag.
            const enabled = definition.enabled ?? definition.base !== sha('')
            const current = await this.backend.read(key)
            const desired = enabled ? definition.text : null
            if (
              enabled
                ? sha(current ?? '') !== definition.base || current === null
                : current !== null
            ) {
              await this.backend.check(key, current, desired)
              await this.backend.apply(key, current, desired)
            }
            const actual = await this.backend.read(key)
            ensure((actual !== null) === enabled, '启动恢复复核失败')
            definitions[id] = {
              text: definition.text,
              enabled,
              base: sha(actual ?? ''),
            }
            this.journal.write('nft-definitions', definitions)
          } catch {
            status.failures.push(id + ' 恢复失败，等待重试')
          }
        }
      }
      status.stage = status.failures.length ? 'failed' : 'ready'
      this.journal.write('nft-startup', status)
    })
  }
  async recover(force = false) {
    return this.journal.exclusive(async () => {
      const t = this.current()
      if (
        t &&
        this.busy(t) &&
        (t.stage !== 'blocked' || force) &&
        (force || t.stage !== 'pending' || this.now() >= t.deadline)
      )
        return this.restore(t, '未在期限内取得 WebUI 新连接确认')
    })
  }
  async request(actor: Actor, action: string, input: Record<string, unknown>) {
    if (action === 'nftstate') {
      const definitions = this.definitions()
      const tables: Table[] = []
      for (const key of await this.backend.list()) {
        const text = await this.backend.read(key)
        const definition = definitions[key.family + ' ' + key.name]
        if (text !== null)
          tables.push({
            ...key,
            text: definition?.base === sha(text) ? definition.text : text,
            enabled: true,
            managed: own(key),
            persistentEnabled: definition
              ? (definition.enabled ?? definition.base !== sha(''))
              : undefined,
            base: sha(text),
          })
      }
      for (const [key, definition] of Object.entries(definitions))
        if (!tables.some((t) => t.family + ' ' + t.name === key)) {
          const [family, name] = key.split(' ')
          tables.push({
            family: family!,
            name: name!,
            text: definition.text,
            enabled: false,
            managed: true,
            persistentEnabled:
              definition.enabled ?? definition.base !== sha(''),
            base: sha(''),
          })
        }
      return {
        tables,
        emptyBase: sha(''),
        canManage: this.writable(actor),
        transaction: this.current() ?? null,
        startup: this.enabled ? this.startupStatus() : null,
        now: this.now(),
      }
    }
    ensure(this.writable(actor), 'NFT 规则管理需要独立授权和在线回滚服务')
    return this.journal.exclusive(async () => {
      const t = this.current()
      if (action === 'nftconfirm' || action === 'nftrollback') {
        ensure(
          (t?.stage === 'pending' ||
            (action === 'nftrollback' && t?.stage === 'blocked')) &&
            t.actor === actor.name &&
            t.id === input.id,
          '没有待确认事务',
        )
        if (action === 'nftrollback') return this.restore(t, '手动回滚')
        ensure(
          t.connection !== actor.connection &&
            t.peer === actor.peer &&
            this.now() < t.deadline,
          '需要同一管理端的新 WebUI 请求并在期限内确认',
        )
        const current = await this.backend.read(t.key)
        if (t.applied !== current) return this.restore(t, '规则表状态复测失败')
        if (this.now() >= t.deadline) return this.restore(t, '确认超时')
        const defs = this.definitions()
        defs[tableKey(t.key)] = {
          text: t.definition,
          enabled: t.after !== null,
          base: sha(current ?? ''),
        }
        const confirmed: Transaction = { ...t, stage: 'confirmed' }
        this.journal.writeMany({
          'nft-definitions': defs,
          'nft-transaction': confirmed,
        })
        return confirmed
      }
      ensure(!this.busy(t), '先处理待确认的 NFT 事务')
      const policy =
        this.journal.read<{ op: { stage: string } }[]>('history')?.[0]
      ensure(
        !policy ||
          !['applying', 'pending', 'restoring', 'blocked'].includes(
            policy.op.stage,
          ),
        '策略事务待处理',
      )
      if (action === 'nftplan') {
        const key = {
          family: String(input.family ?? ''),
          name: String(input.name ?? ''),
        }
        const definition = String(input.text ?? '')
        validateTable(key, definition)
        const before = await this.backend.read(key)
        ensure(input.base === sha(before ?? ''), '规则表已变化，请刷新')
        const after = input.enabled === false ? null : definition
        await this.backend.check(key, before, definition)
        if (before !== null && after === null)
          await this.backend.check(key, before, null)
        const plan: Plan = {
          id: randomUUID(),
          actor: actor.name,
          key,
          before,
          after,
          definition,
          expires: this.now() + 120000,
          bootId: this.bootId,
        }
        this.journal.write('nft-plan:' + actor.name, plan)
        return { id: plan.id, expires: plan.expires }
      }
      ensure(action === 'nftapply', '未知 NFT 操作')
      const plan = this.journal.read<Plan>('nft-plan:' + actor.name)
      ensure(
        plan &&
          plan.id === input.id &&
          plan.expires > this.now() &&
          plan.bootId === this.bootId,
        '校验计划已过期',
      )
      ensure(
        (await this.backend.read(plan.key)) === plan.before,
        '现场发生变化',
      )
      await this.backend.check(plan.key, plan.before, plan.definition)
      if (plan.before !== null && plan.after === null)
        await this.backend.check(plan.key, plan.before, null)
      ensure(this.ready(), '回滚服务不可用')
      const tx: Transaction = {
        ...plan,
        stage: 'applying',
        deadline: this.now() + this.timeout,
        connection: actor.connection,
        peer: actor.peer,
      }
      this.put(tx)
      try {
        if (plan.before !== null || plan.after !== null)
          await this.backend.apply(plan.key, plan.before, plan.after)
        const applied = await this.backend.read(plan.key)
        ensure((applied === null) === (plan.after === null), '应用复测失败')
        return this.put({ ...tx, applied, stage: 'pending' })
      } catch {
        return this.restore(tx, '规则应用失败')
      }
    })
  }
}
