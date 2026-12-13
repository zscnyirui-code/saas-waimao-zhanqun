'use client'
// 整站样式面板（C3-11 / C3-PUCK-D）：品牌色等颜色、标题与正文字体、恢复默认、对比度提示与入库保存（带乐观锁与只读提示）。
import { FONT_FAMILIES, type ThemeOverrides } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { loadThemeAction, saveThemeAction, type ThemeEditActionResult, themeEditAction } from './actions'

const BTN =
  'ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'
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
type PersistedSnapshot = { siteId: string; updatedAt: string; canEdit: boolean; savedOverrides: ThemeOverrides }

export function ThemePanel({ overrides, onChange }: { overrides: ThemeOverrides; onChange: (o: ThemeOverrides) => void }) {
  const t = useTranslations('editor')
  const [eff, setEff] = useState<Effective | null>(null)
  const [snapshot, setSnapshot] = useState<PersistedSnapshot | null>(null)
  const [notice, setNotice] = useState<'saved' | 'conflict' | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<ColorKey, string>>>({})
  const latest = useRef(overrides)
  latest.current = overrides
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef<Partial<Record<ColorKey, string>>>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  const loadPersisted = useCallback(async (): Promise<void> => {
    const r = await loadThemeAction().catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
    if (!mounted.current) return
    if (r.ok) {
      setError(null)
      setNotice(null)
      setDrafts({})
      setEff({ ok: true, overrides: r.overrides, colors: r.colors, fonts: r.fonts, contrast: r.contrast })
      latest.current = r.overrides
      onChange(r.overrides)
      if (r.persisted && r.siteId && r.updatedAt) {
        setSnapshot({ siteId: r.siteId, updatedAt: r.updatedAt, canEdit: r.canEdit, savedOverrides: r.overrides })
      } else {
        setSnapshot(null)
      }
    } else {
      setError(r.issues.join('; '))
    }
  }, [onChange])

  // 串行：每次改动排在前一次之后，并基于前一次返回的最新覆盖项合并，连续快速修改不会丢更新
  const send = useCallback(
    (edit: Edit): Promise<void> => {
      const run = async (): Promise<void> => {
        const r = await themeEditAction(latest.current, edit).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
        if (!mounted.current) return
        if (r.ok) {
          setError(null)
          setNotice((prev) => (prev === 'saved' ? null : prev))
          setEff(r)
          latest.current = r.overrides
          onChange(r.overrides)
        } else {
          setError(r.issues.join('; '))
        }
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
        void send({ color }).then(() => {
          if (mounted.current) setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([key]) => !(key in color))))
        })
      }, 200)
    },
    [send],
  )

  const cancelPending = (k?: ColorKey): void => {
    if (k) delete pending.current[k]
    else pending.current = {}
  }

  // 首次挂载时读取站点主题与已入库覆盖项（刷新后自动恢复）
  useEffect(() => {
    void loadPersisted()
  }, [loadPersisted])

  const hasOverrides = Object.keys(overrides.color ?? {}).length + Object.keys(overrides.font ?? {}).length > 0
  const dirty = snapshot !== null && (Object.keys(drafts).length > 0 || JSON.stringify(overrides) !== JSON.stringify(snapshot.savedOverrides))

  const resetAll = (): void => {
    cancelPending()
    setDrafts({})
    const edit: Edit = {
      color: Object.fromEntries(Object.keys(overrides.color ?? {}).map((k) => [k, null])) as Edit['color'],
      font: Object.fromEntries(Object.keys(overrides.font ?? {}).map((k) => [k, null])) as Edit['font'],
    }
    void send(edit)
  }

  const savePersisted = async (): Promise<void> => {
    if (!snapshot || saving) return
    setSaving(true)
    setError(null)
    try {
      await queue.current
      const r = await saveThemeAction(snapshot.siteId, latest.current, snapshot.updatedAt)
      if (!mounted.current) return
      if (r.ok) {
        setEff({ ok: true, overrides: r.overrides, colors: r.colors, fonts: r.fonts, contrast: r.contrast })
        setSnapshot({ ...snapshot, updatedAt: r.updatedAt, savedOverrides: r.overrides })
        latest.current = r.overrides
        onChange(r.overrides)
        setNotice('saved')
      } else if ('conflict' in r) {
        setNotice('conflict')
      } else {
        setError(r.issues.join('; ') || t('themeSaveFailed'))
      }
    } catch {
      if (mounted.current) setError(t('themeSaveFailed'))
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  return (
    <details className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-3">
      <summary className="ui-interactive cursor-pointer text-sm font-semibold">{t('themeTitle')}</summary>
      <p className="mt-2 text-sm text-ink-muted">{snapshot ? t('themePersistNote') : t('themeSessionNote')}</p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('themeInvalid', { message: error })}
        </p>
      ) : null}
      <fieldset disabled={saving} className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">{t('themeTitle')}</legend>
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
      </fieldset>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {snapshot?.canEdit ? (
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={saving || !eff || !dirty || notice === 'conflict' || (eff?.contrast.length ?? 0) > 0}
            onClick={() => void savePersisted()}
          >
            {saving ? t('themeSaving') : t('themeSave')}
          </button>
        ) : null}
        {snapshot && !snapshot.canEdit ? (
          <p role="status" className="text-sm text-ink-muted">
            {t('themeReadOnly')}
          </p>
        ) : null}
        {notice === 'saved' && !dirty ? (
          <p role="status" className="text-sm font-medium text-ok">
            {t('themeSaved')}
          </p>
        ) : null}
        {notice === 'conflict' ? (
          <>
            <p role="alert" className="text-sm font-medium text-danger">
              {t('themeConflict')}
            </p>
            <button type="button" className={BTN} disabled={saving} onClick={() => void loadPersisted()}>
              {t('themeReload')}
            </button>
          </>
        ) : null}
        <button type="button" className={BTN} disabled={saving || (!hasOverrides && Object.keys(drafts).length === 0)} onClick={resetAll}>
          {t('themeResetAll')}
        </button>
        {eff ? (
          eff.contrast.length === 0 ? (
            <p role="status" className="text-sm font-medium text-ok">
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
        {hasOverrides ? <p className="text-sm text-ink-muted">{t('themeApplied')}</p> : null}
      </div>
    </details>
  )
}
