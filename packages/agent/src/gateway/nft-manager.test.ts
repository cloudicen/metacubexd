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
    await manager.startup()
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

it('replays only confirmed definitions on a new boot and cancels pending changes and old plans', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcxd-nft-boot-'))
  const secret = Buffer.alloc(32, 42)
  let journal = new Journal(dir, secret)
  let backend = new LabNft(journal)
  const managerFor = (boot: string) =>
    new NftManager(
      journal,
      backend,
      () => true,
      true,
      true,
      () => 1000,
      3000,
      boot,
    )
  let manager = managerFor('boot-a')
  const disabled = { ...key, name: 'mcxd_user_disabled' }
  const pending = { ...key, name: 'mcxd_user_pending' }
  const definition = (name: string) => text.replace(key.name, name)
  const protectedKey = { family: 'ip', name: 'clash' }
  const protectedText = 'table ip clash {}'
  async function apply(target: typeof key, enabled: boolean, confirm: boolean) {
    const plan = (await manager.request(actor, 'nftplan', {
      ...target,
      text: definition(target.name),
      enabled,
      base: sha((await backend.read(target)) ?? ''),
    })) as { id: string }
    await manager.request(actor, 'nftapply', { id: plan.id })
    if (confirm)
      await manager.request(
        { ...actor, connection: 'confirmed' },
        'nftconfirm',
        { id: plan.id },
      )
    return plan
  }
  function reboot(boot: string) {
    journal.close()
    journal = new Journal(dir, secret)
    backend = new LabNft(journal)
    // The new kernel has only the unrelated table created by another service.
    journal.write('nft-lab', { 'ip clash': protectedText })
    manager = managerFor(boot)
  }
  try {
    await manager.startup()
    await apply(key, true, true)
    await apply(disabled, false, true)
    await apply(pending, true, false)
    reboot('boot-b')
    await expect(manager.request(actor, 'nftplan', {})).rejects.toThrow()
    await manager.startup()
    expect(await backend.read(key)).toBe(text)
    expect(await backend.read(disabled)).toBeNull()
    expect(await backend.read(pending)).toBeNull()
    expect(await backend.read(protectedKey)).toBe(protectedText)
    expect(journal.read<{ stage: string }>('nft-transaction')?.stage).toBe(
      'restored',
    )

    // An interrupted disable must restore the last confirmed enabled table.
    await apply(key, false, false)
    reboot('boot-c')
    await manager.startup()
    expect(await backend.read(key)).toBe(text)

    const stale = (await manager.request(actor, 'nftplan', {
      ...key,
      text,
      enabled: false,
      base: sha(text),
    })) as { id: string }
    reboot('boot-d')
    await manager.startup()
    await expect(
      manager.request(actor, 'nftapply', { id: stale.id }),
    ).rejects.toThrow()
    expect(await backend.read(key)).toBe(text)

    // A same-boot process restart must not rewrite a live table.
    await backend.apply(key, text, text.replace('counter', 'counter drop'))
    await managerFor('boot-d').startup()
    expect(await backend.read(key)).toContain('counter drop')
  } finally {
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('migrates legacy enabled flags and retries a failed restore without rewriting recovered tables', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcxd-nft-legacy-'))
  const journal = new Journal(dir, Buffer.alloc(32, 42))
  const other = { ...key, name: 'mcxd_user_other' }
  const disabled = { ...key, name: 'mcxd_user_disabled' }
  const otherText = text.replace(key.name, other.name)
  let available = false
  let writes = 0
  class DelayedNft extends LabNft {
    override async apply(
      target: typeof key,
      before: string | null,
      after: string | null,
    ) {
      if (target.name === other.name && !available)
        throw new Error('interface unavailable')
      writes++
      await super.apply(target, before, after)
    }
  }
  const backend = new DelayedNft(journal)
  const manager = new NftManager(journal, backend, () => true, true, true)
  try {
    journal.write('nft-definitions', {
      ['inet ' + key.name]: { text, base: sha(text) },
      ['inet ' + other.name]: { text: otherText, base: sha(otherText) },
      ['inet ' + disabled.name]: {
        text: text.replace(key.name, disabled.name),
        base: sha(''),
      },
    })
    await manager.startup()
    expect(await backend.read(key)).toBe(text)
    expect(await backend.read(other)).toBeNull()
    expect(journal.read<{ stage: string }>('nft-startup')?.stage).toBe('failed')
    await expect(manager.request(actor, 'nftplan', {})).rejects.toThrow()
    available = true
    await manager.startup()
    expect(await backend.read(other)).toBe(otherText)
    expect(await backend.read(disabled)).toBeNull()
    expect(journal.read<{ stage: string }>('nft-startup')?.stage).toBe('ready')
    expect(writes).toBe(2)
    const defs =
      journal.read<Record<string, { enabled: boolean }>>('nft-definitions')
    expect(defs?.['inet ' + disabled.name]?.enabled).toBe(false)
    expect(defs?.['inet ' + key.name]?.enabled).toBe(true)
  } finally {
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
