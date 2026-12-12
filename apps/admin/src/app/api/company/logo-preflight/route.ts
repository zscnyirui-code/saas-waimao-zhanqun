// B3-04: report the active logo's stored pixel dimensions and whether each expected derivative is recorded, not whether its bytes exist.
import { ERROR_CODES } from '@platform/core'
import { brandLogoResolution } from '@platform/core/brand-logo-resolution'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
type LogoRow = {
  asset_id: string | null
  kind: string | null
  mime_type: string | null
  width: number | null
  height: number | null
  light: boolean
  dark: boolean
  favicon: boolean
}

function failure(code: 'unauthenticated' | 'forbidden' | 'external_unavailable') {
  return Response.json({ code }, { status: ERROR_CODES[code], headers })
}

export async function GET(): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<LogoRow>(
        `SELECT a.id AS asset_id, a.kind, a.mime_type, a.width, a.height,
              EXISTS (SELECT 1 FROM asset_rendition r WHERE (r.tenant_id,r.asset_id) = (a.tenant_id,a.id) AND r.purpose='LOGO_LIGHT') AS light,
              EXISTS (SELECT 1 FROM asset_rendition r WHERE (r.tenant_id,r.asset_id) = (a.tenant_id,a.id) AND r.purpose='LOGO_DARK') AS dark,
              EXISTS (SELECT 1 FROM asset_rendition r WHERE (r.tenant_id,r.asset_id) = (a.tenant_id,a.id) AND r.purpose='FAVICON') AS favicon
         FROM (SELECT $1::uuid AS id WHERE app_member_can($1::uuid, 'product.manage', 'read')) tenant
         LEFT JOIN brand b ON b.tenant_id=tenant.id
         LEFT JOIN asset a ON (a.tenant_id,a.id)=(b.tenant_id,b.logo_asset_id)`,
        [session.tenantId],
      ),
    )
    const row = rows[0]
    if (!row) return failure('forbidden')
    if (!row.asset_id) return Response.json({ logo: null }, { headers })
    const mime = row.mime_type?.split(';')[0]?.trim().toLowerCase()
    const resolution = row.kind !== 'IMAGE' || mime === 'image/svg+xml' ? 'NOT_APPLICABLE' : brandLogoResolution(row.width, row.height)
    return Response.json(
      {
        logo: {
          assetId: row.asset_id,
          width: row.width,
          height: row.height,
          resolution,
          recordedVariants: { light: row.light, dark: row.dark, favicon: row.favicon },
        },
      },
      { headers },
    )
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
