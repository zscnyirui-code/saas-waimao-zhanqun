'use client'

// DSN-AUTO 自动化配方库、三栏流程画布与 390px 三语买家询盘表单预览工作台（SITE-GAP-AUDIT A6–A7 · Figma 2309:3908..2311:4439）：
// - 100% 使用 @platform/design-tokens（Tokens v2）语义令牌类，零硬编码 #hex / rgb() / hsl() 色值；
// - 全部 button 与 [role="switch"] 交互原语严格满足 >= 44px（min-h-11）触控目标（MWG: form-factor-adaptation、accessibility）。

import * as React from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  AUTONOMY_LEVELS,
  type AutomationGuardCode,
  BUILTIN_AUTOMATION_RECIPES,
  BUYER_PREVIEW_CHROME,
  type BuiltinRecipeId,
  createInitialAutomationWorkbenchState,
  DSN_AUTO_FIELDS,
  type DsnAutoFieldMode,
  type DsnAutoPreviewLocale,
  setDsnAutoFieldMode,
  setGlobalAutomationPaused,
  setRecipeAutonomyLevel,
  toggleAutomationRecipe,
} from './automation-recipe-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface AutomationRecipeWorkbenchProps {
  readonly locale?: 'zh-CN' | 'en'
  readonly initialPaused?: boolean
}

const PREVIEW_LOCALES: readonly DsnAutoPreviewLocale[] = ['en', 'zh-CN', 'zh-TW'] as const
const FIELD_MODES: readonly DsnAutoFieldMode[] = ['required', 'optional', 'hidden'] as const

export function AutomationRecipeWorkbench({ locale = 'zh-CN', initialPaused = false }: AutomationRecipeWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const [state, setState] = React.useState(() => createInitialAutomationWorkbenchState({ initialPaused }))
  const [guardNotice, setGuardNotice] = React.useState<AutomationGuardCode | null>(null)

  React.useEffect(() => {
    setState((prev) => setGlobalAutomationPaused(prev, initialPaused).state)
  }, [initialPaused])

  const selectedDef =
    BUILTIN_AUTOMATION_RECIPES.find((r) => r.id === state.selectedRecipeId) ?? (BUILTIN_AUTOMATION_RECIPES[0] as (typeof BUILTIN_AUTOMATION_RECIPES)[number])
  const selectedRuntime = state.recipes[selectedDef.id]
  const selectedCopy = copy.recipes[selectedDef.id]
  const previewChrome = BUYER_PREVIEW_CHROME[state.previewLocale]
  const visibleBuyerFields = DSN_AUTO_FIELDS.filter((field) => state.fieldModes[field.key] !== 'hidden')

  const handleRecipeToggle = (recipeId: BuiltinRecipeId) => {
    setGuardNotice(null)
    setState((prev) => toggleAutomationRecipe(prev, recipeId).state)
  }

  const handleLevelChange = (level: (typeof AUTONOMY_LEVELS)[number]) => {
    const channel = selectedRuntime.includeTiktokChannel ? 'tiktok' : undefined
    const res = setRecipeAutonomyLevel(state, selectedDef.id, level, channel)
    if (!res.ok) {
      setGuardNotice(res.code ?? null)
      return
    }
    setGuardNotice(null)
    setState(res.state)
  }

  const handleTiktokToggle = () => {
    const nextIncludeTiktok = !selectedRuntime.includeTiktokChannel
    setGuardNotice(nextIncludeTiktok && selectedRuntime.level === 'L2' ? 'tiktok_fixed_l1' : null)
    setState((prev) => ({
      ...prev,
      recipes: {
        ...prev.recipes,
        [selectedDef.id]: {
          ...prev.recipes[selectedDef.id],
          includeTiktokChannel: nextIncludeTiktok,
          level: nextIncludeTiktok && prev.recipes[selectedDef.id].level === 'L2' ? 'L1' : prev.recipes[selectedDef.id].level,
        },
      },
    }))
  }

  return (
    <div className="space-y-6 text-ink" data-slot="automation-recipe-workbench">
      {/* 顶部标题与 H6-04 全局暂停开关 */}
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.headerBadge}</span>
            <h2 className="type-h2 text-ink">{copy.title}</h2>
            <p className="text-sm leading-relaxed text-ink-muted">{copy.subtitle}</p>
          </div>

          <button
            type="button"
            role="switch"
            data-testid="dsn-auto-global-pause"
            aria-checked={state.globalPaused}
            onClick={() => {
              setGuardNotice(null)
              setState((prev) => setGlobalAutomationPaused(prev, !prev.globalPaused).state)
            }}
            className={cn(
              'ui-interactive inline-flex min-h-11 shrink-0 items-center gap-3 rounded-[var(--radius-control)] border px-4 py-2 text-sm font-medium',
              state.globalPaused ? 'border-warn bg-warn-soft text-warn' : 'border-line-strong bg-surface text-ink hover:bg-surface-hover',
            )}
          >
            <span>{copy.globalPauseLabel}</span>
            <span
              aria-hidden="true"
              className={cn(
                'inline-flex h-6 w-11 items-center rounded-[var(--radius-pill)] border p-0.5 transition-colors',
                state.globalPaused ? 'border-warn bg-warn justify-end' : 'border-line-strong bg-surface-muted justify-start',
              )}
            >
              <span className="block size-4 rounded-full bg-surface shadow-[var(--shadow-card)]" />
            </span>
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-ink-muted">{state.globalPaused ? copy.globalPauseActiveHint : copy.globalPauseIdleHint}</p>

        {state.globalPaused ? (
          <div role="status" className="mt-3 rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-warn">
            {copy.pausedBanner}
          </div>
        ) : null}
      </section>

      {/* A6 常用外贸配方库卡片 */}
      <section aria-labelledby="dsn-auto-recipes-heading" className="space-y-3">
        <h3 id="dsn-auto-recipes-heading" className="type-h3 text-ink">
          {copy.recipesHeading}
        </h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {BUILTIN_AUTOMATION_RECIPES.map((def) => {
            const runtime = state.recipes[def.id]
            const itemCopy = copy.recipes[def.id]
            const isSelected = def.id === selectedDef.id
            const suspendedByGlobal = state.globalPaused && runtime.enabled && runtime.level === 'L2'

            return (
              <article
                key={def.id}
                data-recipe-card={def.id}
                className={cn(
                  'flex flex-col justify-between gap-4 rounded-[var(--radius-card)] border p-4 shadow-[var(--shadow-card)]',
                  isSelected ? 'border-brand bg-brand-soft' : 'border-line bg-surface',
                )}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                      {itemCopy.workflowCode} · {runtime.level}
                    </span>
                    {suspendedByGlobal ? (
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
                        {copy.recipePausedTag}
                      </span>
                    ) : null}
                  </div>
                  <h4 className="text-base font-semibold text-ink">{itemCopy.title}</h4>
                  <p className="text-xs leading-relaxed text-ink-muted">{itemCopy.trigger}</p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={isSelected ? 'default' : 'outline'}
                    className="min-h-11"
                    onClick={() => {
                      setGuardNotice(null)
                      setState((prev) => ({ ...prev, selectedRecipeId: def.id }))
                    }}
                  >
                    {isSelected ? copy.selectedRecipeBadge : copy.selectRecipeAction}
                  </Button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={runtime.enabled}
                    aria-label={`${itemCopy.title} ${runtime.enabled ? copy.recipeToggleOn : copy.recipeToggleOff}`}
                    onClick={() => handleRecipeToggle(def.id)}
                    className={cn(
                      'ui-interactive inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-xs font-medium',
                      runtime.enabled ? 'border-ok bg-ok-soft text-ok' : 'border-line bg-surface text-ink-muted hover:bg-surface-hover',
                    )}
                  >
                    <span>{runtime.enabled ? copy.recipeToggleOn : copy.recipeToggleOff}</span>
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* A6 触发条件 → 执行动作 → 授权范围 三栏流程画布 */}
      <section aria-labelledby="dsn-auto-canvas-heading" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h3 id="dsn-auto-canvas-heading" className="type-h3 text-ink">
            {copy.canvasHeading}
          </h3>
          <p className="text-xs text-ink-muted">{selectedCopy.title}</p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div data-canvas-column="trigger" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-brand">{copy.columns.trigger}</div>
            <p className="text-sm leading-relaxed text-ink">{selectedCopy.trigger}</p>
          </div>

          <div data-canvas-column="action" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 space-y-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-brand">{copy.columns.action}</div>
            <p className="text-sm leading-relaxed text-ink">{selectedCopy.action}</p>
          </div>

          <div data-canvas-column="scope" className="rounded-[var(--radius-control)] border border-line bg-canvas p-4 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-brand">{copy.columns.scope}</div>
            <p className="text-sm leading-relaxed text-ink">{selectedCopy.scope}</p>

            <div className="space-y-2 pt-1">
              <div className="text-xs font-medium text-ink-muted">{copy.autonomyHeading}</div>
              <div className="flex flex-wrap gap-2">
                {AUTONOMY_LEVELS.map((lvl) => {
                  const active = selectedRuntime.level === lvl
                  return (
                    <Button
                      key={lvl}
                      type="button"
                      size="sm"
                      variant={active ? 'default' : 'outline'}
                      aria-pressed={active}
                      className="min-h-11"
                      onClick={() => handleLevelChange(lvl)}
                    >
                      {lvl}
                    </Button>
                  )
                })}
              </div>
            </div>

            {selectedDef.supportsChannelOverride ? (
              <button
                type="button"
                role="switch"
                aria-checked={selectedRuntime.includeTiktokChannel}
                onClick={handleTiktokToggle}
                className={cn(
                  'ui-interactive inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-left text-xs font-medium',
                  selectedRuntime.includeTiktokChannel
                    ? 'border-brand bg-brand-soft text-brand'
                    : 'border-line bg-surface text-ink-muted hover:bg-surface-hover',
                )}
              >
                <span>{copy.tiktokChannelToggle}</span>
              </button>
            ) : null}
          </div>
        </div>

        {guardNotice ? (
          <div role="alert" className="mt-4 rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3.5 py-2.5 text-xs font-medium text-warn">
            {copy.guardFeedback[guardNotice]}
          </div>
        ) : null}
      </section>

      {/* A7 / Figma DSN-AUTO（2309:3908..2311:4439）询价表单字段设计器与 390px 三语手机买家预览 */}
      <section aria-labelledby="dsn-auto-form-heading" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="space-y-1">
          <h3 id="dsn-auto-form-heading" className="type-h3 text-ink">
            {copy.formDesigner.heading}
          </h3>
          <p className="text-sm text-ink-muted">{copy.formDesigner.subtitle}</p>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-12">
          {/* 左侧：字段必填 / 选填 / 隐藏切换 */}
          <div className="space-y-3 xl:col-span-7">
            {DSN_AUTO_FIELDS.map((field) => {
              const currentMode = state.fieldModes[field.key]
              const displayLabel = field.labels[locale === 'en' ? 'en' : 'zh-CN']
              return (
                <div
                  key={field.key}
                  data-dsn-field-row={field.key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-ink">{displayLabel}</div>
                    <div className="text-xs text-ink-muted">
                      {field.labels.en} · {field.labels['zh-TW']}
                    </div>
                  </div>

                  {field.lockedRequired ? (
                    <span className="inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-brand bg-brand-soft px-3 text-xs font-medium text-brand">
                      {copy.formDesigner.lockedRequiredBadge}
                    </span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {FIELD_MODES.map((mode) => {
                        const active = currentMode === mode
                        return (
                          <Button
                            key={mode}
                            type="button"
                            size="sm"
                            variant={active ? 'default' : 'outline'}
                            aria-pressed={active}
                            data-field-mode={`${field.key}:${mode}`}
                            className="min-h-11"
                            onClick={() => {
                              const res = setDsnAutoFieldMode(state, field.key, mode)
                              if (!res.ok) {
                                setGuardNotice(res.code ?? null)
                                return
                              }
                              setGuardNotice(null)
                              setState(res.state)
                            }}
                          >
                            {copy.formDesigner.modes[mode]}
                          </Button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* 右侧：390px 移动买家三语（EN / 简 / 繁）实时预览 */}
          <div className="space-y-3 xl:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-ink">{copy.formDesigner.previewHeading}</span>
              <span className="inline-flex rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                {copy.formDesigner.previewBadge}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {PREVIEW_LOCALES.map((loc) => {
                const active = state.previewLocale === loc
                return (
                  <Button
                    key={loc}
                    type="button"
                    size="sm"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    data-preview-locale-btn={loc}
                    className="min-h-11"
                    onClick={() => setState((prev) => ({ ...prev, previewLocale: loc }))}
                  >
                    {copy.formDesigner.locales[loc]}
                  </Button>
                )
              })}
            </div>

            <div
              data-viewport-width="390"
              data-preview-locale={state.previewLocale}
              lang={state.previewLocale}
              className="mx-auto w-full max-w-[390px] rounded-[var(--radius-card)] border border-line-strong bg-canvas p-4 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-1 border-b border-line pb-3">
                <h4 className="text-base font-semibold text-ink">{previewChrome.formTitle}</h4>
                <p className="text-xs leading-relaxed text-ink-muted">{previewChrome.formLead}</p>
                <p className="text-xs font-medium text-brand">{previewChrome.requiredLegend}</p>
              </div>

              <div className="mt-3 space-y-3">
                {visibleBuyerFields.map((field) => {
                  const isRequired = state.fieldModes[field.key] === 'required'
                  const fieldId = `dsn-auto-preview-${field.key}`
                  return (
                    <div key={field.key} className="space-y-1">
                      <label htmlFor={fieldId} className="flex items-center justify-between gap-2 text-xs font-medium text-ink">
                        <span>
                          {field.labels[state.previewLocale]}
                          {isRequired ? <span className="ml-1 text-danger">*</span> : null}
                        </span>
                        {!isRequired ? <span className="text-ink-subtle">{previewChrome.optionalTag}</span> : null}
                      </label>
                      <input
                        id={fieldId}
                        type={field.key === 'email' ? 'email' : 'text'}
                        readOnly
                        required={isRequired}
                        placeholder={field.placeholders[state.previewLocale]}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                      />
                    </div>
                  )
                })}

                <Button type="button" className="min-h-11 w-full">
                  {previewChrome.submitCta}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
