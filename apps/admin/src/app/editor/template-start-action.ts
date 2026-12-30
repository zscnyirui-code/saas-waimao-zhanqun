'use server'
// Read when the template panel opens, not with the page. Choosing a template goes through PUT /api/merchant/sites/[siteId]/theme.
import { z } from 'zod'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { previewSiteTemplates, type TemplateChoices } from '@/server/site-template-switch'

export type TemplateChoicesResult = ({ ok: true } & TemplateChoices) | { ok: false }

export async function templateChoicesAction(siteId: unknown, locale: unknown): Promise<TemplateChoicesResult> {
  const session = await requireSession()
  const site = z.uuid().safeParse(siteId)
  if (!site.success) return { ok: false }
  try {
    return { ok: true, ...(await previewSiteTemplates(await getDb(), session, site.data, locale === 'en' ? 'en' : 'zh-CN')) }
  } catch {
    return { ok: false }
  }
}
