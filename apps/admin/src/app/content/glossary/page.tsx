import type { Metadata } from 'next'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { memberMay } from '@/server/member-may'
import { type AdminSession, requireSession } from '@/server/session'
import type { GlossaryWorkbenchLocale, ParseFileScanStatus, ParseJobBackendStatus, ParseJobRecord } from './glossary-parsejobs-model'
import { GlossaryParseJobsWorkbench } from './glossary-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { StandardTermsSection } from './standard-terms-section'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enMessages : zhMessages
  return { title: copy.pageTitle }
}

interface PersistedParseJobRow {
  readonly jobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly status: ParseJobBackendStatus
  readonly attempt: number
  readonly pagesTotal: number | null
  readonly pagesDone: number
  readonly factsProposed: number
  readonly scanStatus: ParseFileScanStatus
  readonly errorCode: string | null
  readonly updatedAt: string | null
}

async function loadInitialParseJobs(session: AdminSession): Promise<readonly ParseJobRecord[]> {
  if (!process.env.DATABASE_URL?.trim()) return []
  try {
    const db = await getDb()
    const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<PersistedParseJobRow>(
        `SELECT DISTINCT ON (j.source_file_id)
            j.id AS "jobId",
            f.file_name AS "fileName",
            f.mime_type AS "mimeType",
            j.status AS "status",
            j.attempt AS "attempt",
            j.pages_total AS "pagesTotal",
            j.pages_done AS "pagesDone",
            j.facts_proposed AS "factsProposed",
            f.scan_status AS "scanStatus",
            j.error_code AS "errorCode",
            j.updated_at::text AS "updatedAt"
          FROM parse_job j
          JOIN source_file f ON f.tenant_id = j.tenant_id AND f.id = j.source_file_id
          WHERE j.tenant_id = $1 AND app_member_can(j.tenant_id, 'fact.manage', 'read')
          ORDER BY j.source_file_id, j.attempt DESC
          LIMIT 30`,
        [session.tenantId],
      ),
    )
    return rows
  } catch {
    return []
  }
}

function isExternalParserConfigured(): boolean {
  return Boolean(process.env.OCR_ENDPOINT?.trim() || process.env.DOCUMENT_PARSER_ENABLED === 'true')
}

export default async function ContentGlossaryParseJobsPage() {
  const session = await requireSession()
  const blocked = await roleGate(session, 'facts', '/content')
  if (blocked) return blocked
  const rawLocale = await getLocale()
  const uiLocale: GlossaryWorkbenchLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages

  if (await isUnprovisionedLocalDemoSession(session)) {
    return (
      <AppShell current="/content" title={copy.pageTitle}>
        <LocalDemoNotice locale={uiLocale} />
      </AppShell>
    )
  }

  const initialParseJobs = await loadInitialParseJobs(session)
  const canWrite = await memberMay(session, 'fact.manage')
  const parserConfigured = isExternalParserConfigured()
  const scopeKey = `${session.tenantId}:${session.userId}:${uiLocale}`

  return (
    <AppShell current="/content" title={copy.pageTitle}>
      <GlossaryParseJobsWorkbench
        key={scopeKey}
        locale={uiLocale}
        initialParseJobs={initialParseJobs}
        parserConfigured={parserConfigured}
        canWrite={canWrite}
      />
      <StandardTermsSection key={`terms:${scopeKey}`} copy={copy} canWrite={canWrite} />
    </AppShell>
  )
}
