import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import type { ReactNode } from 'react'
import { requireActiveWalletMemberRole, toShortWalletCode } from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { parseManualTransferNote } from '@/server/manual-transfer-receipt'
import { type AdminSession, requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildWalletTransferAccountSummary, type WalletCurrency } from './transfer-slip-model'
import { type RecordedSlipItem, TransferSlipWorkbench } from './transfer-slip-workbench'

export const dynamic = 'force-dynamic'

function WalletTransferSlipRouteFrame({ children }: { readonly current: string; readonly children: ReactNode }) {
  return <>{children}</>
}

// 已登记的水单从库里读回，刷新后记录还在
async function readRecordedSlips(session: AdminSession): Promise<RecordedSlipItem[]> {
  if (!hasConfiguredDatabaseUrl() || !isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return []
  const db = await getDb()
  const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    return tx.query<{ id: string; status: string; currency: WalletCurrency; amount_minor: string; note: string | null }>(
      `SELECT id::text AS id, status, currency, amount_minor::text AS amount_minor, note
         FROM topup
        WHERE tenant_id = $1::uuid AND method = 'MANUAL' AND status IN ('PENDING', 'CREDITED')
        ORDER BY created_at DESC
        LIMIT 50`,
      [session.tenantId],
    )
  })
  return rows.map((row) => ({
    receiptRef: toShortWalletCode(row.id, 'SLP'),
    slipReferenceNo: parseManualTransferNote(row.note).remittanceRef ?? '',
    state: row.status === 'CREDITED' ? 'matched' : 'pending',
    currency: row.currency,
    amountMinor: BigInt(row.amount_minor),
  }))
}

export default async function WalletTransferSlipPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  // 绝不向客户端组件透传原始 36 位租户或用户 UUID。
  const accountSummary = buildWalletTransferAccountSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    locale,
  })

  const recordedSlips = unprovisionedDemo ? [] : await readRecordedSlips(session)

  const shell = await AppShell({
    current: '/wallet/transfer-slip',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.nav.backToWallet}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/wallet/billing" className="min-h-11">
                {copy.nav.openBilling}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.nav.openTransferGovernance}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <TransferSlipWorkbench key={accountSummary.scopeKey} locale={locale} accountSummary={accountSummary} initialRecordedSlips={recordedSlips} autoFetch />
        )}
      </div>
    ),
  })

  return <WalletTransferSlipRouteFrame current="/wallet/transfer-slip">{shell}</WalletTransferSlipRouteFrame>
}
