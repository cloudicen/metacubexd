import type {
  ConfigObject,
  ConfigValue,
  Network,
} from '@metacubexd/config-editor'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  networkIssues,
  openDocument,
  replaceDocumentData,
} from '@metacubexd/config-editor'
import { stringify } from 'yaml'

export const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export class Denied extends Error {}
export function ensure(test: unknown, message: string): asserts test {
  if (!test) throw new Denied(message)
}
const allowed = ['rules', 'proxy-groups', 'dns']
const dnsKeys = [
  'nameserver',
  'nameserver-policy',
  'direct-nameserver',
  'proxy-server-nameserver',
  'fallback',
  'default-nameserver',
  'fake-ip-filter',
  'fake-ip-filter-mode',
  'fallback-filter',
  'respect-rules',
  'direct-nameserver-follow-policy',
]
const groupKeys = [
  'name',
  'type',
  'proxies',
  'use',
  'filter',
  'exclude-filter',
  'exclude-type',
  'include-all',
  'include-all-providers',
  'include-all-proxies',
  'interval',
  'tolerance',
  'lazy',
  'hidden',
  'strategy',
  'disable-udp',
]
const reserved = ['__proto__', 'prototype', 'constructor', '<<']
function object(v: unknown): v is ConfigObject {
  return !!v && !Array.isArray(v) && typeof v === 'object'
}
function pick(obj: ConfigObject, keys: string[]) {
  return Object.fromEntries(
    Object.entries(obj).filter(([k]) => keys.includes(k)),
  ) as ConfigObject
}

// Rebuild from the server-side original. Never include provider URLs, credentials,
// controller configuration, comments, or arbitrary extension fields in the draft.
function project(data: ConfigObject) {
  const tokens = new Map<string, string>()
  function shield(value: ConfigValue): ConfigValue {
    if (Array.isArray(value)) return value.map(shield)
    if (object(value))
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, shield(v)]),
      )
    if (
      typeof value === 'string' &&
      /[@?#]|:\/\/[^/]+\/(?!dns-query$)|^https?:/i.test(value)
    ) {
      const label = `sealed-${sha(value).slice(0, 16)}`
      tokens.set(label, value)
      return label
    }
    return value
  }
  const projected: ConfigObject = {
    rules: data.rules ?? [],
    'proxy-groups': Array.isArray(data['proxy-groups'])
      ? data['proxy-groups'].filter(object).map((g) => pick(g, groupKeys))
      : [],
    dns: object(data.dns) ? shield(pick(data.dns, dnsKeys)) : {},
  }
  return { projected, tokens }
}
export function visible(raw: string) {
  return stringify(project(openDocument(raw).data).projected)
}
export function candidate(raw: string, draft: string, network: Network) {
  ensure(draft.length <= 512_000, '草稿过大')
  const base = openDocument(raw)
  const { projected, tokens } = project(base.data)
  let edit: ConfigObject
  try {
    edit = openDocument(draft).data
  } catch {
    throw new Denied('YAML 解析失败，请检查格式、重复键与缩进')
  }
  ensure(
    Object.keys(edit).length === 3 &&
      allowed.every((k) => Object.hasOwn(edit, k)),
    '只允许编辑 rules、proxy-groups 和 dns',
  )
  ensure(
    Array.isArray(edit.rules) && edit.rules.every((r) => typeof r === 'string'),
    'rules 必须是字符串列表',
  )
  ensure(
    Array.isArray(edit['proxy-groups']) && object(edit.dns),
    '分组或 DNS 结构错误',
  )
  const old = Array.isArray(base.data['proxy-groups'])
    ? base.data['proxy-groups'].filter(object)
    : []
  const groups = edit['proxy-groups'].map((g) => {
    ensure(
      object(g) &&
        typeof g.name === 'string' &&
        !!g.name &&
        Object.keys(g).every((k) => groupKeys.includes(k)),
      '代理组字段超出授权范围',
    )
    const original = old.find((item) => item.name === g.name)
    const hidden = Object.fromEntries(
      Object.entries(original ?? {}).filter(([k]) => !groupKeys.includes(k)),
    )
    return { ...hidden, ...g }
  })
  let budget = 20000
  function expand(v: ConfigValue, depth = 0): ConfigValue {
    ensure(--budget > 0 && depth < 16, 'DNS 配置过度嵌套')
    if (Array.isArray(v)) return v.map((item) => expand(item, depth + 1))
    if (object(v)) {
      ensure(
        Object.keys(v).every((k) => !reserved.includes(k)),
        '不支持的 DNS 键',
      )
      return Object.fromEntries(
        Object.entries(v).map(([k, item]) => [k, expand(item, depth + 1)]),
      )
    }
    if (typeof v === 'string') {
      if (v.startsWith('sealed-')) {
        const original = tokens.get(v)
        ensure(original, 'DNS 保密引用已过期')
        return original
      }
      ensure(
        !/[\r\n@?#]|^(?:http|file|unix):/i.test(v) &&
          (!/^https:/i.test(v) ||
            /^https:\/\/[a-z0-9.-]+(?::\d+)?\/dns-query$/i.test(v)),
        '暂不允许通过草稿添加带凭据或 HTTP 的上游',
      )
    }
    return v
  }
  ensure(
    Object.keys(edit.dns).every((k) => dnsKeys.includes(k)),
    'DNS 监听、增强模式和其他基础配置受保护',
  )
  const dns = { ...(base.data.dns as ConfigObject) }
  for (const k of dnsKeys) delete dns[k]
  const merged = {
    ...base.data,
    rules: edit.rules,
    'proxy-groups': groups,
    dns: { ...dns, ...(expand(edit.dns) as ConfigObject) },
  }
  const names = new Map(groups.map((g) => [g.name, g]))
  const pending = new Set<string>()
  const visited = new Set<string>()
  function checkGroup(name: string) {
    ensure(!pending.has(name), '代理组存在循环引用')
    if (visited.has(name)) return
    const children = names.get(name)?.proxies
    if (!Array.isArray(children)) return
    pending.add(name)
    for (const item of children) if (typeof item === 'string') checkGroup(item)
    pending.delete(name)
    visited.add(name)
  }
  for (const group of groups) checkGroup(String(group.name))
  const changes = allowed.filter(
    (k) => !isDeepStrictEqual(projected[k], edit[k]),
  )
  // Never reserialize a section merely because protected keys had a different order.
  const data = { ...base.data }
  for (const k of changes) data[k] = merged[k as keyof typeof merged]!
  if (changes.includes('dns')) {
    const resolvers = Object.entries(merged.dns).filter(
      ([key]) => key.includes('nameserver') || key === 'fallback',
    )
    for (const [key, v] of resolvers) {
      const values =
        key.endsWith('-policy') && object(v)
          ? Object.values(v).flat()
          : [v].flat()
      for (const addr of values) {
        if (typeof addr === 'string') {
          const server = addr
            .toLowerCase()
            .split('#')[0]!
            .replace(/^(?:udp|tcp):\/\//, '')
          ensure(
            !/^(?:localhost\.?|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])(?::(?:53|9053))?$/.test(
              server,
            ),
            'DNS 上游指向本机解析链，可能回环',
          )
        }
      }
    }
  }
  const doc = replaceDocumentData(base, data)
  const errors = networkIssues(network, doc.data)
  for (const d of doc.diagnostics) {
    if (
      d.severity === 'error' ||
      d.code === 'missing-reference' ||
      d.code === 'invalid-rule'
    )
      errors.push(`${d.path.join('.')} · ${d.code}`)
  }
  if (!changes.length) errors.push('没有策略变化')
  if (
    !Array.isArray(edit.rules) ||
    !edit.rules.length ||
    !String(edit.rules.at(-1)).startsWith('MATCH,')
  )
    errors.push('末条规则须保留 MATCH 兜底')
  return { raw: doc.yaml, errors, changes }
}
