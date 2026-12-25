// D4-06：仅导入买家联系人；不改写已有联系人，也不触发邮件、通知或外部工作流。
import { publicUrl } from '@platform/access-gate'
import { ERROR_CODES } from '@platform/core'
import { buyerContactRowFailures, parseBuyerContactImport } from '@/server/buyer-contact-csv'
import { canImportContacts, recordImportFailures } from '@/server/contact-import-failures'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

const headers = { 'Cache-Control': 'private, no-store' }
const maxBodyBytes = 65_536
function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable', status: number = ERROR_CODES[code]) {
  return Response.json({ code }, { status, headers })
}

async function readBody(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return failure('invalid_input')
  const bytes = new Uint8Array(maxBodyBytes)
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > maxBodyBytes - size) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, size)
      size += value.byteLength
    }
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))) as unknown }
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
    const dryRun = url.search === '?dryRun=1'
    if (url.search && !dryRun) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return failure('invalid_input', 415)
    const body = await readBody(request)
    if (body instanceof Response) return body
    const batch = parseBuyerContactImport(body.value)
    if (!batch) {
      // The file is refused as a whole; a commit also keeps which rows were wrong.
      const failures = dryRun ? [] : buyerContactRowFailures(body.value)
      if (failures.length) {
        // Best effort: the answer stays "this file is wrong" even when the rows cannot be recorded.
        try {
          const db = await getDb()
          await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
            if (await canImportContacts(tx, session)) await recordImportFailures(tx, session, failures)
          })
        } catch {}
      }
      return failure('invalid_input')
    }

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const active = await tx.query(
        `SELECT 1 FROM membership m JOIN tenant t ON t.id=m.tenant_id
         WHERE t.id=$1 AND m.user_id=$2 AND m.status='ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
         FOR SHARE OF t,m`,
        [session.tenantId, session.userId],
      )
      if (!active.rows.length) return failure('forbidden')
      // 先锁定成员和租户，再以锁定后的角色与配置检查权限。只看自己的业务员不能看全租户去重计数。
      if (!(await canImportContacts(tx, session))) return failure('forbidden')
      if (dryRun) {
        // Preview uses the same whole-tenant import authorization as commit. Return only
        // statuses for the caller's submitted emails, never an existing contact's fields.
        const preview = await tx.query<{ email: string; duplicate: boolean }>(
          `SELECT c.email, EXISTS(SELECT 1 FROM contact WHERE tenant_id=$1::uuid AND email=c.email) AS duplicate
             FROM jsonb_array_elements_text($2::jsonb) WITH ORDINALITY AS c(email,ord)
            ORDER BY c.ord`,
          [session.tenantId, JSON.stringify(batch.contacts.map((contact) => contact.email))],
        )
        const rows = preview.rows.map((row) => ({ email: row.email, status: row.duplicate ? 'skipped_duplicate' : 'valid' }))
        const imported = rows.filter((row) => row.status === 'valid').length
        return Response.json({ dryRun: true, imported, skipped: batch.total - imported, failed: 0, rows }, { headers })
      }
      // Commit never returns existing buyers. The tenant/email uniqueness constraint covers concurrent imports.
      const inserted = await tx.query<{ email: string }>(
        `INSERT INTO contact(tenant_id,created_by,source,data_source,email,name,country,phone)
         SELECT $1::uuid,$2::uuid,'IMPORT',$3::text,c.email,c.name,c.country,c.phone
         FROM jsonb_to_recordset($4::jsonb) AS c(email text,name text,country text,phone text)
         ORDER BY c.email ON CONFLICT (tenant_id,email) DO NOTHING RETURNING email`,
        [session.tenantId, session.userId, batch.dataSource, JSON.stringify(batch.contacts)],
      )
      const fresh = new Set(inserted.rows.map((row) => row.email))
      // Companies are created and linked only for contacts that were actually added, matched by name.
      const named = batch.contacts.filter((contact) => contact.company && fresh.has(contact.email))
      if (named.length) {
        const rows = JSON.stringify(named)
        await tx.query(
          `INSERT INTO company(tenant_id,name,source,data_source,created_by)
           SELECT DISTINCT ON (lower(c.company)) $1::uuid,c.company,'IMPORT',$3::text,$2::uuid
           FROM jsonb_to_recordset($4::jsonb) AS c(company text)
           WHERE NOT EXISTS (SELECT 1 FROM company k WHERE k.tenant_id=$1::uuid AND lower(k.name)=lower(c.company))`,
          [session.tenantId, session.userId, batch.dataSource, rows],
        )
        await tx.query(
          `UPDATE contact p SET company_id=(SELECT k.id FROM company k WHERE k.tenant_id=$1::uuid AND lower(k.name)=lower(c.company) ORDER BY k.created_at,k.id LIMIT 1)
           FROM jsonb_to_recordset($2::jsonb) AS c(email text,company text)
           WHERE p.tenant_id=$1::uuid AND p.email=c.email`,
          [session.tenantId, rows],
        )
      }
      const counts = { imported: inserted.rowCount, skipped: batch.total - inserted.rowCount }
      if (counts.imported > 0) {
        await tx.query(
          `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,metadata)
           VALUES($1,'USER',$2,'contact.csv_import','contact',$3::jsonb)`,
          [session.tenantId, session.userId, JSON.stringify(counts)],
        )
      }
      // Skipped rows: an email already in the workspace, or a later repeat within the file.
      await recordImportFailures(
        tx,
        session,
        batch.rowEmails.flatMap((email, i) => (fresh.delete(email) ? [] : [{ rowNumber: i + 1, field: 'email', reason: 'duplicate_email' }])),
      )
      return Response.json(counts, { headers })
    })
  } catch (err) {
    if (err instanceof Error && err.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
