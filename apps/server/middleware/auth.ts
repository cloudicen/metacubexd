import { isControlTokenValid } from '@metacubexd/agent'
import { createError, defineEventHandler, getQuery, getRequestHeader } from 'h3'
import { gatewayMode } from '../lib/gateway'
import { serverEnv } from '../lib/supervisor'

const CONTROL_PREFIX = '/api/control'
const PUBLIC_CONTROL_PATHS = new Set([`${CONTROL_PREFIX}/health`])

export interface AuthInput {
  path: string
  authHeader: string | undefined
  queryToken: string | undefined
  configuredToken: string
}

export type AuthResult =
  { ok: true } | { ok: false; status: number; message: string }

/**
 * Pure auth decision. Static UI (anything not under /api/control) is public.
 * /api/control/health is public. Every other /api/control/** request requires
 * a matching token via `Authorization: Bearer <token>` OR (for SSE, which
 * cannot set headers in EventSource) a `?token=<token>` query param.
 */
export function isAuthorized(input: AuthInput): AuthResult {
  const { path, authHeader, queryToken, configuredToken } = input

  // Static UI + any non-control route: always public.
  if (!path.startsWith(CONTROL_PREFIX)) return { ok: true }

  // Public control endpoints (health).
  if (PUBLIC_CONTROL_PATHS.has(path)) return { ok: true }

  // Fail closed if the operator never configured a token.
  if (!configuredToken)
    return {
      ok: false,
      status: 503,
      message: 'CONTROL_TOKEN is not configured',
    }

  if (isControlTokenValid(authHeader, queryToken, configuredToken)) {
    return { ok: true }
  }

  return { ok: false, status: 401, message: 'Unauthorized' }
}

export default defineEventHandler((event) => {
  if (gatewayMode() && event.path.startsWith(CONTROL_PREFIX)) {
    // The Unix worker authenticates individual operators. Never authorize
    // legacy control actions with a gateway token or accept tokens in URLs.
    if (!event.path.startsWith('/api/control/gateway/'))
      throw createError({ statusCode: 404 })
    return
  }
  const rawQueryToken = getQuery(event).token
  const result = isAuthorized({
    path: event.path.split('?')[0] ?? event.path,
    authHeader: getRequestHeader(event, 'authorization'),
    queryToken: typeof rawQueryToken === 'string' ? rawQueryToken : undefined,
    configuredToken: serverEnv().controlToken,
  })
  if (!result.ok) {
    throw createError({
      statusCode: result.status,
      statusMessage: result.message,
    })
  }
})
