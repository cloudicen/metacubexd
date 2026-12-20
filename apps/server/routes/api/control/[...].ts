import type { NodeListener } from 'h3'
import { defineEventHandler, fromNodeMiddleware, toNodeListener } from 'h3'
import { forwardGateway, gatewayMode } from '../../../lib/gateway'
import { getAgent } from '../../../lib/supervisor'

let cachedRouter: ReturnType<typeof getAgent>['router'] | undefined
let cachedListener: NodeListener | undefined

function getControlListener(): NodeListener {
  const { router } = getAgent()
  if (router !== cachedRouter || !cachedListener) {
    cachedRouter = router
    cachedListener = toNodeListener(router)
  }
  return cachedListener
}

// The agent router is an h3 app whose internal routes are absolute
// ('/api/control/...'). Forward the original request lazily so getAgent() is
// initialized on demand rather than frozen at module import time.
export default defineEventHandler(
  fromNodeMiddleware((req, res, _next) => {
    if (gatewayMode()) {
      void forwardGateway(req, res).catch(() => res.destroy())
      return
    }
    getControlListener()(req, res)
  }),
)
