<script setup lang="ts">
import type { GatewayTelemetry } from '@metacubexd/config-editor'
import { IconHierarchy, IconNetwork } from '@tabler/icons-vue'

const props = defineProps<{ data: GatewayTelemetry }>()
const number = (n: number | null) =>
  n == null ? '—' : n.toLocaleString('zh-CN')
const time = (epoch: number) =>
  epoch
    ? new Date(epoch * 1000).toLocaleString('zh-CN', { hour12: false })
    : '从未握手'
function age(epoch: number | undefined) {
  if (epoch === undefined) return '无记录'
  if (!epoch) return '从未握手'
  const s = Math.floor(props.data.sampledAt / 1000) - epoch
  if (s < 0) return '检查主机时间'
  if (s < 60) return `${s} 秒前`
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒前`
  if (s < 86400)
    return `${Math.floor(s / 3600)} 小时 ${Math.floor(s / 60) % 60} 分前`
  return `${Math.floor(s / 86400)} 天 ${Math.floor(s / 3600) % 24} 小时前`
}
</script>

<template>
  <div class="grid min-w-0 gap-4">
    <section class="panel">
      <h2>
        <IconNetwork :size="18" />WireGuard
        <small>按采样时刻计算握手间隔</small>
      </h2>
      <div class="mt-4 grid items-start gap-3 md:grid-cols-3">
        <article
          v-for="link in data.links"
          :key="link.name"
          class="link-box"
          :data-wg="link.name"
        >
          <header>
            <b class="font-mono text-base">{{ link.name }}</b>
            <span>{{
              link.name === 'wg0'
                ? '管理与移动端'
                : link.name === 'wg1'
                  ? '家庭 A'
                  : '家庭 B'
            }}</span>
            <span
              class="status-label ml-auto"
              :class="{ ok: link.up === true }"
              >{{ link.up === null ? '未知' : link.up ? 'UP' : 'DOWN' }}</span
            >
          </header>
          <dl>
            <div>
              <dt>UDP 监听</dt>
              <dd>{{ link.port || '—' }}</dd>
            </div>
            <div>
              <dt>MTU</dt>
              <dd>{{ link.mtu ?? '—' }}</dd>
            </div>
            <div>
              <dt>Peer 数量</dt>
              <dd>{{ link.handshakes?.length ?? '—' }}</dd>
            </div>
          </dl>
          <details v-if="link.handshakes?.length">
            <summary>
              最近握手 <b>{{ age(link.handshakes[0]) }}</b>
            </summary>
            <div v-for="(t, i) in link.handshakes" :key="i" class="peer">
              <span>{{ time(t) }}</span><span v-if="t">{{ age(t) }}</span>
            </div>
          </details>
          <p v-else class="note">
            {{ link.handshakes === null ? '握手记录读取失败' : '未配置 Peer' }}
          </p>
        </article>
      </div>
      <p class="note">
        展开最近握手查看全部时间，按新到旧排列。空闲终端可能长时间没有握手。
      </p>
    </section>
    <section class="panel">
      <h2><IconHierarchy :size="18" />OSPF 邻居 <small>来自 BIRD</small></h2>
      <div
        v-for="proto in data.protocols"
        :key="proto.name"
        class="proto"
        :data-ospf="proto.name"
      >
        <b>{{ proto.name }}</b>
        <span class="status-label" :class="{ ok: proto.state === 'up' }"
          >{{ proto.state }} {{ proto.info }}</span
        >
        <span
          >导入 <b>{{ number(proto.imported) }}</b></span
        >
        <span
          >导出 <b>{{ number(proto.exported) }}</b></span
        >
      </div>
      <p v-if="!data.protocols" class="note">无法读取 OSPF 协议状态。</p>
      <div v-if="data.neighbors?.length" class="scroll">
        <table class="table">
          <thead>
            <tr>
              <th>接口</th>
              <th>邻接状态</th>
              <th>对端地址</th>
              <th>Router ID</th>
              <th>失效倒计时</th>
              <th>实例</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in data.neighbors"
              :key="row.instance + row.device + row.router"
              :data-neighbor="row.device"
            >
              <td>
                <b>{{ row.device }}</b>
              </td>
              <td>
                <span
                  class="status-label"
                  :class="{ ok: row.state.startsWith('Full/') }"
                  >{{ row.state }}</span
                >
              </td>
              <td>{{ row.address }}</td>
              <td>{{ row.router }}</td>
              <td>{{ row.dead }}</td>
              <td>{{ row.instance }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="note">
        {{ data.neighbors === null ? '未能识别邻居数据' : '当前无邻居' }}
      </p>
    </section>
    <section class="panel">
      <h2>表 110 · IPv4 路由分布</h2>
      <div v-if="data.table110" class="stats-row" data-table="110">
        <div>
          <span>路由总数</span><b>{{ number(data.table110.total) }}</b>
        </div>
        <div>
          <span>proto bird</span><b>{{ number(data.table110.bird) }}</b>
        </div>
        <div v-for="(count, device) in data.table110.devices" :key="device">
          <span>{{ device }}</span
          ><b>{{ number(count) }}</b>
        </div>
      </div>
      <p v-else class="note">未读取到表 110。</p>
      <p class="note">
        表内路由按设备统计。proto bird 包含 BIRD
        写入的多种路由，可能包含静态前缀。
      </p>
    </section>
  </div>
</template>
<style scoped>
.panel {
  background: white;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  padding: 21px;
  min-width: 0;
}
h2,
header,
.proto {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
h2 {
  font-weight: 650;
  font-size: 16px;
}
h2 svg {
  color: #096e64;
}
small,
.note,
dt,
header span,
.stats-row span {
  font-size: 12px;
  color: #546b7a;
  font-weight: 400;
}
small {
  margin-left: auto;
}
.link-box {
  border: 1px solid #dce5e9;
  border-radius: 12px;
  background: #fbfcfd;
  padding: 15px;
  min-width: 0;
}
.status-label {
  color: #874608;
  background: #fff3da;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 550;
}
.ok {
  color: #096e64;
  background: #def6ef;
}
dl {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin: 16px 0 12px;
}
dd {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
details {
  border-top: 1px solid #e0e8ec;
  padding-top: 10px;
  font-size: 13px;
}
summary {
  cursor: pointer;
  color: #4b6576;
}
summary b {
  float: right;
  color: #174959;
}
.peer {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  font-size: 12px;
  margin-top: 9px;
}
.proto {
  margin: 14px 0;
  background: #f4f8fa;
  padding: 11px 14px;
  border-radius: 8px;
  font-size: 13px;
  gap: 16px;
}
.proto span:nth-child(3) {
  margin-left: auto;
}
.scroll {
  overflow: auto;
}
table {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.stats-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 12px;
  margin: 16px 0;
}
.stats-row div {
  border-left: 3px solid #ccdfe3;
  padding-left: 14px;
  display: grid;
}
.stats-row div:first-child {
  border-color: #09897b;
}
.stats-row b {
  font-size: 21px;
}
.note {
  margin: 11px 0 0;
}
@media (max-width: 640px) {
  .panel {
    padding: 14px;
  }
  .proto span:nth-child(3) {
    margin-left: 0;
  }
  .stats-row {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
