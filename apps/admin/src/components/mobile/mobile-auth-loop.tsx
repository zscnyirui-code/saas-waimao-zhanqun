'use client'

import { ActionSheet } from '@/components/ui/action-sheet'
import enCopy from './messages/approval-auth.en.json'
import zhCopy from './messages/approval-auth.zh-CN.json'
import { buildMobileLoginRedirectUrl } from './mobile-return-url'

export interface MobileSessionExpiredBannerProps {
  readonly locale: string
  readonly returnPath?: string
  readonly onOpenSheet?: () => void
}

/**
 * 移动端 401 会话过期诚实重登提示条（mwg: accessibility Live Region Urgency — Critical 级 assertive）：
 * 不清空用户在途审批上下文或未提交输入，显式引导携带安全回跳参数重新登录。
 */
export function MobileSessionExpiredBanner({ locale, returnPath, onOpenSheet }: MobileSessionExpiredBannerProps) {
  const copy = (locale === 'en' ? enCopy : zhCopy).auth
  const loginHref = buildMobileLoginRedirectUrl(returnPath)

  return (
    <section
      data-mobile-auth-banner="session-expired"
      role="alert"
      aria-live="assertive"
      className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-4 text-ink shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-semibold text-danger">{copy.bannerTitle}</p>
        <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.bannerBody}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a
          data-mobile-auth-action="relogin"
          href={loginHref}
          className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
        >
          {copy.reloginAction}
        </a>
        {onOpenSheet ? (
          <button
            type="button"
            data-mobile-auth-action="open-sheet"
            onClick={onOpenSheet}
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-xs font-medium text-ink hover:bg-surface-hover"
          >
            {copy.openSheetAction}
          </button>
        ) : null}
      </div>
    </section>
  )
}

export interface MobileSessionExpiredSheetProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly locale: string
  readonly returnPath?: string
}

/**
 * 移动端 401 会话过期底部重登弹层（复用原生 <dialog> ActionSheet 原语）：
 * 支持一键跳登录页回跳，或关闭弹层留在原页面核对保留的现场内容。
 */
export function MobileSessionExpiredSheet({ open, onOpenChange, locale, returnPath }: MobileSessionExpiredSheetProps) {
  const copy = (locale === 'en' ? enCopy : zhCopy).auth
  const loginHref = buildMobileLoginRedirectUrl(returnPath)

  return (
    <ActionSheet
      open={open}
      onOpenChange={onOpenChange}
      title={copy.sheetTitle}
      description={copy.sheetDescription}
      closeLabel={copy.closeLabel}
      cancelLabel={copy.stayLabel}
    >
      <p className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn">{copy.preservedNotice}</p>
      <a
        data-mobile-auth-sheet-action="relogin"
        href={loginHref}
        className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
      >
        {copy.reloginAction}
      </a>
    </ActionSheet>
  )
}
