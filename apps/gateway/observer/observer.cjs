// Host-network observer loader. No command can modify another nft table.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')

const table = 'mcxd_observer'
const marker = 'mcxd-observer-v1:'
const layouts = {
  inet: {
    input4: 'input', input6: 'input',
    output4: 'output', output6: 'output',
    forward4: 'forward', forward6: 'forward',
    tproxy4: 'input', redirected_output4: 'output',
  },
  bridge: { forward_l2: 'forward' },
}

function nft(args, input) {
  return execFileSync('nft', args, {
    encoding: 'utf8',
    input,
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
  })
}

function json(args) {
  return JSON.parse(nft(['-j', ...args])).nftables
}

function present() {
  return new Set(json(['list', 'tables'])
    .flatMap(item => item.table?.name === table ? [item.table.family] : [])
    .filter(family => Object.hasOwn(layouts, family)))
}

// Ownership marker plus exact object schema: a foreign or altered table is
// never replaced automatically. Rule expressions may carry live counters.
function validate(family) {
  const entries = json(['list', 'table', family, table])
  const sets = entries.flatMap(item => item.set ? [item.set] : [])
  const chains = entries.flatMap(item => item.chain ? [item.chain] : [])
  const rules = entries.flatMap(item => item.rule ? [item.rule] : [])
  const layout = layouts[family]
  assert.deepEqual(sets.map(set => set.name).sort(), Object.keys(layout).sort(), 'observer sets mismatch')
  assert.deepEqual(chains.map(chain => chain.name).sort(), [...new Set(Object.values(layout))].sort(), 'observer chains mismatch')
  for (const set of sets) {
    const pair = set.name.startsWith('forward')
    const types = Array.isArray(set.type) ? set.type : String(set.type).split(/\s*\.\s*/)
    assert.deepEqual(types, pair ? ['ifname', 'ifname'] : ['ifname'])
    assert.equal(set.size, pair ? 16384 : 4096)
    assert.ok(set.flags?.includes('dynamic'), 'observer set is not dynamic')
  }
  for (const chain of chains) {
    assert.equal(chain.type, 'filter')
    assert.equal(chain.hook, chain.name)
    assert.equal(chain.prio, 100)
    assert.equal(chain.policy, 'accept')
  }
  const seen = []
  const generations = new Set()
  for (const rule of rules) {
    const comment = rule.comment ?? rule.expr?.find(item => item.comment)?.comment
    assert.equal(typeof comment, 'string', 'observer marker missing')
    assert.ok(comment.startsWith(marker), 'foreign rule')
    const [name, generation] = comment.slice(marker.length).split(':')
    assert.match(generation ?? '', /^[a-f0-9]{16}$/, 'invalid observer generation')
    generations.add(generation)
    assert.ok(Object.hasOwn(layout, name), 'unknown observer marker')
    assert.equal(rule.chain, layout[name])
    assert.ok(rule.expr.some(item => Object.hasOwn(item, 'counter')), 'aggregate counter missing')
    assert.ok(rule.expr.every(item => Object.keys(item).every(key =>
      ['match', 'counter', 'set', 'dynset', 'comment'].includes(key),
    )), 'unexpected observer statement')
    seen.push(name)
  }
  assert.deepEqual(seen.sort(), Object.keys(layout).sort(), 'observer rule marker mismatch')
  assert.equal(generations.size, 1, 'inconsistent observer generation')
}

function install(checkOnly = false) {
  const active = present()
  for (const family of active) validate(family)
  const missing = Object.keys(layouts).filter(family => !active.has(family))
  if (missing.length) {
    const generation = randomBytes(8).toString('hex')
    const batch = missing.map(family => fs.readFileSync(path.join(__dirname, family + '.nft'), 'utf8')
      .replace(/mcxd-observer-v1:([a-z0-9_]+)"/g, (_, name) => marker + name + ':' + generation + '"')).join('\n')
    nft(['-c', '-f', '-'], batch)
    if (checkOnly) {
      console.log('Observer syntax check passed:', missing.join(', '))
      return
    }
    nft(['-f', '-'], batch)
  }
  for (const family of Object.keys(layouts)) validate(family)
  console.log('Observer tables verified; existing counters retained')
}

function remove() {
  const families = [...present()]
  for (const family of families) validate(family)
  if (!families.length) return
  const batch = families.map(family => `delete table ${family} ${table}`).join('\n') + '\n'
  nft(['-c', '-f', '-'], batch)
  nft(['-f', '-'], batch)
  console.log('Observer tables removed')
}

function check() {
  for (const family of Object.keys(layouts)) validate(family)
}

const action = process.argv[2]
if (action === 'install') {
  install(false)
  if (process.argv.includes('--hold')) setInterval(() => {}, 3600000)
} else if (action === 'dry-run') {
  install(true)
} else if (action === 'remove') {
  remove()
} else if (action === 'check') {
  check()
} else {
  throw new Error('Usage: observer.cjs install [--hold] | dry-run | check | remove')
}
