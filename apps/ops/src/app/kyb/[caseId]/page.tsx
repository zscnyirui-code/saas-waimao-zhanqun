import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { REQUIRED_SCREENING_LISTS, readKybScreeningInDb, SCREENING_LISTS } from '@/server/ops-kyb-manual-screening'
import { listRedactedOpsKybCasesFromDb, readOpsKybAppealTicket, readOpsKybNoteTickets, readPendingOpsKybReview } from '@/server/ops-kyb-processing-api'
import { listKybCasesAwaitingSecond } from '@/server/ops-kyb-waiting'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { containsRawUuid, parseExplicitKybViewState, parseKybQueueStatusFilter, scrubRawUuids, toShortKybRef } from '../kyb-review-model'
import { KybReviewWorkbench } from '../kyb-review-workbench'
import enCopy from '../messages.en.json'
import zhCopy from '../messages.zh-CN.json'
import { requireKybReviewOpsSession } from '../ops-route-session'
import { KybManualScreening } from './manual-screening'
import { KybPendingReview } from './pending-review'

export const dynamic = 'force-dynamic'

function toRedactedCaseTitleLabel(rawCaseId: string): string {
  const decoded = decodeURIComponent(rawCaseId).trim()
  if (!decoded) return 'KYB-000000'
  return containsRawUuid(decoded) ? toShortKybRef(decoded, 'KYB') : scrubRawUuids(decoded, 'KYB')
}

export async function generateMetadata({ params }: { readonly params: Promise<{ caseId: string }> }): Promise<Metadata> {
  const [{ caseId }, locale] = await Promise.all([params, getLocale()])
  const copy = locale === 'en' ? enCopy : zhCopy
  const safeLabel = toRedactedCaseTitleLabel(caseId)
  return { title: `${copy.page.title} · ${safeLabel}` }
}

/** 平台运营台 /kyb/[caseId] 专页：承载企业验证例外队列筛选保持、案件脱敏摘要、乐观并发版本 409 冲突对比与高风险未筛查拦截 */
export default async function OpsKybCaseReviewPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ caseId: string }>
  readonly searchParams?: Promise<{
    state?: string | string[]
    queueStatus?: string | string[]
    keyword?: string | string[]
    screening?: string | string[]
    byHand?: string | string[]
  }>
}) {
  const { caseId } = await params
  const decodedCaseId = decodeURIComponent(caseId)
  const session = await requireKybReviewOpsSession(`/kyb/${decodedCaseId}`)

  const [locale, t, query] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        queueStatus?: string | string[]
        keyword?: string | string[]
        screening?: string | string[]
        byHand?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitKybViewState(query.state)
  const queueStatus = parseKybQueueStatusFilter(query.queueStatus)
  const keywordRaw = Array.isArray(query.keyword) ? query.keyword[0] : query.keyword
  const screeningRaw = Array.isArray(query.screening) ? query.screening[0] : query.screening
  const screeningProviderConnected = screeningRaw !== 'disconnected'
  const safeCaseLabel = toRedactedCaseTitleLabel(caseId)
  const staffStatusLabel = `${session.email} · ${session.role}`
  const serverMode = hasConfiguredOpsDatabase() || process.env.APP_PROFILE !== 'local'

  // 读不到时页面其余部分照常显示；受限测试会话不看
  const pending =
    hasConfiguredOpsDatabase() && !session.qaTenantIds && decodedCaseId.trim().length > 0
      ? await getOpsDb()
          .then((db) => readPendingOpsKybReview(db, { staffId: session.staffId, caseId: decodedCaseId }))
          .catch(() => null)
      : null

  const appeal =
    hasConfiguredOpsDatabase() && !session.qaTenantIds && decodedCaseId.trim().length > 0
      ? await getOpsDb()
          .then((db) => readOpsKybAppealTicket(db, { staffId: session.staffId, caseId: decodedCaseId }))
          .catch(() => null)
      : null

  const waitingCaseIds =
    hasConfiguredOpsDatabase() && !session.qaTenantIds
      ? await getOpsDb()
          .then((db) => listKybCasesAwaitingSecond(db, session.staffId))
          .catch(() => [])
      : []

  const noteTickets =
    hasConfiguredOpsDatabase() && !session.qaTenantIds && decodedCaseId.trim().length > 0
      ? await getOpsDb()
          .then((db) => readOpsKybNoteTickets(db, { staffId: session.staffId, caseId: decodedCaseId }))
          .catch(() => [])
      : []

  // 只有能作判定的员工读得到受益人姓名与筛查记录；其他角色在读取处被拒，页面不显示这一块
  const screening =
    hasConfiguredOpsDatabase() && !session.qaTenantIds && decodedCaseId.trim().length > 0
      ? await getOpsDb()
          .then(async (db) => {
            const [current] = await listRedactedOpsKybCasesFromDb(db, { staffId: session.staffId, caseId: decodedCaseId })
            return current?.status === 'NOT_SUBMITTED' || !current
              ? null
              : {
                  version: current.version,
                  status: current.status,
                  view: await readKybScreeningInDb(db, { staffId: session.staffId, caseId: current.id, open: query.byHand === '1' }),
                }
          })
          .catch(() => null)
      : null

  return (
    <OpsShell
      current="/kyb"
      locale={locale}
      title={`${copy.page.title} · ${safeCaseLabel}`}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      {screening?.view ? (
        <KybManualScreening
          locale={locale}
          version={screening.version}
          view={screening.view}
          lists={SCREENING_LISTS}
          required={REQUIRED_SCREENING_LISTS}
          awaitingSecond={pending !== null}
        />
      ) : screening?.status === 'IN_REVIEW' ? (
        <p className="mb-6">
          <a
            href="?byHand=1"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {locale === 'en' ? 'Check the certificate and screen by hand' : '核对证明文件与人工筛查'}
          </a>
        </p>
      ) : null}
      {appeal ? (
        <p data-kyb-appeal-ticket={appeal.status} className="mb-6 text-sm text-ink">
          <a href={`/tickets/${appeal.ticketId}?tenantId=${appeal.tenantId}`} className="inline-flex min-h-11 items-center underline">
            {locale === 'en'
              ? `The merchant appealed: open the appeal ticket${appeal.status === 'CLOSED' ? ' (closed)' : ''}`
              : `商户提交过申诉：查看申诉工单${appeal.status === 'CLOSED' ? '（已关闭）' : ''}`}
          </a>
        </p>
      ) : null}
      {noteTickets.map((note) => (
        <p key={note.ticketId} data-kyb-note-ticket={note.status} className="mb-6 text-sm text-ink">
          <a href={`/tickets/${note.ticketId}?tenantId=${note.tenantId}`} className="inline-flex min-h-11 items-center underline">
            {locale === 'en'
              ? `The merchant wrote a note with their documents, ${formatOpsMalaysiaDateTime(note.createdAtIso)}: open it`
              : `商户随资料写了说明（${formatOpsMalaysiaDateTime(note.createdAtIso)}）：查看`}
          </a>
        </p>
      ))}
      {pending ? <KybPendingReview locale={locale} {...pending} /> : null}
      <KybReviewWorkbench
        locale={locale}
        activeCaseParam={decodedCaseId}
        waitingCaseIds={waitingCaseIds}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        viewState={explicitState}
        autoFetchOnMount={serverMode && !explicitState}
        serverMode={serverMode}
        screeningProviderConnected={screeningProviderConnected}
        initialFilters={{
          queueStatus,
          keyword: keywordRaw?.trim() ?? '',
        }}
      />
    </OpsShell>
  )
}
