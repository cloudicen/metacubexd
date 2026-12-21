// Local-only integration exercise of the compiled UI, HTTP broker, executor and watchdog.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const temp = mkdtempSync('/tmp/mcxd-gateway-')
const listener = createServer()
await new Promise((done) => listener.listen(0, '127.0.0.1', done))
const port = listener.address().port
await new Promise((done) => listener.close(done))
const origin = 'http://127.0.0.1:' + port
const token = randomBytes(32).toString('hex')
const socket = temp + '/api.sock'
const common = { PATH: process.env.PATH, HOME: temp, MCXD_SOCKET: socket }
const demo = process.argv.includes('--demo')
const worker = {
  ...common,
  MCXD_MODE: 'lab',
  MCXD_STORE: temp,
  MCXD_KEY: randomBytes(32).toString('hex'),
  MCXD_LAB_MS: demo ? '120000' : '7000',
  MCXD_LAB_MIHOMO: process.env.MCXD_LAB_MIHOMO,
  MCXD_USERS: JSON.stringify({ tester: { token, role: 'publisher' } }),
}
const children = []
function launch(file, args, env) {
  const proc = spawn(process.execPath, [file, ...args], {
    cwd: root,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  children.push(proc)
  return proc
}
async function until(fn) {
  for (let i = 0; i < 120; i++) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error('Timed out')
}
const exe = 'packages/agent/dist/executor.cjs'
const api = (action, auth = token, source = origin) =>
  fetch(origin + '/api/control/' + action, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + auth,
      Origin: source,
      'Content-Type': 'application/json',
    },
    body: '{}',
  })
let browser
try {
  const executor = launch(exe, ['serve'], worker)
  await until(() => existsSync(socket))
  const initial = readFileSync(temp + '/lab.yaml', 'utf8')
  launch(exe, ['watch'], worker)
  const web = launch('apps/server/.output/server/index.mjs', [], {
    ...common,
    HOST: '127.0.0.1',
    PORT: String(port),
    MCXD_GATEWAY: '1',
    MCXD_ORIGIN: origin,
    CONTROL_TOKEN: 'should-not-leak',
  })
  await until(() =>
    fetch(origin + '/config.js')
      .then((r) => r.ok)
      .catch(() => false),
  )
  const cfg = await (await fetch(origin + '/config.js')).text()
  assert.match(cfg, /"gateway":true/)
  assert.ok(!cfg.includes('should-not-leak'))
  assert.equal((await api('gateway/state', 'invalid')).status, 401)
  assert.equal(
    (await api('gateway/state', token, 'https://invalid.example')).status,
    403,
  )
  assert.equal((await api('kernel/start')).status, 404)
  assert.equal((await api('gateway/state')).status, 200)
  assert.equal((await api('gateway/topology', 'invalid')).status, 401)
  assert.equal(
    (await api('gateway/topology', token, 'https://invalid.example')).status,
    403,
  )
  const topology = await api('gateway/topology')
  assert.equal(topology.status, 200)
  const topologyBody = await topology.json()
  assert.ok(topologyBody.sampledAt > 0)
  assert.ok(topologyBody.matrix?.rows.length > 0)
  assert.ok(topologyBody.matrix.rows.some((row) => row.category === 'tproxy'))
  assert.ok(topologyBody.matrix.rows.some((row) => row.category === 'forward'))
  console.log('PASS authentication, origin, legacy routes, config.js')
  if (demo) {
    console.log(
      'Local lab',
      origin,
      '\nTemporary lab token',
      token,
      '\nPress Ctrl+C to close the lab and discard temporary data.',
    )
    await new Promise((done) => {
      process.once('SIGINT', done)
      process.once('SIGTERM', done)
    })
  } else {
    browser = await chromium.launch({
      channel: process.env.MCXD_CHROME || 'chrome',
      headless: true,
    })
    const page = await browser.newPage({
      viewport: { width: 1340, height: 900 },
    })
    await page.route('**/*', (r) =>
      r
        .request()
        .url()
        .startsWith(origin + '/')
        ? r.continue()
        : r.abort(),
    )
    page.setDefaultTimeout(9000)
    page.on('pageerror', (err) => console.error(err.message))
    page.on('dialog', (d) => d.accept())
    const button = (name) =>
      page.getByRole('button', { name, exact: true }).click()
    await page.goto(origin)
    await page.getByLabel('操作员令牌').fill(token)
    await button('登录')
    await page.getByText('转发路径').waitFor()
    await button('实时拓扑')
    await page
      .getByRole('status')
      .filter({ hasText: /每 2 秒采样/ })
      .waitFor()
    const graph = page.locator('[data-topology-graph]')
    await graph.locator('.flow-dot').first().waitFor()
    assert.equal(
      await graph.locator('[data-graph-node][aria-label^="veth"]').count(),
      0,
    )
    const toggle = page.getByLabel('显示 veth')
    await toggle.check()
    assert.ok(
      (await graph.locator('[data-graph-node][aria-label^="veth"]').count()) >
        0,
    )
    await toggle.uncheck()
    const layout = await graph.evaluate((svg) => {
      const nodes = [...svg.querySelectorAll('[data-graph-node]')].map(
        (node) => {
          const [x, y] = node
            .getAttribute('transform')
            .match(/-?\d+(?:\.\d+)?/g)
            .map(Number)
          return { id: node.dataset.graphNode, x, y }
        },
      )
      const edges = [...svg.querySelectorAll('[data-graph-edge]')]
      const pairs = new Set()
      const overlaps = []
      for (const edge of edges) {
        const { edgeFrom: from, edgeTo: to } = edge.dataset
        const key = [from, to].sort().join('|')
        if (pairs.has(key)) overlaps.push('duplicate ' + key)
        pairs.add(key)
        const path = edge.querySelector('path')
        const length = path.getTotalLength()
        for (let i = 0; i < length; i += 2) {
          const { x, y } = path.getPointAtLength(i)
          const hit = nodes.find(
            (n) =>
              n.id !== from &&
              n.id !== to &&
              x > n.x + 1 &&
              x < n.x + 177 &&
              y > n.y + 1 &&
              y < n.y + 63,
          )
          if (hit) {
            overlaps.push(key + ' crosses ' + hit.id)
            break
          }
        }
      }
      return overlaps
    })
    assert.deepEqual(layout, [])
    await graph.locator('[data-graph-node="hook:prerouting"]').click()
    await page.locator('[data-hook-rule]').first().waitFor()
    assert.ok(
      (await page.locator('[data-topology-details] .hook-chain').count()) > 0,
    )
    const matrix = page.locator('[data-traffic-matrix]')
    await matrix.waitFor()
    await matrix.getByRole('button', { name: '转发', exact: true }).click()
    await matrix.locator('[data-matrix-row]').first().waitFor()
    await matrix
      .getByRole('button', { name: 'wg1 到 wg2', exact: true })
      .click()
    await matrix.locator('[data-matrix-selection]').waitFor()
    await matrix.getByRole('button', { name: 'TPROXY', exact: true }).click()
    await matrix.locator('[data-matrix-row]').first().waitFor()
    await button('暂停实时采样')
    await page
      .getByRole('status')
      .filter({ hasText: /已暂停 ·/ })
      .waitFor()
    await button('继续实时采样')
    await page
      .getByRole('status')
      .filter({ hasText: /每 2 秒采样/ })
      .waitFor()
    if (process.env.MCXD_TOPOLOGY_SHOT)
      await page.screenshot({ path: process.env.MCXD_TOPOLOGY_SHOT })
    await button('网络总览')
    if (process.env.MCXD_SHOT)
      await page.screenshot({ path: process.env.MCXD_SHOT })
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    for (const [tab, selector, total] of [
      ['站点状态', '[data-wg]', 3],
      ['选路检查', '[data-route]', 9],
    ]) {
      await button(tab)
      assert.equal(await page.locator(selector).count(), total)
      assert.ok(
        await page.evaluate(
          () => document.querySelector('.gw').scrollWidth <= window.innerWidth,
        ),
      )
      if (tab === '站点状态') {
        assert.equal(await page.locator('[data-neighbor]').count(), 2)
        await page.locator('[data-ospf]').getByText('up Running').waitFor()
        await page.locator('[data-table]').getByText('106').waitFor()
        await page.locator('summary').first().click()
        await page.getByText('从未握手').waitFor()
      }
    }
    assert.equal(
      await page.getByRole('button', { name: 'nft 命中', exact: true }).count(),
      0,
    )
    await page.setViewportSize({ width: 1340, height: 900 })
    await button('nft 规则管理')
    await page.getByLabel('表名', { exact: true }).fill('mcxd_user_smoke')
    await button('校验表规则')
    await page.getByText('语法校验通过，等待应用。').waitFor()
    await button('应用并等待确认')
    await button('确认保留')
    await page.getByText('最近事务 confirmed').waitFor()
    await page.getByRole('button', { name: /inet mcxd_user_smoke/ }).click()
    await button('文本编辑')
    assert.match(
      await page.getByLabel('NFT 表文本').inputValue(),
      /mcxd_user_smoke/,
    )
    await page.getByLabel('启用', { exact: true }).uncheck()
    await button('校验表规则')
    await button('应用并等待确认')
    await button('立即回滚')
    await page.getByText(/最近事务 restored/).waitFor()
    await button('网络总览')
    await button('编辑策略')
    await button('代理分组')
    await button('DNS 策略')
    await button('YAML')
    await page.locator('.monaco-editor').first().waitFor()
    await button('分流规则')
    async function change(domain) {
      const field = page.getByLabel('规则 1', { exact: true })
      await field.fill('DOMAIN-SUFFIX,' + domain + ',出口')
      await field.blur()
      await button('联合校验')
      await page.getByText('联合校验通过').waitFor()
      await button('应用并等待确认')
      await page.getByText('确认连通并保留').waitFor()
    }
    await change('example.net')
    await button('立即回滚')
    await page.getByText(/已恢复上一版本/).waitFor()
    assert.equal(readFileSync(temp + '/lab.yaml', 'utf8'), initial)
    await button('策略编辑')
    await change('one.example')
    await button('确认连通并保留')
    await page.getByText('已确认', { exact: true }).waitFor()
    const confirmed = readFileSync(temp + '/lab.yaml', 'utf8')
    assert.ok(confirmed.includes('one.example'))
    console.log(
      'PASS desktop & mobile UI, Monaco, manual rollback, confirmed commit',
    )
    await button('策略编辑')
    await change('two.example')
    executor.kill('SIGKILL')
    web.kill()
    await browser.close()
    await until(() => readFileSync(temp + '/lab.yaml', 'utf8') === confirmed)
    console.log(
      'PASS independent watchdog after SIGKILL and browser / HTTP shutdown',
    )
  }
} catch (e) {
  if (browser?.isConnected()) {
    const tab = browser.contexts()[0]?.pages()[0]
    if (tab) console.error((await tab.locator('body').innerText()).slice(-800))
  }
  throw e
} finally {
  await browser?.close()
  for (const child of children)
    if (child.exitCode === null && !child.killed) child.kill()
  await sleep(250)
  rmSync(temp, { recursive: true, force: true })
}
