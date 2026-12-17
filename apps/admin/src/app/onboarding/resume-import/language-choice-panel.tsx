'use client'

import { useId, useMemo, useState } from 'react'
import type enMessages from './messages.en.json'
import { BUILTIN_EXAMPLE_LOCALES, EXTENDED_NON_EXAMPLE_LOCALES, isRtlSiteLocale, summarizeSelectedLocalesPolicy } from './resume-import-model'

type ResumeImportCopy = typeof enMessages

export interface LanguageChoicePanelProps {
  readonly copy: ResumeImportCopy
}

export function LanguageChoicePanel({ copy }: LanguageChoicePanelProps) {
  const t = copy.langchoice
  const idPrefix = useId()
  const [selectedLocales, setSelectedLocales] = useState<readonly string[]>(['en', 'zh-CN'])

  const policy = useMemo(() => summarizeSelectedLocalesPolicy(selectedLocales), [selectedLocales])

  function handleToggleLocale(code: string) {
    setSelectedLocales((prev) => {
      if (prev.includes(code)) {
        // 至少保留 1 种站点语言，避免误清空全部语言
        if (prev.length <= 1) return prev
        return prev.filter((item) => item !== code)
      }
      return [...prev, code]
    })
  }

  return (
    <section
      data-langchoice-panel=""
      aria-labelledby="onboarding-langchoice-heading"
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1.5">
        <span className="inline-flex rounded-full bg-info-soft px-2.5 py-0.5 text-xs font-medium text-info">{t.badge}</span>
        <h2 id="onboarding-langchoice-heading" className="type-h2 text-ink">
          {t.heading}
        </h2>
        <p className="type-body text-ink-muted">{t.description}</p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <fieldset data-locale-tier="industry_example_builtin" className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <legend className="px-1 text-sm font-semibold text-ink">{t.builtinLegend}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {BUILTIN_EXAMPLE_LOCALES.map((code) => {
              const inputId = `${idPrefix}-locale-${code}`
              const checked = selectedLocales.includes(code)
              return (
                <label
                  key={code}
                  htmlFor={inputId}
                  className="ui-interactive flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:bg-surface-hover"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      id={inputId}
                      type="checkbox"
                      name="siteLocalesBuiltin"
                      value={code}
                      checked={checked}
                      onChange={() => handleToggleLocale(code)}
                      className="h-4 w-4 shrink-0 accent-brand"
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t.locales[code]}</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-ok-soft px-2 py-0.5 text-xs font-medium text-ok">{t.builtinTag}</span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset data-locale-tier="extended_manual_glossary" className="min-w-0 space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
          <legend className="px-1 text-sm font-semibold text-ink">{t.extendedLegend}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {EXTENDED_NON_EXAMPLE_LOCALES.map((code) => {
              const inputId = `${idPrefix}-locale-${code}`
              const checked = selectedLocales.includes(code)
              const rtl = isRtlSiteLocale(code)
              return (
                <label
                  key={code}
                  htmlFor={inputId}
                  className="ui-interactive flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:bg-surface-hover"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      id={inputId}
                      type="checkbox"
                      name="siteLocalesExtended"
                      value={code}
                      checked={checked}
                      onChange={() => handleToggleLocale(code)}
                      className="h-4 w-4 shrink-0 accent-brand"
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t.locales[code]}</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">{rtl ? t.rtlTag : t.extendedTag}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
      </div>

      {policy.requiresManualConfirmAndGlossary ? (
        <div className="space-y-2">
          <p
            role="status"
            data-langchoice-active-policy="manual-glossary"
            className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-4 py-3 text-sm font-medium text-warn [overflow-wrap:anywhere]"
          >
            {t.activePolicyPrefix} {policy.extendedSelected.join(', ')} {t.activePolicySuffix}
          </p>
          {policy.hasRtlLocale ? (
            <p
              role="status"
              data-langchoice-rtl-notice=""
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-2.5 text-xs font-medium text-ink-muted"
            >
              {t.rtlNotice}
            </p>
          ) : null}
        </div>
      ) : null}

      <div data-langchoice-rules="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
        <h3 className="text-sm font-semibold text-ink">{t.rulesHeading}</h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
            <p className="text-xs font-semibold text-ink">{t.ruleManualTitle}</p>
            <p className="text-xs leading-relaxed text-ink-muted">{t.ruleManualBody}</p>
          </div>
          <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
            <p className="text-xs font-semibold text-ink">{t.ruleGlossaryTitle}</p>
            <p className="text-xs leading-relaxed text-ink-muted">{t.ruleGlossaryBody}</p>
          </div>
          <div className="min-w-0 space-y-1 rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
            <p className="text-xs font-semibold text-ink">{t.ruleFallbackTitle}</p>
            <p className="text-xs leading-relaxed text-ink-muted">{t.ruleFallbackBody}</p>
          </div>
        </div>
      </div>
    </section>
  )
}
