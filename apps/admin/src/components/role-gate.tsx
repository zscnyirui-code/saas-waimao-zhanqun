import type { Permission } from '@platform/core'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { memberMay } from '@/server/member-may'
import type { AdminSession } from '@/server/session'

const NOTICES = {
  website: {
    permission: 'page.edit',
    mode: 'read',
    en: ['Website', 'The website pages are handled by workspace owners, admins and editors. Ask one of them if something needs to change.'],
    zh: ['网站', '网站页面由工作区的所有者、管理员和编辑负责。需要改动请联系他们。'],
  },
  domains: {
    permission: 'domain.manage',
    mode: 'write',
    en: ['Domains', 'Only a workspace owner or admin can manage custom domains.'],
    zh: ['域名', '只有工作区所有者或管理员可以管理自定义域名。'],
  },
  content: {
    permission: 'content_plan.manage',
    mode: 'read',
    en: ['Marketing content', 'Articles, campaigns and posts are handled by workspace owners, admins and editors. Ask one of them.'],
    zh: ['营销内容', '文章、营销活动和帖子由工作区的所有者、管理员和编辑负责。请联系他们。'],
  },
  facts: {
    permission: 'fact.manage',
    mode: 'read',
    en: ['Company materials', 'Company facts, brand and glossary are handled by workspace owners, admins and editors. Ask one of them.'],
    zh: ['公司资料', '公司事实、品牌和术语由工作区的所有者、管理员和编辑负责。请联系他们。'],
  },
  audit: {
    permission: 'audit.view',
    mode: 'read',
    en: ['Audit log', 'Only a workspace owner or admin can view and export the audit log.'],
    zh: ['审计日志', '只有工作区所有者或管理员可以查看和导出审计日志。'],
  },
} as const satisfies Record<string, { permission: Permission; mode: 'read' | 'write'; en: readonly [string, string]; zh: readonly [string, string] }>

export type RoleGateKey = keyof typeof NOTICES

/** 没有这项权限的成员看到一页说明（谁能做），而不是表单和按钮。有权限时返回 null。 */
export async function roleGate(session: AdminSession, key: RoleGateKey, current: string) {
  const notice = NOTICES[key]
  if (await memberMay(session, notice.permission, notice.mode)) return null
  const [title, body] = (await getLocale()) === 'en' ? notice.en : notice.zh
  return (
    <AppShell current={current} title={title}>
      <div className="mx-auto w-full max-w-3xl space-y-3">
        <h1 className="type-h1 text-ink">{title}</h1>
        <p role="status" data-role-gate={key} className="type-body text-ink-muted">
          {body}
        </p>
      </div>
    </AppShell>
  )
}
