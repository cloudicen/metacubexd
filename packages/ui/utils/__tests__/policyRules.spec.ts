import { describe, expect, it } from 'vitest'
import { editRule, insertRule, ruleParts } from '../policyRules'

describe('policy rule rows', () => {
  it('inserts before the terminal rule without mutating the original', () => {
    const original = ['DOMAIN,example.org,DIRECT', 'MATCH,REJECT']
    expect(insertRule(original, false)).toEqual({
      index: 1,
      next: [original[0], 'DOMAIN-SUFFIX,,DIRECT', original[1]],
    })
    expect(original).toHaveLength(2)
  })
  it('defaults new DNS rule sets to real addresses for unmatched domains', () => {
    expect(insertRule([], true).next).toEqual([
      'DOMAIN-SUFFIX,,fake-ip',
      'MATCH,real-ip',
    ])
    expect(
      editRule('DOMAIN,example.org,fake-ip', {
        type: 'MATCH',
        target: 'real-ip',
      }),
    ).toBe('MATCH,real-ip')
  })
  it('preserves logical payloads and flags on a target change', () => {
    const line = 'AND,((DOMAIN,a.test),(NETWORK,TCP)),A'
    expect(editRule(line, { target: 'B' })).toBe(
      'AND,((DOMAIN,a.test),(NETWORK,TCP)),B',
    )
    expect(ruleParts('SUB-RULE,(NETWORK,TCP),child').target).toBe('child')
    expect(
      editRule('RULE-SET,example,DIRECT,no-resolve', { target: 'B' }),
    ).toBe('RULE-SET,example,B,no-resolve')
  })
})
