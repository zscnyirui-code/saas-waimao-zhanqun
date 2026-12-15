'use client'

// DSN-AUTO（A6）：外贸自动化配方库与「触发条件 → 执行动作 → 授权与安全范围」三栏可视化流程画布。
// 遵循 Tokens v2、7 档文字样式与 MWG switch / forms / accessibility / form-factor-adaptation 规范，与顶部 Kill Switch 联动。
import Link from 'next/link'
import { useId, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const RECIPE_IDS = ['inquirySla', 'expoCountdown', 'certExpiry'] as const
export type RecipeId = (typeof RECIPE_IDS)[number]

interface RecipeMeta {
  readonly defaultEnabled: boolean
  readonly defaultThreshold: number
  readonly options: readonly number[]
  readonly unitKey: 'unitHours' | 'unitDays'
  readonly href: string
}

const RECIPE_META: Record<RecipeId, RecipeMeta> = {
  inquirySla: {
    defaultEnabled: true,
    defaultThreshold: 2,
    options: [1, 2, 4, 8],
    unitKey: 'unitHours',
    href: '/inquiries/escalation',
  },
  expoCountdown: {
    defaultEnabled: true,
    defaultThreshold: 14,
    options: [7, 14, 21, 30],
    unitKey: 'unitDays',
    href: '/marketing/grants',
  },
  certExpiry: {
    defaultEnabled: true,
    defaultThreshold: 30,
    options: [15, 30, 45, 60],
    unitKey: 'unitDays',
    href: '/facts',
  },
}

interface RecipeRuntimeState {
  readonly enabled: boolean
  readonly threshold: number
}

function formatThreshold(template: string, value: number): string {
  return template.replaceAll('{value}', String(value))
}

export interface AutomationRecipeCanvasProps {
  readonly locale: string
  readonly globalPaused?: boolean
}

export function AutomationRecipeCanvas({ locale, globalPaused = false }: AutomationRecipeCanvasProps) {
  const copy = locale === 'en' ? en : zhCN
  const t = copy.recipesSection

  const [selectedId, setSelectedId] = useState<RecipeId>('inquirySla')
  const [recipesState, setRecipesState] = useState<Record<RecipeId, RecipeRuntimeState>>(() => ({
    inquirySla: { enabled: RECIPE_META.inquirySla.defaultEnabled, threshold: RECIPE_META.inquirySla.defaultThreshold },
    expoCountdown: { enabled: RECIPE_META.expoCountdown.defaultEnabled, threshold: RECIPE_META.expoCountdown.defaultThreshold },
    certExpiry: { enabled: RECIPE_META.certExpiry.defaultEnabled, threshold: RECIPE_META.certExpiry.defaultThreshold },
  }))

  const sectionHeadingId = useId()
  const canvasHeadingId = useId()
  const thresholdSelectId = useId()

  const selectedMeta = RECIPE_META[selectedId]
  const selectedState = recipesState[selectedId]
  const selectedCopy = t.recipes[selectedId]

  function handleToggleRecipe(id: RecipeId, nextEnabled: boolean) {
    if (globalPaused) return
    setRecipesState((prev) => ({
      ...prev,
      [id]: { ...prev[id], enabled: nextEnabled },
    }))
  }

  function handleThresholdChange(id: RecipeId, nextThreshold: number) {
    if (globalPaused || Number.isNaN(nextThreshold)) return
    setRecipesState((prev) => ({
      ...prev,
      [id]: { ...prev[id], threshold: nextThreshold },
    }))
  }

  function resolveStatus(id: RecipeId): 'active' | 'disabled' | 'paused_global' {
    const item = recipesState[id]
    if (!item.enabled) return 'disabled'
    return globalPaused ? 'paused_global' : 'active'
  }

  return (
    <section aria-labelledby={sectionHeadingId} data-automation-recipes="" data-global-paused={globalPaused ? 'true' : 'false'} className="space-y-5">
      <div className="space-y-1">
        <h2 id={sectionHeadingId} className="type-h2 text-ink">
          {t.heading}
        </h2>
        <p className="type-body text-ink-muted">{t.subheading}</p>
      </div>

      {globalPaused ? (
        <div
          role="status"
          data-recipes-global-pause-banner=""
          className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft px-4 py-3 type-caption font-medium text-warn"
        >
          {t.globalPausedNotice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {RECIPE_IDS.map((id) => {
          const itemCopy = t.recipes[id]
          const itemState = recipesState[id]
          const isSelected = selectedId === id
          const status = resolveStatus(id)

          const statusLabel = status === 'paused_global' ? t.statusPausedGlobal : status === 'active' ? t.statusActive : t.statusDisabled

          const statusBadgeClass =
            status === 'paused_global' ? 'bg-warn-soft text-warn' : status === 'active' ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'

          return (
            <article
              key={id}
              data-recipe-card={id}
              data-recipe-selected={isSelected ? 'true' : 'false'}
              data-recipe-status={status}
              className={cn(
                'ui-interactive flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border bg-surface p-5 shadow-[var(--shadow-card)]',
                isSelected ? 'border-brand ring-2 ring-brand/20' : 'border-line',
              )}
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
                    {itemCopy.tag}
                  </span>
                  <span className={cn('inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 type-caption font-medium', statusBadgeClass)}>{statusLabel}</span>
                </div>

                <div className="space-y-1.5">
                  <h3 className="type-h3 text-ink">{itemCopy.title}</h3>
                  <p className="type-body text-ink-muted">{formatThreshold(itemCopy.cardSummary, itemState.threshold)}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                <Switch
                  data-recipe-toggle={id}
                  checked={itemState.enabled}
                  disabled={globalPaused}
                  aria-label={`${t.toggleAriaPrefix}${itemCopy.title}`}
                  onCheckedChange={(checked) => handleToggleRecipe(id, checked)}
                />

                <Button
                  type="button"
                  variant={isSelected ? 'default' : 'outline'}
                  size="sm"
                  data-recipe-select={id}
                  aria-pressed={isSelected}
                  className="min-h-11 px-3.5"
                  onClick={() => setSelectedId(id)}
                >
                  {isSelected ? t.selectBtnActive : t.selectBtnIdle}
                </Button>
              </div>
            </article>
          )
        })}
      </div>

      <article
        aria-labelledby={canvasHeadingId}
        data-flow-canvas=""
        data-canvas-recipe={selectedId}
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id={canvasHeadingId} className="type-h3 text-ink">
                {t.canvasHeading}
              </h3>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 type-caption font-medium text-brand">
                {selectedCopy.title}
              </span>
            </div>
            <p className="type-caption text-ink-muted">{t.canvasSubheading}</p>
          </div>

          <Switch
            data-canvas-recipe-toggle=""
            checked={selectedState.enabled}
            disabled={globalPaused}
            label={t.canvasSwitchLabel}
            onCheckedChange={(checked) => handleToggleRecipe(selectedId, checked)}
          />
        </div>

        <ol className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <li
            data-flow-column="trigger"
            className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 type-caption font-medium text-brand">
                  <Icon name="clock" size={14} />
                  {t.columns.triggerStep}
                </span>
                <Icon name="arrowRight" size={16} className="hidden text-ink-subtle lg:inline-block" />
              </div>
              <p className="type-body-strong text-ink">{formatThreshold(selectedCopy.triggerTitle, selectedState.threshold)}</p>
              <p className="type-caption text-ink-muted">{selectedCopy.triggerDesc}</p>
            </div>

            <div className="space-y-1.5 border-t border-line pt-3">
              <label htmlFor={thresholdSelectId} className="type-caption block font-medium text-ink">
                {t.thresholdLabel}
              </label>
              <select
                id={thresholdSelectId}
                name="threshold"
                data-canvas-threshold-select=""
                value={String(selectedState.threshold)}
                disabled={globalPaused}
                onChange={(event) => handleThresholdChange(selectedId, Number(event.target.value))}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-sm text-ink disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted"
              >
                {selectedMeta.options.map((opt) => (
                  <option key={opt} value={String(opt)}>
                    {opt} {t[selectedMeta.unitKey]}
                  </option>
                ))}
              </select>
            </div>
          </li>

          <li
            data-flow-column="action"
            className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 type-caption font-medium text-info">
                  <Icon name="mail" size={14} />
                  {t.columns.actionStep}
                </span>
                <Icon name="arrowRight" size={16} className="hidden text-ink-subtle lg:inline-block" />
              </div>
              <p className="type-body-strong text-ink">{selectedCopy.actionTitle}</p>
              <p className="type-caption text-ink-muted">{selectedCopy.actionDesc}</p>
            </div>

            <div className="border-t border-line pt-3">
              <Button asChild variant="outline" size="sm" className="min-h-11 w-full">
                <Link href={selectedMeta.href}>{selectedCopy.actionLinkLabel}</Link>
              </Button>
            </div>
          </li>

          <li data-flow-column="scope" className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="type-caption font-medium text-ok">{t.columns.scopeStep}</span>
                <span
                  data-flow-autonomy-badge=""
                  className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 type-caption font-medium text-ok"
                >
                  {selectedCopy.autonomyBadge}
                </span>
              </div>
              <p className="type-body-strong text-ink">{selectedCopy.scopeTitle}</p>
              <p className="type-caption text-ink-muted">{selectedCopy.scopeDesc}</p>
            </div>

            <p data-recipe-live-status="" className="border-t border-line pt-3 type-caption text-ink-muted">
              {t.localReceiptNote}
            </p>
          </li>
        </ol>
      </article>
    </section>
  )
}
