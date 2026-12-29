'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { ROLE_NAMES } from '@/lib/role-names'
import type { SettingsOverview } from '@/server/settings-overview'

export const LIVE_COPY = {
  'zh-CN': {
    notSet: '未设置',
    hiddenFromRole: '你的角色看不到',
    companyHidden: '公司资料由工作区的所有者、管理员和编辑负责，你的角色看不到。需要改动请联系他们。',
    open: {
      company: '编辑资料',
      members: '管理成员与邀请',
      audit: '打开完整审计日志',
      notify: '管理通知与免打扰',
      twoFactor: '管理两步验证',
      export: '导出数据（CSV）',
      erase: '申请删除账户',
    },
    membersHeading: '成员',
    on: '已开启',
    off: '未开启',
    codes: (n: number) => `剩余 ${n} 个`,
    noCodes: '未生成',
    auditLatest: '最近 20 条操作记录',
    auditNone: '暂无审计日志记录。',
    notifyNote: '各类事件的站内、邮件渠道与免打扰时段在通知偏好页读取和保存。',
    exportNote: '可分别导出事实、产品、询盘、客户、流水、报价与展会线索 CSV。',
  },
  en: {
    notSet: 'Not set',
    hiddenFromRole: 'Not visible to your role',
    companyHidden:
      'The company profile is handled by workspace owners, admins and editors; your role cannot see it. Ask one of them if something needs to change.',
    open: {
      company: 'Edit Profile',
      members: 'Manage members and invites',
      audit: 'Open full audit log',
      notify: 'Manage notifications and quiet hours',
      twoFactor: 'Manage two-factor auth',
      export: 'Export data (CSV)',
      erase: 'Request account erasure',
    },
    membersHeading: 'Members',
    on: 'On',
    off: 'Off',
    codes: (n: number) => `${n} remaining`,
    noCodes: 'Not generated',
    auditLatest: 'Latest 20 entries',
    auditNone: 'No audit log entries yet.',
    notifyNote: 'In-app and email channels for each event, and your quiet hours, are read and saved on the notification preferences page.',
    exportNote: 'Download facts, products, inquiries, customers, ledger, quotes and trade show leads as separate CSV files.',
  },
} as const

export function LiveLink({ href, children, variant = 'outline' }: { href: string; children: string; variant?: 'default' | 'outline' | 'danger' }) {
  return (
    <Button asChild variant={variant} className="min-h-11 max-w-full whitespace-normal">
      <Link href={href}>{children}</Link>
    </Button>
  )
}

const CARD = 'min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const formatAt = (iso: string, locale: EnabledAdminLocale, timeZone: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso))

function Table({ caption, head, rows }: { caption: string; head: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <section aria-label={caption} className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
      <table className="w-full min-w-[560px] border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line bg-surface-muted">
            {head.map((label) => (
              <th key={label} scope="col" className="px-3 py-2.5 type-caption text-ink-muted">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((cells) => (
            <tr key={cells.join('|')}>
              {cells.map((cell, idx) => (
                <td key={head[idx]} className="px-3 py-3 type-body text-ink">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

export function LiveMembers({
  locale,
  timeZone,
  members,
  head,
}: {
  locale: EnabledAdminLocale
  timeZone: string
  members: NonNullable<SettingsOverview['members']>
  head: readonly string[]
}) {
  const t = LIVE_COPY[locale]
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-h3 text-ink">{`${t.membersHeading} (${members.rows.length} / ${members.seatLimit})`}</h2>
        <LiveLink href="/settings/members">{t.open.members}</LiveLink>
      </div>
      <Table
        caption={t.membersHeading}
        head={head}
        rows={members.rows.map((m) => [
          m.name,
          m.email,
          (ROLE_NAMES[locale] as Readonly<Record<string, string>>)[m.role] ?? m.role,
          m.lastLoginAt ? formatAt(m.lastLoginAt, locale, timeZone) : m.lastLoginHidden ? t.hiddenFromRole : t.notSet,
        ])}
      />
    </section>
  )
}

export function LiveAudit({
  locale,
  timeZone,
  events,
  heading,
  head,
}: {
  locale: EnabledAdminLocale
  timeZone: string
  events: NonNullable<SettingsOverview['audit']>
  heading: string
  head: readonly string[]
}) {
  const t = LIVE_COPY[locale]
  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-h3 text-ink">{heading}</h2>
        <LiveLink href="/settings/audit">{t.open.audit}</LiveLink>
      </div>
      {events.length ? (
        <>
          <p className="type-caption text-ink-muted">{t.auditLatest}</p>
          <Table caption={heading} head={head} rows={events.map((e) => [formatAt(e.at, locale, timeZone), e.actor, e.action, e.target])} />
        </>
      ) : (
        <p className="type-body text-ink-muted">{t.auditNone}</p>
      )}
    </section>
  )
}
