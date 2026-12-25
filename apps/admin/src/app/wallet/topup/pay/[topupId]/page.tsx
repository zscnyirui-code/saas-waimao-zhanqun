// One online top-up: the button that opens Airwallex's hosted checkout, and afterwards an honest status. It is also the
// return address. It only reads: credit is added by the signed webhook, never by coming back here.
import type { AirwallexIntent } from '@platform/adapters/airwallex'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale } from 'next-intl/server'
import { canWriteWalletFinance, microsPerMinorUnit, requireActiveWalletMemberRole } from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { AIRWALLEX_PROVIDER, airwallexClient, airwallexSettings } from '@/server/airwallex'
import { settleFromProvider, UNPAID_AFTER_MS } from '@/server/airwallex-settle'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { AirwallexCheckoutButton } from './checkout-button'
import en from './messages.en.json'
import zh from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

type State = 'pay' | 'retry' | 'confirming' | 'succeeded' | 'cancelled' | 'failed' | 'expired' | 'unpaid' | 'unavailable' | 'readonly'

export default async function TopupPayPage({ params }: { params: Promise<{ topupId: string }> }) {
  const session = await requireSession()
  const { topupId } = await params
  if (!isValidUuid(topupId)) notFound()
  const copy = (await getLocale()) === 'en' ? en : zh

  const db = await getDb()
  const read = () =>
    db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<{ status: string; currency: string; amount_minor: string; provider_payment_id: string; created_at: Date | string }>(
        `SELECT status, currency, amount_minor::text AS amount_minor, provider_payment_id, created_at FROM topup
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND provider = $2`,
        [topupId, AIRWALLEX_PROVIDER],
      )
      return res.rows[0] ? { ...res.rows[0], canPay: canWriteWalletFinance(role) } : null
    })
  let found = await read()
  if (!found) notFound()

  const settings = airwallexSettings()
  const client = airwallexClient()
  let intent: AirwallexIntent | null = null
  if (found.status === 'PENDING' && client) {
    // Also on coming back from the provider: ask them, and credit what was paid (the webhook may be late or lost)
    intent = await settleFromProvider(db, client, {
      id: topupId,
      paymentId: found.provider_payment_id,
      amountMinor: found.amount_minor,
      currency: found.currency,
    }).catch(() => null)
    found = (await read()) ?? found
  }

  let state: State = found.status === 'CREDITED' ? 'succeeded' : (found.status.toLowerCase() as State)
  let checkout: { intentId: string; clientSecret: string } | null = null
  if (found.status === 'PENDING') {
    const unpaid = Date.now() - new Date(found.created_at).getTime() > UNPAID_AFTER_MS
    if (!intent) state = 'unavailable'
    else if (intent.status !== 'REQUIRES_PAYMENT_METHOD' && intent.status !== 'REQUIRES_CUSTOMER_ACTION') state = 'confirming'
    else if (unpaid) state = 'unpaid'
    else if (!found.canPay) state = 'readonly'
    else {
      state = intent.lastAttemptStatus && /FAILED|EXPIRED|CANCELLED/.test(intent.lastAttemptStatus) ? 'retry' : 'pay'
      if (intent.clientSecret) checkout = { intentId: intent.id, clientSecret: intent.clientSecret }
      else state = 'unavailable'
    }
  }
  const digits = microsPerMinorUnit(found.currency) === 1_000_000n ? 0 : 2
  const amount = `${found.currency} ${(Number(found.amount_minor) / 10 ** digits).toFixed(digits)}`

  return (
    <AppShell current="/wallet/topup" title={copy.title}>
      <div className="mx-auto w-full min-w-0 max-w-xl space-y-4">
        <h1 className="type-h1 text-ink">{copy.title}</h1>
        <p className="type-h2 text-ink">{amount}</p>
        <p role="status" data-topup-state={state} className="type-body text-ink [overflow-wrap:anywhere]">
          {copy.states[state]}
        </p>
        {checkout && settings ? (
          <AirwallexCheckoutButton
            env={settings.env}
            intentId={checkout.intentId}
            clientSecret={checkout.clientSecret}
            currency={found.currency}
            label={copy.payButton}
            failedLabel={copy.loadFailed}
          />
        ) : null}
        <div className="flex flex-wrap gap-2">
          {state === 'confirming' || state === 'unavailable' ? (
            <Button asChild variant="outline" className="min-h-11">
              <a href={`/wallet/topup/pay/${topupId}`}>{copy.refresh}</a>
            </Button>
          ) : null}
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/wallet/topup">{copy.back}</Link>
          </Button>
        </div>
      </div>
    </AppShell>
  )
}
