import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

interface IndustrySelection {
  readonly sessionId: string
  readonly industryCode: string
  /** 业务类型选项键；不是企业描述或其他自由文本。 */
  readonly businessType: string
}

type Binding = { industry_pack: string | null; industry_pack_version: string | null }

/** A3-01/02：在原 MEMBER 事务内首次确认返回 true；同一已保存选择重放返回 false，不升级或重开向导。 */
export async function confirmOnboardingIndustry(tx: Tx, input: IndustrySelection): Promise<boolean> {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) throw new AppError('forbidden', '需要已认证的成员事务')
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !['sessionId', 'industryCode', 'businessType'].includes(k))
  ) {
    throw new AppError('invalid_input', '只接受向导编号和两项选择')
  }
  const sessionId = assertUuidInput(input.sessionId, 'sessionId')
  const { industryCode, businessType } = input
  if (
    typeof industryCode !== 'string' ||
    !/^[a-z][a-z0-9_]{1,39}$/.test(industryCode) ||
    typeof businessType !== 'string' ||
    !/^[a-z][a-z0-9_]{0,39}$/.test(businessType)
  ) {
    throw new AppError('invalid_input', '行业或业务类型选项格式不正确')
  }

  // 锁序与开始/续读一致；租户行也是初次绑定和重试的共同串行点。
  const tenant = (
    await tx.query<Binding>(
      `SELECT industry_pack, industry_pack_version FROM tenant
     WHERE id = app_tenant_id() AND app_initiator() = 'MEMBER' AND status IN ('ONBOARDING','ACTIVE')
     FOR UPDATE`,
    )
  ).rows[0]
  if (!tenant) throw new AppError('forbidden', '当前租户不可用')
  const member = await tx.query(
    `SELECT 1 FROM membership
     WHERE tenant_id = app_tenant_id() AND user_id = app_user_id() AND status = 'ACTIVE'
     FOR SHARE`,
  )
  if (!member.rows.length) throw new AppError('forbidden', '需要在任成员')
  // 在取得成员锁之后用独立语句复核，重放也不能跳过权限检查。
  const permission = await tx.query<{ allowed: boolean }>("SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed")
  if (!permission.rows[0]?.allowed) throw new AppError('forbidden', '无权确认行业')

  const progress = (
    await tx.query<Binding & { initial: boolean; replay: boolean }>(
      // 未确认行业也可以先生成草稿（STYLE/PREVIEW），这不算锁定行业；站点发布后除外。
      `SELECT industry_pack, industry_pack_version,
            status = 'IN_PROGRESS' AND current_step = 'INDUSTRY' AND completed_steps <@ ARRAY['STYLE','PREVIEW']
              AND NOT EXISTS (SELECT 1 FROM site WHERE tenant_id = app_tenant_id() AND current_release_id IS NOT NULL)
              AND (NOT step_data ? 'INDUSTRY' OR jsonb_typeof(step_data->'INDUSTRY') = 'object') AS initial,
            current_step <> 'INDUSTRY' AND 'INDUSTRY' = ANY(completed_steps)
              AND step_data #> '{INDUSTRY,businessType}' = to_jsonb($2::text) AS replay
       FROM onboarding_session
      WHERE tenant_id = app_tenant_id() AND id = $1 FOR UPDATE`,
      [sessionId, businessType],
    )
  ).rows[0]
  if (!progress) throw new AppError('not_found', '向导不存在')
  if (tenant.industry_pack !== null || progress.industry_pack !== null || tenant.industry_pack_version !== null || progress.industry_pack_version !== null) {
    // B6-15：已选版本即使后来退役也保留，不回查目录替换版本。
    if (
      progress.replay &&
      tenant.industry_pack === industryCode &&
      progress.industry_pack === industryCode &&
      tenant.industry_pack_version !== null &&
      progress.industry_pack_version === tenant.industry_pack_version
    )
      return false
    // 自助注册给每个租户固定了默认包（迁移 1067），不是商户的选择：向导未绑定且仍在起点时允许首次确认覆盖。
    const signupDefault =
      progress.initial &&
      progress.industry_pack === null &&
      progress.industry_pack_version === null &&
      (await tx.query("SELECT 1 FROM audit_log WHERE tenant_id = app_tenant_id() AND action = 'tenant.self_signup.provisioned' LIMIT 1")).rows.length > 0
    if (!signupDefault) throw new AppError('conflict', '行业绑定已存在，请重新读取向导')
  }
  if (!progress.initial) throw new AppError('conflict', '向导已变更，请重新读取')

  // 目录可用性以写入语句的快照为准；不锁平台表。两处绑定取同一版本，不接受客户端传版。
  const events = await tx.query(
    `WITH choice AS (
       SELECT p.code, v.version FROM industry_pack p
       JOIN pack_version v ON v.pack_id = p.id AND v.pack_code = p.code
       WHERE p.code = $1 AND p.enabled AND v.status = 'PUBLISHED'
       ORDER BY v.published_at DESC, v.version COLLATE "C" DESC LIMIT 1
     ), pinned AS (
       UPDATE tenant t SET industry_pack = c.code, industry_pack_version = c.version
       FROM choice c WHERE t.id = app_tenant_id()
       RETURNING t.id, t.industry_pack, t.industry_pack_version
     ), advanced AS (
       UPDATE onboarding_session s
          SET industry_pack = t.industry_pack, industry_pack_version = t.industry_pack_version,
              step_data = jsonb_set(s.step_data, '{INDUSTRY}', coalesce(s.step_data->'INDUSTRY','{}'::jsonb)
                || jsonb_build_object('businessType', $2::text)),
              current_step = 'MARKETS', completed_steps = ARRAY['INDUSTRY'] || s.completed_steps, last_activity_at = statement_timestamp()
         FROM pinned t WHERE s.tenant_id = t.id AND s.id = $3
       RETURNING s.tenant_id, s.id
     )
     INSERT INTO onboarding_event (tenant_id, session_id, actor_id, event, step)
     SELECT a.tenant_id, a.id, app_user_id(), e.event, e.step FROM advanced a
     CROSS JOIN (VALUES ('STEP_COMPLETED','INDUSTRY'), ('STEP_ENTERED','MARKETS')) AS e(event, step)`,
    [industryCode, businessType, sessionId],
  )
  if (events.rowCount === 0) throw new AppError('precondition_failed', '该行业暂无可选的发布版本')
  if (events.rowCount !== 2) throw new AppError('conflict', '未能保存向导进度')
  return true
}
