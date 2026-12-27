import { AppError, isSiteLocale, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { normalizeStoredDocument, pageDocumentSchema, pageRootSchema, plainText } from '@platform/sitespec'
import { z } from 'zod'
import { redactRawUuids } from '@/app/site/pages/live/site-pages-live-model'
import { insertVersion, TRACKED_TRANSLATION_LOCALES } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { resolveMemberAccess } from './service'

// The legacy SEO client supplies a locale; the live-page workbench supplies a draft version
// and edits the site's default-language editor root. Never silently accept its fields as legacy SEO.
export const livePageMetaPatchSchema = z.strictObject({
  expectedVersion: z.number().int().nonnegative(),
  title: z.string().trim().pipe(plainText(120, 1)),
  description: z.string().trim().pipe(plainText(320)),
  ogImageRef: z.string().trim().max(512),
  noindex: z.boolean(),
})

type LivePageMetaPatch = z.infer<typeof livePageMetaPatchSchema>

// These are references to registered tenant assets, not arbitrary remote downloads.
export function storedImageReference(key: string | null | undefined): string {
  const value = key?.trim() ?? ''
  if (!value || /\s|\\|\p{Cc}/u.test(value) || value.startsWith('//') || /(?:^|\/)\.\.(?:\/|$)/.test(value)) return ''
  if (value.startsWith('https://')) {
    try {
      const url = new URL(value)
      return url.hostname && !url.username && !url.password ? value : ''
    } catch {
      return ''
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return ''
  return value.startsWith('/') ? value : '/' + value
}

export function readLivePageRootMeta(root: unknown, imageKey: string | null) {
  const parsed = pageRootSchema.safeParse(root)
  if (!parsed.success) return null
  const props = parsed.data.props
  return { title: props.title, description: props.description ?? '', noindex: props.noindex ?? false, ogImageRef: storedImageReference(imageKey) }
}

async function resolveImage(tx: Tx, tenantId: string, input: string, current: { assetId: string; alt: string } | undefined) {
  if (!input) return undefined
  const ref = storedImageReference(input)
  if (!ref || ref !== input) throw new AppError('invalid_input', 'Invalid image reference')
  // If a displayed reference included a masked UUID, preserving the same current asset is safe.
  if (current) {
    const r = await tx.query<{ storage_key: string }>("SELECT storage_key FROM asset WHERE tenant_id=$1 AND id=$2 AND kind='IMAGE'", [
      tenantId,
      current.assetId,
    ])
    const existing = storedImageReference(r.rows[0]?.storage_key)
    if (existing && (existing === input || redactRawUuids(existing, 'REF') === input)) return { image: current, ref: existing }
  }
  const bare = ref.startsWith('/') ? ref.slice(1) : ref
  const r = await tx.query<{ id: string; storage_key: string }>(
    "SELECT id::text AS id,storage_key FROM asset WHERE tenant_id=$1 AND kind='IMAGE' AND storage_key IN ($2,$3) LIMIT 2",
    [tenantId, ref, bare],
  )
  if (r.rows.length !== 1 || !r.rows[0]) throw new AppError('invalid_input', 'Choose an existing image asset from this workspace')
  return { image: { assetId: r.rows[0].id, alt: current?.alt ?? '' }, ref: storedImageReference(r.rows[0].storage_key) }
}

export async function updateLivePageMeta(db: Db, session: AdminSession, pageId: string, input: LivePageMetaPatch) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const current = await tx.query<{ site_id: string; default_locale: string; locales: string[]; draft_version: number; draft_data: unknown }>(
      `SELECT p.site_id,s.default_locale,s.locales,p.draft_version,p.draft_data
         FROM page p JOIN site s ON s.tenant_id=p.tenant_id AND s.id=p.site_id
        WHERE p.tenant_id=$1 AND p.id=$2 FOR UPDATE OF p`,
      [session.tenantId, pageId],
    )
    const page = current.rows[0]
    if (!page) throw new AppError('not_found', 'Page not found')
    if (page.draft_version !== input.expectedVersion) throw new AppError('conflict', 'The draft changed; reload its current version before saving')
    const locale = page.default_locale
    if (!isSiteLocale(locale) || !page.locales.includes(locale)) throw new AppError('invalid_input', 'Site default language is not enabled')
    const parsed = pageDocumentSchema.safeParse(normalizeStoredDocument(page.draft_data))
    if (!parsed.success) throw new AppError('invalid_input', 'Current page draft is not a valid editor document')
    const old = parsed.data.locales[locale]
    if (!old) throw new AppError('invalid_input', 'The default-language draft does not exist')
    const image = await resolveImage(tx, session.tenantId, input.ogImageRef, old.root.props.ogImage)
    const root = { props: { title: input.title, description: input.description, noindex: input.noindex, ...(image ? { ogImage: image.image } : {}) } }
    const nextLocale = { ...old, root }
    // Excluding applies to the page in every language, and so does taking the exclusion back.
    const others = Object.fromEntries(
      Object.entries(parsed.data.locales).map(([code, data]) => [code, data && { ...data, root: { props: { ...data.root.props, noindex: input.noindex } } }]),
    )
    const nextDoc = { ...parsed.data, locales: { ...others, [locale]: nextLocale } }
    const version = page.draft_version + 1
    await tx.query("UPDATE page SET draft_data=$3::jsonb,draft_version=$4,status='DRAFT' WHERE tenant_id=$1 AND id=$2", [
      session.tenantId,
      pageId,
      JSON.stringify(nextDoc),
      version,
    ])
    await insertVersion(tx, session, pageId, version, nextDoc)
    if (OPEN_SITE_LOCALES.some((code) => code === locale)) {
      await tx.query(
        `UPDATE translation_status SET status='STALE' WHERE tenant_id=$1 AND page_id=$2 AND source_locale=$3 AND locale=ANY($4::text[]) AND status='UP_TO_DATE' AND $5::jsonb IS DISTINCT FROM $6::jsonb`,
        [session.tenantId, pageId, locale, TRACKED_TRANSLATION_LOCALES, JSON.stringify(old), JSON.stringify(nextLocale)],
      )
    }
    const revision = await tx.query<{ id: string }>('SELECT id::text AS id FROM page_version WHERE tenant_id=$1 AND page_id=$2 AND version=$3', [
      session.tenantId,
      pageId,
      version,
    ])
    if (!revision.rows[0]) throw new AppError('internal', 'Page version was not persisted')
    return {
      ok: true,
      pageId,
      siteId: page.site_id,
      draftVersion: version,
      revisionId: revision.rows[0].id,
      status: 'DRAFT',
      locale,
      meta: { title: input.title, description: input.description, ogImageRef: image?.ref ?? '', noindex: input.noindex },
    }
  })
}
