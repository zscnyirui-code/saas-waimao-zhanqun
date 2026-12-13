import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface CompanyStoryEditBaseline {
  readonly expectedStory: Readonly<Record<string, string>>
  readonly expectedRevision: string
}

/** B3-07：仅供已认证的商户编辑者审阅。普通阅读仍用 getMerchantCompanyStory，不提供编辑版本。 */
export async function readCompanyStoryEditBaseline(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<CompanyStoryEditBaseline> {
  const tenantId = assertUuidInput(member.tenantId, 'tenantId')
  const userId = assertUuidInput(member.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // 与确认入口使用同一权限。在同一个快照读取完整原文和 1011 生成的版本，不能用更新时间或正文摘要替代。
      const { rows } = await tx.query<{ story: CompanyStoryEditBaseline['expectedStory'] | null; story_revision: string | null }>(
        `SELECT p.story, p.story_revision
           FROM membership m
           JOIN tenant t ON t.id = m.tenant_id
           LEFT JOIN company_profile p ON p.tenant_id = t.id
          WHERE t.id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE'
            AND t.status IN ('ONBOARDING', 'ACTIVE')
            AND app_member_can(t.id, 'fact.manage', 'write')`,
        [tenantId, userId],
      )
      const row = rows[0]
      if (!row) throw new AppError('forbidden', '无权编辑企业故事')
      // 已有档案的空故事 {} 是首次编辑的合法原文，不能与无档案混淆。
      if (row.story === null || row.story_revision === null) throw new AppError('not_found', '企业档案不存在')
      return { expectedStory: row.story, expectedRevision: row.story_revision }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', '无权编辑企业故事')
    }
    throw error
  }
}
