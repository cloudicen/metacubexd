<script setup lang="ts">
import type { GatewayTelemetry, NftHit } from '@metacubexd/config-editor'
import { hitDelta } from '@metacubexd/config-editor'
import { IconChartBar, IconFilter } from '@tabler/icons-vue'

const props = defineProps<{
  data: GatewayTelemetry
  previous?: GatewayTelemetry
}>()
const chain = ref('')
const search = ref('')
const activeOnly = ref(false)
const previous = computed(
  () => new Map(props.previous?.counters.map((row) => [key(row), row])),
)
const span = computed(() =>
  props.previous ? (props.data.sampledAt - props.previous.sampledAt) / 1000 : 0,
)
const chains = computed(() =>
  Array.from(new Set(props.data.counters.map((row) => row.chain))),
)
const rows = computed(() =>
  props.data.counters.map((r, index) => {
    const prior = previous.value.get(key(r))
    const delta = span.value > 0 ? hitDelta(r, prior) : null
    return { ...r, index, delta }
  }),
)
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (!chain.value || chain.value === r.chain) &&
      (!activeOnly.value || (r.delta && r.delta.packets !== '0')) &&
      [r.expression, r.chain, r.handle, label(r)]
        .join(' ')
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
  ),
)
function key(r: NftHit) {
  return `${r.chain}/${r.handle}`
}
function label(r: NftHit) {
  const expr = r.expression
  if (expr.includes('tproxy to')) return '透明代理投递'
  if (expr.includes('socket transparent')) return '透明套接字'
  if (expr.includes('@private_address_set')) return '私网地址豁免'
  if (expr.includes('goto clash_tproxy')) return '转交透明代理链'
  if (expr.includes('meta mark set')) return '设置拦截标记'
  if (expr.startsWith('meta mark')) return '出站标记豁免'
  if (expr.includes('dport 53')) return 'DNS 端口豁免'
  if (expr.includes('sport')) return '源端口豁免'
  if (expr.includes('fib daddr')) return '本地及特殊地址'
  if (expr.includes('oifname')) return '出口接口筛选'
  return '规则计数'
}
function number(v: string) {
  return BigInt(v).toLocaleString('zh-CN')
}
function bytes(v: string) {
  const n = BigInt(v)
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB']
  let factor = 1n
  let i = 0
  while (n >= factor * 1024n && i < units.length - 1) {
    factor *= 1024n
    i++
  }
  return `${i ? (Number((n * 100n) / factor) / 100).toLocaleString('zh-CN') : number(v)} ${units[i]}`
}
</script>
<template>
  <section class="counter-panel">
    <header>
      <h2><IconChartBar :size="19" />ip clash <span>IPv4</span></h2>
      <span class="note"
        >{{ rows.length }} 条计数规则 ·
        {{
          span > 0 ? `与 ${span.toFixed(1)} 秒前比较` : '再次刷新后显示增量'
        }}</span
      >
    </header>
    <div class="tools">
      <button
        class="btn btn-sm"
        :class="{ picked: chain === '' }"
        @click="chain = ''"
      >
        全部
      </button>
      <button
        v-for="c in chains"
        :key="c"
        class="btn btn-sm"
        :class="{ picked: chain === c }"
        @click="chain = c"
      >
        {{ c }}
      </button>
      <label class="flex items-center gap-2"
        ><input
          v-model="activeOnly"
          class="checkbox checkbox-sm"
          type="checkbox"
          :disabled="!span"
        />只看有新增</label
      >
      <label class="input input-sm"
        ><IconFilter :size="15" /><input
          v-model="search"
          placeholder="搜索规则或句柄"
          aria-label="搜索规则或句柄"
      /></label>
    </div>
    <div class="scroll">
      <table v-if="filtered.length" class="table">
        <thead>
          <tr>
            <th>链 / 句柄</th>
            <th>匹配与动作</th>
            <th>累计包数</th>
            <th>累计字节</th>
            <th>新增包数</th>
            <th>新增字节</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in filtered" :key="row.index" :data-hit="key(row)">
            <td>
              <b>{{ row.chain }}</b>
              <small v-if="row.handle">#{{ row.handle }}</small>
            </td>
            <td>
              <b>{{ label(row) }}</b
              ><code>{{ row.expression }}</code>
            </td>
            <td>{{ number(row.packets) }}</td>
            <td :title="`${number(row.bytes)} B`">{{ bytes(row.bytes) }}</td>
            <td :class="{ gain: row.delta && row.delta.packets !== '0' }">
              {{ row.delta ? `+${number(row.delta.packets)}` : '—' }}
            </td>
            <td :title="row.delta ? `${number(row.delta.bytes)} B` : ''">
              {{ row.delta ? `+${bytes(row.delta.bytes)}` : '—' }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else>
        {{ rows.length ? '没有匹配的计数规则' : '未读到带计数器的规则' }}
      </p>
    </div>
    <p class="note">
      同一数据包可能命中多条规则。首份样本、计数回退、句柄或规则变化时不计算增量。悬停字节值查看精确计数。
    </p>
  </section>
</template>
<style scoped>
.counter-panel {
  padding: 22px;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  background: white;
  min-width: 0;
}
header,
h2,
.tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
h2 {
  font-size: 17px;
  font-weight: 650;
}
h2 svg {
  color: #096e64;
}
.note,
small,
h2 span {
  font-size: 12px;
  color: #536b78;
  font-weight: 400;
}
.tools {
  margin: 18px 0;
  font-size: 13px;
  gap: 7px;
}
.tools .picked {
  background: #096e64;
  border-color: #096e64;
  color: white;
}
.tools .input {
  width: 205px;
  margin-left: auto;
}
.tools label {
  margin-left: 10px;
}
.scroll {
  overflow: auto;
  margin: 8px 0 14px;
}
table {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
thead {
  background: #f4f7f9;
}
th,
td {
  white-space: nowrap;
  padding: 11px;
}
th:nth-child(n + 3),
td:nth-child(n + 3) {
  text-align: right;
}
td:nth-child(2) {
  white-space: normal;
  min-width: 240px;
  max-width: 390px;
}
code {
  display: block;
  color: #566f7c;
  overflow-wrap: anywhere;
  font-size: 12px;
  margin-top: 3px;
}
.gain {
  color: #057962;
  font-weight: 600;
}
@media (max-width: 640px) {
  .counter-panel {
    padding: 14px;
  }
  .tools .input {
    width: 100%;
  }
  .tools label {
    margin-left: 0;
  }
}
</style>
