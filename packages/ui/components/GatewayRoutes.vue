<script setup lang="ts">
import type { ForwardingLookup } from '@metacubexd/config-editor'
defineProps<{ paths: ForwardingLookup[]; lab: boolean }>()
</script>
<template>
  <section class="routes">
    <h2>
      {{ lab ? '模拟选路样本' : '内核实际选路' }} <small>ip -4 route get</small>
    </h2>
    <p>
      按给定源地址、入口和标记查询 IPv4 路由，不执行 nft
      规则或发送探测包。目标可达性需另行验证。
    </p>
    <div class="scroll">
      <table class="table">
        <thead>
          <tr>
            <th>场景</th>
            <th>来源 / 入口</th>
            <th>目的地址</th>
            <th>标记</th>
            <th>路由表</th>
            <th>设备</th>
            <th>下一跳或结果</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(q, i) in paths" :key="i" :data-route="q.label">
            <td>{{ q.label }}</td>
            <td>
              {{ q.from || q.route?.source || '本机' }}
              <small v-if="q.input">{{ q.input }}</small>
            </td>
            <td>{{ q.target || '未配置' }}</td>
            <td>{{ q.mark ?? '—' }}</td>
            <td>{{ q.route?.table ?? '—' }}</td>
            <td>
              <b v-if="q.route">{{ q.route.device }}</b
              ><span v-else>—</span>
            </td>
            <td :class="{ warning: !q.route }">
              {{
                !q.route
                  ? '查询不可用'
                  : q.route.local
                    ? '本地投递'
                    : q.route.via || '直连'
              }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p>
      表 100 的 local 条目可指定 eth0，实际本地投递可能显示
      lo。未显式返回表号的普通单播路由显示为 main。
    </p>
  </section>
</template>
<style scoped>
.routes {
  min-width: 0;
  background: white;
  border: 1px solid #dce5e9;
  border-radius: 16px;
  padding: 21px;
}
h2 {
  font-size: 16px;
  font-weight: 650;
}
p,
small {
  color: #536b78;
  font-size: 12px;
  margin-top: 8px;
  font-weight: 400;
}
small {
  margin-left: 5px;
}
.scroll {
  overflow: auto;
  margin: 14px 0;
}
table {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
}
thead {
  background: #f4f7f9;
}
b {
  font-family: monospace;
  color: #096e64;
}
.warning {
  color: #9a5110;
}
@media (max-width: 640px) {
  .routes {
    padding: 14px;
  }
}
</style>
