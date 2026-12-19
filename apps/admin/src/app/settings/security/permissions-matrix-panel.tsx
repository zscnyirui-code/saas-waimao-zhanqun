'use client'

import type { Condition, Role } from '@platform/core'
import { Button } from '@/components/ui/button'
import {
  ALL_ROLES,
  listGrantableRolePairs,
  type MatrixMark,
  type MatrixSource,
  type PermissionMatrixRow,
  type RolesDevicesMessages,
  resolveLocalizedPermissionLabel,
} from './roles-devices-model'

export interface PermissionsMatrixPanelProps {
  readonly copy: RolesDevicesMessages
  readonly matrixSource: MatrixSource
  readonly rows: readonly PermissionMatrixRow[]
  readonly loadError: boolean
  readonly onRetry: () => void
}

function renderMarkVisual(
  mark: MatrixMark,
  copy: RolesDevicesMessages['matrix'],
): { readonly symbol: string; readonly text: string; readonly badgeClass: string } {
  if (mark === 'W') {
    return {
      symbol: '✓',
      text: copy.markWrite,
      badgeClass: 'border-ok/25 bg-ok-soft text-ok',
    }
  }
  if (mark === 'R') {
    return {
      symbol: '○',
      text: copy.markRead,
      badgeClass: 'border-info/25 bg-info-soft text-info',
    }
  }
  if (mark === 'G') {
    return {
      symbol: '◈',
      text: copy.markGrantable,
      badgeClass: 'border-brand/25 bg-brand-soft text-brand-strong',
    }
  }
  return {
    symbol: '—',
    text: copy.markNone,
    badgeClass: 'border-line bg-surface-muted text-ink-muted',
  }
}

export function PermissionsMatrixPanel({ copy, matrixSource, rows, loadError, onRetry }: PermissionsMatrixPanelProps) {
  const m = copy.matrix
  const grantablePairs = listGrantableRolePairs()

  const roleLabelOf = (role: Role): string => copy.roles[role]
  const conditionLabelOf = (cond: Condition): string => copy.conditions[cond]

  return (
    <section
      data-slot="permissions-matrix-panel"
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="type-h2 text-ink">{m.heading}</h2>
            <span
              data-slot="matrix-source-badge"
              data-matrix-source={matrixSource}
              className={`inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium ${
                matrixSource === 'server' ? 'border-ok/25 bg-ok-soft text-ok' : 'border-line bg-surface-muted text-ink-muted'
              }`}
            >
              {matrixSource === 'server' ? m.sourceServerBadge : m.sourceCoreStaticBadge}
            </span>
          </div>
          <p className="text-sm leading-5 text-ink-muted [overflow-wrap:anywhere]">{m.description}</p>
        </div>
      </div>

      {matrixSource === 'core_static' && !loadError ? (
        <div role="status" className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs leading-5 text-ink-muted">
          {m.sourceCoreStaticHint}
        </div>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          data-slot="matrix-load-error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium">{m.loadErrorTitle}</p>
            <p className="text-xs text-ink-muted">{m.loadErrorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-matrix" onClick={onRetry} className="min-h-11">
            {m.retryButton}
          </Button>
        </div>
      ) : null}

      <div
        data-slot="matrix-legend"
        className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-xs"
      >
        <span className="font-medium text-ink-muted">{m.legendLabel}</span>
        {(['W', 'R', 'G', '-'] as const).map((mark) => {
          const vis = renderMarkVisual(mark, m)
          return (
            <span key={mark} className={`inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2.5 py-0.5 font-medium ${vis.badgeClass}`}>
              <span aria-hidden="true">{vis.symbol}</span>
              <span>{vis.text}</span>
            </span>
          )
        })}
      </div>

      <div data-slot="permissions-matrix-table" className="@container w-full min-w-0">
        <table className="block w-full border-collapse text-left md:table">
          <caption className="sr-only">{m.tableCaption}</caption>
          <thead className="hidden border-b border-line bg-surface-muted md:table-header-group">
            <tr>
              <th scope="col" className="px-3.5 py-3 text-xs font-medium text-ink-muted">
                {m.colPermission}
              </th>
              {ALL_ROLES.map((role) => (
                <th key={role} scope="col" className="px-2.5 py-3 text-center text-xs font-medium text-ink-muted">
                  {roleLabelOf(role)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block space-y-3 md:table-row-group md:space-y-0 md:divide-y md:divide-line">
            {rows.map((row) => {
              const permLabel = resolveLocalizedPermissionLabel(row.permission, copy, row.serverLabel)
              const conditionNotes: string[] = []
              for (const role of ALL_ROLES) {
                const conds = row.conditions[role]
                if (conds && conds.length > 0) {
                  for (const cond of conds) {
                    conditionNotes.push(`${roleLabelOf(role)}：${conditionLabelOf(cond)}`)
                  }
                }
              }

              return (
                <tr
                  key={row.permission}
                  data-slot="permission-matrix-row"
                  data-permission-key={row.permission}
                  className="block rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 md:table-row md:rounded-none md:border-0 md:bg-transparent md:p-0"
                >
                  <th scope="row" className="block pb-2 font-medium text-ink md:table-cell md:px-3.5 md:py-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{permLabel}</span>
                        <code className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs font-normal text-ink-muted">{row.permission}</code>
                      </div>
                      {conditionNotes.length > 0 ? (
                        <p className="text-xs font-normal leading-5 text-ink-muted [overflow-wrap:anywhere]">
                          {m.conditionsPrefix}
                          {conditionNotes.join('；')}
                        </p>
                      ) : null}
                    </div>
                  </th>

                  {ALL_ROLES.map((role) => {
                    const mark = row.marks[role]
                    const vis = renderMarkVisual(mark, m)
                    return (
                      <td key={role} className="flex flex-wrap items-center justify-between gap-2 py-1 text-xs md:table-cell md:px-2.5 md:py-3 md:text-center">
                        <span className="font-medium text-ink-muted md:hidden">{roleLabelOf(role)}</span>
                        <span className={`inline-flex items-center gap-1 rounded-[var(--radius-pill)] border px-2 py-0.5 font-medium ${vis.badgeClass}`}>
                          <span aria-hidden="true">{vis.symbol}</span>
                          <span>{vis.text}</span>
                        </span>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div data-slot="approver-config-r2" className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-ink">{m.approverHeading}</h3>
          <span
            data-slot="r2-open-badge"
            className="inline-flex items-center rounded-[var(--radius-pill)] border border-info/25 bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info"
          >
            {m.approverR2Badge}
          </span>
        </div>
        <p className="text-xs leading-5 text-ink-muted [overflow-wrap:anywhere]">{m.approverDescription}</p>

        {grantablePairs.length > 0 ? (
          <div className="space-y-1.5 pt-1">
            <p className="text-xs font-medium text-ink">{m.approverGrantableListLabel}</p>
            <ul className="flex flex-wrap gap-2">
              {grantablePairs.map((pair) => (
                <li
                  key={pair.role}
                  className="inline-flex flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 py-1 text-xs text-ink"
                >
                  <span className="font-medium">{roleLabelOf(pair.role)}</span>
                  <span aria-hidden="true" className="text-ink-subtle">
                    →
                  </span>
                  <span>{pair.permissions.map((perm) => resolveLocalizedPermissionLabel(perm, copy)).join(', ')}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="text-xs text-ink-muted">{m.approverReadonlyNotice}</p>
      </div>
    </section>
  )
}
