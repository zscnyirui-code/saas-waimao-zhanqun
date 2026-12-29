import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import type { ReactNode } from 'react'
import { microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toShortWalletCode } from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { parseManualTransferNote } from '@/server/manual-transfer-receipt'
import { type AdminSession, requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildWalletTransferAccountSummary,
  parseWalletActorRole,
  parseWalletCurrency,
  type WalletActorRole,
  type WalletCurrency,
  type WalletSummarySnapshot,
} from './transfer-slip-model'
import { type RecordedSlipItem, TransferSlipWorkbench } from './transfer-slip-workbench'

export const dynamic = 'force-dynamic'

function WalletTransferSlipRouteFrame({ children }: { readonly current: string; readonly children: ReactNode }) {
  return <>{children}</>
}

// 已开户钱包概览与已登记水单从库里同事务读回，避免 SSR 首屏误报账本未连接并隐藏已有余额
async function readTransferSlipInitialData(session: AdminSession): Promise<{
  readonly actorRole: WalletActorRole
  readonly initialSummary: WalletSummarySnapshot | null
  readonly recordedSlips: RecordedSlipItem[]
  /** unknown when it could not be read */
  readonly priceListPublished?: boolean
}> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return { actorRole: 'owner', initialSummary: null, recordedSlips: [] }
  }
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const memberRole = await requireActiveWalletMemberRole(tx, session)
      const actorRole = parseWalletActorRole(memberRole)
      const [snapshot, slipsRes] = await Promise.all([
        readWalletFinancialSnapshotInTx(tx, session.tenantId),
        tx.query<{ id: string; status: string; currency: string; amount_minor: string; note: string | null }>(
          `SELECT id::text AS id, status, currency, amount_minor::text AS amount_minor, note
             FROM topup
            WHERE tenant_id = $1::uuid AND method = 'MANUAL' AND status IN ('PENDING', 'CREDITED')
            ORDER BY created_at DESC
            LIMIT 50`,
          [session.tenantId],
        ),
      ])

      const recordedSlips: RecordedSlipItem[] = slipsRes.rows.map((row) => ({
        receiptRef: toShortWalletCode(row.id, 'SLP'),
        slipReferenceNo: parseManualTransferNote(row.note).remittanceRef ?? '',
        state: row.status === 'CREDITED' ? 'matched' : 'pending',
        currency: parseWalletCurrency(row.currency) as WalletCurrency,
        amountMinor: BigInt(row.amount_minor),
      }))

      if (!snapshot.walletOpened || !snapshot.currency) {
        const listed = await tx.query<{ listed: boolean }>("SELECT EXISTS (SELECT 1 FROM price_list WHERE status = 'PUBLISHED') AS listed")
        return { actorRole, initialSummary: null, recordedSlips, priceListPublished: listed.rows[0]?.listed === true }
      }

      const perMinor = microsPerMinorUnit(snapshot.currency)
      const initialSummary: WalletSummarySnapshot = {
        status: 'ready',
        currency: parseWalletCurrency(snapshot.currency),
        availableMinor: (snapshot.availableMicros ?? 0n) / perMinor,
        availableMicros: String(snapshot.availableMicros ?? 0n),
        monthlyUsedMicros: String(snapshot.monthlySpendMicros ?? 0n),
        frozenMinor: (snapshot.heldMicros ?? 0n) / perMinor,
        monthlyUsedMinor: (snapshot.monthlySpendMicros ?? 0n) / perMinor,
        actorRole,
        updatedAtIso: null,
      }

      const listed = await tx.query<{ listed: boolean }>("SELECT EXISTS (SELECT 1 FROM price_list WHERE status = 'PUBLISHED') AS listed")
      return { actorRole, initialSummary, recordedSlips, priceListPublished: listed.rows[0]?.listed === true }
    })
  } catch {
    return { actorRole: 'owner', initialSummary: null, recordedSlips: [] }
  }
}

export default async function WalletTransferSlipPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const initialData = unprovisionedDemo
    ? { actorRole: 'owner' as WalletActorRole, initialSummary: null, recordedSlips: [] }
    : await readTransferSlipInitialData(session)

  // 绝不向客户端组件透传原始 36 位租户或用户 UUID。
  const accountSummary = buildWalletTransferAccountSummary({
    rawTenantId: session.tenantId,
    rawUserId: session.userId,
    actorRole: initialData.actorRole,
    locale,
  })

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
          <TransferSlipWorkbench
            key={accountSummary.scopeKey}
            locale={locale}
            accountSummary={accountSummary}
            initialSummary={initialData.initialSummary}
            initialRecordedSlips={initialData.recordedSlips}
            priceListPublished={'priceListPublished' in initialData ? initialData.priceListPublished : undefined}
            autoFetch
          />
        )}
      </div>
    ),
  })

  return <WalletTransferSlipRouteFrame current="/wallet/transfer-slip">{shell}</WalletTransferSlipRouteFrame>
}
