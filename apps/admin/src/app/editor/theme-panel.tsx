'use client'
// 整站样式面板（C3-11）：品牌色等颜色、标题与正文字体、恢复默认、对比度提示。覆盖项只在当前会话里，不入库。
import { FONT_FAMILIES, type ThemeOverrides } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type ThemeEditActionResult, themeEditAction } from './actions'

const BTN =
  'ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const INPUT = 'ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm'

const COLOR_KEYS = ['primary', 'accent', 'text', 'background'] as const
type ColorKey = (typeof COLOR_KEYS)[number]
const COLOR_LABEL: Record<ColorKey, 'themeColorPrimary' | 'themeColorAccent' | 'themeColorText' | 'themeColorBackground'> = {
  primary: 'themeColorPrimary',
  accent: 'themeColorAccent',
  text: 'themeColorText',
  background: 'themeColorBackground',
}
const HEX = /^#[0-9a-fA-F]{6}$/

type Edit = { color?: Partial<Record<ColorKey, string | null>>; font?: Partial<Record<'heading' | 'body', string | null>> }
type Effective = Extract<ThemeEditActionResult, { ok: true }>

export function ThemePanel({ overrides, onChange }: { overrides: ThemeOverrides; onChange: (o: ThemeOverrides) => void }) {
  const t = useTranslations('editor')
  const [eff, setEff] = useState<Effective | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<ColorKey, string>>>({})
  const latest = useRef(overrides)
  latest.current = overrides
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef<Partial<Record<ColorKey, string>>>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 串行：每次改动排在前一次之后，并基于前一次返回的最新覆盖项合并，连续快速修改不会丢更新
  const send = useCallback(
    (edit: Edit): Promise<void> => {
      const run = async (): Promise<void> => {
        const r = await themeEditAction(latest.current, edit).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
        if (r.ok) {
          setError(null)
          setEff(r)
          latest.current = r.overrides
          onChange(r.overrides)
        } else setError(r.issues.join('; '))
      }
      const next = queue.current.then(run, run)
      queue.current = next
      return next
    },
    [onChange],
  )

  // 颜色输入去抖约 200ms：拖动取色器时只发最后一个值
  const sendColorDebounced = useCallback(
    (k: ColorKey, v: string): void => {
      pending.current[k] = v
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        timer.current = null
        const color = pending.current
        pending.current = {}
        void send({ color }).then(() => setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([key]) => !(key in color)))))
      }, 200)
    },
    [send],
  )
  const cancelPending = (k?: ColorKey): void => {
    if (k) delete pending.current[k]
    else pending.current = {}
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  // 第一次打开时取主题默认值（空编辑）
  useEffect(() => {
    void send({})
  }, [send])

  const hasOverrides = Object.keys(overrides.color ?? {}).length + Object.keys(overrides.font ?? {}).length > 0
  const resetAll = (): void => {
    cancelPending()
    setDrafts({})
    const edit: Edit = {
      color: Object.fromEntries(Object.keys(overrides.color ?? {}).map((k) => [k, null])) as Edit['color'],
      font: Object.fromEntries(Object.keys(overrides.font ?? {}).map((k) => [k, null])) as Edit['font'],
    }
    void send(edit)
  }

  return (
    <details className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-3">
      <summary className="ui-interactive cursor-pointer text-sm font-semibold">{t('themeTitle')}</summary>
      <p className="mt-2 text-sm text-ink-muted">{t('themeSessionNote')}</p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('themeInvalid', { message: error })}
        </p>
      ) : null}
      <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {COLOR_KEYS.map((k) => {
          const label = t(COLOR_LABEL[k])
          const value = drafts[k] ?? eff?.colors[k] ?? ''
          const invalid = drafts[k] !== undefined && !HEX.test(drafts[k] as string)
          const isOverridden = Object.hasOwn(overrides.color ?? {}, k)
          return (
            <div key={k} className="flex flex-col gap-1">
              <label htmlFor={`theme-color-${k}`} className="text-sm font-medium">
                {label}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={`theme-color-${k}`}
                  type="color"
                  className="ui-interactive h-11 w-14 cursor-pointer rounded-[var(--radius-control)] border border-line bg-surface p-1"
                  value={(HEX.test(drafts[k] ?? '') ? (drafts[k] as string) : (eff?.colors[k] ?? '')).toLowerCase().replace(/^(?!#[0-9a-f]{6}$).*$/, '#000000')}
                  disabled={!eff}
                  onChange={(e) => {
                    const v = e.target.value
                    setDrafts((d) => ({ ...d, [k]: v }))
                    sendColorDebounced(k, v)
                  }}
                />
                <input
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={7}
                  className={`${INPUT} w-28 min-w-0 font-mono`}
                  aria-label={t('themeColorHex', { label })}
                  aria-invalid={invalid}
                  value={value}
                  disabled={!eff}
                  onChange={(e) => {
                    const v = e.target.value
                    setDrafts((d) => ({ ...d, [k]: v }))
                    if (HEX.test(v)) sendColorDebounced(k, v)
                    else cancelPending(k)
                  }}
                />
                <button
                  type="button"
                  className={BTN}
                  aria-label={t('themeResetColor', { label })}
                  disabled={!isOverridden && drafts[k] === undefined}
                  onClick={() => {
                    cancelPending(k)
                    setDrafts((d) => ({ ...d, [k]: undefined }))
                    void send({ color: { [k]: null } })
                  }}
                >
                  {t('themeReset')}
                </button>
              </div>
            </div>
          )
        })}
        {(['heading', 'body'] as const).map((k) => (
          <div key={k} className="flex flex-col gap-1">
            <label htmlFor={`theme-font-${k}`} className="text-sm font-medium">
              {t(k === 'heading' ? 'themeFontHeading' : 'themeFontBody')}
            </label>
            <select
              id={`theme-font-${k}`}
              className={INPUT}
              disabled={!eff}
              value={Object.hasOwn(overrides.font ?? {}, k) ? (overrides.font?.[k] ?? '') : ''}
              onChange={(e) => void send({ font: { [k]: e.target.value === '' ? null : e.target.value } })}
            >
              <option value="">
                {t('themeFontDefault')}
                {eff ? `（${t(`fonts.${eff.fonts[k]}`)}）` : ''}
              </option>
              {FONT_FAMILIES.map((f) => (
                <option key={f} value={f}>
                  {t(`fonts.${f}`)}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-start gap-3">
        <button type="button" className={BTN} disabled={!hasOverrides && Object.keys(drafts).length === 0} onClick={resetAll}>
          {t('themeResetAll')}
        </button>
        {eff ? (
          eff.contrast.length === 0 ? (
            <p role="status" className="self-center text-sm font-medium text-ok">
              {t('themeContrastOk')}
            </p>
          ) : (
            <div role="status" className="text-sm">
              <p className="font-medium text-warn">{t('themeContrastWarn')}</p>
              <ul className="mt-1 list-disc pl-5">
                {eff.contrast.map((c) => (
                  <li key={c.pair}>{t('themeContrastItem', { pair: c.pair, ratio: c.ratio, required: c.required })}</li>
                ))}
              </ul>
            </div>
          )
        ) : null}
        {hasOverrides ? <p className="self-center text-sm text-ink-muted">{t('themeApplied')}</p> : null}
      </div>
    </details>
  )
}
