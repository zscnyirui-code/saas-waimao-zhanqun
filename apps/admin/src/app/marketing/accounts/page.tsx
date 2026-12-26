import { isAppError } from '@platform/core'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { platformName } from '@/lib/platform-names'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import { listSocialAccounts, type SocialAccountItem } from '@/server/social-accounts-pg'

export const dynamic = 'force-dynamic'

const COPY = {
  'zh-CN': {
    heading: '社媒账号',
    unavailable: '暂时无法连接社媒账号：本平台还没有配置发帖服务商。账号未连接前，不会发布任何帖子。',
    empty: '这个工作区还没有社媒账号。',
    forbidden: '你的角色不能查看社媒账号。请联系工作区所有者或管理员。',
    unnamed: '未命名账号',
    status: { PENDING: '待验证', ACTIVE: '可用', EXPIRING: '授权即将到期', RESTRICTED: '受限', REVOKED: '授权已撤销', DISCONNECTED: '已断开' },
  },
  en: {
    heading: 'Social accounts',
    unavailable:
      'Social accounts cannot be connected yet: no publishing provider is configured on this platform. Nothing is posted while no account is connected.',
    empty: 'This workspace has no social account.',
    forbidden: 'Your role cannot view social accounts. Ask a workspace owner or admin.',
    unnamed: 'Unnamed account',
    status: {
      PENDING: 'Pending verification',
      ACTIVE: 'Active',
      EXPIRING: 'Authorization expiring',
      RESTRICTED: 'Restricted',
      REVOKED: 'Authorization revoked',
      DISCONNECTED: 'Disconnected',
    },
  },
} as const

export default async function MarketingAccountsPage() {
  const session = await requireSession()
  const title = (await getTranslations('nav'))('marketingAccounts')
  const t = (await getLocale()) === 'en' ? COPY.en : COPY['zh-CN']
  let accounts: readonly SocialAccountItem[] | null = null
  try {
    accounts = await listSocialAccounts(await getDb(), session)
  } catch (error) {
    if (!isAppError(error) || error.code !== 'forbidden') throw error
  }
  return (
    <AppShell current="/marketing/accounts" title={title}>
      <div className="space-y-5">
        <h1 className="type-h1 text-ink">{t.heading}</h1>
        {accounts === null ? (
          <p role="alert" className="type-body text-ink-muted">
            {t.forbidden}
          </p>
        ) : (
          <>
            <p className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-2.5 type-body text-warn">{t.unavailable}</p>
            {accounts.length === 0 ? (
              <p className="type-body text-ink-muted">{t.empty}</p>
            ) : (
              <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {accounts.map((account) => (
                  <li key={account.id} className="space-y-1 rounded-[var(--radius-card)] border border-line bg-surface p-5 break-words">
                    <p className="type-body-strong text-ink">{platformName(account.platform)}</p>
                    <p className="type-body text-ink">{account.displayName ?? t.unnamed}</p>
                    <p className="type-caption text-ink-muted">{t.status[account.status]}</p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </AppShell>
  )
}
