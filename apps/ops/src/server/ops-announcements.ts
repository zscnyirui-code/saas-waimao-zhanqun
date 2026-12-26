// /notices：平台公告（I1-07）。发布即按成员投递站内消息；员工操作由 0920 的触发器写审计日志。
import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { notifyMerchantMembers } from '@/server/ops-notify'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export const ANNOUNCEMENT_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

type LocaleText = Partial<Record<'zh-CN' | 'en', string>>

export interface OpsAnnouncementsView {
  readonly canPublish: boolean
  readonly tenants: readonly { readonly id: string; readonly name: string }[]
  readonly items: readonly {
    readonly id: string
    readonly title: LocaleText
    readonly body: LocaleText
    readonly tenantNames: string | null
    readonly publishedAt: string
    readonly publishedByName: string
    readonly recipients: number
    readonly read: number
  }[]
}

export async function readOpsAnnouncements(db: OpsDb, input: { readonly staffId: string; readonly email: string }): Promise<OpsAnnouncementsView> {
  const reason = '运营台读取平台公告'
  const staff = await verifyOpsPlatformStaffInDb(db, { ...input, reason })
  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const tenants = await tx.query<{ id: string; name: string }>(
      `SELECT id::text AS id, coalesce(nullif(display_name_zh, ''), legal_name) AS name FROM tenant WHERE status <> 'CLOSED' ORDER BY name LIMIT 500`,
    )
    const items = await tx.query<{
      id: string
      title: LocaleText
      body: LocaleText
      tenant_names: string | null
      published_at: Date
      display_name: string
      recipients: number
      read: number
    }>(
      `SELECT a.id::text AS id, a.title, a.body, a.published_at, u.display_name,
              (SELECT string_agg(coalesce(nullif(t.display_name_zh, ''), t.legal_name), ', ') FROM tenant t WHERE t.id = ANY (a.target_tenant_ids)) AS tenant_names,
              (SELECT count(*)::int FROM notification n WHERE n.event_type = 'announcement.published' AND n.dedupe_key = 'announcement:' || a.id) AS recipients,
              (SELECT count(*)::int FROM notification n WHERE n.event_type = 'announcement.published' AND n.dedupe_key = 'announcement:' || a.id AND n.read_at IS NOT NULL) AS read
         FROM announcement a JOIN user_account u ON u.id = a.published_by
        WHERE a.status = 'PUBLISHED'
        ORDER BY a.published_at DESC LIMIT 50`,
    )
    return {
      canPublish: ANNOUNCEMENT_ROLES.includes(staff.staffRole),
      tenants: tenants.rows,
      items: items.rows.map((r) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        tenantNames: r.tenant_names,
        publishedAt: new Date(r.published_at).toISOString(),
        publishedByName: r.display_name,
        recipients: r.recipients,
        read: r.read,
      })),
    }
  })
}

function localeText(zh: unknown, en: unknown, max: number): LocaleText {
  const out: LocaleText = {}
  for (const [key, value] of [
    ['zh-CN', zh],
    ['en', en],
  ] as const) {
    const trimmed = typeof value === 'string' ? value.trim() : ''
    if (trimmed.length > max) throw new AppError('invalid_input', 'Text too long')
    if (trimmed) out[key] = trimmed
  }
  return out
}

export async function publishOpsAnnouncement(db: OpsDb, staffId: string, body: Readonly<Record<string, unknown>>): Promise<{ recipients: number }> {
  const title = localeText(body.titleZh, body.titleEn, 200)
  const text = localeText(body.bodyZh, body.bodyEn, 5000)
  // 至少一种语言，标题和正文要成对
  const languages = Object.keys(title)
  if (languages.length === 0 || languages.join() !== Object.keys(text).join()) throw new AppError('invalid_input', 'Title and body required')
  const tenantId = typeof body.tenantId === 'string' && body.tenantId ? body.tenantId.toLowerCase() : null
  if (tenantId && !isValidOpsUuid(tenantId)) throw new AppError('invalid_input', 'Invalid merchant')
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : ''
  if (reason.length < 4 || reason.length > 2000 || key.length < 16 || key.length > 128) throw new AppError('invalid_input', 'Reason required')
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, reason, allowedRoles: ANNOUNCEMENT_ROLES })

  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const action = await tx.query<{ id: string }>(
      `INSERT INTO staff_action (staff_id, action_type, reason, risk_level, review_mode, idempotency_key)
       VALUES ($1::uuid, 'ANNOUNCEMENT_PUBLISH', $2, 'NORMAL', 'NONE', $3)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [staff.staffId, reason, key],
    )
    // 同一幂等键重复提交：第一次已经发出
    if (action.rows.length === 0) return { recipients: 0 }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO announcement (title, body, audience, target_tenant_ids, created_by)
       VALUES ($1::jsonb, $2::jsonb, $3, $4::uuid[], $5::uuid) RETURNING id::text AS id`,
      [JSON.stringify(title), JSON.stringify(text), tenantId ? 'TENANTS' : 'ALL', tenantId ? [tenantId] : [], staff.staffId],
    )
    const id = inserted.rows[0]?.id as string
    await tx.query(`UPDATE announcement SET status = 'PUBLISHED', published_by = $2::uuid WHERE id = $1::uuid`, [id, staff.staffId])
    const recipients = await notifyMerchantMembers(tx, {
      tenantIds: tenantId ? [tenantId] : null,
      roles: null,
      eventType: 'announcement.published',
      payload: { title, body: text },
      dedupeKey: `announcement:${id}`,
    })
    return { recipients }
  })
}
