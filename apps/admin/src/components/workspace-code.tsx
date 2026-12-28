import { makeShortCode } from '@/app/settings/verification/verification-model'
import { isValidUuid } from '@/server/api-http'

/** The one code to read out to platform support; Ops finds a workspace by it. */
export function WorkspaceCode({ tenantId, locale }: { readonly tenantId: string; readonly locale: 'en' | 'zh-CN' }) {
  if (!isValidUuid(tenantId)) return null
  return (
    <p data-workspace-code="" className="type-caption text-ink-muted [overflow-wrap:anywhere]">
      {locale === 'en' ? 'Workspace code (give it to platform support): ' : '工作区编号（联系平台客服时请提供）：'}
      <span className="font-mono text-ink select-all">{makeShortCode(tenantId.toLowerCase(), 'TNT')}</span>
    </p>
  )
}
