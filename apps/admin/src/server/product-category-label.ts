import { createHash } from 'node:crypto'
import { AppError, assertCan, isRole, OPEN_SITE_LOCALES } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

type Locale = (typeof OPEN_SITE_LOCALES)[number]
type Target = { categoryId: string; locale: Locale }
type Edit = { expectedRevision: string; name: string }
type View = { locale: Locale; name: string | null; revision: string }

export function labelTarget({ categoryId, locale }: { categoryId: string; locale: string }): Target {
  const allowed = OPEN_SITE_LOCALES.find((value) => value === locale)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(categoryId) || !allowed) throw new AppError('invalid_input', '分类或语言无效')
  return { categoryId: categoryId.toLowerCase(), locale: allowed }
}

export function parseLabelEdit(body: unknown): Edit {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    !Object.hasOwn(body, 'expectedRevision') ||
    !Object.hasOwn(body, 'name')
  )
    throw new AppError('invalid_input', '请求字段无效')
  const { expectedRevision, name } = body as Record<string, unknown>
  // 检查原文本再 trim，否则两端的制表符、换行会被吞掉。拒绝孤立代理项，避免驱动静默替换。
  if (typeof expectedRevision !== 'string' || !/^[0-9a-f]{64}$/.test(expectedRevision) || typeof name !== 'string' || /[\p{Cc}\p{Cs}]/u.test(name))
    throw new AppError('invalid_input', '名称或版本无效')
  const trimmed = name.trim()
  if (!trimmed || [...trimmed].length > 100) throw new AppError('invalid_input', '名称长度无效')
  return { expectedRevision, name: trimmed }
}

function view(target: Target, name: string | null): View {
  // 版本绑定分类、语言和当前原值，但不依赖兄弟语言的任何状态。
  const revision = createHash('sha256')
    .update(JSON.stringify([target.categoryId, target.locale, name]))
    .digest('hex')
  return { locale: target.locale, name, revision }
}

const member = `FROM membership m JOIN tenant t ON t.id = m.tenant_id WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')`
export function readCategoryLabel(db: Db, session: AdminSession, target: Target): Promise<View> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ found: boolean; name: string | null }>(
      `WITH access AS (SELECT m.tenant_id ${member} AND app_member_can(m.tenant_id,'product.manage','read'))
       SELECT c.id IS NOT NULL AS found, c.names ->> $4::text AS name FROM access a
       LEFT JOIN product_category c ON c.tenant_id = a.tenant_id AND c.id = $3`,
      [session.tenantId, session.userId, target.categoryId, target.locale],
    )
    const row = rows[0]
    if (!row) throw new AppError('forbidden', '不能读取产品分类')
    if (!row.found) throw new AppError('not_found', '产品分类不存在')
    return view(target, row.name)
  })
}

export function setCategoryLabel(db: Db, session: AdminSession, target: Target, edit: Edit): Promise<View> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const guard = await tx.query<{ role: string }>(`SELECT m.role ${member} FOR SHARE OF t,m`, [session.tenantId, session.userId])
    const role = guard.rows[0]?.role
    if (!isRole(role)) throw new AppError('forbidden', '不能修改产品分类')
    assertCan({ role }, 'product.manage', 'write')
    const where = 'WHERE tenant_id = $1 AND id = $2'
    const args = [session.tenantId, target.categoryId, target.locale]
    const { rows } = await tx.query<{ name: string | null }>(`SELECT names ->> $3::text AS name FROM product_category ${where} FOR UPDATE`, args)
    if (!rows[0]) throw new AppError('not_found', '产品分类不存在')
    const current = view(target, rows[0].name)
    if (current.name === edit.name) return current
    if (current.revision !== edit.expectedRevision) throw new AppError('conflict', '该语言的名称已变更')
    const updated = await tx.query<{ name: string }>(
      `UPDATE product_category SET names = jsonb_set(names, ARRAY[$3::text], to_jsonb($4::text)) ${where} RETURNING names ->> $3::text AS name`,
      [...args, edit.name],
    )
    const row = updated.rows[0]
    if (!row) throw new AppError('not_found', '产品分类不存在')
    return view(target, row.name)
  })
}
