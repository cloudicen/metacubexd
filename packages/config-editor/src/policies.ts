import type { ConfigDiagnostic, ConfigObject, ConfigValue } from './types'
import { isObject } from './values'

export const DNS_RULE_TYPES = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'GEOSITE',
  'RULE-SET',
  'MATCH',
]

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function stringList(value: ConfigValue | undefined): value is string[] {
  return Array.isArray(value) && value.every(nonEmpty)
}

function validPool(value: ConfigValue): boolean {
  if (typeof value !== 'string') return false
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(value)
  return (
    !!match &&
    Number(match[2]) <= 32 &&
    match[1]!.split('.').every((part) => Number(part) <= 255)
  )
}

function validateDns(data: ConfigObject, diagnostics: ConfigDiagnostic[]) {
  const dns = data.dns
  if (dns == null) return

  function report(
    path: (string | number)[],
    message: string,
    severity: ConfigDiagnostic['severity'] = 'error',
  ) {
    diagnostics.push({
      path: ['dns', ...path],
      code: 'invalid-dns',
      message,
      severity,
    })
  }

  if (!isObject(dns)) {
    report([], 'Expected a DNS mapping')
    return
  }
  for (const key of [
    'enable',
    'ipv6',
    'respect-rules',
    'prefer-h3',
    'use-hosts',
    'use-system-hosts',
  ]) {
    if (dns[key] != null && typeof dns[key] !== 'boolean')
      report([key], 'Expected a boolean')
  }
  const mode = dns['fake-ip-filter-mode']
  if (
    mode != null &&
    !['blacklist', 'whitelist', 'rule'].includes(String(mode))
  ) {
    report(['fake-ip-filter-mode'], 'Expected blacklist, whitelist or rule')
  }
  if (
    dns['enhanced-mode'] != null &&
    !['redir-host', 'fake-ip', 'normal'].includes(String(dns['enhanced-mode']))
  ) {
    report(['enhanced-mode'], 'Unknown enhanced DNS mode')
  }
  if (dns['fake-ip-range'] != null && !validPool(dns['fake-ip-range'])) {
    report(['fake-ip-range'], 'Expected an IPv4 CIDR such as 198.18.0.1/16')
  }
  for (const key of [
    'nameserver',
    'default-nameserver',
    'proxy-server-nameserver',
    'direct-nameserver',
    'fallback',
    'fake-ip-filter',
  ]) {
    if (dns[key] != null && !stringList(dns[key]))
      report([key], 'Expected a list of non-empty strings')
  }
  for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
    const policy = dns[key]
    if (policy == null) continue
    if (!isObject(policy)) {
      report([key], 'Expected a domain to nameserver mapping')
      continue
    }
    for (const [name, servers] of Object.entries(policy)) {
      if (
        !nonEmpty(name) ||
        !(nonEmpty(servers) || (stringList(servers) && servers.length))
      ) {
        report(
          [key, name],
          'A domain pattern and at least one nameserver are required',
        )
      }
    }
  }
  const filter = dns['fake-ip-filter']
  if (!stringList(filter)) return
  if (mode !== 'rule') {
    if (filter.some((line) => /,(fake-ip|real-ip)\s*$/i.test(line)))
      report(['fake-ip-filter-mode'], 'DNS action rules require rule mode')
    return
  }
  let matched = false
  filter.forEach((line, i) => {
    const path = ['fake-ip-filter', i]
    const fields = line.split(',').map((field) => field.trim())
    const type = fields[0]!.toUpperCase()
    if (matched) report(path, 'Unreachable after MATCH', 'warning')
    if (
      fields.length !== (type === 'MATCH' ? 2 : 3) ||
      !fields.every(nonEmpty) ||
      !['real-ip', 'fake-ip'].includes(fields.at(-1)!)
    ) {
      report(path, 'Expected TYPE,value,fake-ip or MATCH,real-ip')
      return
    }
    if (!DNS_RULE_TYPES.includes(type))
      report(path, 'Check DNS rule type with your Mihomo version', 'warning')
    if (type === 'RULE-SET') {
      const providers = data['rule-providers']
      const name = fields[1]!
      if (!isObject(providers) || !Object.hasOwn(providers, name))
        report(path, 'Unknown DNS rule provider: ' + name)
      else {
        const provider = providers[name]
        if (isObject(provider) && provider.behavior === 'ipcidr')
          report(path, 'DNS matching requires a domain-capable provider')
      }
    }
    if (type === 'MATCH') matched = true
  })
  if (!matched)
    report(
      ['fake-ip-filter'],
      'Add a final MATCH to make the default DNS action explicit',
      'warning',
    )
}

function validateGroups(data: ConfigObject, diagnostics: ConfigDiagnostic[]) {
  const groups = data['proxy-groups']
  if (!Array.isArray(groups)) return
  const proxies = new Set(
    Array.isArray(data.proxies)
      ? data.proxies.filter(isObject).map((proxy) => proxy.name)
      : [],
  )
  const edges = new Map<string, { index: number; members: string[] }>()
  groups.forEach((group, index) => {
    if (!isObject(group) || !nonEmpty(group.name)) return
    const path = ['proxy-groups', index]
    if (proxies.has(group.name))
      diagnostics.push({
        path: [...path, 'name'],
        code: 'duplicate-name',
        severity: 'error',
        message: 'Proxy and group share a name: ' + group.name,
      })
    for (const key of ['proxies', 'use']) {
      if (group[key] != null && !stringList(group[key]))
        diagnostics.push({
          path: [...path, key],
          code: 'invalid-group',
          severity: 'error',
          message: 'Expected a list of member names',
        })
    }
    if (stringList(group.proxies))
      edges.set(group.name, { index, members: group.proxies })
  })
  const done = new Set<string>()
  const stack = new Set<string>()
  function visit(name: string) {
    const group = edges.get(name)
    if (!group || done.has(name)) return
    stack.add(name)
    group.members.forEach((member, i) => {
      if (stack.has(member))
        diagnostics.push({
          path: ['proxy-groups', group.index, 'proxies', i],
          code: 'invalid-group',
          severity: 'error',
          message:
            'Circular group reference: ' + [...stack, member].join(' → '),
        })
      else visit(member)
    })
    stack.delete(name)
    done.add(name)
  }
  for (const name of edges.keys()) visit(name)
}

export function validatePolicies(
  data: ConfigObject,
  diagnostics: ConfigDiagnostic[],
) {
  if (!Object.keys(data).length)
    diagnostics.push({
      path: [],
      code: 'empty-config',
      message: 'Cannot apply an empty profile',
      severity: 'error',
    })
  for (const key of ['proxies', 'proxy-groups']) {
    if (data[key] != null && !Array.isArray(data[key]))
      diagnostics.push({
        path: [key],
        code: 'invalid-group',
        message: 'Expected a list',
        severity: 'error',
      })
  }
  validateGroups(data, diagnostics)
  validateDns(data, diagnostics)
}
