// /marketing/grants 自动化授权（Figma D15）：一键停止 / 恢复、当前自主等级（社媒发帖、TikTok 发帖）、签署新授权（前提：信任等级、条款）、
// 已签署授权表（范围、限制、签署人、有效期、状态、撤销）。签过的授权不可改，要改就撤销重签；撤销立即生效、排队的帖子一并取消。

import { GRANT_MAX_DAYS } from '@platform/core'
import { Pause, Play, ShieldAlert } from 'lucide-react'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import {
  AUTONOMY_ACTIONS,
  automationStatus,
  getAutonomy,
  grantPrereqs,
  listGrants,
  MEDIA_TYPES,
  marketingCapabilities,
  PLATFORMS,
  postsToConfirmCount,
} from '@/server/marketing'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { acceptTermsAction, autonomyAction, pauseAction, resumeAutomationAction, revokeGrantAction, signGrantAction } from '../actions'
import { ActForm, ConfirmForm } from '../forms'
import { GRANT_TONE, PLATFORM_LABEL } from '../shared'
import { MarketingTabs, PageError } from '../tabs'

export const dynamic = 'force-dynamic'
const LEVELS = ['L0', 'L1', 'L2', 'L3'] as const

export default async function GrantsPage() {
  const session = await requireSession()
  const t = await getTranslations('marketing')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const [caps, grants, autonomy, prereqs, status, toConfirm] = await Promise.all([
      marketingCapabilities(db, session),
      listGrants(db, session),
      getAutonomy(db, session),
      grantPrereqs(db, session),
      automationStatus(db, session),
      postsToConfirmCount(db, session),
    ])
    return { caps, grants, autonomy, prereqs, status, toConfirm }
  })
  if (!res.ok)
    return (
      <AppShell current="/marketing/grants" title={t('grants.title')}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { caps, grants, autonomy, prereqs, status, toConfirm } = res.data
  const fmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const canSign = caps.canGrant && prereqs.trustOk && prereqs.termsAccepted
  const scopeText = (s: Record<string, unknown>) =>
    [
      Array.isArray(s.mediaTypes) ? (s.mediaTypes as string[]).map((m) => t(`media.${m}`)).join('、') : null,
      Array.isArray(s.languages) && s.languages.length > 0 ? (s.languages as string[]).join(', ') : null,
      s.allowAiImages === true ? t('grants.aiImagesOk') : null,
    ]
      .filter(Boolean)
      .join(' · ') || '—'
  const limitText = (l: Record<string, unknown>) =>
    [
      typeof l.weeklyMax === 'number' ? t('grants.weeklyMaxN', { n: l.weeklyMax }) : null,
      typeof l.promoShareMax === 'number' ? t('grants.promoMaxN', { pct: Math.round(l.promoShareMax * 100) }) : null,
    ]
      .filter(Boolean)
      .join('；') || '—'

  return (
    <AppShell current="/marketing/grants" title={t('grants.title')}>
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold">{t('grants.title')}</h1>
            <p className="text-sm text-ink-muted">{t('grants.subtitle')}</p>
          </div>
          {caps.canEditPosts && !status.pauses.some((p) => p.scope === 'ALL') ? (
            <ConfirmForm
              action={pauseAction}
              trigger={
                <>
                  <Pause aria-hidden="true" size={14} />
                  {t('grants.stopAll')}
                </>
              }
              triggerVariant="danger"
              title={t('grants.stopTitle')}
              description={t('grants.stopDesc')}
              submitLabel={t('grants.stopAll')}
              okText={t('grants.stopped')}
            >
              <input type="hidden" name="scope" value="ALL" />
              <div className="grid gap-1">
                <Label htmlFor="pause-reason">{t('grants.reason')}</Label>
                <Input id="pause-reason" name="reason" maxLength={500} />
              </div>
            </ConfirmForm>
          ) : null}
        </header>
        <MarketingTabs current="grants" badge={toConfirm} />

        {status.pausedBy ? (
          <Card className="grid gap-2 border-danger bg-danger-soft p-4 text-sm text-danger" role="status">
            <p className="flex items-center gap-1.5 font-medium">
              <ShieldAlert aria-hidden="true" size={16} />
              {status.pausedBy === 'PLATFORM' ? t('grants.pausedByPlatform') : t('grants.pausedByTenant')}
            </p>
            {status.pauses.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>
                  {t(`pauseScope.${p.scope.replace('.', '_')}`)} · {p.pausedBy?.name || '—'} · {fmt.format(p.pausedAt)}
                  {p.reason ? ` · ${p.reason}` : ''}
                </span>
                {caps.canGrant ? (
                  <ActForm
                    action={resumeAutomationAction}
                    hidden={{ id: p.id }}
                    label={
                      <>
                        <Play aria-hidden="true" size={14} />
                        {t('grants.resume')}
                      </>
                    }
                    okText={t('grants.resumed')}
                  />
                ) : null}
              </div>
            ))}
          </Card>
        ) : null}

        <Card className="grid gap-4 p-5">
          <h2 className="text-base font-semibold">{t('grants.autonomy')}</h2>
          {autonomy.map((a) => (
            <fieldset key={a.action} className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">{t(`autonomyAction.${a.action.replace('.', '_')}`)}</legend>
              <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,12rem),1fr))]">
                {LEVELS.map((lv) => {
                  const allowed = LEVELS.indexOf(lv) <= LEVELS.indexOf(a.max)
                  const current = a.level === lv
                  return (
                    <li
                      key={lv}
                      className={cn(
                        'grid gap-1 rounded-[var(--radius-control)] border p-3 text-sm',
                        current ? 'border-brand bg-brand-soft text-brand' : 'border-line',
                        !allowed && 'opacity-60',
                      )}
                    >
                      <span className="font-medium">
                        {lv} {t(`level.${lv}`)}
                        {current ? <span className="sr-only"> ({t('grants.current')})</span> : null}
                      </span>
                      <span className="text-xs text-ink-muted">{allowed ? t(`levelDesc.${lv}`) : t('grants.levelNotAllowed')}</span>
                      {lv === 'L0' ? <span className="text-xs text-warn">{t('grants.l0Pending')}</span> : null}
                      {caps.canGrant && allowed && !current && lv !== 'L0' ? (
                        <ActForm action={autonomyAction} hidden={{ action: a.action, level: lv }} label={t('grants.switchTo', { level: lv })} />
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </fieldset>
          ))}
          <p className="text-xs text-ink-subtle">{t('grants.autonomyHint')}</p>
        </Card>

        {caps.canGrant ? (
          <Card className="grid gap-4 p-5">
            <h2 className="text-base font-semibold">{t('grants.signNew')}</h2>
            <ul className="grid gap-1.5 text-sm">
              <li className="flex flex-wrap items-center gap-2">
                <Badge tone={prereqs.trustOk ? 'ok' : 'warn'}>{prereqs.trustOk ? t('grants.met') : t('grants.unmet')}</Badge>
                {t('grants.trust', { level: prereqs.trustLevel })}
              </li>
              <li className="flex flex-wrap items-center gap-2">
                <Badge tone={prereqs.termsAccepted ? 'ok' : 'warn'}>{prereqs.termsAccepted ? t('grants.met') : t('grants.unmet')}</Badge>
                {prereqs.termsVersion ? t('grants.terms', { version: prereqs.termsVersion }) : t('grants.noTerms')}
                {prereqs.termsVersion && !prereqs.termsAccepted ? <ActForm action={acceptTermsAction} label={t('grants.acceptTerms')} /> : null}
              </li>
            </ul>
            {canSign ? (
              <ActForm action={signGrantAction} label={t('grants.sign')} variant="default" size="default" okText={t('grants.signed')} className="grid gap-4">
                <div className="grid gap-4 md:grid-cols-4">
                  <div className="grid gap-1">
                    <Label htmlFor="g-platform">{t('grants.platform')}</Label>
                    <Select id="g-platform" name="platform" required defaultValue="">
                      <option value="" disabled>
                        {t('grants.choose')}
                      </option>
                      {PLATFORMS.map((p) => (
                        <option key={p} value={p}>
                          {PLATFORM_LABEL[p]}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="g-days">{t('grants.days')}</Label>
                    <Input id="g-days" name="days" type="number" min={1} max={GRANT_MAX_DAYS['social.post']} defaultValue={90} required inputMode="numeric" />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="g-weekly">{t('grants.weeklyMax')}</Label>
                    <Input id="g-weekly" name="weeklyMax" type="number" min={1} max={21} inputMode="numeric" />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="g-promo">{t('grants.promoMax')}</Label>
                    <Input id="g-promo" name="promoSharePct" type="number" min={0} max={50} step={1} inputMode="numeric" placeholder="30" />
                  </div>
                </div>
                <fieldset className="grid gap-1.5">
                  <legend className="mb-1 text-sm font-medium">{t('grants.mediaTypes')}</legend>
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {MEDIA_TYPES.map((m) => (
                      <label key={m} className="flex items-center gap-1.5 text-sm">
                        <input type="checkbox" name="mediaTypes" value={m} defaultChecked className="size-4 accent-[var(--color-brand)]" />
                        {t(`media.${m}`)}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="grid gap-1">
                    <Label htmlFor="g-langs">{t('grants.languages')}</Label>
                    <Input id="g-langs" name="languages" placeholder="en, de, es" />
                  </div>
                  <label className="flex items-center gap-2 self-end text-sm">
                    <input type="checkbox" name="allowAiImages" className="size-4 accent-[var(--color-brand)]" />
                    {t('grants.allowAi')}
                  </label>
                </div>
                <p className="text-xs text-ink-subtle">{t('grants.signHint')}</p>
              </ActForm>
            ) : null}
          </Card>
        ) : null}

        <Card className="grid min-w-0 gap-3 p-5">
          <h2 className="text-base font-semibold">{t('grants.signed_list')}</h2>
          {grants.length === 0 ? (
            <p className="text-sm text-ink-muted">{t('grants.none')}</p>
          ) : (
            <div className="relative min-w-0 overflow-x-auto">
              <table className="w-full min-w-[44rem] text-left text-sm">
                <thead className="bg-surface-muted text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colScope')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colChannel')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colLimits')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colSigner')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colValid')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grants.colStatus')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      <span className="sr-only">{t('actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {grants.map((g) => (
                    <tr key={g.id} className="border-t border-line align-top">
                      <th scope="row" className="px-3 py-3 font-medium">
                        {t(`autonomyAction.${g.action.replace('.', '_')}`)}
                        <div className="text-xs font-normal text-ink-muted">{scopeText(g.scope)}</div>
                      </th>
                      <td className="px-3 py-3">{PLATFORM_LABEL[g.scopeKey] ?? g.scopeKey}</td>
                      <td className="px-3 py-3">{limitText(g.limits)}</td>
                      <td className="px-3 py-3">
                        {g.signedBy.name || '—'}
                        <div className="text-xs text-ink-muted">{fmt.format(g.signedAt)}</div>
                      </td>
                      <td className="px-3 py-3">
                        {t('grants.until', { date: fmt.format(g.validUntil) })}
                        {g.daysLeft !== null ? <div className="text-xs text-ink-muted">{t('grants.daysLeft', { n: g.daysLeft })}</div> : null}
                      </td>
                      <td className="px-3 py-3">
                        <Badge tone={GRANT_TONE[g.status] ?? 'neutral'}>{t(`grantStatus.${g.status}`)}</Badge>
                        {g.revokedAt ? (
                          <div className="mt-1 text-xs text-ink-muted">
                            {g.revokedBy?.name || '—'} · {fmt.format(g.revokedAt)}
                            {g.revokeReason ? ` · ${g.revokeReason}` : ''}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-3 py-3">
                        {caps.canGrant && g.status === 'ACTIVE' ? (
                          <ConfirmForm
                            action={revokeGrantAction}
                            hidden={{ id: g.id }}
                            trigger={t('grants.revoke')}
                            triggerVariant="ghost"
                            title={t('grants.revokeTitle', { platform: PLATFORM_LABEL[g.scopeKey] ?? g.scopeKey })}
                            description={t('grants.revokeDesc', { n: g.queuedPosts })}
                            submitLabel={t('grants.revoke')}
                            okText={t('grants.revoked', { n: '{n}' })}
                          >
                            <div className="grid gap-1">
                              <Label htmlFor={`rv-${g.id}`}>{t('grants.reason')}</Label>
                              <Input id={`rv-${g.id}`} name="reason" maxLength={500} />
                            </div>
                          </ConfirmForm>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <p className="text-xs text-ink-subtle">{AUTONOMY_ACTIONS.length > 0 ? t('grants.footer') : null}</p>
      </div>
    </AppShell>
  )
}
