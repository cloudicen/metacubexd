import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { atomic, localController } from './adapters'

it.skipIf(!process.env.TEST_MIHOMO_BIN)(
  'applies and reverses a real ruleset on the same loopback Mihomo PID',
  async () => {
    const server = createServer()
    await new Promise<void>((done, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', done)
    })
    const addr = server.address()
    await new Promise<void>((done) => server.close(() => done()))
    if (!addr || typeof addr === 'string') throw new Error('No port')
    const secret = randomUUID()
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mcxd-native-')))
    const file = join(dir, 'config.yaml')
    const old = JSON.stringify({
      secret,
      'external-controller': `127.0.0.1:${addr.port}`,
      mode: 'rule',
      rules: ['DOMAIN-SUFFIX,old.example,DIRECT', 'MATCH,REJECT'],
    })
    const next = old.replace('old.example', 'new.example')
    writeFileSync(file, old)
    const controller = localController(addr.port, secret)
    const child = spawn(process.env.TEST_MIHOMO_BIN!, ['-d', dir, '-f', file], {
      stdio: 'ignore',
    })
    try {
      for (let i = 0; i < 50; i++) {
        if (await controller('/version').catch(() => null)) break
        await wait(100)
      }
      expect((await controller('/rules')).rules[0].payload).toBe('old.example')
      for (const [before, after, match] of [
        [old, next, 'new.example'],
        [next, old, 'old.example'],
      ] as const) {
        atomic(file, before, after)
        await controller('/configs', { path: file })
        expect((await controller('/rules')).rules[0].payload).toBe(match)
        expect(child.exitCode).toBeNull()
      }
    } finally {
      child.kill()
      rmSync(dir, { recursive: true, force: true })
    }
  },
  20000,
)
