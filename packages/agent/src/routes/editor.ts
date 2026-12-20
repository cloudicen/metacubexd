import type { H3Event, Router } from 'h3'
import type { ProfileConfigEditor } from '../profile-editor'
import { assertConfigPatch } from '@metacubexd/config-editor'
import { defineEventHandler, getRouterParam, readBody } from 'h3'
import { badRequest, CONTROL_PREFIX, withControlErrors } from './helpers'

export function registerEditorRoutes(
  router: Router,
  profileEditor: ProfileConfigEditor | undefined,
): void {
  if (!profileEditor) return

  const readEditorPatch = async (event: H3Event) => {
    const body = (await readBody(event)) as {
      patch?: unknown
      validatedDigest?: unknown
    } | null
    const patch = body?.patch
    assertConfigPatch(patch)
    const validatedDigest = body?.validatedDigest
    if (validatedDigest !== undefined && typeof validatedDigest !== 'string')
      throw badRequest('Invalid preview digest')
    return { patch, validatedDigest }
  }

  router.get(
    `${CONTROL_PREFIX}/profiles/:id/editor`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(() => profileEditor.open(id))
    }),
  )
  router.post(
    `${CONTROL_PREFIX}/profiles/:id/editor/preview`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const { patch } = await readEditorPatch(event)
        return profileEditor.preview(id, patch)
      })
    }),
  )
  router.put(
    `${CONTROL_PREFIX}/profiles/:id/editor`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const { patch, validatedDigest } = await readEditorPatch(event)
        return profileEditor.apply(id, patch, validatedDigest)
      })
    }),
  )
  router.delete(
    `${CONTROL_PREFIX}/profiles/:id/editor/overlay`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const kernel = await profileEditor.resetManagedOverlay(id)
        return kernel ?? { ok: true }
      })
    }),
  )
}
