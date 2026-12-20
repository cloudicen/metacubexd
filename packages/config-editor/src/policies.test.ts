import { describe, expect, it } from 'vitest'
import {
  applyPatch,
  diffDocument,
  openDocument,
  validateDocument,
} from './index'

describe('policy checks', () => {
  it('round-trips ordered selective Fake-IP and routing with other DNS options', () => {
    const base = 'dns:\n  use-hosts: true\n'
    const draft =
      base +
      `  enhanced-mode: fake-ip
  fake-ip-filter-mode: rule
  fake-ip-filter:
    - DOMAIN-SUFFIX,example.org,fake-ip
    - MATCH,real-ip
  nameserver-policy:
    '+.example.org': [1.1.1.1, 9.9.9.9]
proxy-groups:
  - {name: Target, type: select, proxies: [DIRECT, REJECT]}
rules:
  - DOMAIN-SUFFIX,example.org,Target
  - MATCH,DIRECT
`
    const result = applyPatch(base, diffDocument(base, draft))
    expect(result.conflicts).toEqual([])
    expect(result.document.diagnostics).toEqual([])
    expect(result.document.data).toEqual(openDocument(draft).data)
  })

  it.each([
    ['dns: {fake-ip-range: 999.0.0.1/48}', 'dns.fake-ip-range'],
    ['dns: {fake-ip-filter-mode: invalid}', 'dns.fake-ip-filter-mode'],
    ['dns: {nameserver: "1.1.1.1"}', 'dns.nameserver'],
    [
      'dns: {nameserver-policy: {example.org: []}}',
      'dns.nameserver-policy.example.org',
    ],
    [
      "dns: {fake-ip-filter-mode: rule, fake-ip-filter: ['MATCH,DIRECT']}",
      'dns.fake-ip-filter.0',
    ],
    [
      "dns: {fake-ip-filter-mode: rule, fake-ip-filter: ['RULE-SET,unknown,real-ip']}",
      'dns.fake-ip-filter.0',
    ],
    ['rules: ["DOMAIN-SUFFIX,,DIRECT"]', 'rules.0'],
    ['rules: MATCH,DIRECT', 'rules'],
    [
      'proxy-groups: [{name: A, type: select, proxies: B}]',
      'proxy-groups.0.proxies',
    ],
    ['{}', ''],
  ])('blocks %s', (yaml, path) => {
    expect(
      openDocument(yaml).diagnostics.some(
        (d) => d.path.join('.') === path && d.severity === 'error',
      ),
    ).toBe(true)
  })

  it('detects indirect cycles but allows shared subgroups', () => {
    const groups = [
      { name: 'A', type: 'select', proxies: ['B', 'C'] },
      { name: 'B', type: 'select', proxies: ['C'] },
      { name: 'C', type: 'select', proxies: ['DIRECT'] },
    ]
    expect(validateDocument({ 'proxy-groups': groups })).toEqual([])
    groups[2]!.proxies = ['A']
    expect(validateDocument({ 'proxy-groups': groups })).toEqual([
      expect.objectContaining({
        path: ['proxy-groups', 2, 'proxies', 0],
        severity: 'error',
      }),
    ])
  })

  it('flags shadowed rows without blocking advanced configurations', () => {
    expect(
      validateDocument({
        rules: ['MATCH,DIRECT', 'DOMAIN,example.org,REJECT'],
      }),
    ).toMatchObject([{ severity: 'warning', path: ['rules', 1] }])
  })
})
