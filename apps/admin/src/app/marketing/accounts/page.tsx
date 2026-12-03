// /marketing/accounts 社媒账号（Figma D12）：每个平台一张卡（账号名、状态、令牌到期、排队与已发数量、TikTok 发布方式、暂停与恢复、断开）。
// 连接新账号要走第三方 OAuth（需所有者批准，见 BLOCKERS），这里只给说明；令牌列在数据库里应用角色读不到。
import { PlugZap } from 'lucide-react'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card, Select } from '@/components/ui/field'
import { listSocialAccounts, marketingCapabilities, PLATFORMS, postsToConfirmCount } from '@/server/marketing'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { disconnectAction, resumeAccountAction, tiktokModeAction } from '../actions'
import { ActForm, ConfirmForm } from '../forms'
import { ACCOUNT_TONE, PLATFORM_LABEL } from '../shared'
import { MarketingTabs, PageError } from '../tabs'

export const dynamic = 'force-dynamic'

export default async function AccountsPage() {
  const session = await requireSession()
  const t = await getTranslations('marketing')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const [caps, accounts, toConfirm] = await Promise.all([
      marketingCapabilities(db, session),
      listSocialAccounts(db, session),
      postsToConfirmCount(db, session),
    ])
    return { caps, accounts, toConfirm }
  })
  if (!res.ok)
    return (
      <AppShell current="/marketing/accounts" title={t('accounts.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { caps, accounts, toConfirm } = res.data
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const num = new Intl.NumberFormat(locale)
  const connected = new Set(accounts.map((a) => a.platform))
  const missing = PLATFORMS.filter((p) => !connected.has(p))

  return (
    <AppShell current="/marketing/accounts" title={t('accounts.title')}>
      <div className="grid gap-5">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold">{t('accounts.title')}</h1>
            <p className="text-sm text-ink-muted">{t('accounts.subtitle')}</p>
          </div>
        </header>
        <MarketingTabs current="accounts" badge={toConfirm} />

        <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))]">
          {accounts.map((a) => {
            const expiring = (a.status === 'ACTIVE' || a.status === 'EXPIRING') && a.expiresInDays !== null && a.expiresInDays <= 14
            return (
              <li key={a.id}>
                <Card className="grid h-full content-start gap-3 p-5">
                  <div className="grid gap-1">
                    <h2 className="text-base font-semibold">{PLATFORM_LABEL[a.platform]}</h2>
                    <p className="break-all text-sm">{a.displayName ?? '—'}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {expiring ? (
                      <Badge tone="warn">{t('accounts.expiresIn', { n: Math.max(0, a.expiresInDays ?? 0) })}</Badge>
                    ) : (
                      <Badge tone={ACCOUNT_TONE[a.status] ?? 'neutral'}>{t(`accountStatus.${a.status}`)}</Badge>
                    )}
                    {a.paused ? <Badge tone="danger">{t('accounts.paused')}</Badge> : null}
                  </div>
                  <p className="text-xs text-ink-muted">
                    {[
                      t('accounts.queued', { n: num.format(a.openPosts) }),
                      t('accounts.published', { n: num.format(a.publishedPosts) }),
                      a.authExpiresAt ? t('accounts.authUntil', { date: fmt.format(a.authExpiresAt) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {a.lastError ? <p className="text-xs text-danger">{a.lastError}</p> : null}
                  {a.paused ? <p className="text-xs text-ink-muted">{t('accounts.pausedReason', { reason: a.paused.reason })}</p> : null}
                  {a.status === 'EXPIRING' || a.status === 'RESTRICTED' || a.status === 'REVOKED' ? (
                    <p className="text-xs text-warn">{t('accounts.reauthHint')}</p>
                  ) : null}

                  {a.platform === 'TIKTOK' ? (
                    caps.canManageAccounts ? (
                      <ActForm action={tiktokModeAction} hidden={{ id: a.id }} label={t('accounts.saveMode')} className="grid gap-1.5">
                        <label htmlFor={`mode-${a.id}`} className="grid gap-1 text-xs text-ink-muted">
                          {t('accounts.tiktokMode')}
                          <Select id={`mode-${a.id}`} name="mode" defaultValue={a.tiktokPostMode ?? 'CONSENT_PREVIEW'}>
                            <option value="CONSENT_PREVIEW">{t('tiktokMode.CONSENT_PREVIEW')}</option>
                            <option value="DRAFT_INBOX">{t('tiktokMode.DRAFT_INBOX')}</option>
                          </Select>
                        </label>
                      </ActForm>
                    ) : (
                      <p className="text-xs text-ink-muted">
                        {t('accounts.tiktokMode')}：{t(`tiktokMode.${a.tiktokPostMode ?? 'CONSENT_PREVIEW'}`)}
                      </p>
                    )
                  ) : null}

                  {caps.canManageAccounts ? (
                    <div className="mt-auto flex flex-wrap items-start gap-2">
                      {a.paused ? (
                        <ActForm action={resumeAccountAction} hidden={{ id: a.id }} label={t('accounts.resume')} okText={t('accounts.resumed')} />
                      ) : null}
                      <ConfirmForm
                        action={disconnectAction}
                        hidden={{ id: a.id }}
                        trigger={t('accounts.disconnect')}
                        triggerVariant="ghost"
                        title={t('accounts.disconnectTitle', { platform: PLATFORM_LABEL[a.platform] ?? a.platform })}
                        description={t('accounts.disconnectDesc', { n: a.openPosts })}
                        submitLabel={t('accounts.disconnect')}
                        okText={t('accounts.disconnected', { n: '{n}' })}
                      />
                    </div>
                  ) : null}
                </Card>
              </li>
            )
          })}
          {missing.map((p) => (
            <li key={p}>
              <Card className="grid h-full content-start gap-3 p-5">
                <h2 className="text-base font-semibold">{PLATFORM_LABEL[p]}</h2>
                <p className="text-sm text-ink-muted">—</p>
                <div>
                  <Badge>{t('accounts.notConnected')}</Badge>
                </div>
                <p className="flex items-start gap-1.5 text-xs text-ink-muted">
                  <PlugZap aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
                  {t('accounts.connectHint')}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      </div>
    </AppShell>
  )
}
