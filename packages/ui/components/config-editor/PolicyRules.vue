<script setup lang="ts">
import { DNS_RULE_TYPES } from '@metacubexd/config-editor'
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCode,
  IconPlus,
  IconTrash,
} from '@tabler/icons-vue'
import {
  editRule,
  insertRule,
  ROUTING_TYPES,
  ruleParts,
} from '~/utils/policyRules'

const props = defineProps<{
  lines: string[]
  dns?: boolean
  targets?: string[]
  providers?: string[]
  subRules?: string[]
}>()
const emit = defineEmits<{ change: [lines: string[]] }>()
const { t } = useI18n()
const id = useId()
const query = ref('')
const page = ref(0)
const pageSize = 25
const raw = ref(false)
const types = computed(() => (props.dns ? DNS_RULE_TYPES : ROUTING_TYPES))
const filtered = computed(() => {
  const text = query.value.trim().toLowerCase()
  return props.lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => !text || line.toLowerCase().includes(text))
})
const pages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize)),
)
watch(pages, (count) => {
  page.value = Math.min(page.value, count - 1)
})
const rows = computed(() =>
  filtered.value
    .slice(page.value * pageSize, (page.value + 1) * pageSize)
    .map((row) => ({ ...row, ...ruleParts(row.line) })),
)

function replace(index: number, value: string) {
  const next = props.lines.slice()
  next[index] = value
  emit('change', next)
}
function change(
  index: number,
  field: keyof ReturnType<typeof ruleParts>,
  event: Event,
) {
  const value = (event.target as HTMLInputElement).value.trim()
  replace(index, editRule(props.lines[index]!, { [field]: value }))
}
function move(index: number, delta: number) {
  const next = props.lines.slice()
  const [removed] = next.splice(index, 1)
  if (delta && removed !== undefined) {
    next.splice(index + delta, 0, removed)
    page.value = Math.floor((index + delta) / pageSize)
  }
  emit('change', next)
}
function add() {
  query.value = ''
  const { next, index } = insertRule(props.lines, !!props.dns)
  page.value = Math.floor(index / pageSize)
  emit('change', next)
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="font-semibold">{{ dns ? 'fake-ip-filter' : t('rules') }}</h3>
      <span class="badge badge-ghost badge-sm">{{ filtered.length }}</span>
      <input
        v-model="query"
        type="search"
        class="input min-w-32 flex-1 input-sm"
        :placeholder="t('search')"
        :aria-label="t('search')"
        @input="page = 0"
      />
      <button
        class="btn btn-ghost btn-sm"
        :class="raw && 'btn-active'"
        :aria-pressed="raw"
        :title="t('policyRaw')"
        @click="raw = !raw"
      >
        <IconCode :size="16" />{{ t('policyRaw') }}
      </button>
      <button class="btn btn-primary btn-sm" @click="add">
        <IconPlus :size="16" />{{ t('add') }}
      </button>
    </div>
    <datalist :id="`${id}-targets`">
      <option v-for="target in targets" :key="target" :value="target" />
    </datalist>
    <datalist :id="`${id}-providers`">
      <option v-for="name in providers" :key="name" :value="name" />
    </datalist>
    <datalist :id="`${id}-sub`">
      <option v-for="name in subRules" :key="name" :value="name" />
    </datalist>
    <div
      v-for="row in rows"
      :key="row.index"
      class="flex flex-wrap items-center gap-2 rounded-xl border border-base-content/10 bg-base-100 p-2"
    >
      <span class="w-9 text-center font-mono text-xs text-base-content/60">{{
        row.index + 1
      }}</span>
      <input
        v-if="raw || !types.includes(row.type)"
        :value="row.line"
        :aria-label="t('policyRaw')"
        class="input min-w-32 flex-1 font-mono input-sm"
        @change="replace(row.index, ($event.target as HTMLInputElement).value)"
      />
      <template v-else>
        <select
          class="select w-40 font-mono select-sm"
          :aria-label="t('ruleType')"
          :value="row.type"
          @change="change(row.index, 'type', $event)"
        >
          <option v-for="type in types" :key="type">{{ type }}</option>
        </select>
        <input
          v-if="row.type !== 'MATCH'"
          class="input min-w-36 flex-1 font-mono input-sm"
          :list="row.type === 'RULE-SET' ? `${id}-providers` : undefined"
          :value="row.value"
          :aria-label="t('rulePayload')"
          :placeholder="
            row.type.startsWith('DOMAIN') ? 'example.org' : t('rulePayload')
          "
          @change="change(row.index, 'value', $event)"
        />
        <span v-else class="flex-1 text-xs text-base-content/60">{{
          t('policyDefault')
        }}</span>
        <select
          v-if="dns"
          class="select w-32 font-mono select-sm"
          :aria-label="t('policy')"
          :value="row.target"
          @change="change(row.index, 'target', $event)"
        >
          <option>fake-ip</option>
          <option>real-ip</option>
        </select>
        <template v-else>
          <input
            class="input w-40 input-sm"
            :aria-label="t('policy')"
            :list="id + (row.type === 'SUB-RULE' ? '-sub' : '-targets')"
            :value="row.target"
            :placeholder="t('policy')"
            @change="change(row.index, 'target', $event)"
          />
          <input
            v-if="
              row.flags ||
              ['RULE-SET', 'IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'GEOIP'].includes(
                row.type,
              )
            "
            :aria-label="t('policyFlags')"
            class="input w-28 font-mono text-xs input-sm"
            :value="row.flags"
            placeholder="no-resolve"
            @change="change(row.index, 'flags', $event)"
          />
        </template>
      </template>
      <div class="ms-auto flex gap-1">
        <button
          class="btn btn-square btn-ghost btn-xs"
          :title="t('moveUp')"
          :disabled="!!query || row.index === 0"
          @click="move(row.index, -1)"
        >
          <IconChevronUp :size="16" />
        </button>
        <button
          class="btn btn-square btn-ghost btn-xs"
          :title="t('moveDown')"
          :disabled="!!query || row.index === lines.length - 1"
          @click="move(row.index, 1)"
        >
          <IconChevronDown :size="16" />
        </button>
        <button
          class="btn btn-square btn-ghost text-error btn-xs"
          :title="t('delete')"
          @click="move(row.index, 0)"
        >
          <IconTrash :size="15" />
        </button>
      </div>
    </div>
    <div
      v-if="pages > 1"
      class="flex items-center justify-center gap-2 text-xs tabular-nums"
    >
      <button
        class="btn btn-ghost btn-xs"
        :disabled="page === 0"
        :aria-label="t('policyPrev')"
        @click="page--"
      >
        <IconChevronLeft :size="16" />
      </button>
      {{ page + 1 }} / {{ pages }}
      <button
        class="btn btn-ghost btn-xs"
        :disabled="page + 1 >= pages"
        :aria-label="t('policyNext')"
        @click="page++"
      >
        <IconChevronRight :size="16" />
      </button>
    </div>
  </div>
</template>
