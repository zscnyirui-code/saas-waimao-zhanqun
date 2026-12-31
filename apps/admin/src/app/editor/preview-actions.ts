'use server'
// A link followed inside the editor's preview: the page behind it, from the same saved version.
import { isSiteLocale, toAppError } from '@platform/core'
import { themeOverridesSchema } from '@platform/sitespec'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { savedPreviewPage } from '@/server/editor-saved-preview'
import { requireSession } from '@/server/session'

export type PreviewLinkResult = { ok: true; html: string } | { ok: false; reason: 'no_page' | 'failed' }

const input = z.object({
  pageId: z.guid(),
  version: z.number().int().positive(),
  locale: z.string().refine(isSiteLocale),
  overrides: themeOverridesSchema,
  address: z.string().max(500).startsWith('/'),
})

export async function previewLinkAction(raw: unknown): Promise<PreviewLinkResult> {
  const session = await requireSession()
  const parsed = input.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'failed' }
  const { address, ...preview } = parsed.data
  try {
    const html = await savedPreviewPage(await getDb(), session, preview, address)
    return html === null ? { ok: false, reason: 'no_page' } : { ok: true, html }
  } catch (e) {
    console.error('[editor preview] a linked page could not be drawn:', toAppError(e).message)
    return { ok: false, reason: 'failed' }
  }
}
