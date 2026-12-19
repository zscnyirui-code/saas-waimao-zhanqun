'use client'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { type AiConsentSnapshot, type MemberConfirmationState, summarizeMemberConfirmations } from './ai-consent-model'
import type { AiConsentCopy } from './consent-reader-card'

const MEMBER_STATE_BADGE: Record<MemberConfirmationState, string> = {
  CONFIRMED_V13: 'bg-ok-soft text-ok border border-ok/25',
  OUTDATED_V12: 'bg-warn-soft text-warn border border-warn/25',
  PENDING: 'bg-surface-muted text-ink-muted border border-line',
}

export interface VersionDiffMemberPanelProps {
  readonly copy: AiConsentCopy
  readonly snapshot: AiConsentSnapshot
  readonly onConfirmMember: (memberCode: string) => void
}

export function VersionDiffMemberPanel({ copy, snapshot, onConfirmMember }: VersionDiffMemberPanelProps) {
  const summary = summarizeMemberConfirmations(snapshot.members)
  const progressValueText = copy.memberProgress.progressValueTemplate
    .replace('{confirmed}', String(summary.confirmedCount))
    .replace('{total}', String(summary.totalCount))
    .replace('{percent}', String(summary.percent))

  return (
    <div className="space-y-6">
      <section
        data-section="version-diff"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.versionDiff.heading}</h2>
          <p className="text-sm text-ink-muted">{copy.versionDiff.subtitle}</p>
        </div>

        <div className="space-y-3">
          {snapshot.diffClauses.map((clause) => {
            const clauseCopy = copy.versionDiff.clauses[clause.id]
            return (
              <article key={clause.id} data-diff-clause={clause.id} className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">{clauseCopy.title}</h3>
                  <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                    {copy.versionDiff.changeKinds[clause.changeKind]}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 text-xs leading-relaxed md:grid-cols-2">
                  <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3">
                    <p className="font-semibold text-ink-muted">{copy.versionDiff.colPrevious}</p>
                    <p className="mt-1 text-ink-muted">{clauseCopy.previous}</p>
                  </div>
                  <div className="rounded-[var(--radius-control)] border border-brand/25 bg-surface p-3">
                    <p className="font-semibold text-brand">{copy.versionDiff.colCurrent}</p>
                    <p className="mt-1 text-ink">{clauseCopy.current}</p>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      <section
        data-section="member-progress"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
      >
        <div className="space-y-1">
          <h2 className="type-h2 text-ink">{copy.memberProgress.heading}</h2>
          <p className="text-sm text-ink-muted">{copy.memberProgress.subtitle}</p>
        </div>

        <Progress
          state={summary.isComplete ? 'complete' : 'active'}
          value={summary.confirmedCount}
          max={summary.totalCount > 0 ? summary.totalCount : 1}
          label={copy.memberProgress.progressLabel}
          valueText={progressValueText}
          hint={copy.memberProgress.progressHint}
        />

        <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line bg-canvas">
          {snapshot.members.map((member) => {
            const isConfirmed = member.confirmationState === 'CONFIRMED_V13'
            return (
              <li key={member.code} data-member-code={member.code} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">{member.displayName}</span>
                    <span className="rounded bg-surface px-2 py-0.5 text-xs text-ink-muted">{copy.memberProgress.roles[member.role]}</span>
                    <span className="font-mono text-xs text-ink-subtle">{member.code}</span>
                  </div>
                  <div>
                    <span
                      className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${MEMBER_STATE_BADGE[member.confirmationState]}`}
                    >
                      {copy.memberProgress.states[member.confirmationState]}
                    </span>
                  </div>
                </div>

                {isConfirmed ? (
                  <span className="text-xs font-medium text-ok">{copy.memberProgress.confirmedBadge}</span>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-action="confirm-member-v13"
                    disabled={snapshot.status !== 'SIGNED'}
                    onClick={() => onConfirmMember(member.code)}
                    className="ui-press-outline min-h-11"
                  >
                    {copy.memberProgress.confirmMemberButton}
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
