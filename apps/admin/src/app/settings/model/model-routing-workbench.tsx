'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useMemo, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DomesticConsentGateCard } from './domestic-consent-gate-card'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildModelRoutingOverview,
  type DomesticConsentViewInput,
  type ModelTaskKey,
  PRICE_SCHEDULE_VERSIONS,
  type PresetKey,
  type PriceScheduleRow,
  type PriceScheduleVersion,
} from './model-routing-overview-model'
import { SupplierQualificationCards } from './supplier-qualification-cards'

export interface ModelRoutingWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialConsent?: DomesticConsentViewInput
  readonly initialPreset?: PresetKey
  readonly initialScheduleVersion?: PriceScheduleVersion
  readonly restrictedVendorEligible?: boolean
  readonly liveGatewayConnected?: boolean
}

function admissionBadgeStyle(status: PriceScheduleRow['admissionStatus']): string {
  switch (status) {
    case 'AVAILABLE':
      return 'bg-ok-soft text-ok border-ok/30'
    case 'CONSENT_LOCKED':
    case 'ELIGIBILITY_LOCKED':
    case 'SANDBOX_ONLY':
      return 'bg-warn-soft text-warn border-warn/30'
    case 'HARD_BLOCKED':
      return 'bg-danger-soft text-danger border-danger/30'
  }
}

export function ModelRoutingWorkbench({
  locale,
  initialConsent,
  initialPreset = 'standard',
  initialScheduleVersion = '2026-Q4.v2',
  restrictedVendorEligible = false,
  liveGatewayConnected = false,
}: ModelRoutingWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const [activePreset, setActivePreset] = useState<PresetKey>(initialPreset)
  const [scheduleVersion, setScheduleVersion] = useState<PriceScheduleVersion>(initialScheduleVersion)
  const [domesticPreviewTasks, setDomesticPreviewTasks] = useState<ReadonlySet<ModelTaskKey>>(() => new Set())

  const snapshot = useMemo(
    () =>
      buildModelRoutingOverview({
        scheduleVersion,
        preset: activePreset,
        consent: initialConsent,
        restrictedVendorEligible,
        domesticPreviewTasks,
      }),
    [scheduleVersion, activePreset, initialConsent, restrictedVendorEligible, domesticPreviewTasks],
  )

  const highPresetEval = useMemo(
    () =>
      buildModelRoutingOverview({
        scheduleVersion,
        preset: 'high',
        consent: initialConsent,
        restrictedVendorEligible,
      }),
    [scheduleVersion, initialConsent, restrictedVendorEligible],
  )

  function toggleDomesticPreview(taskKey: ModelTaskKey) {
    if (!snapshot.domesticRoutingAllowed) return
    setDomesticPreviewTasks((prev) => {
      const next = new Set(prev)
      if (next.has(taskKey)) next.delete(taskKey)
      else next.add(taskKey)
      return next
    })
  }

  const hasNofallTask = snapshot.tasks.some((t) => t.fallbackStatus === 'NOFALL')

  return (
    <div className="min-w-0 space-y-6">
      {/* 实时模型网关密钥未接入诚实提示（只读登记表模式，温和 role="note"） */}
      {!liveGatewayConnected ? (
        <div
          role="note"
          data-testid="readonly-gateway-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-info">
            <Icon name="clock" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-info/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-info">
                {copy.readonlyBanner.badge}
              </span>
              <p className="type-body-strong text-ink">{copy.readonlyBanner.title}</p>
            </div>
            <p className="type-body text-ink-muted">{copy.readonlyBanner.description}</p>
          </div>
        </div>
      ) : null}

      {/* 境内数据处理同意书门禁卡 */}
      <DomesticConsentGateCard consent={snapshot.consent} copy={copy} liveGatewayConnected={liveGatewayConnected} />

      {/* 七类任务模型路由只读总览矩阵 */}
      <section
        data-testid="task-routing-matrix"
        aria-labelledby="task-routing-matrix-heading"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <h2 id="task-routing-matrix-heading" className="type-h2 text-ink">
            {copy.taskMatrix.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.taskMatrix.sectionSubtitle}</p>
        </div>

        {hasNofallTask ? (
          <div
            role="note"
            data-testid="nofall-human-handoff-banner"
            className="flex items-start gap-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5"
          >
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
              <Icon name="alertTriangle" size={18} />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <p className="type-body-strong text-warn">{copy.taskMatrix.nofallBannerTitle}</p>
              <p className="type-body text-ink">{copy.taskMatrix.nofallBannerDesc}</p>
            </div>
          </div>
        ) : null}

        <section
          aria-labelledby="task-routing-table-caption"
          className="min-w-0 max-w-full overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface"
        >
          <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
            <caption id="task-routing-table-caption" className="sr-only">
              {copy.taskMatrix.tableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-semibold text-ink-muted">
              <tr>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.task}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.modelAndTier}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.residency}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.unitPrice}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.fallback}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.taskMatrix.columns.domesticOption}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {snapshot.tasks.map((row) => {
                const taskCopy = copy.taskMatrix.tasks[row.taskKey]
                const residencyLabel = copy.taskMatrix.residency[row.residency]
                const billingUnitLabel = copy.taskMatrix.billingUnits[row.billingUnitKey]
                const tierLabel = copy.taskMatrix.tiers[row.tierKey]

                return (
                  <tr key={row.taskKey} data-task-row={row.taskKey} className="align-top hover:bg-surface-hover">
                    <th scope="row" className="px-3.5 py-3.5 font-medium text-ink">
                      <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                        <p className="type-body-strong text-ink">{taskCopy.name}</p>
                        <p className="type-caption font-normal text-ink-muted">{taskCopy.desc}</p>
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {row.requiresPiiRedaction ? (
                            <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
                              {copy.taskMatrix.dataHandling.redactedPersonal}
                            </span>
                          ) : (
                            <span className="inline-flex items-center rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">
                              {copy.taskMatrix.dataHandling.internalScoped}
                            </span>
                          )}
                          {row.minEvalScore !== null ? (
                            <span className="inline-flex items-center rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">
                              {copy.taskMatrix.dataHandling.minEval90}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </th>

                    <td className="px-3.5 py-3.5">
                      <div className="min-w-0 space-y-1">
                        <p className="font-mono text-xs font-semibold text-ink">{row.primaryModelLabel}</p>
                        <span
                          data-task-tier={row.tierKey}
                          className="inline-flex items-center rounded-[var(--radius-control)] bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted"
                        >
                          {tierLabel}
                        </span>
                      </div>
                    </td>

                    <td className="px-3.5 py-3.5">
                      <span
                        data-residency={row.residency}
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                          row.residency === 'DOMESTIC' ? 'border-brand bg-brand-soft text-brand' : 'border-ok/30 bg-ok-soft text-ok'
                        }`}
                      >
                        {residencyLabel}
                      </span>
                    </td>

                    <td className="px-3.5 py-3.5">
                      <div data-unit-price={row.formattedUnitPrice} className="space-y-0.5">
                        <p className="font-mono text-xs font-semibold text-ink">{row.formattedUnitPrice}</p>
                        <p className="type-caption text-ink-subtle">{billingUnitLabel}</p>
                      </div>
                    </td>

                    <td className="px-3.5 py-3.5" data-fallback-status={row.fallbackStatus}>
                      {row.fallbackStatus === 'ELIGIBLE_FALLBACK' && row.fallbackModelLabel ? (
                        <div className="space-y-0.5">
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-ok">
                            <Icon name="check" size={14} />
                            {copy.taskMatrix.fallback.eligiblePrefix}
                          </span>
                          <p className="font-mono text-xs text-ink">{row.fallbackModelLabel}</p>
                        </div>
                      ) : (
                        <div data-nofall-handoff="true" className="space-y-1">
                          <span className="inline-flex items-center gap-1 rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                            <Icon name="alertTriangle" size={13} />
                            {copy.taskMatrix.fallback.nofallBadge}
                          </span>
                          <p className="type-caption text-ink-muted">{copy.taskMatrix.fallback.nofallDetail}</p>
                        </div>
                      )}
                    </td>

                    <td className="px-3.5 py-3.5">
                      <div className="flex flex-col items-start gap-1.5">
                        <Button
                          type="button"
                          variant={row.usingDomesticPreview ? 'default' : 'outline'}
                          size="sm"
                          data-domestic-option={row.taskKey}
                          disabled={row.domesticCandidateBlocked}
                          aria-disabled={row.domesticCandidateBlocked ? 'true' : 'false'}
                          aria-pressed={row.usingDomesticPreview}
                          onClick={() => toggleDomesticPreview(row.taskKey)}
                          className="min-h-11"
                        >
                          {row.domesticCandidateBlocked
                            ? copy.taskMatrix.domesticControl.blockedLabel
                            : row.usingDomesticPreview
                              ? copy.taskMatrix.domesticControl.usingDomesticPreview
                              : `${copy.taskMatrix.domesticControl.previewDomestic} (${row.domesticCandidateLabel})`}
                        </Button>
                        {row.domesticCandidateBlocked ? (
                          <a
                            href="#domestic-consent-gate"
                            data-action-link="true"
                            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] px-2 text-xs font-medium text-brand underline-offset-4 hover:underline"
                          >
                            {copy.taskMatrix.domesticControl.jumpToConsent}
                          </a>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      </section>

      {/* 预设二选一对比预览（标准 vs 高质量） */}
      <section
        data-testid="preset-comparison-section"
        aria-labelledby="preset-comparison-heading"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
          <h2 id="preset-comparison-heading" className="type-h2 text-ink">
            {copy.presets.sectionTitle}
          </h2>
          <p className="type-body text-ink-muted">{copy.presets.sectionSubtitle}</p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {(['standard', 'high'] as const).map((presetKey) => {
            const item = copy.presets.items[presetKey]
            const isActivePreview = activePreset === presetKey
            const blockedReasons = presetKey === 'high' ? highPresetEval.presetBlockedReasons : []

            return (
              <article
                key={presetKey}
                data-preset-card={presetKey}
                className={`flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border p-4 [overflow-wrap:anywhere] ${
                  isActivePreview ? 'border-brand bg-brand-soft' : 'border-line bg-surface-muted'
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                      {item.badge}
                    </span>
                    {isActivePreview ? (
                      <span className="inline-flex items-center rounded-full bg-brand px-2.5 py-0.5 text-xs font-medium text-on-brand">
                        {copy.presets.activePreviewBadge}
                      </span>
                    ) : null}
                  </div>

                  <h3 className="type-h3 text-ink">{item.name}</h3>
                  <p className="type-body text-ink">{item.summary}</p>
                  <p className="type-caption text-ink-muted">{item.highlights}</p>

                  {blockedReasons.length > 0 ? (
                    <div
                      data-preset-blocked-reason={blockedReasons.join(',')}
                      className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3"
                    >
                      <p className="type-caption font-semibold text-warn">{copy.presets.blockedTitle}</p>
                      {blockedReasons.map((reason) => (
                        <p key={reason} className="type-caption text-ink">
                          {copy.presets.blockedReasons[reason]}
                        </p>
                      ))}
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                  <Button
                    type="button"
                    variant={isActivePreview ? 'default' : 'outline'}
                    data-preset-preview={presetKey}
                    aria-pressed={isActivePreview}
                    onClick={() => setActivePreset(presetKey)}
                    className="min-h-11"
                  >
                    {isActivePreview ? copy.presets.previewingBtn : copy.presets.switchPreviewBtn}
                  </Button>
                  <span className="type-caption text-ink-subtle">{copy.presets.readonlySaveHint}</span>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* 版本化模型端点价目表 */}
      <section
        data-testid="price-schedule-section"
        data-schedule-version={snapshot.scheduleVersion}
        aria-labelledby="price-schedule-heading"
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 id="price-schedule-heading" className="type-h2 text-ink">
              {copy.priceSchedule.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted">{copy.priceSchedule.sectionSubtitle}</p>
            <p className="type-caption text-ink-subtle">
              {copy.priceSchedule.effectiveDateLabel}: <span className="font-mono text-ink">{snapshot.scheduleEffectiveDate}</span>
            </p>
          </div>

          <fieldset className="flex flex-wrap items-center gap-2" aria-label={copy.priceSchedule.versionSwitcherLabel}>
            {PRICE_SCHEDULE_VERSIONS.map((ver) => {
              const selected = ver === snapshot.scheduleVersion
              return (
                <Button
                  key={ver}
                  type="button"
                  variant={selected ? 'default' : 'outline'}
                  data-schedule-switch={ver}
                  aria-pressed={selected}
                  onClick={() => setScheduleVersion(ver)}
                  className="min-h-11"
                >
                  {copy.priceSchedule.versions[ver]}
                </Button>
              )
            })}
          </fieldset>
        </div>

        <section
          aria-labelledby="price-schedule-table-caption"
          className="min-w-0 max-w-full overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface"
        >
          <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
            <caption id="price-schedule-table-caption" className="sr-only">
              {copy.priceSchedule.tableCaption}
            </caption>
            <thead className="border-b border-line bg-surface-muted text-xs font-semibold text-ink-muted">
              <tr>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.endpoint}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.residency}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.qualification}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.primaryPrice}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.outputPrice}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.cachedPrice}
                </th>
                <th scope="col" className="px-3.5 py-3">
                  {copy.priceSchedule.columns.status}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {snapshot.priceRows.map((pRow) => (
                <tr key={pRow.key} className="align-middle hover:bg-surface-hover">
                  <th scope="row" className="px-3.5 py-3 font-medium text-ink">
                    <div className="space-y-0.5">
                      <p className="font-mono text-xs font-semibold text-ink">{pRow.modelLabel}</p>
                      <p className="font-mono text-xs font-normal text-ink-subtle">{pRow.provider}</p>
                    </div>
                  </th>
                  <td className="px-3.5 py-3 text-xs text-ink">
                    {copy.taskMatrix.residency[pRow.residency]} ({pRow.dataRegion})
                  </td>
                  <td className="px-3.5 py-3 font-mono text-xs font-semibold text-ink">Class {pRow.qualificationTier}</td>
                  <td className="px-3.5 py-3">
                    <span data-price-cell={pRow.key} className="font-mono text-xs font-semibold text-ink">
                      {pRow.formattedPrimaryPrice}
                    </span>
                    <span className="block type-caption text-ink-subtle">{copy.taskMatrix.billingUnits[pRow.billingUnitKey]}</span>
                  </td>
                  <td className="px-3.5 py-3 font-mono text-xs text-ink">
                    {pRow.formattedOutputPrice ? (
                      <span data-price-cell={`${pRow.key}:out`}>{pRow.formattedOutputPrice}</span>
                    ) : (
                      <span className="text-ink-subtle">{copy.priceSchedule.notApplicable}</span>
                    )}
                  </td>
                  <td className="px-3.5 py-3 font-mono text-xs text-ink">
                    {pRow.formattedCachedPrice ? (
                      <span data-price-cell={`${pRow.key}:cache`}>{pRow.formattedCachedPrice}</span>
                    ) : (
                      <span className="text-ink-subtle">{copy.priceSchedule.notApplicable}</span>
                    )}
                  </td>
                  <td className="px-3.5 py-3">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${admissionBadgeStyle(pRow.admissionStatus)}`}
                    >
                      {copy.priceSchedule.statuses[pRow.admissionStatus]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </section>

      {/* 供应商数据处理资格 A–D 四类说明卡 */}
      <SupplierQualificationCards copy={copy} />
    </div>
  )
}
