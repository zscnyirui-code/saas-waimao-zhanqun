import { NextResponse } from 'next/server'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  const session = await currentSession()
  if (!session) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  if (!Boolean(process.env.DATABASE_URL?.trim())) return NextResponse.json({ code: 'CATALOG_UNCONNECTED' }, { status: 503 })

  const db = await getDb()
  const items = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx) => {
    await tx.query('SAVEPOINT sp_assets_list')
    try {
      const res = await tx.query<{
        id: string
        filename: string | null
        mime_type: string | null
        byte_size: number | string | null
        created_at: Date | string
      }>('SELECT id, filename, mime_type, byte_size, created_at FROM asset WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50', [session.tenantId])
      await tx.query('RELEASE SAVEPOINT sp_assets_list')
      return res.rows.map((r) => ({
        assetId: `AST-${r.id.slice(0, 8).toUpperCase()}`,
        filename: r.filename ?? 'asset.webp',
        mimeType: r.mime_type ?? 'image/webp',
        byteSize: Number(r.byte_size ?? 0),
        originKind: 'uploaded',
        group: 'product',
        createdAtIso: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      }))
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT sp_assets_list')
      return []
    }
  })

  return NextResponse.json({ actorRole: 'owner', items, assets: items })
}
