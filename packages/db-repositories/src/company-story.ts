// B3-07：读取商户已保存的公司故事及确认时间，不触发生成、编辑或确认。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, toIsoTimestamp } from './helpers.ts'

interface StoredCompanyStory {
  readonly story: Readonly<Record<string, string>>
  readonly confirmedAtIso: string | null
}

export async function getMerchantCompanyStory(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<StoredCompanyStory | null> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ story: StoredCompanyStory['story'] | null; confirmed_at: Date | string | null }>(
        `SELECT p.story, p.story_confirmed_at AS confirmed_at
           FROM (SELECT $1::uuid AS tenant_id WHERE app_member_can($1::uuid, 'fact.manage', 'read')) AS allowed
           LEFT JOIN company_profile p ON p.tenant_id = allowed.tenant_id`,
        [tenantId],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', 'company story read access required')
      if (!row.story || Object.keys(row.story).length === 0) return null
      return { story: row.story, confirmedAtIso: toIsoTimestamp(row.confirmed_at) }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'company story read access required')
    }
    throw error
  }
}
