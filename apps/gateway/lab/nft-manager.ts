// Isolated Linux network namespace only; never execute on the production host.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { Journal } from '../../../packages/agent/src/gateway/store'
import {
  HostNft,
  NftManager,
} from '../../../packages/agent/src/gateway/nft-manager'
import { sha } from '../../../packages/agent/src/gateway/policy'
const key = Buffer.alloc(32, 10)
const backend = new HostNft()
const actor = {
  name: 'lab',
  role: 'nft' as const,
  peer: 'test',
  connection: 'first',
}
const table = { family: 'inet', name: 'mcxd_user_lab' }
const good = `table inet mcxd_user_lab {
 chain input {
 type filter hook input priority 100; policy accept;
 counter
 }
}`
const bad = `table inet mcxd_user_lab {
 chain input {
 type filter hook input priority 100; policy accept;
 tcp dport 18080 drop
 }
}`
if (process.argv[2] === 'watch') {
  const journal = new Journal(process.argv[3]!, key)
  const manager = new NftManager(
    journal,
    backend,
    () => true,
    true,
    false,
    Date.now,
    3000,
  )
  const tick = async () => {
    try {
      await manager.startup()
      journal.write('nft-lab-tick', Date.now())
      await manager.recover()
    } catch (error) {
      console.error('watch', error)
    }
    setTimeout(tick, 150)
  }
  void tick()
} else {
  const dir = mkdtempSync(join(tmpdir(), 'mcxd-nft-real-'))
  const journal = new Journal(dir, key)
  const manager = new NftManager(
    journal,
    backend,
    () => Date.now() - (journal.read<number>('nft-lab-tick') ?? 0) < 1000,
    true,
    false,
    Date.now,
    3000,
  )
  const watcher = spawn(process.execPath, [process.argv[1]!, 'watch', dir], {
    stdio: 'inherit',
  })
  const server = createServer((_req, res) => {
    res.setHeader('Connection', 'close')
    res.end('reachable')
  })
  async function main() {
    await new Promise<void>((resolve) =>
      server.listen(18080, '127.0.0.1', resolve),
    )
    const before = await backend.list()
    assert(!before.some((t) => t.name === table.name))
    for (let i = 0; i < 40 && !journal.read('nft-lab-tick'); i++)
      await sleep(100)
    const request = (input: Record<string, unknown>) =>
      manager.request(actor, 'nftplan', input) as Promise<{ id: string }>
    let plan = await request({
      ...table,
      text: good,
      enabled: true,
      base: sha(''),
    })
    await manager.request(actor, 'nftapply', { id: plan.id })
    await manager.request({ ...actor, connection: 'new' }, 'nftconfirm', {
      id: plan.id,
    })
    const baseline = await backend.read(table)
    assert(baseline)
    assert.equal(
      await (await fetch('http://127.0.0.1:18080')).text(),
      'reachable',
    )
    plan = await request({
      ...table,
      text: bad,
      enabled: true,
      base: sha(baseline),
    })
    await manager.request(actor, 'nftapply', { id: plan.id })
    await assert.rejects(
      fetch('http://127.0.0.1:18080', { signal: AbortSignal.timeout(800) }),
    )
    console.log('PASS real nft rule blocks WebUI access')
    for (let i = 0; i < 50; i++) {
      if (
        journal.read<{ stage: string }>('nft-transaction')?.stage === 'restored'
      )
        break
      await sleep(200)
    }
    assert.equal(
      journal.read<{ stage: string }>('nft-transaction')?.stage,
      'restored',
    )
    assert.equal(await backend.read(table), baseline)
    assert.equal(
      await (
        await fetch('http://127.0.0.1:18080', {
          signal: AbortSignal.timeout(1500),
        })
      ).text(),
      'reachable',
    )
    console.log(
      'PASS independent watchdog restores WebUI and previous nft table',
    )
    watcher.kill('SIGTERM')
    await new Promise<void>((resolve) => watcher.once('exit', () => resolve()))
    const staging = new NftManager(
      journal,
      backend,
      () => true,
      true,
      false,
      Date.now,
      3000,
    )
    const stagePlan = (input: Record<string, unknown>) =>
      staging.request(actor, 'nftplan', input) as Promise<{ id: string }>
    const disabled = { family: 'inet', name: 'mcxd_user_disabled' }
    const disabledPlan = await stagePlan({
      ...disabled,
      text: good.replace(table.name, disabled.name),
      enabled: false,
      base: sha(''),
    })
    await staging.request(actor, 'nftapply', { id: disabledPlan.id })
    await staging.request({ ...actor, connection: 'disabled' }, 'nftconfirm', {
      id: disabledPlan.id,
    })
    plan = await stagePlan({
      ...table,
      text: bad,
      enabled: true,
      base: sha(baseline),
    })
    await staging.request(actor, 'nftapply', { id: plan.id })
    // Emulate the kernel losing all managed tables across a reboot while
    // retaining the durable journal. Start a replacement watchdog boot.
    await backend.apply(table, await backend.read(table), null)
    const restarted = new NftManager(
      journal,
      backend,
      () => true,
      true,
      false,
      Date.now,
      3000,
      'boot-two',
    )
    await restarted.startup()
    assert.equal(await backend.read(table), baseline)
    assert.equal(await backend.read(disabled), null)
    assert.equal(
      journal.read<{ stage: string }>('nft-transaction')?.stage,
      'restored',
    )
    assert.equal(
      await (
        await fetch('http://127.0.0.1:18080', {
          signal: AbortSignal.timeout(1500),
        })
      ).text(),
      'reachable',
    )
    console.log(
      'PASS new kernel restores confirmed table, leaves disabled table absent and cancels pending DROP',
    )
    await backend.apply(table, baseline, null)
    assert.deepEqual(await backend.list(), before)
    console.log('PASS unrelated nft tables unchanged')
  }
  main()
    .catch((e) => {
      console.error(e)
      process.exitCode = 1
    })
    .finally(async () => {
      watcher.kill('SIGTERM')
      await new Promise<void>((resolve) => {
        if (watcher.exitCode !== null || watcher.signalCode !== null) resolve()
        else watcher.once('exit', () => resolve())
      })
      const current = await backend.read(table)
      if (current) await backend.apply(table, current, null)
      server.close()
      journal.close()
      rmSync(dir, { recursive: true, force: true })
    })
}
