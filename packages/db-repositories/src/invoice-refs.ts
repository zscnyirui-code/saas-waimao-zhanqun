// A5-19 / A2-02 / A2-05 (A5-INVOICE-REF-READ-PG):
// 按已有 wallet.manage 读权限和本店成员会话，只读列出 invoice_ref 的类型、号码、币种、最小单位金额（十进制无损字符串）、日期与作废状态；
// 按出具时间 DESC、类型 ASC、号码 ASC 稳定排序，真空表与读取错误严格区分；不查询也不返回存储键、外部编号、来源通道或充值单引用。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export type InvoiceRefDocType = 'INVOICE' | 'RECEIPT'

export interface MerchantInvoiceRefItem {
  readonly id: string
  readonly docType: InvoiceRefDocType
  readonly number: string
  readonly currency: string
  readonly totalMinor: string
  readonly taxMinor: string
  readonly issuedAtIso: string
  readonly periodStart: string | null
  readonly periodEnd: string | null
  readonly voided: boolean
  readonly voidedAtIso: string | null
}

type TimestampValue = Date | string

type InvoiceRefQueryRow =
  | { readonly id: null }
  | {
      readonly id: string
      readonly doc_type: InvoiceRefDocType
      readonly number: string
      readonly currency: string
      readonly total_minor: string
      readonly tax_minor: string
      readonly issued_at: TimestampValue
      readonly period_start: string | null
      readonly period_end: string | null
      readonly voided_at: TimestampValue | null
    }

const toIso = (value: TimestampValue): string => new Date(value).toISOString()

export async function listMerchantInvoiceRefsInDb(
  db: Db,
  member: { readonly tenantId: string; readonly userId: string },
): Promise<readonly MerchantInvoiceRefItem[]> {
  if (!member || typeof member !== 'object') {
    throw new AppError('invalid_input', 'member context required')
  }
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')

  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 单快照核验租户状态、成员在册与 wallet.manage 读权限：
      // 获授权但无票据引用的真空表返回 1 行 id IS NULL；无权限或租户非活跃返回 0 行。
      const { rows } = await tx.query<InvoiceRefQueryRow>(
        `SELECT i.id,
                i.doc_type,
                i.number,
                i.currency,
                i.total_minor::text AS total_minor,
                i.tax_minor::text AS tax_minor,
                i.issued_at,
                to_char(i.period_start::timestamp, 'YYYY-MM-DD') AS period_start,
                to_char(i.period_end::timestamp, 'YYYY-MM-DD') AS period_end,
                i.voided_at
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN invoice_ref i ON i.tenant_id = t.id
          WHERE t.id = $1
            AND t.status IN ('ONBOARDING', 'ACTIVE')
            AND app_member_can(t.id, 'wallet.manage', 'read')
          ORDER BY i.issued_at DESC NULLS LAST,
                   i.doc_type COLLATE "C" ASC,
                   i.number COLLATE "C" ASC,
                   i.id ASC`,
        [tenantId, userId],
      )
      if (rows.length === 0) {
        throw new AppError('forbidden', 'wallet.manage read access required')
      }

      const items: MerchantInvoiceRefItem[] = []
      for (const row of rows) {
        if (row.id === null) continue
        const voidedAtIso = row.voided_at === null ? null : toIso(row.voided_at)
        items.push({
          id: row.id,
          docType: row.doc_type,
          number: row.number,
          currency: row.currency,
          totalMinor: row.total_minor,
          taxMinor: row.tax_minor,
          issuedAtIso: toIso(row.issued_at),
          periodStart: row.period_start,
          periodEnd: row.period_end,
          voided: voidedAtIso !== null,
          voidedAtIso,
        })
      }
      return items
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'wallet.manage read access required')
    }
    throw error
  }
}
