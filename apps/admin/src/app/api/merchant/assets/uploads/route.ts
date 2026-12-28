// POST 登记一个待传文件并返回本路由的 PUT 地址；PUT 收原始字节，按字节核对类型与大小后入库。
import { publicUrl } from '@platform/access-gate'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import {
  assertCanUpload,
  isSupportedUpload,
  MAX_UPLOAD_BYTES,
  storeUpload,
  type UploadMeta,
  uploadedAssetId,
  uploadMetaSchema,
  uploadRoot,
} from '@/server/asset-upload'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const ROUTE = '/api/merchant/assets/uploads'
const storageUnconnected = () => Response.json({ code: 'STORAGE_UNCONNECTED', error: 'external_unavailable' }, { status: 501 })

function refusal(meta: UploadMeta): Response | null {
  if (meta.sizeBytes > MAX_UPLOAD_BYTES) return jsonFailure('invalid_input', 413)
  return isSupportedUpload(meta) ? null : jsonFailure('invalid_input', 415)
}

export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await requireJsonMutationSession(request)
    if (auth instanceof Response) return auth
    const parsed = uploadMetaSchema.safeParse(auth.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const refused = refusal(parsed.data)
    if (refused) return refused
    await assertCanUpload(await getDb(), auth.session)
    if (!uploadRoot()) return storageUnconnected()
    const meta = parsed.data
    const query = new URLSearchParams({ ...meta, sizeBytes: String(meta.sizeBytes) })
    return jsonOk({ uploadUrl: `${ROUTE}?${query}`, uploadMethod: 'PUT', uploadHeaders: { 'content-type': meta.mimeType }, completeUrl: null }, 201)
  } catch (error) {
    return mapRouteError(error)
  }
}

/** The body, or null as soon as it grows past the limit; Content-Length is not trusted. */
async function readLimited(request: Request): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)
    total += value.byteLength
    if (total > MAX_UPLOAD_BYTES) {
      void reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return jsonFailure('forbidden')
    const query = Object.fromEntries(url.searchParams)
    const parsed = uploadMetaSchema.safeParse({ ...query, sizeBytes: Number(query.sizeBytes) })
    if (!parsed.success) return jsonFailure('invalid_input')
    const meta = parsed.data
    const refused = refusal(meta)
    if (refused) return refused
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== meta.mimeType) return jsonFailure('invalid_input', 415)
    const db = await getDb()
    await assertCanUpload(db, session)
    const root = uploadRoot()
    if (!root) return storageUnconnected()
    const bytes = await readLimited(request)
    if (!bytes) return jsonFailure('invalid_input', 413)
    if (bytes.byteLength !== meta.sizeBytes) return jsonFailure('invalid_input')
    const stored = await storeUpload(db, session, root, meta, bytes)
    if (!stored) return jsonFailure('invalid_input', 415)
    // the page needs the id to link to the photo's own page
    return jsonOk({ ...stored, assetId: await uploadedAssetId(db, session, bytes) }, stored.duplicate ? 200 : 201)
  } catch (error) {
    return mapRouteError(error)
  }
}
