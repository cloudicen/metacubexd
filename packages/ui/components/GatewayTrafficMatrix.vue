<script setup lang="ts">
import type {
  GatewayTopologySample,
  TopologyFlowCounter,
} from '@metacubexd/config-editor'

type Kind = TopologyFlowCounter['category']
type Family = TopologyFlowCounter['family']
const props = defineProps<{
  data?: GatewayTopologySample
  previous?: GatewayTopologySample
}>()
const matrix = computed(() => props.data?.matrix)
const kinds = [
  ['forward', '转发'],
  ['input', '本地入站'],
  ['output', '本地出站'],
  ['tproxy', 'TPROXY'],
  ['redirected_output', '本机重定向 (诊断)'],
] as const
const kind = ref<Kind>('forward')
const family = ref<Family>('ipv4')
const activeOnly = ref(false)
const search = ref('')
const picked = ref('')
watch([kind, family], () => {
  picked.value = ''
})
const elapsed = computed(() =>
  props.data &&
  props.previous &&
  matrix.value?.epoch === props.previous.matrix?.epoch
    ? (props.data.sampledAt - props.previous.sampledAt) / 1000
    : 0,
)
function diff(next: string, old: string | undefined) {
  if (old == null || elapsed.value <= 0) return null
  try {
    const count = BigInt(next) - BigInt(old)
    return count >= 0n ? count : null
  } catch {
    return null
  }
}
function formatBytes(value: bigint | number | string | null) {
  if (value == null) return '—'
  let size = Number(value)
  if (!Number.isFinite(size) || size < 0) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size.toFixed(unit ? 1 : 0)} ${units[unit]}`
}
function speed(value: number | null) {
  return value == null ? '—' : `${formatBytes(value)}/s`
}
function packetCount(value: string | bigint | null) {
  return value == null ? '—' : BigInt(value).toLocaleString('zh-CN')
}
function nameLabel(value: string) {
  return value === 'local' ? '本机' : value === 'tproxy' ? '透明代理' : value
}
function identity(row: TopologyFlowCounter) {
  return JSON.stringify([row.category, row.family, row.iif, row.oif])
}
const oldRows = computed(
  () =>
    new Map(
      (props.previous?.matrix?.rows ?? []).map((row) => [identity(row), row]),
    ),
)
const cells = computed(() =>
  (matrix.value?.rows ?? []).map((row) => {
    const id = identity(row)
    const old = oldRows.value.get(id)
    const bytes = diff(row.bytes, old?.bytes)
    const packets = diff(row.packets, old?.packets)
    return {
      ...row,
      identity: id,
      from: row.iif ?? 'local',
      to:
        row.oif ??
        (row.category === 'tproxy' || row.category === 'redirected_output'
          ? 'tproxy'
          : 'local'),
      byteRate: bytes == null ? null : Number(bytes) / elapsed.value,
      packetRate: packets == null ? null : Number(packets) / elapsed.value,
      addedPackets: packets,
      addedBytes: bytes,
    }
  }),
)
const relevant = computed(() =>
  cells.value.filter(
    (cell) => cell.category === kind.value && cell.family === family.value,
  ),
)
const totals = computed(() =>
  matrix.value?.totals.find(
    (t) => t.category === kind.value && t.family === family.value,
  ),
)
const coverage = computed(() =>
  totals.value
    ? {
        bytes: totals.value.accountedBytes === totals.value.bytes,
        packets: totals.value.accountedPackets === totals.value.packets,
      }
    : undefined,
)
const interfaceNames = computed(() =>
  (props.data?.interfaces ?? []).map((i) => i.name),
)
const sources = computed(() =>
  [
    ...new Set([
      ...relevant.value.map((r) => r.from),
      ...(kind.value === 'output' || kind.value === 'redirected_output'
        ? ['local']
        : interfaceNames.value),
    ]),
  ].sort(),
)
const destinations = computed(() =>
  [
    ...new Set([
      ...relevant.value.map((r) => r.to),
      ...(kind.value === 'input'
        ? ['local']
        : kind.value === 'tproxy'
          ? ['tproxy']
          : interfaceNames.value),
    ]),
  ].sort(),
)
const cellMap = computed(
  () =>
    new Map(
      relevant.value.map((cell) => [
        JSON.stringify([cell.from, cell.to]),
        cell,
      ]),
    ),
)
function cellAt(from: string, to: string) {
  return cellMap.value.get(JSON.stringify([from, to]))
}
const maximum = computed(() =>
  Math.max(1, ...relevant.value.map((r) => r.byteRate ?? 0)),
)
function heat(value: number | null | undefined) {
  if (!value || value <= 0) return undefined
  const strength = Math.sqrt(value / maximum.value)
  return { background: `rgba(19, 158, 131, ${0.12 + strength * 0.42})` }
}
const rows = computed(() => {
  const query = search.value.trim().toLowerCase()
  return relevant.value
    .filter(
      (r) =>
        (!activeOnly.value ||
          (r.byteRate ?? 0) > 0 ||
          (r.packetRate ?? 0) > 0) &&
        (!query ||
          `${r.from} ${r.to} ${nameLabel(r.from)} ${nameLabel(r.to)}`
            .toLowerCase()
            .includes(query)),
    )
    .sort(
      (a, b) =>
        (b.byteRate ?? -1) - (a.byteRate ?? -1) ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to),
    )
})
const selected = computed(() =>
  relevant.value.find((r) => r.identity === picked.value),
)
function choose(row: { identity: string } | undefined) {
  if (row) picked.value = row.identity
}
</script>

<template>
  <section class="matrix-panel" data-traffic-matrix>
    <header class="matrix-header">
      <div>
        <h2>接口间流量矩阵</h2>
        <p>nftables 观测计数 · 按采样间隔计算速率</p>
      </div>
      <span class="matrix-status">{{
        matrix
          ? elapsed > 0
            ? `${elapsed.toFixed(1)} 秒区间`
            : '等待下一次采样'
          : '观测数据不可用'
      }}</span>
    </header>
    <template v-if="matrix">
      <nav class="matrix-tabs" aria-label="转发类型">
        <button
          v-for="[value, label] in kinds"
          :key="value"
          :aria-pressed="kind === value"
          :class="{ selected: kind === value }"
          @click="kind = value"
        >
          {{ label }}
        </button>
      </nav>
      <div class="matrix-tools">
        <label
          >网络层
          <select v-model="family" aria-label="观测网络层">
            <option value="ipv4">IPv4</option>
            <option value="ipv6">IPv6</option>
            <option value="l2">L2 网桥</option>
          </select></label
        >
        <span v-if="totals"
          >总计 {{ formatBytes(totals.bytes) }} ·
          {{ packetCount(totals.packets) }} 包</span
        >
        <span
          v-if="coverage && (!coverage.bytes || !coverage.packets)"
          role="status"
          >路径累计与总计暂有差异</span
        >
      </div>
      <p v-if="kind === 'redirected_output'" class="matrix-note">
        OUTPUT hook 中具有透明代理标记的流量，显示该 hook
        所见的原始出接口。随后经 lo 进入 TPROXY，可能与 TPROXY 投递计数重叠。
      </p>
      <p v-if="kind === 'tproxy'" class="matrix-note">
        本地投递且具有透明代理标记的流量。按实际进入 INPUT 的接口统计。
      </p>
      <p v-if="family === 'l2'" class="matrix-note">
        网桥转发计数可能与三层转发重叠，请按网络层独立查看。
      </p>
      <p class="matrix-note">
        纵轴为来源，横轴为去向。点击方格查看详细计数。颜色越深表示速率越高，—
        表示尚无该路径的计数结果。
      </p>
      <div
        v-if="relevant.length && sources.length && destinations.length"
        class="matrix-scroll"
      >
        <table class="heatmap">
          <thead>
            <tr>
              <th scope="col">来源 → 去向</th>
              <th v-for="dest in destinations" :key="dest" scope="col">
                {{ nameLabel(dest) }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="source in sources" :key="source">
              <th scope="row">{{ nameLabel(source) }}</th>
              <td v-for="dest in destinations" :key="dest">
                <button
                  v-if="cellAt(source, dest)"
                  class="matrix-cell"
                  :class="{
                    selected: picked === cellAt(source, dest)?.identity,
                  }"
                  :style="heat(cellAt(source, dest)?.byteRate)"
                  :aria-label="`${nameLabel(source)} 到 ${nameLabel(dest)}`"
                  :title="`${nameLabel(source)} → ${nameLabel(dest)} · ${speed(cellAt(source, dest)?.byteRate ?? null)}`"
                  @click="choose(cellAt(source, dest))"
                >
                  {{ speed(cellAt(source, dest)?.byteRate ?? null) }}
                </button>
                <span v-else class="missing-cell">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="matrix-note">当前没有该方向的观测计数。</p>
      <div v-if="selected" class="matrix-selection" data-matrix-selection>
        <strong
          >{{ nameLabel(selected.from) }} → {{ nameLabel(selected.to) }}</strong
        >
        <span
          >速率 {{ speed(selected.byteRate) }} ·
          {{ selected.packetRate?.toFixed(1) ?? '—' }} 包/s</span
        >
        <span
          >累计 {{ formatBytes(selected.bytes) }} ·
          {{ packetCount(selected.packets) }} 包</span
        >
        <span
          >区间 {{ formatBytes(selected.addedBytes) }} ·
          {{ packetCount(selected.addedPackets) }} 包</span
        >
        <button class="clear-selection" @click="picked = ''">清除选择</button>
      </div>
      <div class="matrix-tools">
        <label
          ><input
            v-model="search"
            type="search"
            aria-label="搜索矩阵接口"
            placeholder="搜索接口或方向"
        /></label>
        <label
          ><input
            v-model="activeOnly"
            type="checkbox"
            :disabled="elapsed <= 0"
          />只看实时流量</label
        >
        <span>{{ rows.length }} / {{ relevant.length }} 条路径</span>
      </div>
      <div class="matrix-scroll matrix-list">
        <table class="heatmap detail-table">
          <thead>
            <tr>
              <th scope="col">来源</th>
              <th scope="col">去向</th>
              <th scope="col">字节/s</th>
              <th scope="col">包/s</th>
              <th scope="col">累计字节</th>
              <th scope="col">累计包</th>
              <th scope="col">区间字节</th>
              <th scope="col">区间包</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in rows"
              :key="row.identity"
              :class="{ selected: picked === row.identity }"
              :data-matrix-row="row.identity"
            >
              <td>
                <button class="path-button" @click="choose(row)">
                  {{ nameLabel(row.from) }}
                </button>
              </td>
              <td>{{ nameLabel(row.to) }}</td>
              <td>{{ speed(row.byteRate) }}</td>
              <td>{{ row.packetRate?.toFixed(1) ?? '—' }}</td>
              <td>{{ formatBytes(row.bytes) }}</td>
              <td>{{ packetCount(row.packets) }}</td>
              <td>{{ formatBytes(row.addedBytes) }}</td>
              <td>{{ packetCount(row.addedPackets) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!rows.length" class="matrix-note">无符合筛选条件的路径。</p>
      </div>
    </template>
    <p v-else class="matrix-note" role="status">等待专用观测规则的采样结果。</p>
  </section>
</template>

<style scoped>
.matrix-panel {
  background: #fff;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  padding: 18px;
  min-width: 0;
  color: #193c4d;
}
.matrix-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}
.matrix-header h2 {
  font-size: 17px;
  font-weight: 700;
  margin: 0;
}
.matrix-header p,
.matrix-note {
  font-size: 12px;
  color: #617987;
  margin: 5px 0 10px;
}
.matrix-status {
  font-size: 12px;
  color: #527181;
  white-space: nowrap;
}
.matrix-tabs {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin: 10px 0;
}
.matrix-tabs button {
  border: 1px solid #d8e4e9;
  border-radius: 8px;
  color: #426374;
  background: #f4f8f9;
  padding: 7px 13px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.matrix-tabs button.selected {
  background: #0c766d;
  color: white;
  border-color: #0c766d;
}
.matrix-scroll {
  overflow: auto;
  max-width: 100%;
  border: 1px solid #e0e9ed;
  border-radius: 9px;
}
.heatmap {
  width: 100%;
  border-spacing: 0;
  border-collapse: separate;
  font-size: 12px;
}
.heatmap th,
.heatmap td {
  white-space: nowrap;
  text-align: center;
  padding: 6px;
  border-bottom: 1px solid #edf2f4;
  border-right: 1px solid #edf2f4;
}
.heatmap th {
  background: #f4f8fa;
  color: #466676;
  font-weight: 600;
  position: sticky;
  top: 0;
  z-index: 1;
}
.heatmap th:first-child {
  position: sticky;
  left: 0;
  z-index: 2;
}
.heatmap thead th:first-child {
  z-index: 3;
}
.heatmap td {
  min-width: 78px;
}
.matrix-cell {
  display: block;
  width: 100%;
  min-height: 30px;
  border: 1px solid transparent;
  border-radius: 5px;
  color: #153e44;
  background: #f7fafb;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.matrix-cell:hover,
.matrix-cell.selected {
  border-color: #0c766d;
  box-shadow: inset 0 0 0 1px #0c766d;
}
.matrix-cell.selected {
  font-weight: 700;
}
.missing-cell {
  color: #b5c4cc;
}
.matrix-selection {
  display: flex;
  gap: 8px 18px;
  flex-wrap: wrap;
  align-items: center;
  background: #eef8f5;
  padding: 10px;
  border-radius: 8px;
  margin-top: 10px;
  font-size: 12px;
}
.clear-selection,
.path-button {
  color: #0c766d;
  text-decoration: underline;
  cursor: pointer;
}
.matrix-tools {
  display: flex;
  gap: 14px;
  align-items: center;
  flex-wrap: wrap;
  margin: 13px 0 9px;
  font-size: 12px;
  color: #526f7d;
}
.matrix-tools select,
.matrix-tools input[type='search'] {
  border: 1px solid #d8e4e9;
  border-radius: 7px;
  padding: 7px;
  background: white;
  max-width: 100%;
}
.matrix-tools input[type='checkbox'] {
  margin-right: 6px;
}
.matrix-list {
  max-height: 430px;
}
.detail-table td {
  text-align: left;
  padding: 8px 10px;
}
.detail-table tr.selected td {
  background: #edf9f5;
}
@media (max-width: 620px) {
  .matrix-panel {
    padding: 12px;
  }
  .matrix-header {
    flex-wrap: wrap;
  }
  .matrix-tools {
    gap: 8px;
  }
}
</style>
