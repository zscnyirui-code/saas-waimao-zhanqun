'use client'

import { isRole, type Permission, type Role } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  isPermissionGrantableForRole,
  redactRawUuid,
  resolveLocalizedPermissionLabel,
  resolveRequiredApproverTarget,
  sanitizeInternalBackHref,
} from './roles-devices-model'

export interface ForbiddenStateCardProps {
  readonly locale: EnabledAdminLocale
  readonly missingPermission: Permission | string
  readonly missingPermissionLabel?: string
  readonly actorRole?: Role | null
  readonly scope?: 'page' | 'action'
  readonly backHref?: string
  readonly backLabel?: string
  readonly onRetry?: () => void
  readonly className?: string
}

/**
 * 全局可复用无权说明组件（支持页面级 scope="page" 与动作/面板级 scope="action"）：
 * - 明确展示缺失的具体权限名称与技术标识；
 * - 明确展示当前登录成员角色；
 * - 根据 @platform/core 权威矩阵自动推导应联系“工作区所有者”或“工作区所有者或管理员”（并识别 G 可单独授权项）；
 * - 提供经开放重定向清洗的安全站内返回入口（min-h-11）。
 */
export function ForbiddenStateCard({
  locale,
  missingPermission,
  missingPermissionLabel,
  actorRole = null,
  scope = 'action',
  backHref = '/settings',
  backLabel,
  onRetry,
  className,
}: ForbiddenStateCardProps) {
  const headingId = useId()
  const copy = locale === 'en' ? enMessages : zhMessages
  const f = copy.forbidden

  const safePermissionCode = redactRawUuid(missingPermission.trim() || 'member.manage', 'PRM')
  const resolvedPermissionTitle = missingPermissionLabel?.trim()
    ? redactRawUuid(missingPermissionLabel.trim(), 'PRM')
    : resolveLocalizedPermissionLabel(safePermissionCode, copy)

  const normalizedRole: Role | null = actorRole && isRole(actorRole) ? actorRole : null
  const roleDisplay = normalizedRole ? copy.roles[normalizedRole] : copy.roles.UNASSIGNED

  const approverTarget = resolveRequiredApproverTarget(safePermissionCode)
  const contactText = approverTarget === 'OWNER_ONLY' ? f.contactOwnerOnly : f.contactOwnerOrAdmin
  const grantable = isPermissionGrantableForRole(safePermissionCode, normalizedRole)

  const safeBackHref = sanitizeInternalBackHref(backHref, '/settings')
  const resolvedBackLabel = backLabel?.trim() ? redactRawUuid(backLabel.trim(), 'NAV') : f.defaultBackLabel
  const HeadingTag = scope === 'page' ? 'h2' : 'h3'

  return (
    <div
      data-slot="forbidden-state-card"
      data-forbidden-scope={scope}
      role="status"
      aria-labelledby={headingId}
      className={cn('space-y-4 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft/45 p-4 text-ink shadow-[var(--shadow-card)] md:p-5', className)}
    >
      <div className="space-y-1.5">
        <HeadingTag id={headingId} className="type-h2 text-ink">
          {scope === 'page' ? f.pageHeading : f.actionHeading}
        </HeadingTag>
        <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{f.description}</p>
      </div>

      <dl className="grid gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5 text-sm sm:grid-cols-2">
        <div data-slot="forbidden-missing-permission" className="min-w-0 space-y-1">
          <dt className="text-xs font-medium text-ink-muted">{f.missingPermissionLabel}</dt>
          <dd className="flex flex-wrap items-center gap-2 font-medium text-ink">
            <span className="[overflow-wrap:anywhere]">{resolvedPermissionTitle}</span>
            <code className="rounded bg-surface-muted px-2 py-0.5 font-mono text-xs text-ink-muted">{safePermissionCode}</code>
          </dd>
        </div>

        <div data-slot="forbidden-actor-role" className="min-w-0 space-y-1">
          <dt className="text-xs font-medium text-ink-muted">{f.currentRoleLabel}</dt>
          <dd>
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
              {roleDisplay}
            </span>
          </dd>
        </div>

        <div data-slot="forbidden-contact-admin" className="min-w-0 space-y-1 sm:col-span-2">
          <dt className="text-xs font-medium text-ink-muted">{f.contactAdminLabel}</dt>
          <dd className="space-y-1 text-sm leading-5 text-ink [overflow-wrap:anywhere]">
            <p>{contactText}</p>
            {grantable ? <p className="text-xs text-ink-muted">{f.grantableHint}</p> : null}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href={safeBackHref} data-slot="forbidden-safe-back">
            {resolvedBackLabel}
          </Link>
        </Button>

        {onRetry ? (
          <Button type="button" variant="outline" data-action="forbidden-retry" onClick={onRetry} className="min-h-11">
            {f.retryButton}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
