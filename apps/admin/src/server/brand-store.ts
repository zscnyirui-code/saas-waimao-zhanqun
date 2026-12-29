// B3-09 多品牌：子品牌档案的读写、地址校验与标志图上传。所有读写都在当前成员的租户会话内（RLS）。

import { createHash } from 'node:crypto'
import type { Db, Queryable } from '@platform/db'
import { assertStorageRoom, storageFullOf } from '@platform/db-repositories/storage-quota'
import { RESERVED_WORKSPACE_SLUGS } from '@/app/signup/signup-model'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { stripLocation } from '@/server/strip-location'
import { CONTENT_LOCK_SQL, InfectedUpload, screenUpload, VIRUS_REASON } from '@/server/virus-scan'
import { keptFileName } from './asset-name.ts'
import { namesDeletedPicture } from './asset-uses.ts'

export const BRAND_TONES = ['TECHNICAL', 'INDUSTRIAL', 'PREMIUM', 'FRIENDLY'] as const
export type BrandTone = (typeof BRAND_TONES)[number]

/** The tone picks these words on the brand site. They are invitations only: no product claims. */
export const TONE_PRESETS: Readonly<Record<BrandTone, Readonly<Record<'en' | 'zh' | 'zhTw' | 'ar', { label: string; button: string; tagline: string }>>>> = {
  TECHNICAL: {
    en: { label: 'Technical', button: 'Request Specifications', tagline: 'Send us your specifications for a precise quotation.' },
    zh: { label: '技术型', button: '索取技术参数', tagline: '发来您的规格要求，我们据此精确报价。' },
    zhTw: { label: '技術型', button: '索取技術參數', tagline: '傳來您的規格要求，我們據此精確報價。' },
    ar: { label: 'تقني', button: 'اطلب المواصفات', tagline: 'أرسل إلينا مواصفاتك لنقدم لك عرض سعر دقيقًا.' },
  },
  INDUSTRIAL: {
    en: { label: 'Industrial', button: 'Request a Quote', tagline: 'Send us your volume requirements.' },
    zh: { label: '工业风', button: '索取报价', tagline: '欢迎发来您的批量采购需求。' },
    zhTw: { label: '工業風', button: '索取報價', tagline: '歡迎傳來您的大量採購需求。' },
    ar: { label: 'صناعي', button: 'اطلب عرض سعر', tagline: 'أرسل إلينا الكميات التي تحتاج إليها.' },
  },
  PREMIUM: {
    en: { label: 'Premium', button: 'Arrange a Consultation', tagline: 'Discuss your requirements with us in detail.' },
    zh: { label: '高端', button: '预约咨询', tagline: '期待与您细谈项目需求。' },
    zhTw: { label: '高端', button: '預約諮詢', tagline: '期待與您細談專案需求。' },
    ar: { label: 'راقٍ', button: 'احجز استشارة', tagline: 'ناقش معنا متطلباتك بالتفصيل.' },
  },
  FRIENDLY: {
    en: { label: 'Friendly', button: "Let's Talk", tagline: 'Tell us what you need. We are happy to help.' },
    zh: { label: '亲和', button: '聊聊需求', tagline: '告诉我们您想要什么，我们乐意帮忙。' },
    zhTw: { label: '親和', button: '聊聊需求', tagline: '告訴我們您想要什麼，我們樂意幫忙。' },
    ar: { label: 'ودود', button: 'لنتحدث', tagline: 'أخبرنا بما تحتاج إليه، ويسعدنا أن نساعدك.' },
  },
}

export interface BrandRecord {
  readonly id: string
  readonly brandName: string
  readonly tone: BrandTone
  readonly tagline: string | null
  readonly accentColor: string | null
  readonly logoAssetId: string | null
  /** The virus scan refused the logo after it was chosen: the site cannot be published until it has another one. */
  readonly logoRefused: boolean
  readonly siteSlug: string | null
  readonly publishedAt: string | null
}

export type BrandError =
  | 'forbidden'
  | 'not_found'
  | 'invalid_name'
  | 'invalid_tone'
  | 'invalid_address'
  | 'address_taken'
  | 'invalid_tagline'
  | 'invalid_colour'
  | 'invalid_logo'
  | 'logo_deleted'
  | 'virus_found'
  | 'storage_unavailable'
  | 'storage_full'
  | 'logo_required'
  | 'address_required'
  | 'address_locked'
  | 'main_site_unpublished'
  | 'legal_required'
  | 'publish_failed'
  | 'unchecked_claim'
  | 'withdrawn'

export class BrandFailure extends Error {
  readonly code: BrandError
  /** what the merchant has to change, in their language */
  readonly detail: string | undefined
  constructor(code: BrandError, detail?: string) {
    super(code)
    this.code = code
    this.detail = detail
  }
}

/** By content, not by link: a logo sent as a file has no source_file of its own. */
export const NOT_REFUSED = `NOT EXISTS (SELECT 1 FROM source_file s WHERE s.tenant_id = asset.tenant_id AND s.sha256 = asset.sha256
                       AND s.scan_status = 'REJECTED' AND s.scan_reason LIKE '${VIRUS_REASON}%')`
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/
const MAX_LOGO_BYTES = 1024 * 1024

export const brandSiteHost = (slug: string): string =>
  `${slug}.${((process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim() || 'sites.neutral-host.test').toLowerCase()}`

export const asMember = <T>(db: Db, session: AdminSession, run: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, run)

export async function assertMemberCan(tx: Queryable, session: AdminSession, capability: 'page.edit' | 'site.publish'): Promise<void> {
  const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, $2, 'write') AS allowed`, [session.tenantId, capability])
  if (res.rows[0]?.allowed !== true) throw new BrandFailure('forbidden')
}

const SELECT_BRAND = `SELECT id, brand_name, tone, tagline, accent_color, logo_asset_id, site_slug, published_at,
  EXISTS (SELECT 1 FROM asset WHERE asset.tenant_id = tenant_brand_profile.tenant_id AND asset.id = logo_asset_id AND NOT ${NOT_REFUSED}) AS logo_refused
  FROM tenant_brand_profile`

function toRecord(r: Record<string, unknown>): BrandRecord {
  return {
    id: String(r.id),
    brandName: String(r.brand_name),
    tone: r.tone as BrandTone,
    tagline: (r.tagline as string | null) ?? null,
    accentColor: (r.accent_color as string | null) ?? null,
    logoAssetId: (r.logo_asset_id as string | null) ?? null,
    logoRefused: r.logo_refused === true,
    siteSlug: (r.site_slug as string | null) ?? null,
    publishedAt: r.published_at ? new Date(r.published_at as string).toISOString() : null,
  }
}

export async function listBrands(db: Db, session: AdminSession) {
  return asMember(db, session, async (tx) => {
    const brands = await tx.query<Record<string, unknown>>(`${SELECT_BRAND} WHERE tenant_id = $1::uuid ORDER BY created_at, id`, [session.tenantId])
    const images = await tx.query<{ id: string }>(
      `SELECT id FROM asset WHERE tenant_id = $1::uuid AND kind = 'IMAGE' AND mime_type IN ('image/png', 'image/jpeg', 'image/webp') AND ${NOT_REFUSED}
       ORDER BY created_at DESC LIMIT 24`,
      [session.tenantId],
    )
    return { brands: brands.rows.map(toRecord), imageIds: images.rows.map((r) => r.id) }
  })
}

export async function loadBrand(tx: Queryable, session: AdminSession, brandId: string): Promise<BrandRecord> {
  if (!UUID_RE.test(brandId)) throw new BrandFailure('not_found')
  const res = await tx.query<Record<string, unknown>>(`${SELECT_BRAND} WHERE tenant_id = $1::uuid AND id = $2::uuid`, [session.tenantId, brandId])
  const row = res.rows[0]
  if (!row) throw new BrandFailure('not_found')
  return toRecord(row)
}

export interface LogoImage {
  readonly bytes: Uint8Array
  readonly mime: 'image/png' | 'image/jpeg' | 'image/webp'
  readonly ext: 'png' | 'jpg' | 'webp'
  readonly width: number
  readonly height: number
}

/** Type and pixel size from the file itself (PNG, JPEG, WebP); null for anything else. */
export function readLogoImage(bytes: Uint8Array): LogoImage | null {
  const b = Buffer.from(bytes)
  const of = (mime: LogoImage['mime'], ext: LogoImage['ext'], width: number, height: number): LogoImage | null =>
    width > 0 && height > 0 ? { bytes, mime, ext, width, height } : null
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii', 12, 16) === 'IHDR') {
    return of('image/png', 'png', b.readUInt32BE(16), b.readUInt32BE(20))
  }
  if (b.length > 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = b.toString('ascii', 12, 16)
    if (chunk === 'VP8X') return of('image/webp', 'webp', b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1)
    if (chunk === 'VP8 ') return of('image/webp', 'webp', b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff)
    if (chunk === 'VP8L') {
      const bits = b.readUInt32LE(21)
      return of('image/webp', 'webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    return null
  }
  if (b.length > 4 && b.readUInt16BE(0) === 0xffd8) {
    let at = 2
    while (at + 9 < b.length && b[at] === 0xff) {
      const marker = b[at + 1] ?? 0
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return of('image/jpeg', 'jpg', b.readUInt16BE(at + 7), b.readUInt16BE(at + 5))
      }
      at += 2 + b.readUInt16BE(at + 2)
    }
  }
  return null
}

/** Bytes of one of this tenant's image assets, or null when the asset or its file is missing. A refused picture throws virus_found. */
export async function readAssetImage(db: Db, session: AdminSession, assetId: string): Promise<LogoImage | null> {
  if (!UUID_RE.test(assetId)) return null
  const row = await asMember(db, session, async (tx) => {
    const res = await tx.query<{ storage_key: string; usable: boolean }>(
      `SELECT storage_key, ${NOT_REFUSED} AS usable FROM asset WHERE tenant_id = $1::uuid AND id = $2::uuid AND kind = 'IMAGE'`,
      [session.tenantId, assetId],
    )
    return res.rows[0]
  })
  if (row && !row.usable) throw new BrandFailure('virus_found')
  const storage = getDefaultStorefrontPublishBundle()?.storage
  if (!row || !storage) return null
  const stored = await storage.getObject({ tenantId: session.tenantId, path: row.storage_key }).catch(() => null)
  return stored ? readLogoImage(stored.body) : null
}

/**
 * Records the logo and returns its asset id. A caller that still has to save the row using it passes `defer` and runs
 * the write after that row, in the same transaction: a refused save then leaves no file behind.
 */
export async function storeLogo(
  tx: Queryable,
  session: AdminSession,
  upload: Uint8Array,
  defer?: (write: () => Promise<unknown>) => void,
  sentName = '',
): Promise<string> {
  // B1-03: the logo is published as stored
  const file = stripLocation(upload)
  const image = file.byteLength <= MAX_LOGO_BYTES ? readLogoImage(file) : null
  if (!image) throw new BrandFailure('invalid_logo')
  await screenUpload(file, `logo.${image.ext}`).catch((error: unknown) => {
    throw error instanceof InfectedUpload ? new BrandFailure('virus_found') : error
  })
  const bundle = getDefaultStorefrontPublishBundle()
  if (!bundle?.staticRootDir) throw new BrandFailure('storage_unavailable')
  const sha256 = createHash('sha256').update(file).digest('hex')
  await tx.query(CONTENT_LOCK_SQL, [sha256])
  const refused = await tx.query(
    `SELECT 1 FROM source_file WHERE tenant_id = $1::uuid AND sha256 = $2 AND scan_status = 'REJECTED' AND scan_reason LIKE '${VIRUS_REASON}%'`,
    [session.tenantId, sha256],
  )
  if (refused.rows.length) throw new BrandFailure('virus_found')
  const key = `brand-logos/${session.tenantId}/${sha256}.${image.ext}`
  await assertStorageRoom(tx, { storageKey: key, bytes: file.byteLength, sha256 }).catch((error: unknown) => {
    const full = storageFullOf(error)
    // the figures travel in `detail`; the pages word them
    throw full ? new BrandFailure('storage_full', `${full.usedBytes}-${full.limitBytes}`) : error
  })
  const res = await tx.query<{ id: string }>(
    `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, provenance)
     VALUES ($1::uuid, 'IMAGE', 'UPLOADED', $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id`,
    [
      session.tenantId,
      key,
      image.mime,
      file.byteLength,
      sha256,
      image.width,
      image.height,
      keptFileName(sentName) ? JSON.stringify({ fileName: keptFileName(sentName) }) : null,
    ],
  )
  const write = () => bundle.storage.putObject({ tenantId: session.tenantId, path: key, body: file, contentType: image.mime })
  if (defer) defer(write)
  else await write()
  return String(res.rows[0]?.id)
}

export interface BrandInput {
  readonly brandId: string | null
  readonly brandName: string
  readonly tone: string
  readonly siteSlug: string
  readonly tagline: string
  readonly accentColor: string
  readonly logoAssetId: string
  readonly logoFile: Uint8Array | null
  readonly logoFileName?: string
}

/** Create or update one brand. */
export async function saveBrand(db: Db, session: AdminSession, input: BrandInput): Promise<BrandRecord> {
  const name = input.brandName.trim()
  const tone = input.tone.trim().toUpperCase()
  const slug = input.siteSlug.trim().toLowerCase()
  const tagline = input.tagline.trim()
  const colour = input.accentColor.trim()
  if (name.length < 2 || name.length > 60 || /[<>\r\n\t]/.test(name)) throw new BrandFailure('invalid_name')
  if (!(BRAND_TONES as readonly string[]).includes(tone)) throw new BrandFailure('invalid_tone')
  // merchant- / tenant- are the fallback addresses the publisher itself hands out to workspaces
  if (slug && (!SLUG_RE.test(slug) || slug.includes('--') || /^(merchant|tenant)-/.test(slug) || RESERVED_WORKSPACE_SLUGS.includes(slug))) {
    throw new BrandFailure('invalid_address')
  }
  if (tagline.length > 160 || /[<>\r\n\t]/.test(tagline)) throw new BrandFailure('invalid_tagline')
  if (colour && !/^#[0-9a-fA-F]{6}$/.test(colour)) throw new BrandFailure('invalid_colour')

  try {
    return await asMember(db, session, async (tx) => {
      await assertMemberCan(tx, session, 'page.edit')
      const previous = input.brandId ? await loadBrand(tx, session, input.brandId) : null
      if (previous?.publishedAt) {
        // Changing what is live needs the publish capability; a live site keeps its address until taken offline
        await assertMemberCan(tx, session, 'site.publish')
        if (slug !== previous.siteSlug) throw new BrandFailure('address_locked')
      }
      let logoAssetId: string | null = previous?.logoAssetId ?? null
      let writeLogo: (() => Promise<unknown>) | undefined
      if (input.logoFile) {
        logoAssetId = await storeLogo(
          tx,
          session,
          input.logoFile,
          (write) => {
            writeLogo = write
          },
          input.logoFileName,
        )
      } else if (input.logoAssetId) {
        if (UUID_RE.test(input.logoAssetId) && (await namesDeletedPicture(tx, session.tenantId, [input.logoAssetId]))) {
          throw new BrandFailure('logo_deleted')
        }
        const own = UUID_RE.test(input.logoAssetId)
          ? await tx.query(`SELECT 1 FROM asset WHERE tenant_id = $1::uuid AND id = $2::uuid AND kind = 'IMAGE' AND ${NOT_REFUSED}`, [
              session.tenantId,
              input.logoAssetId,
            ])
          : { rows: [] }
        if (!own.rows.length) throw new BrandFailure('invalid_logo')
        logoAssetId = input.logoAssetId
      }
      const values = [session.tenantId, name, tone, slug || null, tagline || null, colour || null, logoAssetId]
      const res = previous
        ? await tx.query<{ id: string }>(
            `UPDATE tenant_brand_profile SET brand_name = $2, tone = $3, site_slug = $4, tagline = $5, accent_color = $6, logo_asset_id = $7, updated_at = now()
              WHERE tenant_id = $1::uuid AND id = $8::uuid RETURNING id`,
            [...values, previous.id],
          )
        : await tx.query<{ id: string }>(
            `INSERT INTO tenant_brand_profile (tenant_id, brand_name, tone, site_slug, tagline, accent_color, logo_asset_id, brand_code)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, 'brand-' || substr(gen_random_uuid()::text, 1, 8)) RETURNING id`,
            values,
          )
      await writeLogo?.()
      return loadBrand(tx, session, String(res.rows[0]?.id))
    })
  } catch (err) {
    const code = (err as { code?: unknown; cause?: { code?: unknown } }).cause?.code ?? (err as { code?: unknown }).code
    if (code === '23505') throw new BrandFailure('address_taken')
    throw err
  }
}
