import { AppError } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import { readWalletOwnRequestsInTx } from '../../api/wallet/_requests'
import { requireActiveWalletMemberRole } from '../../api/wallet/_shared'
import { readWalletBudgetInvoicePayload } from '../../api/wallet/budget-invoice/route'
import { NoWalletNotice } from '../no-wallet-notice'
import refundEnMessages from '../refund-invoice-sample/messages.en.json'
import refundZhMessages from '../refund-invoice-sample/messages.zh-CN.json'
import { WalletOwnRequestsPanel } from '../refund-invoice-sample/wallet-own-requests-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey, normalizeWalletBudgetInvoiceSnapshot, type WalletBudgetInvoiceSummaryInput } from './wallet-budget-invoice-model'
import { WalletBudgetInvoiceWorkbench } from './wallet-budget-invoice-workbench'

export const dynamic = 'force-dynamic'

/** The invoice requests this workspace has sent; null for a role that has no wallet access. */
async function readInvoiceRequests(session: AdminSession) {
  if (!hasConfiguredDatabaseUrl()) return null
  const db = await getDb()
  try {
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      return (await readWalletOwnRequestsInTx(tx, session.tenantId)).filter((r) => r.kind === 'INVOICE')
    })
  } catch (error) {
    if (error instanceof AppError && error.code === 'forbidden') return null
    throw error
  }
}

async function readInitialBudgetInvoiceSnapshot(session: AdminSession): Promise<WalletBudgetInvoiceSummaryInput | undefined> {
  if (!hasConfiguredDatabaseUrl()) return undefined
  const db = await getDb()
  try {
    const payload = await readWalletBudgetInvoicePayload(db, session)
    return {
      ...payload,
      currency: payload.currency ?? undefined,
      autoTopup: {
        ...payload.autoTopup,
        updatedAt: payload.autoTopup.updatedAt ?? undefined,
      },
    }
  } catch (error) {
    if (error instanceof AppError && error.code === 'forbidden') return undefined
    throw error
  }
}

export default async function WalletBudgetInvoicePage(props?: { searchParams?: Promise<{ open?: string }> }) {
  const session = await requireSession()
  const query = await props?.searchParams
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const refundCopy = locale === 'en' ? refundEnMessages : refundZhMessages
  const [invoiceRequests, initialSnapshot] = unprovisionedDemo
    ? [null, undefined]
    : await Promise.all([readInvoiceRequests(session), readInitialBudgetInvoiceSnapshot(session)])
  // ?open=budget comes from the wallet page; a member who may not change it gets the page without the dialog
  const openBudget = query?.open === 'budget' && initialSnapshot !== undefined && normalizeWalletBudgetInvoiceSnapshot(initialSnapshot).canManage
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  return (
    <AppShell current="/wallet/budget-invoice" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.nav.backToWallet}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/topup" className="min-h-11">
                {copy.nav.openTopup}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/billing" className="min-h-11">
                {copy.nav.openBilling}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/refund-dispute" className="min-h-11">
                {copy.nav.openRefundDispute}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/refund-invoice-sample" className="min-h-11">
                {copy.nav.requestInvoice}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : initialSnapshot && !initialSnapshot.currency ? (
          <NoWalletNotice locale={locale} />
        ) : (
          <WalletBudgetInvoiceWorkbench
            key={scopeKey}
            locale={locale}
            {...(initialSnapshot ? { initialSnapshot } : {})}
            defaultDialogMode={openBudget ? 'budget' : null}
          />
        )}
        {invoiceRequests ? (
          <WalletOwnRequestsPanel
            copy={{ ...refundCopy, requests: { ...refundCopy.requests, ...copy.invoiceRequests } }}
            locale={locale}
            requests={invoiceRequests}
          />
        ) : null}
      </div>
    </AppShell>
  )
}
