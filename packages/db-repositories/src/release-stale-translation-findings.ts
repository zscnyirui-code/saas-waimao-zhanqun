// C6-03/04：在平台授权事务冻结 BUILDING 候选的 release_page 与页面版本时，将已启用且有译文的 STALE 项幂等写入同版 RUNNING 质检报告为 WARNING stale_translation。

import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput } from './helpers.ts'

export const STALE_TRANSLATION_FINDING_CODE = 'stale_translation' as const

export interface StaleTranslationFixRef {
  readonly target: 'page_translation'
  readonly pageId: string
  readonly locale: string
}

/** 保持既有 GET 白名单，对外只提供结构化站内修复引用，不透出原始 fix_url */
export interface StaleTranslationFindingRecord {
  readonly id: string
  readonly reportId: string
  readonly severity: 'WARNING'
  readonly code: typeof STALE_TRANSLATION_FINDING_CODE
  readonly pageId: string
  readonly locale: string
  readonly pointer: string
  readonly message: string
  readonly fixRef: StaleTranslationFixRef
}

export interface RecordStaleTranslationFindingsInput {
  readonly tenantId: string
  readonly releaseId: string
  readonly reportId: string
}

export interface RecordStaleTranslationFindingsResult {
  readonly insertedCount: number
  readonly findings: readonly StaleTranslationFindingRecord[]
}

interface CandidateStaleRow {
  readonly page_id: string
  readonly locale: string
  readonly source_locale: string
}

interface SqlFindingRow {
  readonly id: string
  readonly report_id: string
  readonly severity: 'WARNING'
  readonly code: typeof STALE_TRANSLATION_FINDING_CODE
  readonly page_id: string
  readonly locale: string
  readonly pointer: string
  readonly message: string
}

function mapFindingRow(row: SqlFindingRow): StaleTranslationFindingRecord {
  return Object.freeze({
    id: row.id,
    reportId: row.report_id,
    severity: 'WARNING',
    code: STALE_TRANSLATION_FINDING_CODE,
    pageId: row.page_id,
    locale: row.locale,
    pointer: row.pointer,
    message: row.message,
    fixRef: Object.freeze({
      target: 'page_translation',
      pageId: row.page_id,
      locale: row.locale,
    }),
  })
}

function assertPlatformTx(tx: Tx): void {
  if (tx.role !== 'app_platform') {
    throw new AppError('forbidden', 'Recording stale translation QA findings requires a platform-authorized transaction')
  }
}

export async function listStaleTranslationFindings(
  tx: Tx,
  input: { readonly tenantId: string; readonly reportId: string },
): Promise<readonly StaleTranslationFindingRecord[]> {
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const reportId = assertUuidInput(input.reportId, 'reportId')

  const { rows } = await tx.query<SqlFindingRow>(
    `SELECT f.id, f.report_id, f.severity, f.code, f.page_id, f.locale, f.pointer, f.message
     FROM qa_finding f
     WHERE f.tenant_id = $1::uuid
       AND f.report_id = $2::uuid
       AND f.severity = 'WARNING'
       AND f.code = $3
       AND f.page_id IS NOT NULL
       AND f.locale IS NOT NULL
     ORDER BY f.page_id ASC, f.locale ASC, f.id ASC`,
    [tenantId, reportId, STALE_TRANSLATION_FINDING_CODE],
  )
  return rows.map(mapFindingRow)
}

export async function recordStaleTranslationFindingsInTx(tx: Tx, input: RecordStaleTranslationFindingsInput): Promise<RecordStaleTranslationFindingsResult> {
  assertPlatformTx(tx)
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const releaseId = assertUuidInput(input.releaseId, 'releaseId')
  const reportId = assertUuidInput(input.reportId, 'reportId')

  const releaseRes = await tx.query<{ status: string; locales: string[] }>(
    `SELECT r.status, s.locales
     FROM site_release r
     JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
     WHERE r.tenant_id = $1::uuid AND r.id = $2::uuid`,
    [tenantId, releaseId],
  )
  const release = releaseRes.rows[0]
  if (!release) {
    throw new AppError('not_found', `site_release ${releaseId} not found for tenant`)
  }
  if (release.status !== 'BUILDING') {
    throw new AppError('invalid_state', `site_release ${releaseId} must be in BUILDING status, got ${release.status}`)
  }

  const reportRes = await tx.query<{ status: string }>(
    `SELECT q.status
     FROM qa_report q
     WHERE q.tenant_id = $1::uuid AND q.release_id = $2::uuid AND q.id = $3::uuid`,
    [tenantId, releaseId, reportId],
  )
  const report = reportRes.rows[0]
  if (!report) {
    throw new AppError('not_found', `qa_report ${reportId} not found for release`)
  }
  if (report.status !== 'RUNNING') {
    throw new AppError('invalid_state', `qa_report ${reportId} must be in RUNNING status, got ${report.status}`)
  }

  const enabledLocales = Array.isArray(release.locales) ? release.locales : []
  if (enabledLocales.length === 0) {
    return {
      insertedCount: 0,
      findings: await listStaleTranslationFindings(tx, { tenantId, reportId }),
    }
  }

  // 同一事务快照：仅取本租户已冻结在 release_page 中、已启用语种、在冻结 page_version 中存在译文且处于 STALE 状态的记录
  const staleRes = await tx.query<CandidateStaleRow>(
    `SELECT rp.page_id, ts.locale, ts.source_locale
     FROM release_page rp
     JOIN page_version pv
       ON pv.tenant_id = rp.tenant_id
      AND pv.page_id = rp.page_id
      AND pv.id = rp.page_version_id
     JOIN translation_status ts
       ON ts.tenant_id = rp.tenant_id
      AND ts.page_id = rp.page_id
      AND ts.status = 'STALE'
     WHERE rp.tenant_id = $1::uuid
       AND rp.release_id = $2::uuid
       AND ts.locale = ANY($3::text[])
       AND jsonb_typeof(pv.data -> 'locales' -> ts.locale) = 'object'
     ORDER BY rp.page_id ASC, ts.locale ASC`,
    [tenantId, releaseId, enabledLocales],
  )

  let insertedCount = 0
  for (const row of staleRes.rows) {
    const pointer = `/locales/${row.locale}`
    const message = `Translation for locale ${row.locale} is stale relative to source locale ${row.source_locale}`
    const internalFixUrl = `/pages/${row.page_id}/translations/${row.locale}`

    const insertRes = await tx.query<{ id: string }>(
      `INSERT INTO qa_finding (tenant_id, report_id, severity, code, page_id, locale, pointer, message, fix_url)
       SELECT $1::uuid, $2::uuid, 'WARNING', $3, $4::uuid, $5, $6, $7, $8
       WHERE NOT EXISTS (
         SELECT 1 FROM qa_finding existing
         WHERE existing.tenant_id = $1::uuid
           AND existing.report_id = $2::uuid
           AND existing.severity = 'WARNING'
           AND existing.code = $3
           AND existing.page_id = $4::uuid
           AND existing.locale = $5
       )
       RETURNING id`,
      [tenantId, reportId, STALE_TRANSLATION_FINDING_CODE, row.page_id, row.locale, pointer, message, internalFixUrl],
    )
    if (insertRes.rows.length > 0) {
      insertedCount += 1
    }
  }

  const findings = await listStaleTranslationFindings(tx, { tenantId, reportId })
  return { insertedCount, findings }
}

export async function recordStaleTranslationFindings(
  db: Db,
  platformCtx: { readonly staffId: string; readonly reason: string; readonly tenantId: string },
  input: { readonly releaseId: string; readonly reportId: string },
): Promise<RecordStaleTranslationFindingsResult> {
  const staffId = assertUuidInput(platformCtx.staffId, 'staffId')
  const reason = assertNonEmptyText(platformCtx.reason, 'reason').trim()
  const tenantId = assertUuidInput(platformCtx.tenantId, 'tenantId')

  return db.asPlatform({ staffId, reason, tenantId }, (tx) =>
    recordStaleTranslationFindingsInTx(tx, {
      tenantId,
      releaseId: input.releaseId,
      reportId: input.reportId,
    }),
  )
}
