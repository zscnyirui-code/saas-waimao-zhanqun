import { AppError, assertCan, isRole } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

// 0350_b3_company_brand 的 Incoterms 2020 清单。保留商户选定的顺序。
const allowed = new Set(['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'])
type Edit = { expectedRevision: string; incoterms: string[] }
type View = { revision: string; incoterms: string[] }

export function parseIncotermsEdit(body: unknown): Edit {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !Object.hasOwn(body, 'expectedRevision') ||
    !Object.hasOwn(body, 'incoterms')
  )
    throw new AppError('invalid_input', '请求字段无效')
  const { expectedRevision, incoterms } = body as Record<string, unknown>
  if (
    typeof expectedRevision !== 'string' ||
    !/^[0-9a-f]{64}$/.test(expectedRevision) ||
    !Array.isArray(incoterms) ||
    incoterms.length > allowed.size ||
    !incoterms.every((s): s is string => typeof s === 'string' && allowed.has(s)) ||
    new Set(incoterms).size !== incoterms.length
  )
    throw new AppError('invalid_input', '版本或术语无效')
  return { expectedRevision, incoterms }
}

const membership = `FROM membership m JOIN tenant t ON t.id = m.tenant_id
  WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')`
const terms = `coalesce(p.trade_terms -> 'incoterms', '[]'::jsonb)`
// 先在 SQL 端格式化为 UTC 微秒，再生成不透明版本；不要先转成毫秒精度的 JS Date。
const fields = `${terms} AS incoterms,
  encode(sha256(convert_to(jsonb_build_array(${terms}, to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text, 'UTF8')), 'hex') AS revision`

export function readIncoterms(db: Db, session: AdminSession): Promise<View> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<View & { found: boolean }>(
      `WITH access AS (SELECT m.tenant_id ${membership} AND app_member_can(m.tenant_id,'fact.manage','read'))
       SELECT p.tenant_id IS NOT NULL AS found, ${fields} FROM access a LEFT JOIN company_profile p ON p.tenant_id = a.tenant_id`,
      [session.tenantId, session.userId],
    )
    const row = rows[0]
    if (!row) throw new AppError('forbidden', '不能查看贸易术语')
    if (!row.found) throw new AppError('not_found', '档案不存在')
    return { revision: row.revision, incoterms: row.incoterms }
  })
}

export function setIncoterms(db: Db, session: AdminSession, edit: Edit): Promise<View> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const guard = await tx.query<{ role: string }>(`SELECT m.role ${membership} FOR SHARE OF t, m`, [session.tenantId, session.userId])
    const role = guard.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '不能修改贸易术语')
    assertCan({ role }, 'fact.manage', 'write')

    const current = (await tx.query<View>(`SELECT ${fields} FROM company_profile p WHERE p.tenant_id = $1 FOR UPDATE`, [session.tenantId])).rows[0]
    if (!current) throw new AppError('not_found', '档案不存在')
    // 同一目标的重试优先于版本冲突；不触碰更新时间，也不写第二条审计。
    if (current.incoterms.length === edit.incoterms.length && current.incoterms.every((term, i) => term === edit.incoterms[i])) return current
    if (edit.expectedRevision !== current.revision) throw new AppError('conflict', '贸易术语已变更')
    const updated = (
      await tx.query<View>(
        `UPDATE company_profile AS p SET trade_terms = jsonb_set(p.trade_terms, '{incoterms}', $2::jsonb)
         WHERE p.tenant_id = $1 RETURNING ${fields}`,
        [session.tenantId, JSON.stringify(edit.incoterms)],
      )
    ).rows[0]
    if (!updated) throw new AppError('not_found', '档案不存在')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1,'USER',$2,'brand.trade_terms.set','trade_terms',$1,NULL)`,
      [session.tenantId, session.userId],
    )
    return updated
  })
}
