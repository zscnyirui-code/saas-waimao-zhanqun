import { AppError, can, type paymentRequestMachine, ROLES } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

// 读取现有收款请求沿用核心矩阵，不授予创建、核销或退款权限。
const readerRoles = ROLES.filter((role) => can({ role }, 'payment_request.create', 'read'))

type StoredStatus = {
  id: string
  milestone_seq: number
  milestone_kind: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  status: (typeof paymentRequestMachine.states)[number]
  currency: string
  amount_minor: string
  livemode: boolean | null
  expires_at: Date
  status_changed_at: Date
}

type Row = { may_read: boolean } & (StoredStatus | { id: null })

// 在同一条语句的快照里复核租户、成员权限与单据归属；越界与不存在都不返回单据。
// bigint 在库内转文本，避免驱动读成 JavaScript number 时丢失精度。
const query = `
  WITH member_access AS (
    SELECT m.tenant_id, m.role = ANY($4::text[]) AS may_read
    FROM membership m JOIN tenant t ON t.id = m.tenant_id
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
      AND t.status IN ('ONBOARDING', 'ACTIVE')
  )
  SELECT a.may_read, p.id, p.milestone_seq, p.milestone_kind, p.method, p.status,
         p.currency, p.amount_minor::text AS amount_minor, p.livemode, p.expires_at, p.status_changed_at
  FROM member_access a
  LEFT JOIN payment_request p ON a.may_read AND p.tenant_id = a.tenant_id AND p.id = $3`

export async function readPaymentRequestStatus(db: Db, session: AdminSession, requestId: string) {
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, requestId, readerRoles])
      const row = rows[0]
      if (!row?.may_read) throw new AppError('forbidden', 'payment request access denied')
      if (row.id === null) throw new AppError('not_found', 'payment request not found')
      return {
        id: row.id,
        milestoneSequence: row.milestone_seq,
        milestoneKind: row.milestone_kind,
        method: row.method,
        status: row.status,
        currency: row.currency,
        amountMinor: row.amount_minor,
        livemode: row.livemode,
        expiresAt: row.expires_at.toISOString(),
        statusChangedAt: row.status_changed_at.toISOString(),
      }
    })
  } catch (e) {
    // asTenant 在执行业务查询前也检查成员资格，当前版本用普通 Error 表示拒绝。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') throw new AppError('forbidden', 'payment request access denied')
    throw e
  }
}
