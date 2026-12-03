// /settings/inquiries 询盘设置（D18 衍生）：首次响应目标、分配方式、保留期、回信邮箱、“业务只看分配给自己的询盘”、自动分配规则。
import { accessOf, type Role } from '@platform/core'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Badge } from '@/components/ui/badge'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { ASSIGNMENT_MODES, getInquirySettings, listAssignmentRules, listMembers, listRuleCategories, settingsCapabilities } from '@/server/settings'
import { inquirySettingsAction, ruleAction } from '../actions'
import { ActForm } from '../forms'
import { PageError, SettingsLayout, SettingsNav } from '../shared'

export const dynamic = 'force-dynamic'

export default async function InquirySettingsPage() {
  const session = await requireSession()
  const t = await getTranslations('settings')
  const tAll = await getTranslations()
  const locale = await getLocale()
  const res = await load(async (db) => {
    const caps = await settingsCapabilities(db, session)
    if (!caps.canManageMembers) return { caps, settings: null, rules: [], members: [], categories: [] }
    const [settings, rules, members, categories] = await Promise.all([
      getInquirySettings(db, session),
      listAssignmentRules(db, session),
      listMembers(db, session),
      listRuleCategories(db, session),
    ])
    return { caps, settings, rules, members: members.items, categories }
  })
  const title = t('inquiries.title')
  if (!res.ok)
    return (
      <AppShell current="/settings" title={title}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { settings, rules, members, categories } = res.data
  const fmtTime = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const repliers = members.filter((m) => m.status === 'ACTIVE' && accessOf({ role: m.role as Role }, 'inquiry.reply').level === 'write')

  return (
    <AppShell current="/settings" title={title}>
      <h1 className="mb-4 text-2xl font-semibold">{t('title')}</h1>
      <SettingsLayout nav={<SettingsNav current="inquiries" />}>
        {!settings ? (
          <Card className="p-5 text-sm text-ink-muted">{t('needManager')}</Card>
        ) : (
          <>
            {settings.sendingPaused ? (
              <p role="alert" className="rounded-[var(--radius-control)] bg-warn-soft p-3 text-sm text-warn">
                {t('inquiries.paused', {
                  time: fmtTime.format(settings.sendingPaused.at),
                  reason: t(`inquiries.pauseReason.${settings.sendingPaused.reason}`),
                })}
              </p>
            ) : null}
            <Card className="grid gap-4 p-5">
              <h2 className="text-base font-semibold">{t('inquiries.heading')}</h2>
              <ActForm action={inquirySettingsAction} label={t('save')} variant="default" okText={t('saved')} className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="grid gap-1">
                    <Label htmlFor="frt">{t('inquiries.firstResponse')}</Label>
                    <Input id="frt" name="firstResponseTargetMinutes" type="number" min={5} max={10080} defaultValue={settings.firstResponseTargetMinutes} />
                    <span className="text-xs text-ink-subtle">{t('inquiries.firstResponseHint')}</span>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="mode">{t('inquiries.assignmentMode')}</Label>
                    <Select id="mode" name="assignmentMode" defaultValue={settings.assignmentMode}>
                      {ASSIGNMENT_MODES.map((m) => (
                        <option key={m} value={m}>
                          {t(`inquiries.mode.${m}`)}
                        </option>
                      ))}
                    </Select>
                    <span className="text-xs text-ink-subtle">{t('inquiries.modeHint')}</span>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="ret">{t('inquiries.retention')}</Label>
                    <Input id="ret" name="retentionMonths" type="number" min={1} max={60} defaultValue={settings.retentionMonths} />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="chat">{t('inquiries.chatRetention')}</Label>
                    <Input id="chat" name="chatRetentionDays" type="number" min={1} max={90} defaultValue={settings.chatRetentionDays} />
                    <span className="text-xs text-ink-subtle">{t('inquiries.chatRetentionHint')}</span>
                  </div>
                  <div className="grid gap-1 sm:col-span-2">
                    <Label htmlFor="reply">{t('inquiries.replyTo')}</Label>
                    <Input
                      id="reply"
                      name="replyToEmail"
                      type="email"
                      maxLength={320}
                      defaultValue={settings.replyToEmail ?? ''}
                      placeholder="sales@example.com"
                    />
                    <span className="text-xs text-ink-subtle">{t('inquiries.replyToHint')}</span>
                  </div>
                </div>
                <label className="flex items-start gap-2 text-sm" htmlFor="own">
                  <input
                    id="own"
                    name="salesSeesOwnOnly"
                    type="checkbox"
                    defaultChecked={settings.salesSeesOwnOnly}
                    className="mt-0.5 size-4 accent-[var(--color-brand)]"
                  />
                  <span className="grid gap-0.5">
                    <span>{t('inquiries.salesOwn')}</span>
                    <span className="text-xs text-ink-subtle">{t('inquiries.salesOwnHint')}</span>
                  </span>
                </label>
              </ActForm>
            </Card>

            <Card className="grid min-w-0 gap-4 p-5">
              <div className="grid gap-1">
                <h2 className="text-base font-semibold">{t('rules.title')}</h2>
                <p className="text-xs text-ink-subtle">{t(settings.assignmentMode === 'MANUAL' ? 'rules.manualNote' : 'rules.note')}</p>
              </div>
              {rules.length === 0 ? (
                <p className="text-sm text-ink-muted">{t('rules.none')}</p>
              ) : (
                <ol className="grid gap-2">
                  {rules.map((r) => (
                    <li
                      key={r.id}
                      className="grid gap-2 rounded-[var(--radius-control)] border border-line p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                    >
                      <span className="grid min-w-0 gap-0.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="tabular-nums text-xs text-ink-subtle">#{r.position}</span>
                          <span className="font-medium">{r.member.name}</span>
                          {!r.enabled ? <Badge tone="neutral">{t('rules.disabled')}</Badge> : null}
                        </span>
                        <span className="text-xs text-ink-muted">
                          {[
                            r.matchCountry ? t('rules.country', { c: r.matchCountry }) : null,
                            r.matchCategory ? t('rules.category', { c: r.matchCategory.name }) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || t('rules.fallback')}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-start gap-2">
                        <ActForm
                          action={ruleAction}
                          hidden={{ op: 'toggle', id: r.id, enabled: String(!r.enabled) }}
                          label={r.enabled ? t('rules.disable') : t('rules.enable')}
                          okText={t('saved')}
                        />
                        <ActForm
                          action={ruleAction}
                          hidden={{ op: 'position', id: r.id }}
                          label={t('rules.move')}
                          okText={t('saved')}
                          className="flex items-start gap-1.5"
                        >
                          <Input
                            name="position"
                            type="number"
                            min={0}
                            max={999}
                            defaultValue={r.position}
                            aria-label={t('rules.positionFor', { name: r.member.name })}
                            className="h-8 w-20 py-0 text-xs"
                          />
                        </ActForm>
                        <ActForm action={ruleAction} hidden={{ op: 'delete', id: r.id }} label={t('rules.delete')} variant="ghost" okText={t('saved')} />
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {repliers.length > 0 ? (
                <ActForm
                  action={ruleAction}
                  hidden={{ op: 'create' }}
                  label={t('rules.add')}
                  okText={t('saved')}
                  className="grid gap-3 border-t border-line pt-4 sm:grid-cols-3 sm:items-end"
                >
                  <div className="grid gap-1">
                    <Label htmlFor="r-member">{t('rules.member')}</Label>
                    <Select id="r-member" name="membershipId" required defaultValue="">
                      <option value="" disabled>
                        {t('rules.chooseMember')}
                      </option>
                      {repliers.map((m) => (
                        <option key={m.membershipId} value={m.membershipId}>
                          {m.name} · {t(`role.${m.role}`)}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="r-country">{t('rules.countryLabel')}</Label>
                    <Input id="r-country" name="matchCountry" maxLength={2} pattern="[A-Za-z]{2}" placeholder="DE" autoComplete="off" />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="r-cat">{t('rules.categoryLabel')}</Label>
                    <Select id="r-cat" name="matchCategoryId" defaultValue="">
                      <option value="">{t('rules.anyCategory')}</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                </ActForm>
              ) : null}
            </Card>
          </>
        )}
      </SettingsLayout>
    </AppShell>
  )
}
