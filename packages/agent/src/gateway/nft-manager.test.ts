import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Journal } from './store'
import { LabNft, NftManager, validateTable } from './nft-manager'
import { sha } from './policy'
const actor = {
  name: 'admin',
  role: 'publisher' as const,
  peer: 'lab',
  connection: 'a',
}
const key = { family: 'inet', name: 'mcxd_user_lab' }
const text =
  'table inet mcxd_user_lab { chain input { type filter hook input priority 100; policy accept; counter } }'
it('rejects unowned tables, preprocessing and extra top-level commands', () => {
  expect(() => validateTable(key, text)).not.toThrow()
  for (const x of [
    text + '\nflush ruleset',
    text.replace('counter', 'include "/etc/nftables.conf"'),
    text.replace('mcxd_user_lab', 'clash'),
    text.slice(0, -1),
  ])
    expect(() => validateTable(key, x)).toThrow()
  expect(() =>
    validateTable({ family: 'ip', name: 'clash' }, 'table ip clash {}'),
  ).toThrow()
})
it('applies, confirms on fresh connection, preserves disabled definition and rolls back expired rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcxd-nft-test-'))
  const journal = new Journal(dir, Buffer.alloc(32, 42))
  const backend = new LabNft(journal)
  let now = 1000
  const manager = new NftManager(
    journal,
    backend,
    () => true,
    true,
    true,
    () => now,
    3000,
  )
  async function plan(enabled: boolean, base: string, definition = text) {
    return (await manager.request(actor, 'nftplan', {
      ...key,
      text: definition,
      enabled,
      base,
    })) as { id: string }
  }
  try {
    await expect(
      manager.request({ ...actor, role: 'reader' }, 'nftplan', {}),
    ).rejects.toThrow()
    let p = await plan(true, sha(''))
    await manager.request(actor, 'nftapply', { id: p.id })
    expect(await backend.read(key)).toBe(text)
    await expect(
      manager.request(actor, 'nftconfirm', { id: p.id }),
    ).rejects.toThrow()
    await manager.request({ ...actor, connection: 'b' }, 'nftconfirm', {
      id: p.id,
    })
    p = await plan(false, sha(text))
    await manager.request(actor, 'nftapply', { id: p.id })
    expect(await backend.read(key)).toBeNull()
    now += 3500
    await manager.recover()
    expect(await backend.read(key)).toBe(text)
    p = await plan(false, sha(text))
    await manager.request(actor, 'nftapply', { id: p.id })
    await manager.request({ ...actor, connection: 'c' }, 'nftconfirm', {
      id: p.id,
    })
    const state = (await manager.request(actor, 'nftstate', {})) as {
      tables: { name: string; enabled: boolean; text: string }[]
    }
    expect(state.tables).toContainEqual(
      expect.objectContaining({ name: key.name, enabled: false, text }),
    )
  } finally {
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
