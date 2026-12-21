<script setup lang="ts">
type Table = {
  family: string
  name: string
  text: string
  enabled: boolean
  managed: boolean
  persistentEnabled?: boolean
  base: string
}
type Operation = {
  id: string
  stage: string
  deadline: number
  reason?: string
}
type State = {
  tables: Table[]
  emptyBase: string
  now: number
  canManage: boolean
  transaction: Operation | null
  startup?: {
    stage: 'restoring' | 'ready' | 'failed'
    failures: string[]
  } | null
}
type Chain = {
  name: string
  hook: string
  type: string
  priority: number
  policy: string
  rules: string[]
}
const props = defineProps<{
  request: <T>(action: string, data?: Record<string, unknown>) => Promise<T>
}>()
const state = shallowRef<State>()
const selected = ref<Table>()
const family = ref('inet')
const name = ref('mcxd_user_')
const text = ref('')
const enabled = ref(true)
const mode = ref<'visual' | 'text'>('visual')
const chains = ref<Chain[]>([])
const ruleBuilder = reactive({
  chain: 0,
  direction: 'iifname',
  interface: '',
  protocol: '',
  port: '',
  verdict: 'accept',
  count: true,
})
function insertCommonRule() {
  if (!chains.value[ruleBuilder.chain]) return
  const pieces: string[] = []
  if (ruleBuilder.interface) {
    if (!/^[\w.:-]{1,15}$/.test(ruleBuilder.interface)) {
      error.value = '接口名称格式不受支持'
      return
    }
    pieces.push(ruleBuilder.direction, JSON.stringify(ruleBuilder.interface))
  }
  if (ruleBuilder.port) {
    if (
      !['tcp', 'udp'].includes(ruleBuilder.protocol) ||
      !/^\d+$/.test(ruleBuilder.port) ||
      Number(ruleBuilder.port) < 1 ||
      Number(ruleBuilder.port) > 65535
    ) {
      error.value = '请选择 TCP 或 UDP，并输入合法端口'
      return
    }
    pieces.push(ruleBuilder.protocol, 'dport', ruleBuilder.port)
  } else if (ruleBuilder.protocol)
    pieces.push('meta', 'l4proto', ruleBuilder.protocol)
  if (ruleBuilder.count) pieces.push('counter')
  if (ruleBuilder.verdict) pieces.push(ruleBuilder.verdict)
  if (!pieces.length) return
  chains.value[ruleBuilder.chain]!.rules.push(pieces.join(' '))
  renderVisual()
}
function toggleRule(chain: Chain, index: number) {
  const rule = chain.rules[index]!
  chain.rules[index] = rule.startsWith('# mcxd-disabled: ')
    ? rule.slice('# mcxd-disabled: '.length)
    : '# mcxd-disabled: ' + rule
  renderVisual()
}
const plan = ref<{ id: string; expires: number }>()
const error = ref('')
const notice = ref('')
const busy = ref(false)
const now = ref(Date.now())
let offset = 0
const tx = computed(() => state.value?.transaction)
const pending = computed(
  () =>
    tx.value &&
    ['applying', 'pending', 'restoring', 'blocked'].includes(tx.value.stage),
)
const editable = computed(
  () =>
    state.value?.canManage &&
    (!selected.value || selected.value.managed) &&
    !pending.value,
)
const remaining = computed(() =>
  Math.max(0, Math.ceil(((tx.value?.deadline ?? 0) - now.value) / 1000)),
)
const simple = computed(() => chains.value.length > 0)
function parseVisual(raw: string) {
  const result: Chain[] = []
  const outer = raw.match(/^\s*table\s+\w+\s+\w+\s*\{([\s\S]*)\}\s*$/)
  if (!outer) return []
  let body = outer[1]!.trim()
  while (body) {
    const match = body.match(/^chain\s+([\w.-]+)\s*\{([\s\S]*?)\}\s*/)
    if (!match || match[2]!.includes('{')) return []
    const lines = match[2]!
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    const chain: Chain = {
      name: match[1]!,
      hook: '',
      type: 'filter',
      priority: 0,
      policy: 'accept',
      rules: [],
    }
    const header = lines[0]?.match(
      /^type (filter|nat|route) hook (\w+) priority (-?\d+|filter|srcnat|dstnat);\s*policy (accept|drop);$/,
    )
    if (header) {
      chain.type = header[1]!
      chain.hook = header[2]!
      chain.priority = Number(
        header[3] === 'filter'
          ? 0
          : header[3] === 'srcnat'
            ? 100
            : header[3] === 'dstnat'
              ? -100
              : header[3],
      )
      chain.policy = header[4]!
      lines.shift()
    } else if (lines[0]?.startsWith('type ')) return []
    chain.rules = lines
    result.push(chain)
    body = body.slice(match[0].length).trim()
  }
  return result
}
function renderVisual() {
  text.value = `table ${family.value} ${name.value} {\n${chains.value
    .map(
      (c) =>
        `  chain ${c.name} {\n${c.hook ? `    type ${c.type} hook ${c.hook} priority ${c.priority}; policy ${c.policy};\n` : ''}${c.rules
          .filter(Boolean)
          .map((r) => '    ' + r)
          .join('\n')}\n  }`,
    )
    .join('\n')}\n}`
  plan.value = undefined
}
function addChain() {
  chains.value.push({
    name: 'chain_' + (chains.value.length + 1),
    hook: 'input',
    type: 'filter',
    priority: 100,
    policy: 'accept',
    rules: ['counter'],
  })
  renderVisual()
}
function removeChain(index: number) {
  chains.value.splice(index, 1)
  renderVisual()
}
function removeRule(chain: Chain, index: number) {
  chain.rules.splice(index, 1)
  renderVisual()
}
function addRule(chain: Chain) {
  chain.rules.push('counter')
  renderVisual()
}
function create() {
  selected.value = undefined
  family.value = 'inet'
  name.value = 'mcxd_user_'
  enabled.value = true
  chains.value = []
  mode.value = 'visual'
  addChain()
}
function choose(table: Table) {
  selected.value = table
  family.value = table.family
  name.value = table.name
  text.value = table.text
  enabled.value = table.enabled
  chains.value = parseVisual(table.text)
  mode.value = simple.value ? 'visual' : 'text'
  plan.value = undefined
}
function setMode(value: 'visual' | 'text') {
  if (value === 'visual') {
    chains.value = parseVisual(text.value)
    if (!chains.value.length) {
      error.value = '此表包含复杂集合或链声明，请保留文本方式编辑。'
      return
    }
  }
  mode.value = value
  error.value = ''
}
async function load() {
  state.value = await props.request<State>('nftstate')
  offset = state.value.now - Date.now()
  now.value = Date.now() + offset
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
async function refresh() {
  await load()
  if (selected.value) {
    const found = state.value?.tables.find(
      (t) =>
        t.family === selected.value?.family && t.name === selected.value?.name,
    )
    if (found) choose(found)
  }
}
async function check() {
  if (!editable.value) return
  plan.value = await props.request('nftplan', {
    family: family.value,
    name: name.value,
    text: text.value,
    enabled: enabled.value,
    base: selected.value?.base ?? state.value?.emptyBase,
  })
  notice.value = '语法校验通过，等待应用。'
}
async function apply() {
  if (
    !plan.value ||
    !window.confirm(
      '应用完整表定义？请在倒计时内通过此网页确认，否则自动恢复。',
    )
  )
    return
  await props.request('nftapply', { id: plan.value.id })
  plan.value = undefined
  await load()
}
async function decide(confirm: boolean) {
  if (!tx.value) return
  await props.request(confirm ? 'nftconfirm' : 'nftrollback', {
    id: tx.value.id,
  })
  await refresh()
}
watch([text, enabled, family, name], () => {
  plan.value = undefined
})
let timer: ReturnType<typeof setInterval>
onMounted(() => {
  void run(async () => {
    await load()
    create()
  })
  timer = setInterval(() => {
    now.value = Date.now() + offset
    if (
      (pending.value ||
        (state.value?.startup && state.value.startup.stage !== 'ready')) &&
      !busy.value
    )
      void load().catch(() => {
        error.value = '管理连接暂时中断，独立恢复服务仍在执行。'
      })
  }, 2000)
})
onUnmounted(() => clearInterval(timer))
</script>
<template>
  <section class="grid gap-4">
    <div class="rounded-xl border border-base-300 bg-base-100 p-5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-semibold">nftables 表管理</h2>
        <button class="btn btn-sm" :disabled="busy" @click="run(refresh)">
          刷新现场
        </button>
      </div>
      <p class="mt-2 text-sm opacity-70">
        新建独立的 mcxd_user_ 表。系统、Docker、Clash
        和观察器表保留只读查看。启用应用表定义，禁用暂存定义并从内核删除该表。
      </p>
      <div v-if="state && !state.canManage" class="my-3 alert alert-warning">
        当前未取得 NFT 写入授权或独立回滚服务未就绪。
      </div>
      <div v-if="state?.startup" class="my-2 text-sm">
        <span v-if="state.startup.stage === 'ready'"
          >启动恢复已就绪 · 已确认的启用表将在服务器重启后自动恢复。</span
        >
        <div v-else class="alert alert-warning">
          <div>
            {{
              state.startup.stage === 'failed'
                ? '启动恢复未完成，后台将自动重试。'
                : '正在恢复已确认规则。'
            }}
            <div v-for="failure in state.startup.failures" :key="failure">
              {{ failure }}
            </div>
          </div>
        </div>
      </div>
      <div v-if="tx && pending" class="my-3 alert flex flex-wrap alert-warning">
        <span
          >{{ tx.stage }} · {{ remaining }} 秒 ·
          {{ tx.reason || '通过新 WebUI 请求确认连通性' }}</span
        >
        <button
          v-if="tx.stage === 'pending'"
          class="btn btn-primary btn-sm"
          :disabled="busy || !state?.canManage"
          @click="run(() => decide(true))"
        >
          确认保留
        </button>
        <button
          v-if="tx.stage === 'pending' || tx.stage === 'blocked'"
          class="btn btn-sm"
          :disabled="busy || !state?.canManage"
          @click="run(() => decide(false))"
        >
          立即回滚
        </button>
      </div>
      <div v-if="tx && !pending" class="my-2 text-sm">
        最近事务 {{ tx.stage }} {{ tx.reason }}
      </div>
      <div v-if="error" role="alert" class="my-3 alert alert-error">
        {{ error }}
      </div>
      <div v-if="notice" class="my-3 alert">{{ notice }}</div>
      <div class="mt-4 grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
        <aside class="flex flex-col gap-2">
          <button
            class="btn btn-outline btn-sm"
            :disabled="!!pending"
            @click="create"
          >
            ＋ 新建表
          </button>
          <button
            v-for="t in state?.tables"
            :key="t.family + ' ' + t.name"
            :class="[
              'btn h-auto justify-start py-2 text-left btn-sm',
              selected?.name === t.name && selected?.family === t.family
                ? 'btn-active'
                : 'btn-ghost',
            ]"
            @click="choose(t)"
          >
            <span class="flex-1 truncate">{{ t.family }} {{ t.name }}</span
            ><span
              class="badge badge-xs"
              :class="t.enabled ? 'badge-success' : ''"
              >{{ t.enabled ? '启用' : '禁用' }}</span
            >
          </button>
        </aside>
        <div class="min-w-0">
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <select
              v-model="family"
              aria-label="表地址族"
              class="select select-sm"
              :disabled="!!selected || !editable"
              @change="mode === 'visual' && renderVisual()"
            >
              <option
                v-for="f in ['inet', 'ip', 'ip6', 'bridge', 'arp', 'netdev']"
                :key="f"
              >
                {{ f }}
              </option>
            </select>
            <input
              v-model="name"
              aria-label="表名"
              class="input flex-1 input-sm"
              :disabled="!!selected || !editable"
              @input="mode === 'visual' && renderVisual()"
            />
            <label class="flex items-center gap-2"
              ><input
                v-model="enabled"
                type="checkbox"
                class="toggle toggle-sm"
                :disabled="!editable"
              />启用</label
            >
          </div>
          <div class="join mb-3">
            <button
              class="btn join-item btn-sm"
              :class="mode === 'visual' ? 'btn-active' : ''"
              @click="setMode('visual')"
            >
              UI 编辑</button
            ><button
              class="btn join-item btn-sm"
              :class="mode === 'text' ? 'btn-active' : ''"
              @click="setMode('text')"
            >
              文本编辑
            </button>
          </div>
          <textarea
            v-if="mode === 'text'"
            v-model="text"
            aria-label="NFT 表文本"
            class="textarea-bordered textarea min-h-96 w-full font-mono text-sm"
            :readonly="!editable"
          />
          <fieldset v-else :disabled="!editable" class="grid gap-3">
            <div class="grid gap-2 rounded-lg border bg-base-200 p-3">
              <strong>常用规则构建器</strong>
              <div class="flex flex-wrap gap-2">
                <select
                  v-model.number="ruleBuilder.chain"
                  class="select select-sm"
                  aria-label="目标链"
                >
                  <option v-for="(c, i) in chains" :key="i" :value="i">
                    {{ c.name }}
                  </option>
                </select>
                <select
                  v-model="ruleBuilder.direction"
                  class="select select-sm"
                  aria-label="接口方向"
                >
                  <option value="iifname">入接口</option>
                  <option value="oifname">出接口</option>
                </select>
                <input
                  v-model="ruleBuilder.interface"
                  class="input w-28 input-sm"
                  placeholder="接口（可选）"
                  aria-label="匹配接口"
                />
                <select
                  v-model="ruleBuilder.protocol"
                  class="select select-sm"
                  aria-label="协议"
                >
                  <option value="">任意协议</option>
                  <option>tcp</option>
                  <option>udp</option>
                </select>
                <input
                  v-model="ruleBuilder.port"
                  class="input w-24 input-sm"
                  placeholder="目的端口"
                  aria-label="目的端口"
                />
                <select
                  v-model="ruleBuilder.verdict"
                  class="select select-sm"
                  aria-label="规则动作"
                >
                  <option>accept</option>
                  <option>drop</option>
                  <option>reject</option>
                  <option value="">仅计数</option>
                </select>
                <label class="flex items-center gap-1"
                  ><input
                    v-model="ruleBuilder.count"
                    type="checkbox"
                    class="checkbox checkbox-sm"
                  />counter</label
                >
                <button class="btn btn-sm" @click="insertCommonRule">
                  添加到链
                </button>
              </div>
            </div>

            <div
              v-for="(chain, i) in chains"
              :key="i"
              class="grid gap-2 rounded-lg border p-3"
            >
              <div class="flex flex-wrap gap-2">
                <input
                  v-model="chain.name"
                  aria-label="链名"
                  class="input w-32 input-sm"
                  @input="renderVisual"
                />
                <select
                  v-model="chain.hook"
                  class="select select-sm"
                  aria-label="Hook"
                  @change="renderVisual"
                >
                  <option value="">普通链</option>
                  <option
                    v-for="h in [
                      'input',
                      'output',
                      'forward',
                      'prerouting',
                      'postrouting',
                    ]"
                    :key="h"
                  >
                    {{ h }}
                  </option>
                </select>
                <template v-if="chain.hook"
                  ><select
                    v-model="chain.type"
                    class="select select-sm"
                    aria-label="链类型"
                    @change="renderVisual"
                  >
                    <option>filter</option>
                    <option>nat</option>
                    <option>route</option></select
                  ><input
                    v-model.number="chain.priority"
                    class="input w-24 input-sm"
                    type="number"
                    aria-label="优先级"
                    @input="renderVisual"
                  /><select
                    v-model="chain.policy"
                    class="select select-sm"
                    aria-label="策略"
                    @change="renderVisual"
                  >
                    <option>accept</option>
                    <option>drop</option>
                  </select></template
                >
                <button
                  class="btn btn-ghost btn-sm"
                  @click="removeChain(i)"
                >
                  删除链
                </button>
              </div>
              <div v-for="(_, r) in chain.rules" :key="r" class="flex gap-2">
                <button
                  class="btn btn-ghost btn-sm"
                  @click="toggleRule(chain, r)"
                >
                  {{
                    chain.rules[r]?.startsWith('# mcxd-disabled: ')
                      ? '启用'
                      : '禁用'
                  }}
                </button>
                <input
                  v-model="chain.rules[r]"
                  class="input flex-1 font-mono input-sm"
                  :aria-label="'规则 ' + (r + 1)"
                  placeholder="tcp dport 443 counter accept"
                  @input="renderVisual"
                /><button
                  class="btn btn-ghost btn-sm"
                  @click="removeRule(chain, r)"
                >
                  删除
                </button>
              </div>
              <button
                class="btn justify-self-start btn-outline btn-sm"
                @click="addRule(chain)"
              >
                ＋ 添加规则
              </button>
            </div>
            <button
              class="btn justify-self-start btn-outline btn-sm"
              @click="addChain"
            >
              ＋ 添加链
            </button>
          </fieldset>
          <div class="mt-4 flex flex-wrap gap-2">
            <button
              class="btn btn-primary btn-sm"
              :disabled="busy || !editable"
              @click="run(check)"
            >
              校验表规则</button
            ><button
              class="btn btn-sm btn-warning"
              :disabled="busy || !plan || !editable"
              @click="run(apply)"
            >
              应用并等待确认
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
