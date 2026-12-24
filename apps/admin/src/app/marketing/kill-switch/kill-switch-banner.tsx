'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { killSwitchCopy } from './kill-switch-copy'
import type { KillSwitchScope } from './kill-switch-model'

export interface KillSwitchStatusBannerProps {
  /** Server-backed page: name and count only what the switch stops. */
  readonly live?: boolean
  readonly locale: EnabledAdminLocale
  readonly paused: boolean
  readonly activeScope: KillSwitchScope | null
  readonly pausedAtFormatted?: string | null
  readonly frozenTotalCount?: number
  readonly canManage: boolean
  readonly busy?: boolean
  readonly onRequestResume: () => void
}

/**
 * 可复用的顶栏常驻「自动化已暂停」状态横幅组件：
 * - 仅在服务端权威状态处于已暂停（social_dispatch 或 all_automation）时渲染；
 * - 点击「恢复运行」快捷按钮严禁直接发恢复请求，仅触发上层打开原生 <dialog> 二次确认模态框；
 * - 只读成员（viewer / 403）隐藏恢复写操作按钮，展示只读标识。
 */
export function KillSwitchStatusBanner({
  live = false,
  locale,
  paused,
  activeScope,
  pausedAtFormatted,
  frozenTotalCount,
  canManage,
  busy = false,
  onRequestResume,
}: KillSwitchStatusBannerProps) {
  if (!paused || !activeScope) {
    return null
  }

  const copy = killSwitchCopy(locale, live)
  const scopeTitle = copy.scopeSection.options[activeScope].title

  return (
    <aside
      data-kill-switch-banner="active"
      data-paused-scope={activeScope}
      aria-label={copy.banner.regionLabel}
      className="w-full min-w-0 rounded-[var(--radius-card)] border border-warn/40 bg-warn-soft p-4 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span aria-hidden="true" className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface text-warn">
            <Icon name="alertTriangle" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong font-semibold text-warn">
              {copy.banner.pausedHeadingPrefix}
              {scopeTitle}
              {copy.banner.pausedHeadingSuffix}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink">
              {typeof frozenTotalCount === 'number' ? (
                <span>
                  {copy.banner.frozenCountPrefix}
                  <strong className="font-semibold">{frozenTotalCount}</strong> {copy.banner.frozenCountUnit}
                </span>
              ) : null}
              {pausedAtFormatted ? (
                <span>
                  {copy.banner.pausedTimePrefix}
                  <span className="font-mono">{pausedAtFormatted}</span>
                </span>
              ) : null}
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.banner.buyerSafetyNote}</p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {canManage ? (
            <Button
              type="button"
              variant="outline"
              data-action="open-resume-from-banner"
              disabled={busy}
              onClick={onRequestResume}
              className="ui-press-outline min-h-11 w-full border-warn/40 bg-surface text-ink hover:bg-surface-hover sm:w-auto"
            >
              {copy.banner.resumeCta}
            </Button>
          ) : (
            <span
              data-banner-readonly="true"
              className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted"
            >
              {copy.banner.readOnlyBadge}
            </span>
          )}
        </div>
      </div>
    </aside>
  )
}
