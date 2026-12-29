import { networkIssues, openDocument } from '@metacubexd/config-editor'
import type { Actor } from './engine'
import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Lab, LinuxHost } from './adapters'
import { Engine } from './engine'
import { Denied, ensure, sha } from './policy'
import { Journal } from './store'
import { HostNft, LabNft, NftManager } from './nft-manager'

async function main() {
  process.umask(0o077)
  const env = process.env
  const dir = env.MCXD_STORE!
  ensure(
    dir && ['lab', 'read-only', 'policy'].includes(env.MCXD_MODE ?? ''),
    '必须指定模式和独立数据目录',
  )
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const st = lstatSync(dir)
  ensure(
    st.isDirectory() && !(st.mode & 0o077) && st.uid === process.getuid?.(),
    '数据目录必须为当前用户私有',
  )
  const journal = new Journal(dir, Buffer.from(env.MCXD_KEY ?? '', 'hex'))
  const space = env.MCXD_MODE === 'lab' ? 'lab' : 'host'
  const stored = journal.read<string>('space')
  ensure(!stored || stored === space, '禁止混用模拟与生产数据')
  journal.write('space', space)
  const tickId = `tick:${env.MCXD_MODE}`
  const ready = () => {
    const age = Date.now() - (journal.read<number>(tickId) ?? 0)
    return age >= 0 && age < 6500
  }
  const adapter = space === 'lab' ? new Lab(dir, ready) : new LinuxHost(ready)
  const engine = new Engine(
    journal,
    adapter,
    Date.now,
    space === 'lab'
      ? Math.max(3000, Number(env.MCXD_LAB_MS) || 120000)
      : 120000,
  )
  const nft = new NftManager(
    journal,
    space === 'lab' ? new LabNft(journal) : new HostNft(),
    ready,
    space === 'lab' || env.MCXD_NFT_MANAGEMENT === '1',
    space === 'lab',
    Date.now,
    space === 'lab' ? Number(env.MCXD_LAB_MS) || 7000 : 120000,
    space === 'lab'
      ? (env.MCXD_LAB_BOOT_ID ?? 'lab')
      : readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
  )
  const command = process.argv[2]
  if (command === 'inspect') {
    const { identity, version, issues, raw, scriptNotes } =
      await adapter.inspect()
    console.log(
      JSON.stringify({
        identity,
        version,
        issues,
        scriptNotes,
        configHash: sha(raw),
      }),
    )
    journal.close()
    return
  }
  if (command === 'preflight') {
    ensure(adapter.mode === 'policy', '需在发布模式下预检')
    const snapshot = await adapter.inspect()
    const issues = [
      ...snapshot.issues,
      ...networkIssues(snapshot.network, openDocument(snapshot.raw).data),
    ]
    ensure(!issues.length, issues.join(' · '))
    ensure(
      sha(snapshot.raw) === env.MCXD_BASE_SHA,
      '当前文件与登记的基线不一致',
    )
    const checks = await adapter.validate(snapshot, snapshot.raw)
    await adapter.verify(snapshot.raw)
    const live = await adapter.inspect()
    ensure(
      live.raw === snapshot.raw &&
        live.identity === snapshot.identity &&
        live.fingerprint === snapshot.fingerprint,
      '预检期间现网发生变化',
    )
    console.log(JSON.stringify({ checks, connectivity: 'passed' }))
    journal.close()
    return
  }
  if (command === 'recover') {
    const nftResult = await nft.recover(true)
    const result = await engine.recover(true)
    if (nftResult?.stage === 'blocked') process.exitCode = 1
    if (result?.stage === 'blocked') process.exitCode = 1
    journal.close()
    return
  }
  if (command === 'watch') {
    const tick = async () => {
      try {
        journal.write(tickId, Date.now())
        await nft.startup()
        await nft.recover()
        const result = await engine.recover()
        if (result) console.error('Recovery:', result.id, result.stage)
      } catch {
        console.error('Gateway transaction busy or unavailable')
      }
      setTimeout(tick, 1500)
    }
    await tick()
    return
  }
  ensure(command === 'serve', '请选择 serve、watch 或 recover')
  const socket = env.MCXD_SOCKET ?? join(dir, 'worker.sock')
  const users = JSON.parse(env.MCXD_USERS ?? '{}') as Record<
    string,
    { token: string; role: Actor['role'] }
  >
  ensure(
    Object.keys(users).length &&
      new Set(Object.values(users).map((u) => u.token)).size ===
        Object.keys(users).length &&
      Object.entries(users).every(
        ([name, user]) =>
          /^[\w.-]{1,40}$/.test(name) &&
          typeof user.token === 'string' &&
          user.token.length >= 32 &&
          ['reader', 'editor', 'publisher', 'nft'].includes(user.role),
      ),
    '需要为每位操作员设置独立的强令牌和角色',
  )
  if (existsSync(socket)) {
    ensure(lstatSync(socket).isSocket(), '套接字路径冲突')
    unlinkSync(socket)
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    try {
      const token = sha(req.headers.authorization ?? '')
      const user = Object.entries(users).find(([, u]) =>
        timingSafeEqual(
          Buffer.from(sha(`Bearer ${u.token}`)),
          Buffer.from(token),
        ),
      )
      if (!user) {
        res.writeHead(401).end('{"error":"认证失败"}')
        return
      }
      const peer = String(req.headers['x-peer'] ?? '')
      const connection = String(req.headers['x-connection'] ?? '')
      ensure(req.method === 'POST' && connection && peer, '请求不完整')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        ensure(size <= 1024 * 1024, '请求过大')
        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      ensure(
        input &&
          typeof input === 'object' &&
          !Array.isArray(input) &&
          !('experiment' in input),
        '禁止提交网络写入',
      )
      const action = req.url!.slice(1)
      const actor = { name: user[0], role: user[1].role, peer, connection }
      const result = action.startsWith('nft')
        ? await nft.request(actor, action, input)
        : await engine.request(actor, action, input)
      res.end(JSON.stringify(result))
    } catch (e) {
      res.writeHead(e instanceof Denied ? 409 : 503).end(
        JSON.stringify({
          error:
            e instanceof Denied
              ? e.message
              : '操作失败，请检查本机依赖、执行锁和恢复状态',
        }),
      )
    }
  })
  server.requestTimeout = 15000
  server.listen(socket, () => chmodSync(socket, 0o660))
}
main().catch((e) => {
  console.error(e instanceof Denied ? e.message : 'Gateway startup failed')
  process.exitCode = 1
})
