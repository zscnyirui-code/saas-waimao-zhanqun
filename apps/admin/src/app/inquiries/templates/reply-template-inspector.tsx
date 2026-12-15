'use client'

import Link from 'next/link'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { formatLanguageOptionLabel } from './reply-templates-filter-bar'
import { type ReplyTemplateRecord, resolvePurposeBadgeTone } from './reply-templates-model'
import type zhCN from './workbench-messages.zh-CN.json'

export interface ReplyTemplateInspectorProps {
  readonly copy: typeof zhCN
  readonly selected: ReplyTemplateRecord | null
}

export function ReplyTemplateInspector({ copy, selected }: ReplyTemplateInspectorProps) {
  return (
    <aside
      data-templates-panel="inspector"
      aria-label={copy.inspector.heading}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
        <h2 className="type-h3 text-ink">{copy.inspector.heading}</h2>
        {selected ? (
          <span
            data-inspector-field="catalog-code"
            className="inline-flex items-center rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 font-mono type-caption font-medium tabular-nums text-ink-muted"
          >
            {selected.catalogCode}
          </span>
        ) : null}
      </div>

      {selected ? (
        <div className="space-y-4">
          <dl className="space-y-3">
            <div className="space-y-1">
              <dt className="type-caption text-ink-subtle">{copy.inspector.titleLabel}</dt>
              <dd className="type-h3 text-ink [overflow-wrap:anywhere]">
                <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                  {selected.name}
                </bdi>
              </dd>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 rounded-[var(--radius-control)] bg-surface-muted p-3">
                <dt className="type-caption text-ink-subtle">{copy.inspector.purposeLabel}</dt>
                <dd data-inspector-field="purpose">
                  <span
                    className={`inline-flex items-center rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium ${resolvePurposeBadgeTone(selected.purpose)}`}
                  >
                    {copy.purposes[selected.purpose]}
                  </span>
                </dd>
              </div>

              <div className="space-y-1 rounded-[var(--radius-control)] bg-surface-muted p-3">
                <dt className="type-caption text-ink-subtle">{copy.inspector.languageLabel}</dt>
                <dd data-inspector-field="language" className="type-body-strong text-ink [overflow-wrap:anywhere]">
                  <bdi translate="no">{formatLanguageOptionLabel(selected.language, copy)}</bdi>
                </dd>
              </div>
            </div>
          </dl>

          <p className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 type-caption text-ink-muted">{copy.inspector.scopeNotice}</p>

          <div className="flex flex-col gap-2.5 pt-1">
            <Button asChild className="ui-press-primary min-h-11 w-full justify-between">
              <Link href="/inquiries" data-templates-action="handoff-inquiries" className="min-h-11">
                <span>{copy.inspector.openInquiries}</span>
                <Icon name="arrowRight" size={16} />
              </Link>
            </Button>

            <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full justify-between">
              <Link href="/inquiries/escalation" data-templates-action="handoff-escalation" className="min-h-11">
                <span>{copy.inspector.openEscalation}</span>
                <Icon name="clock" size={16} />
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 py-4">
          <p className="type-body-strong text-ink">{copy.inspector.noSelectionTitle}</p>
          <p className="type-body text-ink-muted">{copy.inspector.noSelectionDescription}</p>
          <div className="pt-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11 w-full justify-between">
              <Link href="/inquiries" data-templates-action="handoff-inquiries" className="min-h-11">
                <span>{copy.inspector.openInquiries}</span>
                <Icon name="arrowRight" size={16} />
              </Link>
            </Button>
          </div>
        </div>
      )}
    </aside>
  )
}
