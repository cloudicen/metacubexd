import { splitRuleFields } from '@metacubexd/config-editor'

export const ROUTING_TYPES = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'RULE-SET',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-ASN',
  'GEOIP',
  'SRC-IP-CIDR',
  'SRC-PORT',
  'DST-PORT',
  'NETWORK',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'IN-NAME',
  'IN-TYPE',
  'AND',
  'OR',
  'NOT',
  'SUB-RULE',
  'MATCH',
]

export function ruleParts(line: string) {
  const fields = splitRuleFields(line)
  const type = fields[0]?.toUpperCase() ?? ''
  const fallback = type === 'MATCH'
  return {
    type,
    value: fallback ? '' : (fields[1] ?? ''),
    target: fields[fallback ? 1 : 2] ?? '',
    flags: fields.slice(fallback ? 2 : 3).join(','),
  }
}

export function editRule(
  line: string,
  change: Partial<ReturnType<typeof ruleParts>>,
) {
  const { type, value, target, flags } = { ...ruleParts(line), ...change }
  if (type === 'MATCH') return [type, target].join(',')
  return [type, value, target, ...(flags ? [flags] : [])].join(',')
}

export function insertRule(lines: string[], dns: boolean) {
  const next = lines.slice()
  const firstMatch = lines.findIndex((line) => /^\s*MATCH\s*,/i.test(line))
  const index = firstMatch < 0 ? lines.length : firstMatch
  next.splice(
    index,
    0,
    dns ? 'DOMAIN-SUFFIX,,fake-ip' : 'DOMAIN-SUFFIX,,DIRECT',
  )
  if (dns && !lines.length) next.push('MATCH,real-ip')
  return { next, index }
}
