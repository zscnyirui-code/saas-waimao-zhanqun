import { AppError } from '@platform/core'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { shownNameSql } from '@/server/asset-name'
import { assertCanUpload, folderNameSchema, isSupportedUpload, MAX_UPLOAD_BYTES, moveAsset, uploadMetaSchema, uploadRoot } from '@/server/asset-upload'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const ORIGIN_KIND: Readonly<Record<string, string>> = { AI_GENERATED: 'ai_generated', AI_EDITED: 'ai_generated', LICENSED_STOCK: 'licensed_stock' }

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (!process.env.DATABASE_URL?.trim()) return jsonFailure('external_unavailable', 503, { code: 'CATALOG_UNCONNECTED' })

    const payload = await (await getDb()).asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const member = await tx.query<{ role: string; can_read: boolean; can_write: boolean }>(
        `SELECT role, app_member_can(tenant_id, 'product.manage', 'read') AS can_read, app_member_can(tenant_id, 'product.manage', 'write') AS can_write
           FROM membership WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND status = 'ACTIVE'`,
      )
      const me = member.rows[0]
      if (!me?.can_read) throw new AppError('forbidden', 'insufficient permission to read assets')

      const res = await tx.query<{
        id: string
        file_name: string | null
        storage_key: string
        mime_type: string
        size_bytes: number | string
        origin: string
        tags: string[]
        width: number | null
        height: number | null
        alt_locales: string[] | null
        sha256: string
        created_at: Date | string
      }>(
        `SELECT a.id, ${shownNameSql('a')} AS file_name, a.storage_key, a.mime_type, a.size_bytes, a.origin, a.tags, a.width, a.height, a.sha256, a.created_at,
                ARRAY(SELECT jsonb_object_keys(a.alt_text)) AS alt_locales
           FROM asset a
           LEFT JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id
          WHERE a.tenant_id = app_tenant_id()
          ORDER BY a.created_at DESC, a.id`,
      )
      const assets = res.rows.map((r) => {
        const createdAtIso = new Date(r.created_at).toISOString()
        return {
          id: r.id,
          fileName: r.file_name ?? r.storage_key.split('/').at(-1) ?? r.storage_key,
          mimeType: r.mime_type,
          sizeBytes: Number(r.size_bytes),
          // 只有上传时记下分组的素材带 group；别处写入的由页面按类型归类
          group: r.tags.find((tag) => ['product', 'factory', 'certificate', 'general'].includes(tag)),
          originKind: ORIGIN_KIND[r.origin] ?? 'uploaded',
          fingerprint: `sha256-${r.sha256}`,
          folderName: r.tags.find((tag) => tag.startsWith('folder:'))?.slice(7) ?? null,
          provenanceTag: r.tags.find((tag) => tag.startsWith('provenance:'))?.slice(11),
          updatedAt: createdAtIso,
          origin: r.origin,
          widthPx: r.width,
          heightPx: r.height,
          altLocalesFilled: r.alt_locales ?? [],
          createdAt: createdAtIso,
          createdAtIso,
        }
      })
      return { actorRole: me.role.toLowerCase(), canWriteAssets: me.can_write, assets, items: assets }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}

const folderPageUpload = z.object({
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  folderName: z.string().nullish(),
  provenanceTag: z.string().nullish(),
})

/** 分组上传页的第一步：换成直传的登记项，文件仍发到 ./uploads。 */
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const body = folderPageUpload.safeParse(auth.body)
    if (!body.success) return jsonFailure('invalid_input')
    const { fileName, mimeType, sizeBytes, folderName, provenanceTag } = body.data
    const parsed = uploadMetaSchema.safeParse({
      fileName,
      mimeType,
      sizeBytes,
      group: provenanceTag === 'CERT_SCAN' ? 'certificate' : provenanceTag === 'FACTORY_SHOOT' ? 'factory' : 'general',
      originKind: provenanceTag === 'AI_COMPOSITE' ? 'ai_generated' : 'uploaded',
      ...(folderName ? { folderName } : {}),
      ...(provenanceTag ? { provenanceTag } : {}),
    })
    if (!parsed.success) return jsonFailure('invalid_input')
    const meta = parsed.data
    if (meta.sizeBytes > MAX_UPLOAD_BYTES) return jsonFailure('invalid_input', 413)
    if (!isSupportedUpload(meta)) return jsonFailure('invalid_input', 415, { message: 'JPG / PNG / WebP / PDF only (MP4 暂时无法入库)' })
    await assertCanUpload(await getDb(), auth.session)
    if (!uploadRoot()) return jsonFailure('external_unavailable', 501, { code: 'STORAGE_UNCONNECTED' })
    const query = new URLSearchParams({ ...meta, sizeBytes: String(meta.sizeBytes) })
    // 页面自己也带 Content-Type：大小写一致才会覆盖，否则两个值拼在一起被判类型不符
    return jsonOk({ uploadUrl: `/api/merchant/assets/uploads?${query}`, uploadMethod: 'PUT', uploadHeaders: { 'Content-Type': meta.mimeType } }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

const move = z.object({ fingerprint: z.string().regex(/^sha256-[0-9a-f]{64}$/), folderName: folderNameSchema.nullable() })

export async function PATCH(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = move.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    await moveAsset(await getDb(), auth.session, parsed.data.fingerprint.slice(7), parsed.data.folderName)
    return jsonOk({ folderName: parsed.data.folderName })
  } catch (error) {
    return mapRouteError(error)
  }
}
