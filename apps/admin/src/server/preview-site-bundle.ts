import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Db } from '@platform/db'
import { isValidUuid } from '@/server/api-http'
import { NOT_REFUSED } from '@/server/brand-store'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { openPreview, type PreviewFile } from '@/server/site-preview-links'
import { loadSiteStyle } from '@/server/site-style'

interface PreviewResolveRow {
  readonly link_id: string
  readonly tenant_id: string
  readonly site_id: string
  readonly target_scope: string
  readonly created_by: string
}

interface DraftBrandLogoMeta {
  readonly tenantId: string
  readonly storageKey: string
  readonly mimeType: string
  readonly publicRelPath: string
  readonly width: number | null
  readonly height: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extensionForLogoMime(mimeType: string): string | null {
  switch (mimeType.trim().toLowerCase()) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/svg+xml':
      return 'svg'
    default:
      return null
  }
}

function buildTokenHashCandidates(token: string): Buffer[] {
  const decoded = Buffer.from(token, 'base64url')
  const list: Buffer[] = [createHash('sha256').update(token).digest(), createHash('sha256').update(decoded).digest()]
  const secret = (process.env.SESSION_SECRET ?? process.env.PLATFORM_SIGNING_SECRET ?? '').trim()
  if (secret) {
    list.push(createHmac('sha256', secret).update(token).digest())
    list.push(createHmac('sha256', secret).update(decoded).digest())
  }
  return list
}

async function resolvePreviewLinkRow(db: Db, token: string): Promise<PreviewResolveRow | null> {
  const candidates = buildTokenHashCandidates(token)
  const queryFn = async (tx: { query: <T>(sql: string, params?: readonly unknown[]) => Promise<{ rows: T[] }> }): Promise<PreviewResolveRow | null> => {
    for (const hash of candidates) {
      const { rows } = await tx.query<PreviewResolveRow>(
        `SELECT link_id::text AS link_id,
                tenant_id::text AS tenant_id,
                site_id::text AS site_id,
                target_scope,
                created_by::text AS created_by
         FROM site_preview_resolve($1)
         LIMIT 1`,
        [hash],
      )
      if (rows[0]) return rows[0]
    }
    return null
  }

  const runAsAuth = db.asAuth as unknown as (...args: unknown[]) => Promise<PreviewResolveRow | null>
  try {
    const res = db.asAuth.length >= 2 ? await runAsAuth({ readOnly: true }, queryFn) : await runAsAuth(queryFn)
    if (res) return res
  } catch {
    try {
      const res = await runAsAuth({}, queryFn)
      if (res) return res
    } catch {
      return null
    }
  }
  return null
}

async function loadDraftBrandLogoMeta(db: Db, link: PreviewResolveRow): Promise<DraftBrandLogoMeta | null> {
  if (!isValidUuid(link.tenant_id) || !isValidUuid(link.site_id) || !isValidUuid(link.created_by)) {
    return null
  }

  const session = { tenantId: link.tenant_id, userId: link.created_by }
  const style = await loadSiteStyle(db, session).catch(() => null)

  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows: profileRows } = await tx.query<{ field_visibility: unknown }>(
      'SELECT field_visibility FROM company_profile WHERE tenant_id = $1::uuid LIMIT 1',
      [link.tenant_id],
    )
    const visibility = isRecord(profileRows[0]?.field_visibility) ? profileRows[0].field_visibility : null
    if (visibility?.brandIdentity === 'private') {
      return null
    }

    let logoAssetId: string | null = style?.logoAssetId && isValidUuid(style.logoAssetId) ? style.logoAssetId : null

    if (!logoAssetId) {
      const { rows: siteRows } = await tx.query<{ settings: unknown }>('SELECT settings FROM site WHERE tenant_id = $1::uuid AND id = $2::uuid LIMIT 1', [
        link.tenant_id,
        link.site_id,
      ])
      const settingsObj = isRecord(siteRows[0]?.settings) ? siteRows[0].settings : null
      const headerObj = settingsObj && isRecord(settingsObj.header) ? settingsObj.header : null
      const headerLogoObj = headerObj && isRecord(headerObj.logo) ? headerObj.logo : null
      if (typeof headerLogoObj?.assetId === 'string' && isValidUuid(headerLogoObj.assetId)) {
        logoAssetId = headerLogoObj.assetId
      }
    }

    if (!logoAssetId) return null

    const { rows: assetRows } = await tx.query<{
      storage_key: string
      mime_type: string
      sha256: string
      width: number | null
      height: number | null
    }>(
      `SELECT storage_key, mime_type, lower(trim(sha256)) AS sha256, width, height
       FROM asset
       WHERE tenant_id = $1::uuid AND id = $2::uuid AND ${NOT_REFUSED}
       LIMIT 1`,
      [link.tenant_id, logoAssetId],
    )
    const asset = assetRows[0]
    if (!asset || !/^[0-9a-f]{64}$/.test(asset.sha256)) return null
    const ext = extensionForLogoMime(asset.mime_type)
    if (!ext) return null

    return {
      tenantId: link.tenant_id,
      storageKey: asset.storage_key,
      mimeType: asset.mime_type,
      publicRelPath: `assets/brand/logo.${asset.sha256}.${ext}`,
      width: asset.width,
      height: asset.height,
    }
  })
}

async function readLogoAssetBytes(meta: DraftBrandLogoMeta): Promise<Uint8Array | null> {
  try {
    const bundle = getDefaultStorefrontPublishBundle()
    const stored = await bundle?.storage.getObject({ tenantId: meta.tenantId, path: meta.storageKey })
    if (stored?.body) {
      return stored.body
    }
  } catch {
    // Fall back to STOREFRONT_STATIC_ROOT disk objects when in-memory adapter does not hold the file.
  }

  const staticRoot = (process.env.STOREFRONT_STATIC_ROOT ?? '').trim()
  if (!staticRoot || !meta.storageKey) return null
  const rootObjectsDir = path.resolve(staticRoot, 'objects')
  const candidateFile = path.resolve(rootObjectsDir, ...meta.storageKey.replace(/^\/+/, '').split('/').filter(Boolean))
  if (!candidateFile.startsWith(`${rootObjectsDir}${path.sep}`)) return null

  try {
    return new Uint8Array(await readFile(candidateFile))
  } catch {
    return null
  }
}

function injectHeaderBrandLogoHtml(html: string, logo: DraftBrandLogoMeta): string {
  return html.replace(/<header\b[\s\S]*?<\/header>/, (headerBlock) => {
    if (headerBlock.includes('data-brand-logo="true"')) {
      return headerBlock
    }
    const widthAttr = typeof logo.width === 'number' && logo.width > 0 ? ` width="${logo.width}"` : ''
    const heightAttr = typeof logo.height === 'number' && logo.height > 0 ? ` height="${logo.height}"` : ''
    return headerBlock.replace(
      /(<a\s+class="brand-link"\s+href="[^"]*">)<span>([\s\S]*?)<\/span>(<\/a>)/,
      (_match, openLink: string, escapedBrandAlt: string, closeLink: string) =>
        `${openLink}<img src="/${logo.publicRelPath}" alt="${escapedBrandAlt}"${widthAttr}${heightAttr} decoding="async" class="brand-logo" data-brand-logo="true">${closeLink}`,
    )
  })
}

export async function openPreviewWithBrandAssets(db: Db, token: string): Promise<{ file(name: string): Promise<PreviewFile | undefined> } | undefined> {
  const base = await openPreview(db, token)
  if (!base) return undefined

  const linkRow = await resolvePreviewLinkRow(db, token)
  if (linkRow?.target_scope !== 'draft') {
    return base
  }

  const logoMeta = await loadDraftBrandLogoMeta(db, linkRow).catch(() => null)
  if (!logoMeta) {
    return base
  }

  return {
    async file(name: string): Promise<PreviewFile | undefined> {
      const cleanName = name.replace(/^\/+/, '')
      if (cleanName === logoMeta.publicRelPath) {
        const fromBase = await base.file(cleanName)
        if (fromBase) return fromBase
        const bytes = await readLogoAssetBytes(logoMeta)
        return bytes ? { content: bytes, contentType: logoMeta.mimeType } : undefined
      }

      const resolvedFile = await base.file(name)
      if (!resolvedFile?.contentType.startsWith('text/html')) {
        return resolvedFile
      }

      const rawHtml = typeof resolvedFile.content === 'string' ? resolvedFile.content : new TextDecoder().decode(resolvedFile.content)
      return {
        content: injectHeaderBrandLogoHtml(rawHtml, logoMeta),
        contentType: resolvedFile.contentType,
      }
    },
  }
}
