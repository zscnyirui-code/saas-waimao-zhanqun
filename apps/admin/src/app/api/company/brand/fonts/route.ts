// B3-05: save the two merchant brand font choices and self-hosted .woff2 font uploads without replacing unrelated tokens.
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, isAppError } from '@platform/core'
import { FONT_FAMILIES } from '@platform/sitespec'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import {
  brandArchiveSchema,
  INVALID_WOFF2_FILE,
  MAX_SELF_HOSTED_WOFF2_BYTES,
  readStoredBrandFonts,
  saveBrandArchive,
  uploadBrandWoff2Schema,
  uploadSelfHostedBrandWoff2,
} from '@/server/company-profile-settings'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const family = z.enum(FONT_FAMILIES)
const fonts = z.strictObject({ heading: family, body: family })
const expected = fonts.partial().refine((f) => f.heading !== undefined || f.body !== undefined)
const change = z.strictObject({ expectedFonts: expected.nullable(), fonts })
const limit = 4096
// "Maximum 5 MB" is the file's size; as base64 in JSON it is a third longer, plus the other fields
const MAX_UPLOAD_BODY_BYTES = Math.ceil(MAX_SELF_HOSTED_WOFF2_BYTES / 3) * 4 + 16_384
const tooLargeFont = () => jsonFailure('invalid_input', 413, { reason: 'font_too_large', maxBytes: MAX_SELF_HOSTED_WOFF2_BYTES })

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'conflict' | 'not_found' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ code }, { status, headers })
}

async function parseChange(request: Request) {
  if (!request.body) return failure('invalid_input')
  const reader = request.body.getReader()
  const buffer = new Uint8Array(limit)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > limit - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      buffer.set(value, size)
      size += value.byteLength
    }
    const parsed = change.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))))
    return parsed.success ? parsed.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    return jsonOk(await readStoredBrandFonts(await getDb(), session))
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const body = await parseChange(request)
    if (body instanceof Response) return body
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      // Hold both the tenant status and membership stable before evaluating the write capability.
      const guard = await tx.query(
        `SELECT 1 FROM tenant t JOIN membership m ON m.tenant_id=t.id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!guard.rows.length) return failure('forbidden')
      const allowed = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1::uuid,'product.manage','write') AS allowed", [session.tenantId])
      if (!allowed.rows[0]?.allowed) return failure('forbidden')
      const result = await tx.query<{ root_type: string; font_type: string | null; font: unknown }>(
        "SELECT jsonb_typeof(design_tokens) root_type, jsonb_typeof(design_tokens->'font') font_type, design_tokens->'font' AS font FROM brand WHERE tenant_id=$1 FOR UPDATE",
        [session.tenantId],
      )
      const row = result.rows[0]
      if (!row) return failure('not_found')
      if (row.root_type !== 'object' || (row.font_type !== null && row.font_type !== 'object')) return failure('conflict')
      // CAS only on the two owned keys. Unknown sibling overrides are preserved, not interpreted.
      const old = (row.font ?? {}) as Record<string, unknown>
      const parsed = fonts.partial().safeParse({ heading: old.heading, body: old.body })
      if (!parsed.success) return failure('conflict')
      const prior = parsed.data
      const equals = (target: z.infer<typeof expected> | null) => prior.heading === target?.heading && prior.body === target?.body
      if (equals(body.fonts)) return Response.json({ fonts: body.fonts, changed: false }, { headers })
      if (!equals(body.expectedFonts)) return failure('conflict')
      await tx.query(
        `UPDATE brand SET design_tokens=jsonb_set(design_tokens,'{font}',COALESCE(design_tokens->'font','{}'::jsonb) || $2::jsonb)
         WHERE tenant_id=$1`,
        [session.tenantId, JSON.stringify(body.fonts)],
      )
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES($1,'USER',$2,'brand.fonts.set','BRAND',$1,'{"field":"font"}'::jsonb)`,
        [session.tenantId, session.userId],
      )
      return Response.json({ fonts: body.fonts, changed: true }, { headers })
    })
  } catch (e) {
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

/** The profile page's brand archive save and self-hosted .woff2 upload. Bare metadata-only upload_woff2 without file bytes returns 501. */
export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request, { maxBytes: MAX_UPLOAD_BODY_BYTES })
    if (gated instanceof Response) return gated.status === 413 ? tooLargeFont() : gated
    const rawBody = gated.body as { action?: unknown; contentBase64?: unknown }
    if (rawBody.action === 'upload_woff2') {
      if (typeof rawBody.contentBase64 !== 'string' || rawBody.contentBase64.trim().length === 0) {
        return jsonFailure('external_unavailable', 501)
      }
      if (Buffer.byteLength(rawBody.contentBase64, 'base64') > MAX_SELF_HOSTED_WOFF2_BYTES) return tooLargeFont()
      const parsedUpload = uploadBrandWoff2Schema.safeParse(gated.body)
      if (!parsedUpload.success) return jsonFailure('invalid_input')
      try {
        return jsonOk(await uploadSelfHostedBrandWoff2(await getDb(), gated.session, parsedUpload.data), 201)
      } catch (error) {
        if (isAppError(error) && error.message === INVALID_WOFF2_FILE) return jsonFailure('invalid_input', undefined, { reason: INVALID_WOFF2_FILE })
        throw error
      }
    }
    // only the font upload carries a file: the other saves keep the small limit
    if (Buffer.byteLength(JSON.stringify(gated.body)) > 32_768) return jsonFailure('invalid_input', 413)
    const parsed = brandArchiveSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    return jsonOk(await saveBrandArchive(await getDb(), gated.session, parsed.data))
  } catch (error) {
    return mapRouteError(error)
  }
}
