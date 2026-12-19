import { AppError, can, ROLES, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const findingLimit = 50
// page.edit 的读取权目前只取决于角色；不要把“看报告”升级成“可发布”。
const readerRoles = ROLES.filter((role) => can({ role }, 'page.edit', 'read'))

type Finding = {
  id: string
  severity: 'BLOCKER' | 'WARNING'
  code: string
  pageId?: string
  locale: SiteLocale | null
  pointer: string | null
  message: string
}

type Report = {
  id: string
  source: 'BOUND' | 'LATEST'
  status: 'RUNNING' | 'PASSED' | 'FAILED'
  blockingCount: number
  warningCount: number
  findings: Finding[]
}

type Row = { may_read: boolean; release_id: string | null; report: Report | null }

// 同一快照核对成员、租户和版本，并在库内限制条目数。已绑定的报告不会被较晚运行的质检替代。
const query = `
  WITH member_access AS (
    SELECT m.tenant_id, m.role = ANY($4::text[]) AS may_read
    FROM membership m JOIN tenant t ON t.id = m.tenant_id
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
      AND t.status IN ('ONBOARDING', 'ACTIVE')
  )
  SELECT a.may_read, r.id AS release_id,
    CASE WHEN q.id IS NOT NULL THEN jsonb_build_object(
      'id', q.id, 'source', CASE WHEN r.qa_report_id = q.id THEN 'BOUND' ELSE 'LATEST' END,
      'status', q.status, 'blockingCount', q.blocking_count, 'warningCount', q.warning_count,
      'findings', ARRAY(
        SELECT jsonb_build_object('id', f.id, 'severity', f.severity, 'code', f.code,
                                  'locale', f.locale, 'pointer', f.pointer, 'message', f.message)
               || CASE WHEN f.page_id IS NOT NULL THEN jsonb_build_object('pageId', f.page_id) ELSE '{}'::jsonb END
        FROM qa_finding f WHERE f.tenant_id = a.tenant_id AND f.report_id = q.id
        ORDER BY (f.severity = 'BLOCKER') DESC, f.created_at ASC, f.id ASC LIMIT $5
      )
    ) END AS report
  FROM member_access a
  LEFT JOIN site_release r ON a.may_read AND r.tenant_id = a.tenant_id AND r.id = $3
  LEFT JOIN LATERAL (
    SELECT qr.id, qr.status, qr.blocking_count, qr.warning_count
    FROM qa_report qr WHERE qr.tenant_id = a.tenant_id AND qr.release_id = r.id
      AND (r.qa_report_id IS NULL OR qr.id = r.qa_report_id)
    ORDER BY qr.started_at DESC, qr.id DESC LIMIT 1
  ) q ON true`

export async function readReleaseQaReport(db: Db, session: AdminSession, releaseId: string) {
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, releaseId, readerRoles, findingLimit + 1])
      const row = rows[0]
      if (!row?.may_read) throw new AppError('forbidden', 'report access denied')
      if (!row.release_id) throw new AppError('not_found', 'release not found')
      const report = row.report
      return {
        releaseId: row.release_id,
        report: report ? { ...report, findings: report.findings.slice(0, findingLimit), hasMore: report.findings.length > findingLimit } : null,
      }
    })
  } catch (e) {
    // asTenant 在进入回调前复核成员状态，目前这项拒绝不是带错误码的 AppError。
    if (e instanceof Error && e.message === '该用户不是此租户的 ACTIVE 成员') throw new AppError('forbidden', 'report access denied')
    throw e
  }
}
