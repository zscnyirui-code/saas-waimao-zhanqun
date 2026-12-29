import type { Permission } from '@platform/core'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { memberMay } from '@/server/member-may'
import type { AdminSession } from '@/server/session'

const NOTICES = {
  inquiries: {
    permission: 'inquiry.view',
    mode: 'read',
    en: ['Inquiries', 'Your role cannot see inquiries. Workspace owners, admins and sales handle them. Ask one of them.'],
    zh: ['询盘', '你的角色无权查看询盘。询盘由工作区的所有者、管理员和业务处理，请联系他们。'],
  },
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
  cardScan: {
    permission: 'inquiry.reply',
    mode: 'write',
    en: ['Business card scan', 'Workspace owners, admins and sales add customers. Ask one of them.'],
    zh: ['名片识别', '客户由工作区的所有者、管理员和业务添加。请联系他们。'],
  },
  contacts: {
    permission: 'inquiry.reply',
    mode: 'write',
    en: ['Contact import', 'Contacts are imported by workspace owners, admins and sales who can see every customer. Ask one of them.'],
    zh: ['导入联系人', '联系人由工作区的所有者、管理员和可查看全部客户的业务导入。请联系他们。'],
  },
  attributes: {
    permission: 'fact.manage',
    mode: 'write',
    en: ['Custom attributes', 'Custom attributes are defined by workspace owners, admins and editors. Ask one of them.'],
    zh: ['自定义属性', '自定义属性由工作区的所有者、管理员和编辑定义。请联系他们。'],
  },
  products: {
    permission: 'product.manage',
    mode: 'read',
    en: ['Products', 'Products are handled by workspace owners, admins, editors and sales. Ask one of them.'],
    zh: ['商品', '商品由工作区的所有者、管理员、编辑和业务负责。请联系他们。'],
  },
  upload: {
    permission: 'product.manage',
    mode: 'write',
    en: ['Upload files', 'Files are uploaded by workspace owners, admins and editors. Ask one of them.'],
    zh: ['上传素材', '素材由工作区的所有者、管理员和编辑上传。请联系他们。'],
  },
} as const satisfies Record<string, { permission: Permission; mode: 'read' | 'write'; en: readonly [string, string]; zh: readonly [string, string] }>

export type RoleGateKey = keyof typeof NOTICES

/** 没有这项权限的成员看到一页说明（谁能做），而不是表单和按钮。有权限时返回 null。 */
export async function roleGate(session: AdminSession, key: RoleGateKey, current: string, allowed?: boolean) {
  const notice = NOTICES[key]
  if (allowed ?? (await memberMay(session, notice.permission, notice.mode))) return null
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
