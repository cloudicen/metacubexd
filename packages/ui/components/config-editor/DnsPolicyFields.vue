<script setup lang="ts">
import type { ConfigObject, ConfigValue } from '@metacubexd/config-editor'
import { IconPlus, IconTrash } from '@tabler/icons-vue'
import { toast } from 'vue-sonner'
const props = defineProps<{ draft: ConfigObject; providers: string[] }>()
const emit = defineEmits<{
  change: [key: string, value: ConfigValue | undefined]
}>()
const { t } = useI18n()
const lists = [
  'nameserver',
  'fallback',
  'default-nameserver',
  'proxy-server-nameserver',
  'direct-nameserver',
] as const
const toggles = [
  'enable',
  'ipv6',
  'use-hosts',
  'use-system-hosts',
  'respect-rules',
  'prefer-h3',
] as const
const fieldLabelKeys: Record<string, string> = {
  'fake-ip-range': 'dnsFakeIpRange',
  'use-hosts': 'dnsUseHosts',
  nameserver: 'dnsNameserver',
  fallback: 'dnsFallback',
}
const fieldLabel = (key: string) =>
  fieldLabelKeys[key] ? t(fieldLabelKeys[key]) : key

function getList(key: string) {
  const value = props.draft[key]
  return Array.isArray(value) ? value.join('\n') : ''
}
function setList(key: string, event: Event) {
  const text = (event.target as HTMLTextAreaElement).value
  emit(
    'change',
    key,
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  )
}
function setScalar(key: string, event: Event) {
  const value = (event.target as HTMLInputElement).value
  emit('change', key, value === '' ? undefined : value)
}
function setToggle(key: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('change', key, value === '' ? undefined : value === 'true')
}
function toggleValue(value: ConfigValue | undefined) {
  return typeof value === 'boolean' ? String(value) : ''
}

const mode = computed(() => props.draft['fake-ip-filter-mode'])
const filters = computed(() => {
  const values = props.draft['fake-ip-filter']
  return Array.isArray(values) ? values.map(String) : []
})
const servers = computed(() => {
  const policy = props.draft['nameserver-policy']
  return policy && typeof policy === 'object' && !Array.isArray(policy)
    ? Object.entries(policy)
    : []
})

function saveServers(rows: [string, ConfigValue][]) {
  emit(
    'change',
    'nameserver-policy',
    rows.length ? Object.fromEntries(rows) : undefined,
  )
}
function updateServer(index: number, key: string, value: ConfigValue) {
  const next = servers.value.slice()
  next[index] = [key, value]
  saveServers(next)
}
function rename(index: number, event: Event) {
  const input = event.target as HTMLInputElement
  const key = input.value.trim()
  if (servers.value.some(([name], i) => i !== index && key === name)) {
    input.value = servers.value[index]![0]
    toast.error(t('policyDuplicate'))
    return
  }
  updateServer(index, key, servers.value[index]![1])
}
function setServers(index: number, key: string, event: Event) {
  const addresses = (event.target as HTMLTextAreaElement).value
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
  updateServer(index, key, addresses.length === 1 ? addresses[0]! : addresses)
}
</script>

<template>
  <div class="col-span-full grid min-w-0 gap-4">
    <section class="grid gap-3 rounded-xl border border-base-content/10 p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label for="dns-filter-mode" class="font-semibold"
          >fake-ip-filter-mode</label
        >
        <select
          id="dns-filter-mode"
          class="select w-52 select-sm"
          :value="mode ?? ''"
          @change="setScalar('fake-ip-filter-mode', $event)"
        >
          <option value="">{{ t('dnsInherit') }}</option>
          <option>blacklist</option>
          <option>whitelist</option>
          <option>rule</option>
        </select>
      </div>
      <p class="text-xs text-base-content/65">
        {{ mode === 'rule' ? t('policyFakeHint') : t('policyModeHint') }}
      </p>
      <PolicyRules
        v-if="mode === 'rule'"
        dns
        :lines="filters"
        :providers="providers"
        @change="emit('change', 'fake-ip-filter', $event)"
      />
      <label v-else class="grid gap-1 text-sm"
        >fake-ip-filter
        <textarea
          rows="3"
          class="textarea w-full font-mono text-xs"
          placeholder="+.example.org"
          :value="getList('fake-ip-filter')"
          @change="setList('fake-ip-filter', $event)"
        />
      </label>
    </section>
    <section class="grid gap-3 rounded-xl border border-base-content/10 p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">nameserver-policy</h3>
        <button
          class="btn btn-ghost btn-sm"
          :disabled="servers.some(([name]) => !name)"
          @click="updateServer(servers.length, '', '')"
        >
          <IconPlus :size="16" />{{ t('add') }}
        </button>
      </div>
      <p class="text-xs text-base-content/65">{{ t('policyServerHint') }}</p>
      <div
        v-for="([pattern, addresses], index) in servers"
        :key="index"
        class="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]"
      >
        <input
          class="input w-full font-mono input-sm"
          :aria-label="t('rulePayload')"
          placeholder="+.example.org"
          :value="pattern"
          @change="rename(index, $event)"
        />
        <textarea
          rows="2"
          class="textarea w-full font-mono text-xs"
          :aria-label="t('dnsNameserver')"
          :placeholder="t('dnsNameserverPlaceholder')"
          :value="
            Array.isArray(addresses)
              ? addresses.join('\n')
              : String(addresses ?? '')
          "
          @change="setServers(index, pattern, $event)"
        />
        <button
          class="btn btn-ghost text-error btn-sm"
          :title="t('delete')"
          @click="saveServers(servers.filter((_, i) => i !== index))"
        >
          <IconTrash :size="16" />
        </button>
      </div>
    </section>
    <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <label class="flex flex-col gap-1 text-sm" for="dns-enhanced-mode">
        {{ t('dnsEnhancedMode') }}
        <select
          id="dns-enhanced-mode"
          class="select-bordered select w-full select-sm"
          :value="draft['enhanced-mode'] ?? ''"
          @change="setScalar('enhanced-mode', $event)"
        >
          <option value="">{{ t('dnsInherit') }}</option>
          <option value="redir-host">redir-host</option>
          <option value="fake-ip">fake-ip</option>
        </select>
      </label>
      <label
        v-for="key in ['listen', 'fake-ip-range']"
        :key="key"
        class="flex flex-col gap-1 text-sm"
        :for="`dns-${key}`"
      >
        <span>
          {{ fieldLabel(key) }}
          <span
            v-if="fieldLabelKeys[key]"
            class="ml-1 font-mono text-xs text-base-content/50"
            >{{ key }}</span
          >
        </span>
        <input
          :id="`dns-${key}`"
          class="input-bordered input w-full font-mono input-sm"
          :value="draft[key] ?? ''"
          :placeholder="t('dnsInherit')"
          @change="setScalar(key, $event)"
        />
      </label>
      <label
        v-for="key in toggles"
        :key="key"
        class="flex flex-col gap-1 text-sm"
        :for="`dns-${key}`"
      >
        <span>
          {{ fieldLabel(key) }}
          <span
            v-if="fieldLabelKeys[key]"
            class="ml-1 font-mono text-xs text-base-content/50"
            >{{ key }}</span
          >
        </span>
        <select
          :id="`dns-${key}`"
          class="select-bordered select w-full select-sm"
          :value="toggleValue(draft[key])"
          @change="setToggle(key, $event)"
        >
          <option value="">{{ t('dnsInherit') }}</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      </label>
      <label
        v-for="key in lists"
        :key="key"
        class="flex flex-col gap-1 text-sm"
        :for="`dns-${key}`"
      >
        <span>
          {{ fieldLabel(key) }}
          <span
            v-if="fieldLabelKeys[key]"
            class="ml-1 font-mono text-xs text-base-content/50"
            >{{ key }}</span
          >
        </span>
        <textarea
          :id="`dns-${key}`"
          class="textarea-bordered textarea w-full font-mono text-xs"
          rows="3"
          spellcheck="false"
          :value="getList(key)"
          :placeholder="t('dnsNameserverPlaceholder')"
          @change="setList(key, $event)"
        />
      </label>
    </div>
  </div>
</template>
