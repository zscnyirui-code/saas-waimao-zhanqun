import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb, hasConfiguredOpsDatabase } from '@/server/db'
import { readOpsTenantOffboardPayload } from '@/server/ops-tenant-offboard'
import { verifyOpsPlatformStaffInDb } from '../../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireTenantOffboardOpsSession } from './ops-route-session'
import {
  type OpsOffboardViewState,
  parseExplicitOffboardViewState,
  parseTenantOffboardSnapshotPayload,
  type TenantOffboardSnapshot,
  toShortEntityRef,
} from './tenant-offboard-model'
import { TenantOffboardWorkbench } from './tenant-offboard-workbench'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.page.title }
}

function firstParam(raw?: string | string[]): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

/** 平台运营台 /tenant-offboard 专页：承载停用租户五子系统删除编排、法律保全互斥硬拦截与只读数据保留策略工作台 */
export default async function OpsTenantOffboardPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{
    state?: string | string[]
    q?: string | string[]
    status?: string | string[]
  }>
}) {
  const session = await requireTenantOffboardOpsSession('/tenant-offboard')
  const [locale, t, params] = await Promise.all([
    getLocale(),
    getTranslations(),
    searchParams ??
      Promise.resolve<{
        state?: string | string[]
        q?: string | string[]
        status?: string | string[]
      }>({}),
  ])

  const copy = locale === 'en' ? enCopy : zhCopy
  const explicitState = parseExplicitOffboardViewState(params.state)
  const staffStatusLabel = `${toShortEntityRef(session.staffId, 'STF')} · ${session.role}`
  const initialQ = firstParam(params.q) ?? ''
  const initialStatus = firstParam(params.status) ?? 'ALL'

  let initialSnapshot: TenantOffboardSnapshot | undefined
  let ssrViewState: OpsOffboardViewState | null = null

  if (!explicitState && hasConfiguredOpsDatabase()) {
    try {
      const reason = '运营台读取租户注销退场与删除证明台账'
      const db = await getOpsDb()
      const staff = await verifyOpsPlatformStaffInDb(db, {
        staffId: session.staffId,
        email: session.email,
        reason,
      })
      if (session.qaTenantIds && staff.staffRole !== 'REVIEWER' && staff.staffRole !== 'SUPPORT') {
        ssrViewState = 'forbidden'
      } else {
        const payload = await readOpsTenantOffboardPayload(db, {
          staff,
          qaTenantIds: session.qaTenantIds,
          q: initialQ || undefined,
          status: initialStatus !== 'ALL' ? initialStatus : undefined,
        })
        const parsed = parseTenantOffboardSnapshotPayload(payload)
        if (parsed.ok) {
          initialSnapshot = parsed.snapshot
        } else {
          ssrViewState = 'error'
        }
      }
    } catch {
      ssrViewState = 'error'
    }
  }

  return (
    <OpsShell
      current="/tenants"
      locale={locale}
      title={copy.page.title}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={staffStatusLabel}
    >
      <TenantOffboardWorkbench
        locale={locale}
        viewState={explicitState ?? ssrViewState}
        initialSnapshot={initialSnapshot}
        currentStaffId={session.staffId}
        currentStaffRole={session.role}
        initialFilters={{
          q: initialQ,
          status: initialStatus,
        }}
        autoFetchOnMount={!initialSnapshot && !explicitState && !ssrViewState}
      />
    </OpsShell>
  )
}
