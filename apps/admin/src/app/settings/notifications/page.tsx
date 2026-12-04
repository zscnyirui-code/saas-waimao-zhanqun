// /settings/notifications 通知设置（D28 27:2080）：每类事件用什么渠道、是否并入每日摘要；免打扰时段与时区；
// 有成员管理权限的还能改租户默认（默认渠道、询盘多少分钟未读再推、多少分钟未处理通知管理员）。
// 站内消息恒开；R1 只开放网页推送与邮件，WhatsApp、Telegram、微信列为“即将开放”（A6-01、决策 97）。
import { getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Card, Input, Label, Select } from '@/components/ui/field'
import { load } from '@/server/page-load'
import { requireSession } from '@/server/session'
import { EVENT_GROUPS, getMyNotificationPrefs, notificationEvents, R1_CHANNELS, settingsCapabilities } from '@/server/settings'
import { myNotificationsAction, tenantNotificationsAction } from '../actions'
import { ActForm } from '../forms'
import { PageError, SettingsLayout, SettingsNav } from '../shared'

export const dynamic = 'force-dynamic'

const COMMON_TZ = [
  'Asia/Shanghai',
  'Asia/Kuala_Lumpur',
  'Asia/Singapore',
  'Asia/Ho_Chi_Minh',
  'Asia/Hong_Kong',
  'Asia/Dubai',
  'Europe/Berlin',
  'Europe/London',
  'America/New_York',
  'UTC',
]
const box = 'size-4 accent-[var(--color-brand)]'

export default async function NotificationsPage() {
  const session = await requireSession()
  const t = await getTranslations('settings')
  const tAll = await getTranslations()
  const res = await load(async (db) => {
    const [caps, prefs] = await Promise.all([settingsCapabilities(db, session), getMyNotificationPrefs(db, session)])
    return { caps, prefs }
  })
  const title = t('notifications.title')
  if (!res.ok)
    return (
      <AppShell current="/settings" title={title}>
        <PageError reason={res.reason} t={t} tAll={tAll} />
      </AppShell>
    )
  const { caps, prefs } = res.data
  const events = notificationEvents()
  const byType = new Map(prefs.events.map((e) => [e.eventType, e]))
  const effective = (type: string) => {
    const e = byType.get(type)
    return {
      channels: e?.channels ?? prefs.defaults.channels,
      digest: e?.digest ?? prefs.defaults.digest,
      custom: !!e && (e.channels !== null || e.digest !== null),
    }
  }
  const evLabel = (type: string) => t(`event.${type.replace('.', '_')}`)
  const tzOptions = COMMON_TZ.includes(prefs.timeZone) ? COMMON_TZ : [prefs.timeZone, ...COMMON_TZ]

  return (
    <AppShell current="/settings" title={title}>
      <h1 className="mb-4 text-2xl font-semibold">{t('title')}</h1>
      <SettingsLayout nav={<SettingsNav current="notifications" />}>
        <header className="grid gap-1">
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="text-sm text-ink-muted">{t('notifications.subtitle')}</p>
        </header>
        <ActForm action={myNotificationsAction} label={t('save')} variant="default" okText={t('saved')} className="grid min-w-0 gap-5">
          <Card className="grid min-w-0 gap-3 p-5">
            <h3 className="text-base font-semibold">{t('notifications.events')}</h3>
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-control)] bg-surface-muted p-3 text-sm">
              <legend className="sr-only">{t('notifications.defaults')}</legend>
              <span className="font-medium">{t('notifications.defaults')}</span>
              {R1_CHANNELS.map((c) => (
                <label key={c} className="flex items-center gap-1.5" htmlFor={`def-${c}`}>
                  <input id={`def-${c}`} name={`def:${c}`} type="checkbox" defaultChecked={prefs.defaults.channels.includes(c)} className={box} />
                  {t(`channel.${c}`)}
                </label>
              ))}
              <label className="flex items-center gap-1.5" htmlFor="def-digest">
                <input id="def-digest" name="def:digest" type="checkbox" defaultChecked={prefs.defaults.digest} className={box} />
                {t('notifications.digest')}
              </label>
              <span className="text-xs text-ink-subtle">{t('notifications.defaultsHint')}</span>
            </fieldset>
            <div className="relative min-w-0 overflow-x-auto">
              <table className="w-full min-w-[36rem] text-sm">
                <caption className="sr-only">{t('notifications.events')}</caption>
                <thead className="bg-surface-muted text-left text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('notifications.event')}
                    </th>
                    <th scope="col" className="px-2 py-2 text-center font-medium">
                      {t('channel.IN_APP')}
                    </th>
                    {R1_CHANNELS.map((c) => (
                      <th key={c} scope="col" className="px-2 py-2 text-center font-medium">
                        {t(`channel.${c}`)}
                      </th>
                    ))}
                    <th scope="col" className="px-2 py-2 text-center font-medium">
                      {t('notifications.digest')}
                    </th>
                    <th scope="col" className="px-2 py-2 text-center font-medium text-ink-subtle">
                      {t('channel.LATER')}
                    </th>
                  </tr>
                </thead>
                {EVENT_GROUPS.map((g) => {
                  const list = events.filter((e) => e.group === g)
                  if (list.length === 0) return null
                  return (
                    <tbody key={g}>
                      <tr>
                        <th scope="rowgroup" colSpan={6} className="px-3 pt-3 pb-1 text-left text-xs font-semibold text-ink-muted">
                          {t(`group.${g}`)}
                        </th>
                      </tr>
                      {list.map((e) => {
                        const eff = effective(e.eventType)
                        const name = evLabel(e.eventType)
                        return (
                          <tr key={e.eventType} className="border-t border-line">
                            <th scope="row" className="px-3 py-2 text-left font-normal">
                              {name}
                              {eff.custom ? <span className="ml-1.5 text-xs text-brand">{t('notifications.custom')}</span> : null}
                            </th>
                            <td className="px-2 py-2 text-center text-ink-muted">
                              <span aria-hidden="true">✓</span>
                              <span className="sr-only">{t('notifications.alwaysOn')}</span>
                            </td>
                            {R1_CHANNELS.map((c) => (
                              <td key={c} className="px-2 py-2 text-center">
                                <input
                                  type="checkbox"
                                  name={`ev:${e.eventType}:${c}`}
                                  defaultChecked={eff.channels.includes(c)}
                                  aria-label={`${name} · ${t(`channel.${c}`)}`}
                                  className={box}
                                />
                              </td>
                            ))}
                            <td className="px-2 py-2 text-center">
                              <input
                                type="checkbox"
                                name={`ev:${e.eventType}:digest`}
                                defaultChecked={eff.digest}
                                aria-label={`${name} · ${t('notifications.digest')}`}
                                className={box}
                              />
                            </td>
                            <td className="px-2 py-2 text-center text-xs text-ink-subtle">{t('soon')}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  )
                })}
              </table>
            </div>
          </Card>

          <Card className="grid gap-3 p-5">
            <h3 className="text-base font-semibold">{t('notifications.quiet')}</h3>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="grid gap-1">
                <Label htmlFor="qs">{t('notifications.quietStart')}</Label>
                <Input id="qs" name="quietStart" type="time" defaultValue={prefs.defaults.quiet?.start ?? ''} />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="qe">{t('notifications.quietEnd')}</Label>
                <Input id="qe" name="quietEnd" type="time" defaultValue={prefs.defaults.quiet?.end ?? ''} />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="tz">{t('notifications.timeZone')}</Label>
                <Select id="tz" name="timeZone" defaultValue={prefs.timeZone}>
                  {tzOptions.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <p className="text-xs text-ink-subtle">{t('notifications.quietHint')}</p>
          </Card>
        </ActForm>

        {caps.canManageMembers ? (
          <Card className="grid gap-3 p-5">
            <h3 className="text-base font-semibold">{t('notifications.tenantTitle')}</h3>
            <p className="text-xs text-ink-subtle">{t('notifications.tenantHint')}</p>
            <ActForm action={tenantNotificationsAction} label={t('save')} okText={t('saved')} className="grid gap-4">
              <fieldset className="flex flex-wrap items-center gap-4 text-sm">
                <legend className="mb-1 text-sm font-medium">{t('notifications.tenantChannels')}</legend>
                {R1_CHANNELS.map((c) => (
                  <label key={c} className="flex items-center gap-1.5" htmlFor={`tenant-${c}`}>
                    <input
                      id={`tenant-${c}`}
                      name={`tenant:${c}`}
                      type="checkbox"
                      defaultChecked={(prefs.tenant.channels ?? ['WEB_PUSH', 'EMAIL']).includes(c)}
                      className={box}
                    />
                    {t(`channel.${c}`)}
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label htmlFor="remind">{t('notifications.remind')}</Label>
                  <Input id="remind" name="inquiryRemindMinutes" type="number" min={1} max={1440} defaultValue={prefs.tenant.inquiryRemindMinutes} />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="escalate">{t('notifications.escalate')}</Label>
                  <Input id="escalate" name="inquiryEscalateMinutes" type="number" min={1} max={10080} defaultValue={prefs.tenant.inquiryEscalateMinutes} />
                </div>
              </div>
            </ActForm>
          </Card>
        ) : null}
      </SettingsLayout>
    </AppShell>
  )
}
