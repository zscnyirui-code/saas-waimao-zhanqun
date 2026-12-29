// #124 限时预览链接。令牌由链接编号与服务器密钥推出，库里只存它的哈希：列表能再次给出同一地址，拿到数据库的人推不出地址。
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import {
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  getDefaultStorefrontPublishBundle,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
} from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

export type PreviewScope = 'draft' | 'published'
export const PREVIEW_DURATION_HOURS: readonly number[] = [24, 168, 336]

function tokenFor(linkId: string): string {
  const secret = process.env.ADMIN_SESSION_SECRET?.trim() || process.env.SESSION_SECRET?.trim()
  if (!secret) throw new AppError('external_unavailable', 'server secret is not configured')
  return createHmac('sha256', secret).update(`site-preview:${linkId}`).digest('base64url')
}
const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest()

async function mayPublish(tx: Tx): Promise<void> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`)
  if (res.rows[0]?.allowed !== true) throw new AppError('forbidden', 'cannot manage preview links')
}

async function ownSite(tx: Tx, siteId: string): Promise<string> {
  const res = await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = app_tenant_id()`)
  const id = res.rows[0]?.id
  if (!id || (siteId !== 'current' && siteId !== id)) throw new AppError('not_found', 'site not found')
  return id
}

interface LinkRow {
  id: string
  target_scope: PreviewScope
  note: string | null
  created_at: string | Date
  expires_at: string | Date
}
const LINK_COLUMNS = 'id, target_scope, note, created_at, expires_at'

function toLink(row: LinkRow, origin: string) {
  const createdAt = new Date(row.created_at)
  const expiresAt = new Date(row.expires_at)
  return {
    id: row.id,
    url: `${origin}/api/preview/${tokenFor(row.id)}`,
    targetScope: row.target_scope,
    durationHours: Math.round((expiresAt.getTime() - createdAt.getTime()) / 3_600_000),
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    note: row.note,
  }
}

export async function listPreviewLinks(db: Db, session: AdminSession, siteId: string, origin: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await mayPublish(tx)
    const id = await ownSite(tx, siteId)
    const res = await tx.query<LinkRow>(
      `SELECT ${LINK_COLUMNS} FROM site_preview_link
        WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid AND revoked_at IS NULL
        ORDER BY created_at DESC, id LIMIT 50`,
      [id],
    )
    return { siteId: id, links: res.rows.map((r) => toLink(r, origin)) }
  })
}

export async function createPreviewLink(
  db: Db,
  session: AdminSession,
  siteId: string,
  input: { scope: PreviewScope; hours: number; note: string | null },
  origin: string,
) {
  const linkId = randomUUID()
  const hash = hashToken(tokenFor(linkId))
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await mayPublish(tx)
    const id = await ownSite(tx, siteId)
    if (input.scope === 'published') {
      const live = await tx.query(
        `SELECT 1 FROM site s JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
          WHERE s.tenant_id = app_tenant_id()`,
      )
      if (live.rows.length === 0) throw new AppError('precondition_failed', 'the site has no published version yet')
    }
    const res = await tx.query<LinkRow>(
      `INSERT INTO site_preview_link (id, tenant_id, site_id, token_hash, target_scope, note, created_by, expires_at)
       VALUES ($1::uuid, app_tenant_id(), $2::uuid, $3, $4, $5, app_user_id(), now() + make_interval(hours => $6::int))
       RETURNING ${LINK_COLUMNS}`,
      [linkId, id, hash, input.scope, input.note, input.hours],
    )
    return toLink(res.rows[0] as LinkRow, origin)
  })
}

export async function revokePreviewLink(db: Db, session: AdminSession, siteId: string, linkId: string): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await mayPublish(tx)
    const id = await ownSite(tx, siteId)
    const res = await tx.query(
      `UPDATE site_preview_link SET revoked_at = now()
        WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid AND id = $2::uuid AND revoked_at IS NULL RETURNING id`,
      [id, linkId],
    )
    if (res.rows.length === 0) throw new AppError('not_found', 'preview link not found')
  })
}

export interface PreviewFile {
  readonly content: string | Uint8Array
  readonly contentType: string
}
type PreviewLookup = (name: string) => Promise<PreviewFile | undefined>

// A page load asks for the same compiled site several times. The link itself is checked on every request.
const compiled = new Map<string, { at: number; files: Promise<PreviewLookup> }>()

async function compileDraftFiles(db: Db, session: AdminSession, siteId: string): Promise<PreviewLookup> {
  let files: Readonly<Record<string, PreviewFile>> = {}
  // Same assembly, storage and compiler as publishing; the target only keeps the pages, nothing goes online.
  const publishing = resolveEffectiveStorefrontPublishTarget()
  const target: StorefrontPublishTarget = {
    storage: publishing?.storage,
    siteEngine: {
      validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: () => 'preview.invalid',
      readObject: publishing?.siteEngine.readObject?.bind(publishing.siteEngine),
      async publishStaticRelease(input) {
        files = input.files
        return { storagePrefix: 'preview/' }
      },
    },
  }
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session,
    siteId,
    activeLocale: await defaultLocaleOf(db, session, siteId),
    storefrontTarget: target,
    filesOnRequest: true,
  })
  await compileAndCutoverStorefrontRelease({ target, repos: createPgDatabaseRepositories(db), session, releaseId: randomUUID(), assembled })
  const waiting = assembled.filesOnRequest ?? {}
  return async (name) => {
    if (Object.hasOwn(files, name)) return files[name]
    const wanted = Object.hasOwn(waiting, name) ? waiting[name] : undefined
    if (!wanted) return undefined
    const input = { tenantId: session.tenantId, path: wanted.storageKey }
    const stored = publishing?.storage ? await publishing.storage.getObject(input) : await publishing?.siteEngine.readObject?.(input)
    return stored ? { content: stored.body, contentType: wanted.contentType } : undefined
  }
}

async function defaultLocaleOf(db: Db, session: AdminSession, siteId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ default_locale: string }>(`SELECT default_locale FROM site WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [siteId])
    return (res.rows[0]?.default_locale ?? 'en') as 'en'
  })
}

/** The published link reads the files of the live release as they were stored: later edits stay out until the next publish. */
async function liveReleaseFiles(db: Db, session: AdminSession): Promise<PreviewLookup> {
  // as live-site-pages: files are written under the release id; storage_prefix of older releases names another folder
  const releaseId = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string }>(
      `SELECT r.id FROM site s JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
        WHERE s.tenant_id = app_tenant_id()`,
    )
    return res.rows[0]?.id
  })
  const storage = getDefaultStorefrontPublishBundle()?.storage
  if (!releaseId || !storage) throw new AppError('external_unavailable', 'published site files are not available')
  return async (name) => {
    if (name.split('/').some((part) => part === '.' || part === '..')) return undefined
    const stored = await storage.getObject({ tenantId: session.tenantId, path: `releases/${session.tenantId}/${releaseId}/${name}` })
    return stored ? { content: stored.body, contentType: stored.meta.contentType } : undefined
  }
}

/** The compiled files behind a live token, or null when it is unknown, expired, revoked or its author lost the right. */
export async function openPreview(db: Db, token: string) {
  const found = await db.asAuth({}, async (tx) => {
    const res = await tx.query<{ link_id: string; tenant_id: string; site_id: string; target_scope: PreviewScope; created_by: string }>(
      `SELECT * FROM site_preview_resolve($1)`,
      [hashToken(token)],
    )
    return res.rows[0]
  })
  if (!found) return null
  const session = { tenantId: found.tenant_id, userId: found.created_by }
  try {
    await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, mayPublish)
  } catch {
    return null
  }
  if (found.target_scope === 'published') return { file: await liveReleaseFiles(db, session) }
  let entry = compiled.get(found.link_id)
  if (!entry || Date.now() - entry.at > 15_000) {
    entry = { at: Date.now(), files: compileDraftFiles(db, session, found.site_id) }
    if (compiled.size >= 20) compiled.clear()
    compiled.set(found.link_id, entry)
    entry.files.catch(() => compiled.delete(found.link_id))
  }
  return { file: await entry.files }
}

const WATERMARK =
  '<div data-preview-watermark style="position:fixed;inset:auto 0 0 0;z-index:2147483647;pointer-events:none;padding:10px 12px;background:#111;color:#fff;font:600 14px/1.4 system-ui,sans-serif;text-align:center">Preview only · not the live site · 仅供预览，非正式网站</div>'

/** Every local reference stays under the preview address; the page is marked and kept out of search engines. */
export function previewHtml(html: string, base: string): string {
  return (
    html
      // a preview visit is no buyer visit: the site events script is left out
      .replace(/<script src="\/_api\/events\.js" defer><\/script>\n?/g, '')
      // buyer endpoints belong to the live storefront; in a preview those links go nowhere
      .replace(/\b(href|action)="\/_api\/[^"]*"/g, '$1="#"')
      .replace(/<meta[^>]+name="robots"[^>]*>/gi, '')
      .replace(/\b(href|src|action|poster)="\/(?!\/)/g, `$1="${base}/`)
      .replace(/\bsrcset="([^"]*)"/g, (_m, set: string) => `srcset="${set.replace(/(^|,\s*)\/(?!\/)/g, `$1${base}/`)}"`)
      .replace(/<head([^>]*)>/i, `<head$1><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">`)
      .replace(/<\/body>/i, `${WATERMARK}</body>`)
  )
}
