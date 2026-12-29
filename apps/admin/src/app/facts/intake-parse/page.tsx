import type { Metadata } from 'next'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { readIntakeImpact } from '@/server/fact-impact'
import { type AdminSession, requireSession } from '@/server/session'
import {
  buildSafeScopeKey,
  DNT_ROUTE,
  FACTS_LEDGER_ROUTE,
  INCOTERMS_ROUTE,
  type IntakeParseJobRecord,
  type IntakeParseLocale,
  type ParseFileScanStatus,
  type ParseJobBackendStatus,
} from './intake-parse-model'
import { IntakeParseWorkbench } from './intake-parse-workbench'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? en : zhCN
  return { title: copy.pageTitle }
}

interface PersistedParseJobRow {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly factsProposed: number
  readonly factsNotStored: number | null
  readonly rowsLeftOut: number | null
  readonly updatedAt: string | null
}

async function loadInitialIntakeParseJobs(session: AdminSession): Promise<{
  readonly jobs: readonly IntakeParseJobRecord[]
  readonly readOnlyMember: boolean
}> {
  if (!process.env.DATABASE_URL?.trim()) {
    return { jobs: [], readOnlyMember: false }
  }
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const writePerm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'fact.manage', 'write') AS allowed`, [session.tenantId])
      const canWrite = Boolean(writePerm.rows[0]?.allowed)
      const { rows } = await tx.query<PersistedParseJobRow>(
        // from the files, so one that no reader has picked up yet is listed as queued
        `SELECT
            coalesce(j.id, f.id) AS "jobId",
            f.file_name AS "fileName",
            f.mime_type AS "mimeType",
            coalesce(j.status, f.parse_status) AS "status",
            coalesce(j.attempt, 1) AS "attempt",
            f.scan_status AS "scanStatus",
            j.error_code AS "errorCode",
            coalesce(j.facts_proposed, 0) AS "factsProposed",
            CASE WHEN j.error_code = 'TOO_MANY_FACTS' THEN substring(j.error_detail FROM '^[0-9]+')::int END AS "factsNotStored",
            CASE WHEN j.error_code = 'ROWS_LEFT_OUT' THEN substring(j.error_detail FROM '^[0-9]+')::int END AS "rowsLeftOut",
            coalesce(j.updated_at, f.updated_at)::text AS "updatedAt"
          FROM source_file f
          LEFT JOIN LATERAL (
            SELECT * FROM parse_job WHERE tenant_id = f.tenant_id AND source_file_id = f.id ORDER BY attempt DESC LIMIT 1
          ) j ON true
          WHERE f.tenant_id = $1 AND app_member_can(f.tenant_id, 'fact.manage', 'read')
            -- photos uploaded to the asset library are not materials to read
            AND NOT (f.kind = 'IMAGE' AND f.storage_key LIKE 'assets/%')
          ORDER BY f.created_at DESC, f.id
          LIMIT 100`,
        [session.tenantId],
      )
      return { jobs: rows, readOnlyMember: !canWrite }
    })
  } catch {
    return { jobs: [], readOnlyMember: false }
  }
}

function isDocumentParserConfigured(): boolean {
  return Boolean(process.env.OCR_ENDPOINT?.trim() || process.env.DOCUMENT_PARSER_ENABLED === 'true')
}

export default async function FactsIntakeParsePage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: IntakeParseLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN

  const { jobs, readOnlyMember } = unprovisionedDemo ? { jobs: [], readOnlyMember: false } : await loadInitialIntakeParseJobs(session)
  // 读不到（无权限或库暂不可用）时不展示影响清单，绝不当作“零引用”。
  const impact =
    unprovisionedDemo || !process.env.DATABASE_URL?.trim()
      ? undefined
      : await getDb()
          .then((db) => readIntakeImpact(db, session, { live: copy.soleImpact.livePage, draft: copy.soleImpact.draftPage }))
          .catch(() => undefined)
  const documentParserConfigured = isDocumentParserConfigured()
  const scopeKey = buildSafeScopeKey(session.tenantId, session.userId, locale)

  return (
    <AppShell current="/facts" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-5">
        <header className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                href={FACTS_LEDGER_ROUTE}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
              >
                {copy.nav.factsLedger}
              </Link>
              <Link
                href={DNT_ROUTE}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-brand hover:bg-surface-hover sm:text-sm"
              >
                {copy.nav.dntGlossary}
              </Link>
              <Link
                href={INCOTERMS_ROUTE}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink sm:text-sm"
              >
                {copy.nav.incoterms}
              </Link>
            </div>
          </div>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <IntakeParseWorkbench
            key={scopeKey}
            locale={locale}
            documentParserConfigured={documentParserConfigured}
            readOnlyMember={readOnlyMember}
            initialJobs={jobs}
            initialImpactByFactId={impact}
          />
        )}
      </div>
    </AppShell>
  )
}
