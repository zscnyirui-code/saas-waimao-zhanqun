// /wallet/topup 充值与退款（D17 衍生）：转账说明与附言码、申报转账、充值记录；退款申请与记录（补偿额度不可退）；钱包设置（低余额与预估确认阈值）。
// 在线充值通道（Stripe / Airwallex）开通前只走转账，由运营对着银行流水入账（A5-06，决策 103）。
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge, type Tone } from '@/components/ui/badge'
import { Card, Input, Label, Select, Textarea } from '@/components/ui/field'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { getWallet, listRefunds, listTopups, refundable, walletCapabilities } from '@/server/wallet'
import { declareTransferAction, refundAction, walletSettingsAction } from '../actions'
import { CopyCode, WalletForm } from '../forms'
import { exponent, fmtMicros, fmtMinor, microsToInput, PageError, WalletTabs } from '../shared'

export const dynamic = 'force-dynamic'

const TOPUP_TONE: Record<string, Tone> = { PENDING: 'warn', CREDITED: 'ok', FAILED: 'danger', CANCELLED: 'neutral', EXPIRED: 'neutral', REVERSED: 'danger' }
const REFUND_TONE: Record<string, Tone> = { REQUESTED: 'warn', APPROVED: 'info', REJECTED: 'danger', CANCELLED: 'neutral', PAID: 'ok', FAILED: 'danger' }

export default async function TopupPage() {
  const session = await requireSession()
  const t = await getTranslations('wallet')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const caps = await walletCapabilities(db, session)
    const wallet = await getWallet(db, session)
    if (!wallet) return { caps, wallet, topups: null, refunds: [], rf: null }
    const [topups, refunds, rf] = await Promise.all([listTopups(db, session), listRefunds(db, session), refundable(db, session)])
    return { caps, wallet, topups, refunds, rf }
  })
  if (!res.ok)
    return (
      <AppShell current="/wallet" title={t('topup.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { caps, wallet, topups, refunds, rf } = res.data
  const fmtDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <AppShell current="/wallet" title={t('topup.title')}>
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <header className="grid gap-1">
          <h1 className="text-2xl font-semibold">{t('topup.title')}</h1>
          <p className="text-sm text-ink-muted">{t('topup.subtitle')}</p>
        </header>
        <WalletTabs current="topup" />

        {!wallet ? (
          <Card className="p-5 text-sm">
            {t('needWallet')}{' '}
            <Link href="/wallet" className="text-brand hover:underline">
              {t('open.title')}
            </Link>
          </Card>
        ) : (
          <>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('topup.transfer')}</h2>
                <p className="text-sm text-ink-muted">{t('topup.transferDesc', { currency: wallet.currency })}</p>
                <div className="grid gap-1 text-sm">
                  <span className="text-ink-muted">{t('topup.remittance')}</span>
                  <CopyCode code={wallet.remittanceCode} />
                  <span className="text-xs text-ink-subtle">{t('topup.remittanceHint')}</span>
                </div>
                <p className="rounded-[var(--radius-control)] bg-info-soft p-2 text-xs text-info">{t('topup.onlineSoon')}</p>
              </Card>

              <Card className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('topup.declare')}</h2>
                {caps.canManage ? (
                  <WalletForm action={declareTransferAction} label={t('topup.declareSubmit')} okText={t('topup.declared')}>
                    <div className="grid gap-1">
                      <Label htmlFor="amount">{t('topup.amount', { currency: wallet.currency })}</Label>
                      <Input
                        id="amount"
                        name="amount"
                        required
                        inputMode="decimal"
                        pattern={exponent(wallet.currency) === 0 ? '\\d+' : '\\d+(\\.\\d{1,2})?'}
                        placeholder={exponent(wallet.currency) === 0 ? '250000' : '100.00'}
                      />
                      <span className="text-xs text-ink-subtle">{t('topup.minHint')}</span>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="note">{t('topup.note')}</Label>
                      <Textarea id="note" name="note" rows={2} maxLength={500} />
                    </div>
                  </WalletForm>
                ) : (
                  <p className="text-sm text-ink-muted">{t('readOnly')}</p>
                )}
              </Card>
            </div>

            <Card className="grid min-w-0 gap-3 p-5">
              <h2 className="text-base font-semibold">{t('topup.records')}</h2>
              {!topups || topups.items.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('topup.none')}</p>
              ) : (
                <ul className="grid gap-2">
                  {topups.items.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line p-3 text-sm">
                      <div className="grid gap-0.5">
                        <span className="font-medium tabular-nums">{fmtMinor(x.amountMinor, wallet.currency, locale)}</span>
                        <span className="text-xs text-ink-muted">
                          {[
                            t(`topupMethod.${x.method}`),
                            fmtDate.format(x.createdAt),
                            x.createdBy?.name,
                            x.bankReference ? t('topup.bankRef', { ref: x.bankReference }) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {x.note ? <span className="text-xs text-ink-subtle">{x.note}</span> : null}
                      </div>
                      <Badge tone={TOPUP_TONE[x.status] ?? 'neutral'}>{t(`topupStatus.${x.status}`)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <div className="grid gap-5 lg:grid-cols-2">
              <Card className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('refund.title')}</h2>
                {rf ? (
                  <p className="text-sm">
                    {t('refund.refundable', { amount: fmtMicros(rf.refundableMicros, wallet.currency, locale) })}
                    <span className="block text-xs text-ink-subtle">{t('refund.rule')}</span>
                  </p>
                ) : null}
                {caps.canRefund && rf && rf.refundableMicros > 0 ? (
                  <WalletForm action={refundAction} label={t('refund.submit')} okText={t('refund.done')} variant="outline">
                    <div className="grid gap-1">
                      <Label htmlFor="rf-amount">{t('topup.amount', { currency: wallet.currency })}</Label>
                      <Input id="rf-amount" name="amount" required inputMode="decimal" defaultValue={microsToInput(rf.refundableMicros, wallet.currency)} />
                    </div>
                    {topups?.items.some((x) => x.status === 'CREDITED') ? (
                      <div className="grid gap-1">
                        <Label htmlFor="rf-topup">{t('refund.topup')}</Label>
                        <Select id="rf-topup" name="topupId" defaultValue="">
                          <option value="">{t('refund.anyTopup')}</option>
                          {topups.items
                            .filter((x) => x.status === 'CREDITED')
                            .map((x) => (
                              <option key={x.id} value={x.id}>
                                {fmtMinor(x.amountMinor, wallet.currency, locale)} · {x.creditedAt ? fmtDate.format(x.creditedAt) : ''}
                              </option>
                            ))}
                        </Select>
                      </div>
                    ) : null}
                    <div className="grid gap-1">
                      <Label htmlFor="rf-reason">{t('refund.reason')}</Label>
                      <Textarea id="rf-reason" name="reason" rows={2} maxLength={1000} />
                    </div>
                  </WalletForm>
                ) : null}
                {refunds.length > 0 ? (
                  <ul className="grid gap-2">
                    {refunds.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-sm">
                        <span className="grid gap-0.5">
                          <span className="tabular-nums">{fmtMicros(r.requestedMicros, wallet.currency, locale)}</span>
                          <span className="text-xs text-ink-muted">
                            {fmtDate.format(r.createdAt)}
                            {r.payoutMinor !== null ? ` · ${t('refund.payout', { amount: fmtMinor(r.payoutMinor, wallet.currency, locale) })}` : ''}
                            {r.decisionNote ? ` · ${r.decisionNote}` : ''}
                          </span>
                        </span>
                        <Badge tone={REFUND_TONE[r.status] ?? 'neutral'}>{t(`refundStatus.${r.status}`)}</Badge>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Card>

              <Card className="grid content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{t('settings.title')}</h2>
                {caps.canManage ? (
                  <WalletForm action={walletSettingsAction} label={t('save')}>
                    <div className="grid gap-1">
                      <Label htmlFor="low">{t('settings.low', { currency: wallet.currency })}</Label>
                      <Input
                        id="low"
                        name="lowBalanceThreshold"
                        inputMode="decimal"
                        defaultValue={microsToInput(wallet.lowBalanceThresholdMicros, wallet.currency)}
                      />
                      <span className="text-xs text-ink-subtle">{t('settings.lowHint')}</span>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="est">{t('settings.estimate', { currency: wallet.currency })}</Label>
                      <Input
                        id="est"
                        name="estimateConfirmThreshold"
                        inputMode="decimal"
                        defaultValue={microsToInput(wallet.estimateConfirmThresholdMicros, wallet.currency)}
                        placeholder={t('settings.platformDefault')}
                      />
                      <span className="text-xs text-ink-subtle">{t('settings.estimateHint')}</span>
                    </div>
                  </WalletForm>
                ) : (
                  <p className="text-sm text-ink-muted">{t('readOnly')}</p>
                )}
                <p className="text-xs text-ink-subtle">{wallet.autoTopup.enabled ? t('settings.autoOn') : t('settings.autoOff')}</p>
              </Card>
            </div>
          </>
        )}
      </div>
    </AppShell>
  )
}
