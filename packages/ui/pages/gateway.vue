<script setup lang="ts">
import type {
  ConfigObject,
  GatewayOperation,
  GatewayPlan,
  GatewayState,
  GatewayTopologySample,
} from '@metacubexd/config-editor'
import {
  openDocument,
  replaceDocumentData,
  tracePath,
} from '@metacubexd/config-editor'
import {
  IconActivity,
  IconAdjustments,
  IconArrowRight,
  IconChartBar,
  IconCheck,
  IconCircleFilled,
  IconClock,
  IconHistory,
  IconLayoutDashboard,
  IconLock,
  IconLogout,
  IconNetwork,
  IconPlus,
  IconRefresh,
  IconRoute,
  IconShieldCheck,
  IconTrash,
} from '@tabler/icons-vue'

definePageMeta({ layout: false })
useHead({ title: '网关管理' })
const Monaco = defineAsyncComponent(
  () => import('~/components/MonacoYamlEditor.client.vue'),
)
const nav = [
  ['网络总览', IconLayoutDashboard],
  ['策略编辑', IconAdjustments],
  ['选路检查', IconRoute],
  ['变更中心', IconHistory],
  ['站点状态', IconNetwork],
  ['nft 规则管理', IconChartBar],
  ['实时拓扑', IconNetwork],
] as const
const sections = ['分流规则', '代理分组', 'DNS 策略', 'YAML']
const stageLabel = {
  pending: '等待确认',
  applying: '正在应用',
  confirmed: '已确认',
  restoring: '恢复中',
  restored: '已恢复',
  blocked: '恢复受阻',
}
const state = shallowRef<GatewayState>()
const topology = shallowRef<GatewayTopologySample>()
const previousTopology = shallowRef<GatewayTopologySample>()
const topologyError = ref('')
const topologyPaused = ref(false)
let topologyPending = false
let topologySession = 0
let topologyFinished = false
const tab = ref(0)
const section = ref(0)
const busy = ref(false)
const token = ref('')
const error = ref('')
const message = ref('')
const plan = shallowRef<GatewayPlan>()
const yaml = ref('')
const base = ref('')
const now = ref(Date.now())
const history = ref<GatewayOperation[]>([])
const n = computed(() => state.value!.network)
const current = computed(() => history.value[0])
const locked = computed(
  () =>
    !!current.value &&
    ['pending', 'applying', 'restoring', 'blocked'].includes(
      current.value.stage,
    ),
)
const dirty = computed(
  () => yaml.value !== (state.value?.draft?.yaml ?? state.value?.yaml),
)
const source = ref<'wg' | 'host' | 'mihomo' | 'family'>('host')
const port = ref(443)
const protocol = ref('TCP')
const path = computed(() =>
  tracePath(n.value, source.value, protocol.value, port.value),
)
const at = (time: number) =>
  new Date(time).toLocaleString('zh-CN', { hour12: false })
const seconds = computed(() =>
  Math.max(0, Math.ceil(((current.value?.deadline ?? 0) - now.value) / 1000)),
)
const visual = computed(() => {
  try {
    const data = openDocument(yaml.value).data
    if (
      Array.isArray(data.rules) &&
      Array.isArray(data['proxy-groups']) &&
      data.dns &&
      typeof data.dns === 'object' &&
      !Array.isArray(data.dns) &&
      data['proxy-groups'].every((g) => g && typeof g === 'object')
    )
      return data as {
        rules: string[]
        'proxy-groups': ConfigObject[]
        dns: ConfigObject
      }
  } catch {}
  return null
})
function edit(fn: (data: NonNullable<typeof visual.value>) => void) {
  if (!visual.value) return
  const data = structuredClone(visual.value)
  fn(data)
  yaml.value = replaceDocumentData(yaml.value, data).yaml
}
function value(e: Event) {
  return (e.target as HTMLInputElement).value
}
function lines(e: Event) {
  return value(e)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}
function move(i: number, delta: number) {
  edit((data) => {
    const [item] = data.rules.splice(i, 1)
    if (item) data.rules.splice(i + delta, 0, item)
  })
}
const servers = [
  'nameserver',
  'default-nameserver',
  'fallback',
  'proxy-server-nameserver',
  'direct-nameserver',
]
function dnsList(k: string) {
  const a = visual.value?.dns[k]
  return Array.isArray(a) ? a.join('\n') : String(a ?? '')
}
function setServers(k: string, e: Event) {
  edit((d) => {
    const a = lines(e)
    if (a.length) d.dns[k] = a
    else delete d.dns[k]
  })
}
function setFakeIpMode(event: Event) {
  const mode = value(event)
  edit(({ dns }) => {
    if (mode) dns['fake-ip-filter-mode'] = mode
    else delete dns['fake-ip-filter-mode']
  })
}
function addDomain() {
  const name = domain.value.trim()
  if (!name || !resolver.value) return
  edit((d) => {
    d.dns['nameserver-policy'] = {
      ...(d.dns['nameserver-policy'] as ConfigObject),
      [name]: resolver.value,
    }
  })
  domain.value = ''
  resolver.value = ''
}
const domain = ref('')
const resolver = ref('')
const domains = computed(() =>
  Object.entries(
    (visual.value?.dns['nameserver-policy'] ?? {}) as ConfigObject,
  ),
)
async function api<T>(action: string, data = {}): Promise<T> {
  const res = await fetch(`/api/control/gateway/${action}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token.value}`,
    },
    body: JSON.stringify(data),
    cache: 'no-store',
    redirect: 'error',
  })
  const body = await res.json()
  if (!res.ok) throw new Error(body.error || '管理接口不可用')
  return body
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败'
  } finally {
    busy.value = false
  }
}
let offset = 0
async function load(restore = true) {
  const s = await api<GatewayState>('state')
  offset = s.now - Date.now()
  now.value = s.now
  state.value = s
  history.value = s.history
  yaml.value = restore && s.draft ? s.draft.yaml : s.yaml
  base.value = restore && s.draft ? s.draft.base : s.revision
  plan.value = undefined
}
async function refreshTopology() {
  if (
    topologyPending ||
    topologyFinished ||
    tab.value !== 6 ||
    !state.value ||
    topologyPaused.value ||
    document.hidden
  )
    return
  topologyPending = true
  const session = topologySession
  try {
    const next = await api<GatewayTopologySample>('topology')
    if (session !== topologySession || topologyFinished || !state.value) return
    if (topology.value?.sampledAt !== next.sampledAt) {
      previousTopology.value = topology.value
      topology.value = next
    }
    topologyError.value = ''
  } catch (e) {
    if (session === topologySession && state.value)
      topologyError.value = e instanceof Error ? e.message : '实时采样失败'
  } finally {
    topologyPending = false
  }
}
watch([tab, topologyPaused], () => {
  if (tab.value === 6 && !topologyPaused.value) void refreshTopology()
})
function logout() {
  topologySession++
  topology.value = undefined
  previousTopology.value = undefined
  topologyError.value = ''
  topologyPaused.value = false
  token.value = ''
  state.value = undefined
  yaml.value = ''
  history.value = []
  tab.value = 0
  section.value = 0
  error.value = ''
  plan.value = undefined
  domain.value = ''
  resolver.value = ''
}
function reset() {
  yaml.value = state.value!.yaml
  base.value = state.value!.revision
  plan.value = undefined
}
async function save() {
  const s = state.value!
  const draft = await api<NonNullable<GatewayState['draft']>>('draft', {
    base: base.value,
    yaml: yaml.value,
    revision: s.draft?.revision ?? '',
  })
  state.value = { ...s, draft }
  message.value = '草稿已保存，运行配置未改变'
}
async function discardDraft() {
  const s = state.value!
  if (!s.draft || !window.confirm('丢弃已保存的草稿并载入现网？')) return
  await api('draft', { revision: s.draft.revision, discard: true })
  state.value = { ...s, draft: undefined }
  reset()
}
async function preview() {
  await save()
  plan.value = await api<GatewayPlan>('plan', {
    revision: state.value!.draft!.revision,
  })
  tab.value = 3
}
async function apply() {
  const p = plan.value!
  if (
    !window.confirm('确认应用这份策略？健康检查通过后仍需在倒计时结束前确认。')
  )
    return
  await api('apply', {
    id: p.id,
    digest: p.digest,
    revision: state.value!.draft!.revision,
  })
  plan.value = undefined
  history.value = await api('status')
  await load(false)
}
async function finish(confirm: boolean) {
  const id = current.value!.id
  if (confirm) {
    const { nonce } = await api<{ nonce: string }>('challenge', { id })
    await api('confirm', { id, nonce })
  } else await api('rollback', { id })
  history.value = await api('status')
  await load(false)
}
async function version(id: string, before: boolean) {
  const item = await api<{ yaml: string }>('version', { id, before })
  yaml.value = item.yaml
  base.value = state.value!.revision
  section.value = 3
  tab.value = 1
}
watch(yaml, () => {
  plan.value = undefined
  message.value = ''
})
let timer: ReturnType<typeof setInterval>
let topologyTimer: ReturnType<typeof setInterval>
onMounted(() => {
  topologyFinished = false
  topologyTimer = setInterval(() => void refreshTopology(), 2000)
  timer = setInterval(() => {
    now.value = Date.now() + offset
    if (locked.value && !busy.value && current.value?.stage !== 'blocked') {
      api<GatewayOperation[]>('status')
        .then((list) => {
          if (!state.value || busy.value) return
          history.value = list
          if (!locked.value) void run(() => load(false))
        })
        .catch(() => {
          error.value = '连接中断，独立恢复计时器仍在运行。请重新连接查看结果。'
        })
    }
  }, 1000)
})
onUnmounted(() => {
  topologyFinished = true
  clearInterval(timer)
  clearInterval(topologyTimer)
})
</script>

<template>
  <div class="gw min-h-screen bg-base-200 text-base-content" data-theme="light">
    <header class="border-b border-base-300 bg-base-100">
      <div class="wrap flex h-16 items-center gap-3">
        <span class="brand"><IconNetwork :size="22" /></span
        ><b class="text-lg tracking-tight">MetaCubeXD</b>
        <span class="divider mx-0 divider-horizontal"></span
        ><span class="text-sm opacity-65">网关管理</span>
        <template v-if="state">
          <span
            class="ml-auto badge"
            :class="state.mode === 'lab' ? 'badge-warning' : 'badge-outline'"
            >{{
              state.mode === 'lab'
                ? '本地模拟'
                : state.mode === 'policy'
                  ? '策略管理'
                  : '只读接入'
            }}</span
          >
          <button
            class="btn btn-square btn-ghost btn-sm"
            title="刷新实况"
            :disabled="busy || dirty"
            @click="run(() => load())"
          >
            <IconRefresh :size="18" />
          </button>
          <button
            class="btn btn-square btn-ghost btn-sm"
            title="退出"
            :disabled="busy"
            @click="logout"
          >
            <IconLogout :size="18" />
          </button>
        </template>
      </div>
    </header>
    <form
      v-if="!state"
      class="box mx-auto mt-24 max-w-sm"
      @submit.prevent="run(() => load())"
    >
      <IconLock class="mb-4 text-teal-700" :size="30" />
      <h1>连接网关</h1>
      <p class="my-3 text-sm opacity-70">
        使用网关操作员令牌登录。令牌只保留在当前页面内存中。
      </p>
      <input
        v-model="token"
        type="password"
        class="input w-full"
        autocomplete="off"
        placeholder="操作员令牌"
        aria-label="操作员令牌"
        required
      />
      <p v-if="error" role="alert" class="mt-2 text-error">{{ error }}</p>
      <button class="primary btn mt-5 w-full" :disabled="busy">
        {{ busy ? '正在连接…' : '登录' }} <IconArrowRight :size="17" />
      </button>
    </form>
    <main v-else class="wrap pb-12">
      <nav class="mt-3 mb-6 flex gap-5 overflow-x-auto">
        <button
          v-for="([name, icon], i) in nav"
          :key="name"
          :class="{ active: tab === i }"
          @click="tab = i"
        >
          <component :is="icon" :size="17" />{{ name }}
        </button>
      </nav>
      <div v-if="error" role="alert" class="mb-4 alert alert-error">
        {{ error }}
      </div>
      <div v-if="message" class="mb-4 alert">{{ message }}</div>
      <div
        v-if="locked && current"
        class="mb-4 alert flex flex-wrap items-center alert-warning"
      >
        <IconClock /><b>{{ stageLabel[current.stage] }}</b
        ><span>{{ current.reason || '超时将自动恢复上一个版本' }}</span>
        <template v-if="current.stage === 'pending'"
          ><b class="font-mono text-lg">{{ seconds }}s</b>
          <button
            class="btn ml-auto btn-sm"
            :disabled="busy"
            @click="run(() => finish(false))"
          >
            立即回滚
          </button>
          <button
            class="primary btn btn-sm"
            :disabled="busy || !seconds"
            @click="run(() => finish(true))"
          >
            确认连通并保留
          </button></template
        >
      </div>
      <div v-else-if="current?.stage === 'restored'" class="mb-4 alert">
        已恢复上一版本 · {{ current.reason }}
      </div>
      <div class="mb-5 flex flex-wrap items-center gap-3">
        <h1>{{ nav[tab]?.[0] }}</h1>
        <span class="font-mono text-xs opacity-60"
          >#{{ state.revision.slice(0, 10) }}</span
        >
        <span
          v-if="[0, 2, 4].includes(tab) && state.telemetry"
          class="text-xs opacity-70"
          >采样于 {{ at(state.telemetry.sampledAt)
          }}{{ dirty ? ' · 请先保存草稿再刷新' : '' }}</span
        >
        <template v-if="state.canEdit && !locked">
          <button v-if="tab === 0" class="primary btn ml-auto" @click="tab = 1">
            编辑策略 <IconArrowRight :size="16" />
          </button>
          <div v-if="tab === 1" class="ml-auto flex flex-wrap gap-2">
            <button class="btn btn-ghost" :disabled="busy" @click="reset">
              载入现网
            </button>
            <button
              v-if="state.draft"
              class="btn btn-ghost"
              :disabled="busy"
              @click="run(discardDraft)"
            >
              丢弃草稿
            </button>
            <button class="btn" :disabled="busy" @click="run(save)">
              保存草稿
            </button>
            <button
              class="primary btn"
              :disabled="busy || base !== state.revision"
              @click="run(preview)"
            >
              <IconShieldCheck :size="18" />{{
                state.mode === 'read-only' ? '校验草稿' : '联合校验'
              }}
            </button>
          </div>
        </template>
      </div>
      <div v-if="tab === 0" class="grid gap-4 md:grid-cols-3">
        <section class="box">
          <h2><IconActivity />Mihomo</h2>
          <strong>{{ state.version }}</strong>
          <p>clash-meta · {{ state.identity.slice(0, 12) }}</p>
        </section>
        <section class="box">
          <h2><IconRoute />透明代理</h2>
          <strong>TCP / UDP · {{ n.tproxy || '—' }}</strong>
          <p>
            mark {{ n.redirect }} → 表 {{ n.lookup }} · 出站豁免
            {{ n.outbound }}
          </p>
        </section>
        <section class="box">
          <h2><IconNetwork />站点互联</h2>
          <strong>{{ n.neighbors ?? '—' }} / 2 家庭链路</strong>
          <p>
            管理回程 {{ n.management || '未知' }} · 家庭表 {{ n.familyTable }}
          </p>
        </section>
        <section class="box md:col-span-2">
          <h2>转发路径</h2>
          <div
            v-for="line in [
              ['WG 入站', 'prerouting', `TPROXY :${n.tproxy}`],
              ['本机出站', `output · ${n.redirect}`, `表 ${n.lookup}`],
              ['两家互访', `表 ${n.familyTable}`, n.familyPaths.join(' ⇄ ')],
              ['客户端 DNS', 'AdGuard :53', `Mihomo :${n.dns}`],
            ]"
            :key="line[0]"
            class="flow"
          >
            <template v-for="(item, i) in line" :key="i"
              ><IconArrowRight v-if="i" :size="16" class="opacity-40" /><span>{{
                item
              }}</span></template
            >
          </div>
          <p>仅展示 IPv4 主机配置与选路，未验证家庭终端和境外出口。</p>
        </section>
        <section class="box">
          <h2>发布条件</h2>
          <p v-for="issue in state.issues" :key="issue" class="text-error">
            {{ issue }}
          </p>
          <p
            v-if="!state.issues.length"
            class="flex items-center gap-2 text-teal-700"
          >
            <IconCheck :size="17" />已通过结构检查
          </p>
          <p>
            <IconCircleFilled
              :size="9"
              class="mr-2 inline"
              :class="state.canPublish ? 'text-teal-600' : 'text-amber-600'"
            />{{
              state.canPublish
                ? '有发布权限，恢复进程在线'
                : state.canEdit && state.mode === 'read-only'
                  ? '可编辑并校验草稿，现网发布关闭'
                  : '发布权限不足或恢复进程离线'
            }}
          </p>
          <p>nftables 与策略路由仅供检查</p>
          <p v-if="state.mode === 'lab'">
            所有数据来自本地测试样本。确认或回退不会触及真实网关。
          </p>
        </section>
      </div>
      <section v-if="tab === 1" class="box">
        <div v-if="!state.canEdit">当前为只读账号。</div>
        <template v-else>
          <div v-if="base !== state.revision" class="mb-4 alert alert-warning">
            草稿所依据的版本已过期，请先备份草稿，再载入现网。
          </div>
          <div class="mb-4 flex flex-wrap gap-2">
            <button
              v-for="(name, i) in sections"
              :key="name"
              class="btn btn-sm"
              :class="section === i ? 'primary' : 'btn-ghost'"
              @click="section = i"
            >
              {{ name }}
            </button>
          </div>
          <p class="mb-3">
            只编辑授权字段。带 sealed-
            前缀的值由服务端保管。未改动的基础配置、订阅和密钥将保留。
          </p>
          <Monaco
            v-if="section === 3"
            v-model="yaml"
            :read-only="busy || locked"
          />
          <p v-else-if="!visual" class="text-error">
            草稿结构不完整，请在 YAML 中修正。
          </p>
          <fieldset
            v-else
            :disabled="busy || locked"
            class="grid min-w-0 gap-3"
          >
            <template v-if="section === 0">
              <div
                v-for="(rule, i) in visual.rules"
                :key="i"
                class="flex items-center gap-1"
              >
                <span class="w-6 text-xs opacity-60">{{ i + 1 }}</span>
                <input
                  class="input w-full min-w-0 font-mono"
                  :aria-label="`规则 ${i + 1}`"
                  :value="rule"
                  @change="edit((d) => (d.rules[i] = value($event)))"
                />
                <button
                  class="btn btn-ghost btn-sm"
                  title="上移"
                  :disabled="!i"
                  @click="move(i, -1)"
                >
                  ↑
                </button>
                <button
                  class="btn btn-ghost btn-sm"
                  title="下移"
                  :disabled="i === visual.rules.length - 1"
                  @click="move(i, 1)"
                >
                  ↓
                </button>
                <button
                  class="btn btn-ghost btn-sm"
                  title="删除规则"
                  @click="edit((d) => d.rules.splice(i, 1))"
                >
                  <IconTrash :size="16" />
                </button>
              </div>
              <button
                class="btn justify-self-start"
                @click="
                  edit((d) =>
                    d.rules.splice(
                      Math.max(d.rules.length - 1, 0),
                      0,
                      'DOMAIN-SUFFIX,example.net,DIRECT',
                    ),
                  )
                "
              >
                <IconPlus :size="16" />添加规则
              </button>
            </template>
            <template v-if="section === 1">
              <div
                v-for="(g, i) in visual['proxy-groups']"
                :key="i"
                class="grid gap-3 border-b border-base-300 pb-4 md:grid-cols-4"
              >
                <label
                  >组名<input
                    class="input w-full"
                    :value="g.name"
                    @change="
                      edit((d) => (d['proxy-groups'][i]!.name = value($event)))
                    "
                /></label>
                <label
                  >类型<select
                    class="select w-full"
                    :value="g.type"
                    @change="
                      edit((d) => (d['proxy-groups'][i]!.type = value($event)))
                    "
                  >
                    <option
                      v-for="v in [
                        'select',
                        'url-test',
                        'fallback',
                        'load-balance',
                        'relay',
                      ]"
                      :key="v"
                    >
                      {{ v }}
                    </option>
                  </select></label
                >
                <label
                  >节点或组名，每行一个<textarea
                    class="textarea w-full"
                    :value="
                      Array.isArray(g.proxies) ? g.proxies.join('\n') : ''
                    "
                    @change="
                      edit(
                        (d) => (d['proxy-groups'][i]!.proxies = lines($event)),
                      )
                    "
                  />
                </label>
                <div class="flex gap-2">
                  <label class="grow"
                    >订阅引用，每行一个<textarea
                      class="textarea w-full"
                      :value="Array.isArray(g.use) ? g.use.join('\n') : ''"
                      @change="
                        edit((d) => (d['proxy-groups'][i]!.use = lines($event)))
                      "
                    />
                  </label>
                  <button
                    class="btn btn-ghost btn-sm"
                    title="删除分组"
                    @click="edit((d) => d['proxy-groups'].splice(i, 1))"
                  >
                    <IconTrash :size="16" />
                  </button>
                </div>
              </div>
              <button
                class="btn justify-self-start"
                @click="
                  edit((d) =>
                    d['proxy-groups'].push({
                      name: '新分组',
                      type: 'select',
                      proxies: ['DIRECT'],
                    }),
                  )
                "
              >
                添加代理组
              </button>
            </template>
            <template v-if="section === 2">
              <div class="grid gap-3 md:grid-cols-2">
                <label v-for="k in servers" :key="k"
                  >{{ k
                  }}<textarea
                    class="textarea w-full"
                    :value="dnsList(k)"
                    placeholder="每行一个地址"
                    @change="setServers(k, $event)"
                  />
                </label>
              </div>
              <div class="grid gap-3 md:grid-cols-2">
                <label>
                  fake-ip-filter-mode
                  <select
                    class="select w-full"
                    :value="visual.dns['fake-ip-filter-mode'] ?? ''"
                    @change="setFakeIpMode"
                  >
                    <option value="">默认</option>
                    <option value="blacklist">blacklist</option>
                    <option value="whitelist">whitelist</option>
                    <option value="rule">rule</option>
                  </select>
                </label>
                <label>
                  fake-ip-filter
                  <textarea
                    class="textarea w-full"
                    :value="dnsList('fake-ip-filter')"
                    placeholder="每行一个域名或规则"
                    @change="setServers('fake-ip-filter', $event)"
                  />
                </label>
              </div>
              <h2>按域名指定解析器</h2>
              <div
                v-for="[key, item] in domains"
                :key="key"
                class="flex items-center gap-3"
              >
                <code class="w-1/3 break-all">{{ key }}</code>
                <textarea
                  class="textarea grow"
                  :value="
                    Array.isArray(item) ? item.join('\n') : String(item ?? '')
                  "
                  @change="
                    edit(
                      (d) =>
                        ((d.dns['nameserver-policy'] as ConfigObject)[key] =
                          lines($event)),
                    )
                  "
                />
                <button
                  class="btn btn-ghost"
                  title="删除策略"
                  @click="
                    edit(
                      (d) =>
                        delete (d.dns['nameserver-policy'] as ConfigObject)[
                          key
                        ],
                    )
                  "
                >
                  <IconTrash :size="16" />
                </button>
              </div>
              <div class="flex flex-wrap gap-2">
                <input
                  v-model="domain"
                  class="input"
                  placeholder="+.example.org"
                /><input
                  v-model="resolver"
                  class="input"
                  placeholder="解析器地址"
                /><button class="btn" @click="addDomain">添加策略</button>
              </div>
            </template>
          </fieldset>
        </template>
      </section>
      <section v-if="tab === 6" class="grid gap-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-sm opacity-70" role="status">
            {{
              topologyError
                ? `采样异常 · ${topologyError}`
                : topology
                  ? (topologyPaused ? '已暂停 · ' : '每 2 秒采样 · ') +
                    at(topology.sampledAt)
                  : '等待拓扑采样'
            }}
          </div>
          <button class="btn btn-sm" @click="topologyPaused = !topologyPaused">
            {{ topologyPaused ? '继续实时采样' : '暂停实时采样' }}
          </button>
        </div>
        <GatewayTopology
          :data="topology"
          :previous="previousTopology"
          :network="state.network"
          :paused="topologyPaused"
          :error="topologyError"
        />
      </section>
      <GatewayLinks
        v-if="tab === 4 && state.telemetry"
        :data="state.telemetry"
      />
      <GatewayNftManager v-if="tab === 5" :request="api" />
      <section v-if="[2, 4].includes(tab) && !state.telemetry" class="box">
        未获取到详细采样，请确认执行器版本后刷新。
      </section>
      <div v-if="tab === 2" class="grid gap-4">
        <GatewayRoutes
          v-if="state.telemetry"
          :paths="state.telemetry.paths"
          :lab="state.mode === 'lab'"
        />
        <section class="box overflow-x-auto">
          <h2>策略路由 · IPv4</h2>
          <table class="table">
            <thead>
              <tr>
                <th>优先级</th>
                <th>选择器</th>
                <th>路由表</th>
                <th>目标</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{{ n.familyPriority }}</td>
                <td>192.168.0.0/16</td>
                <td>{{ n.familyTable }}</td>
                <td>{{ n.familyPaths.join(' / ') }}</td>
              </tr>
              <tr>
                <td>{{ n.proxyPriority }}</td>
                <td>fwmark {{ n.redirect }}</td>
                <td>{{ n.lookup }}</td>
                <td>local default dev {{ n.localDevice }}</td>
              </tr>
            </tbody>
          </table>
          <p>ip clash · {{ n.chains.join(' / ') }}</p>
          <p>
            WireGuard 监听 {{ n.wgPorts.join(' / ') }} · UDP 源端口豁免
            {{ n.wgBypass.join(' / ') }}
          </p>
        </section>
        <section class="box">
          <h2>旧脚本核对</h2>
          <p v-for="note in state.scriptNotes" :key="note">{{ note }}</p>
          <p>仅比较受支持的定义与删除操作，未执行或修改原脚本。</p>
        </section>
        <section class="box">
          <h2>典型路径推演</h2>
          <div class="flex flex-wrap gap-2">
            <select v-model="source" class="select w-44">
              <option value="host">本机公网出站</option>
              <option value="wg">WG 公网转发</option>
              <option value="family">家庭互访</option>
              <option value="mihomo">内核出站</option>
            </select>
            <select v-model="protocol" class="select w-28">
              <option>TCP</option>
              <option>UDP</option></select
            ><input
              v-model.number="port"
              class="input w-28"
              type="number"
              min="1"
              max="65535"
              aria-label="目的端口"
            />
          </div>
          <div class="my-5 font-mono text-teal-700">{{ path.join(' → ') }}</div>
          <p>
            按当前配置推演普通新连接，假设未命中额外端口或地址豁免。未发送测试数据包。
          </p>
        </section>
      </div>
      <div v-if="tab === 3" class="grid gap-4">
        <section v-if="plan" class="box">
          <h2>
            {{
              plan.errors.length
                ? '校验未通过'
                : state.mode === 'read-only'
                  ? '草稿静态校验通过'
                  : '联合校验通过'
            }}
          </h2>
          <p v-if="state.mode === 'read-only'">
            草稿校验使用采集到的现网状态。发布预检和应用按钮在发布模式下可用。
          </p>
          <p v-for="msg in plan.errors" :key="msg" class="text-error">
            {{ msg }}
          </p>
          <div
            v-if="plan.warnings?.length"
            class="my-2 rounded border border-warning/40 p-3 text-sm"
          >
            <strong>发布环境提示</strong>
            <p v-for="warning in plan.warnings" :key="warning">{{ warning }}</p>
          </div>
          <p>{{ plan.checks.join(' · ') }}</p>
          <p>
            变更字段 {{ plan.changes.join(' / ') || '无' }} · 保持 nft
            和策略路由不变
          </p>
          <div class="my-4 grid gap-2 md:grid-cols-2">
            <div
              v-for="(text, i) in [state.yaml, yaml]"
              :key="i"
              class="min-w-0"
            >
              <b>{{ i ? '候选版本' : '当前版本' }}</b>
              <pre>{{ text }}</pre>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <button class="btn" @click="tab = 1">返回编辑</button>
            <button
              v-if="state.mode !== 'read-only'"
              class="primary btn"
              :disabled="
                busy ||
                !plan.id ||
                !state.canPublish ||
                locked ||
                now >= plan.expires
              "
              @click="run(apply)"
            >
              应用并等待确认
            </button>
            <small v-if="plan.id"
              >有效至 {{ at(plan.expires) }} ·
              {{ plan.digest.slice(0, 12) }}</small
            >
          </div>
        </section>
        <section class="box">
          <h2>最近变更</h2>
          <p v-if="!history.length">尚未发布策略。</p>
          <div
            v-for="op in history"
            :key="op.id"
            class="flex flex-wrap items-center gap-3 border-t border-base-200 py-4"
          >
            <span class="badge badge-outline">{{ stageLabel[op.stage] }}</span>
            <span>{{ at(op.started) }} · {{ op.actor }}</span
            ><code>{{ op.changes.join(' / ') }}</code
            ><span>{{ op.reason }}</span>
            <div v-if="state.canEdit && !locked" class="ml-auto flex gap-1">
              <button
                class="btn btn-sm"
                :disabled="busy || dirty"
                @click="run(() => version(op.id, true))"
              >
                载入变更前草稿
              </button>
              <button
                class="btn btn-sm"
                :disabled="busy || dirty"
                @click="run(() => version(op.id, false))"
              >
                载入候选草稿
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  </div>
</template>
<style scoped>
.gw {
  height: 100dvh;
  overflow-y: auto;
  font-size: 14px;
  color: #162b36;
  background: #f4f7f9;
  line-height: 1.55;
}
.wrap {
  width: min(1160px, 94%);
  margin-inline: auto;
}
.brand {
  display: grid;
  place-items: center;
  color: white;
  background: #0b766b;
  border-radius: 10px;
  width: 36px;
  height: 36px;
}
.primary {
  background: #096e64;
  color: white;
  border: 1px solid #096e64;
  box-shadow: none;
}
.primary:hover {
  background: #08564e;
}
.primary:disabled {
  opacity: 0.45;
}
nav button {
  white-space: nowrap;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 14px 0;
  border-bottom: 2px solid transparent;
  color: #58707b;
  cursor: pointer;
}
nav .active {
  color: #096e64;
  font-weight: 650;
  border-color: #096e64;
}
.box {
  min-width: 0;
  background: white;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 2px 4px #253b4904;
}
h1 {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.5px;
}
h2 {
  font-weight: 650;
  font-size: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
}
h2 svg {
  color: #0b766b;
  width: 20px;
}
strong {
  font-size: 22px;
  display: block;
  letter-spacing: -0.5px;
}
.box p {
  font-size: 13px;
  margin-top: 9px;
  overflow-wrap: anywhere;
}
.box p:not(.text-error) {
  color: #536b78;
}
.flow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  border-bottom: 1px solid #eef2f4;
  padding: 14px 0;
}
.flow span {
  flex: 1;
  text-align: center;
  overflow-wrap: anywhere;
}
.flow span:first-child {
  text-align: left;
  font-weight: 550;
}
.flow span:last-child {
  text-align: right;
  color: #096e64;
}
label {
  display: grid;
  gap: 6px;
  font-size: 13px;
  color: #456;
}
pre {
  max-height: 340px;
  overflow: auto;
  border-radius: 8px;
  padding: 14px;
  background: #f3f6f8;
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  .box {
    padding: 14px;
  }
  .gw {
    font-size: 13px;
  }
  nav {
    gap: 16px;
  }
  nav svg {
    display: none;
  }
}
</style>
