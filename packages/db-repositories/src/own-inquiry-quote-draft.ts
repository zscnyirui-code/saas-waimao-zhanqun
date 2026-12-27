// E1-01: an internal blank quote, not a numbered or buyer-visible document.
import { createHash } from 'node:crypto'
import { AppError, isCurrencyCode, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

interface QuoteDraftInput {
  readonly inquiryId: string
  readonly currency: string
  readonly idempotencyKey: string
}

type Receipt = { id: string; status: 'DRAFT' }
const denied = () => new AppError('forbidden', 'assigned inquiry and quote creation permissions required')

// The existing quote PK arbitrates retries. The requested inquiry and currency
// are payload, not identity: changing them under the same key must conflict.
function draftId(tenant: string, user: string, key: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(['quote.own_inquiry_draft.v1', tenant, user, key]))
    .digest('hex')
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

/** Tenant and user come from the authenticated member session, never from the draft input. */
export async function createOwnInquiryQuoteDraftInDb(db: Db, tenantId: string, userId: string, input: QuoteDraftInput): Promise<Receipt> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(input?.inquiryId, 'inquiryId')
  const { currency, idempotencyKey } = input
  if (!isCurrencyCode(currency) || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_.:-]{16,128}$/.test(idempotencyKey)) {
    throw new AppError('invalid_input', 'invalid quote currency or operation key')
  }

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      // Stabilize the assignment and contact even on retries. Check current grants
      // in a fresh statement after any wait on membership or the inquiry.
      const assigned = await tx.query<{ contact_id: string | null }>(
        `SELECT i.contact_id FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'
          FOR SHARE OF t, m, i`,
        [tenant, user, inquiry],
      )
      const source = assigned.rows[0]
      if (!source) throw denied()
      const permission = await tx.query<{ allowed: boolean }>(
        `SELECT app_member_can($1::uuid, 'inquiry.view', 'read')
            AND app_member_can($1::uuid, 'inquiry.reply', 'write')
            AND app_member_can($1::uuid, 'quote.create', 'write') AS allowed`,
        [tenant],
      )
      if (!permission.rows[0]?.allowed) throw denied()

      const values = [draftId(tenant, user, idempotencyKey), tenant, user, inquiry, source.contact_id, currency]
      const inserted = await tx.query<Receipt>(
        // the quote speaks the language the buyer wrote in
        `INSERT INTO quote (id, tenant_id, created_by, inquiry_id, contact_id, currency, kind, status, locale)
         VALUES ($1, $2, $3, $4, $5, $6, 'QUOTE', 'DRAFT', coalesce((SELECT language FROM inquiry WHERE tenant_id = $2 AND id = $4), 'en'))
         ON CONFLICT (id) DO NOTHING
         RETURNING id, status`,
        values,
      )
      const draft = inserted.rows[0]
      if (draft) {
        await insertAuditLog(tx, {
          tenantId: tenant,
          actor: { type: 'USER', id: user },
          action: 'quote.created',
          targetType: 'quote',
          targetId: draft.id,
          metadata: {},
        })
        return draft
      }

      // READ COMMITTED gets a new snapshot of the winning insert. Never update
      // an existing quote or expose a different operation's receipt.
      const replay = await tx.query<Receipt>(
        `SELECT id, status FROM quote
          WHERE id = $1 AND tenant_id = $2 AND created_by = $3 AND inquiry_id = $4
            AND contact_id IS NOT DISTINCT FROM $5::uuid AND currency = $6
            AND kind = 'QUOTE' AND status = 'DRAFT' AND revision = 1
          FOR SHARE`,
        values,
      )
      if (!replay.rows[0]) throw new AppError('conflict', 'quote draft operation key already used')
      return replay.rows[0]
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}

export interface ReadOwnInquiryQuoteDraftInput {
  readonly inquiryId: string
  readonly quoteId: string
}

export interface OwnInquiryQuoteDraftSummary {
  readonly id: string
  readonly status: 'DRAFT'
  readonly currency: string
}

/**
 * E1-01：在同一业务权限下按询盘与报价编号只读精确查找本人当前接单询盘下未发送的 QUOTE/DRAFT 最小摘要。
 * 使用 readOnly 成员事务，零业务写入、零审计写入，错误不暴露任何单据内容。
 */
export async function readOwnInquiryQuoteDraftInDb(
  db: Db,
  tenantId: string,
  userId: string,
  input: ReadOwnInquiryQuoteDraftInput,
): Promise<OwnInquiryQuoteDraftSummary> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== 2 ||
    Object.keys(input).some((key) => key !== 'inquiryId' && key !== 'quoteId')
  ) {
    throw new AppError('invalid_input', 'inquiryId and quoteId are required')
  }
  const inquiry = assertUuidInput(input.inquiryId, 'inquiryId')
  const quote = assertUuidInput(input.quoteId, 'quoteId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const auth = await tx.query<{ allowed: boolean }>(
        `SELECT (
                  app_member_can($1::uuid, 'inquiry.view', 'read')
                  AND app_member_can($1::uuid, 'inquiry.reply', 'write')
                  AND app_member_can($1::uuid, 'quote.create', 'write')
                ) AS allowed
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
           JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3::uuid AND i.assignee_id = m.user_id
          WHERE t.id = $1::uuid AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'`,
        [tenant, user, inquiry],
      )
      if (!auth.rows[0]?.allowed) throw denied()

      const found = await tx.query<OwnInquiryQuoteDraftSummary>(
        `SELECT id, status, currency
           FROM quote
          WHERE id = $1::uuid
            AND tenant_id = $2::uuid
            AND created_by = $3::uuid
            AND inquiry_id = $4::uuid
            AND kind = 'QUOTE'
            AND status = 'DRAFT'
            AND revision = 1
            AND revises_quote_id IS NULL
            AND number_seq IS NULL
            AND number_year IS NULL
            AND sent_at IS NULL
            AND approved_by IS NULL
            AND public_token_hash IS NULL`,
        [quote, tenant, user, inquiry],
      )
      const row = found.rows[0]
      if (!row) throw new AppError('not_found', 'quote draft not found')
      return { id: row.id, status: 'DRAFT', currency: row.currency }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') throw denied()
    throw toAppError(error)
  }
}
