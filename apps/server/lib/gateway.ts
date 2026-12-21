import type { IncomingMessage, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'

export function gatewayMode() {
  const mode = process.env.MCXD_GATEWAY
  if (mode === '1') return true
  if ((mode !== undefined && mode !== '0') || process.env.MCXD_SOCKET)
    throw new Error(
      'Refusing to start a bundled kernel with ambiguous gateway settings',
    )
  return false
}
const connections = new WeakMap<object, string>()
const actions = new Set([
  'state',
  'topology',
  'nftstate',
  'nftplan',
  'nftapply',
  'nftconfirm',
  'nftrollback',
  'status',
  'draft',
  'plan',
  'version',
  'apply',
  'challenge',
  'confirm',
  'rollback',
])

// No general-purpose controller proxy. Credentials are checked by the worker.
// Direct HTTP/1.1 only: close after each call to force an independent round trip.
export async function forwardGateway(
  req: IncomingMessage,
  res: ServerResponse,
) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('connection', 'close')
  res.setHeader('content-type', 'application/json')
  const action = req.url?.match(/^\/api\/control\/gateway\/([a-z]+)$/)?.[1]
  if (!action || !actions.has(action)) {
    res.writeHead(404).end('{}')
    return
  }
  const socketPath = process.env.MCXD_SOCKET
  if (
    !socketPath ||
    !process.env.MCXD_ORIGIN ||
    req.method !== 'POST' ||
    req.headers.origin !== process.env.MCXD_ORIGIN ||
    req.headers['content-type'] !== 'application/json' ||
    !req.headers.authorization?.startsWith('Bearer ')
  ) {
    res.writeHead(403).end('{"error":"请检查登录令牌和管理入口"}')
    return
  }
  let id = connections.get(req.socket)
  if (!id) {
    id = randomUUID()
    connections.set(req.socket, id)
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) {
      res.writeHead(413).end('{}')
      return
    }
    chunks.push(chunk)
  }
  const client = request(
    {
      socketPath,
      path: `/${action}`,
      method: 'POST',
      headers: {
        authorization: req.headers.authorization,
        'x-peer': req.socket.remoteAddress ?? '',
        'x-connection': id,
      },
      timeout: 90000,
    },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502)
      reply.pipe(res)
    },
  )
  client.on('timeout', () => client.destroy())
  client.on('error', () => {
    if (!res.headersSent)
      res.writeHead(503).end('{"error":"执行服务不可达，请查看恢复状态"}')
    else res.destroy()
  })
  client.end(Buffer.concat(chunks))
}
