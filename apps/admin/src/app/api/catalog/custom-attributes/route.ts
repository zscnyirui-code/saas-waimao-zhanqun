// B6-07：创建租户自定义属性的定义，不创建事实，也不代表平台已审核、收录该属性。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES, FACT_SUBJECT_TYPES, SITE_LOCALES } from '@platform/core'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const maxBody = 32_768
const label = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (s) =>
        s.trim().length > 0 &&
        !/[\uD800-\uDFFF]/u.test(s) &&
        // Labels are single-line plain text. Reject markup, controls and bidi overrides.
        !/[<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s),
    )
const names = z.partialRecord(z.enum(SITE_LOCALES), label(200)).refine((n) => Object.keys(n).length > 0)
const enumOption = z.strictObject({ code: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), names })
const schema = z
  .strictObject({
    key: z.string().regex(/^x_[a-z0-9_]{1,61}$/),
    names,
    valueType: z.enum(['text', 'number', 'range', 'enum', 'date', 'boolean', 'list']),
    unit: label(32).optional(),
    enumOptions: z
      .array(enumOption)
      .min(1)
      .max(200)
      .refine((options) => new Set(options.map((o) => o.code)).size === options.length)
      .optional(),
    subjectTypes: z
      .array(z.enum(FACT_SUBJECT_TYPES))
      .min(1)
      .max(FACT_SUBJECT_TYPES.length)
      .refine((types) => new Set(types).size === types.length)
      .default(['PRODUCT', 'VARIANT']),
    riskLevel: z.enum(['MEDIUM', 'HIGH']).default('MEDIUM'),
  })
  .refine((v) => (v.valueType === 'enum') === (v.enumOptions !== undefined) && (v.unit === undefined || v.valueType === 'number' || v.valueType === 'range'))

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'conflict' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}

async function readAttribute(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return failure('invalid_input')
  const bytes = new Uint8Array(maxBody)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > maxBody - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    const result = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))))
    return result.success ? result.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const attr = await readAttribute(request)
    if (attr instanceof Response) return attr

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const active = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!active.rows.length) return failure('forbidden')
      // Recheck the current role only after both row locks are held for this transaction.
      const guard = await tx.query<{ allowed: boolean }>("SELECT app_member_can($1,'fact.manage','write') AS allowed", [session.tenantId])
      if (!guard.rows[0]?.allowed) return failure('forbidden')
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO custom_attribute_def(tenant_id,created_by,key,names,subject_types,value_type,unit,enum_options,risk_level)
         VALUES ($1,$2,$3,$4::jsonb,$5::text[],$6,$7,$8::jsonb,$9)
         ON CONFLICT (tenant_id,key) DO NOTHING RETURNING id`,
        [
          session.tenantId,
          session.userId,
          attr.key,
          JSON.stringify(attr.names),
          attr.subjectTypes,
          attr.valueType,
          attr.unit ?? null,
          attr.enumOptions ? JSON.stringify(attr.enumOptions) : null,
          attr.riskLevel,
        ],
      )
      const created = inserted.rows[0]
      if (!created) return failure('conflict')
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES ($1,'USER',$2,'custom_attribute.create','custom_attribute_def',$3,'{}'::jsonb)`,
        [session.tenantId, session.userId, created.id],
      )
      return Response.json({ id: created.id }, { status: 201, headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
