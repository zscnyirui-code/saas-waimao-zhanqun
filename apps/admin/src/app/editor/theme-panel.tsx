'use client'
// 整站样式面板（C3-11）：品牌色等颜色、标题与正文字体、恢复默认、对比度提示。入库与演示模式分别明示，使用显式的保存动作。
import { FONT_FAMILIES, type ThemeOverrides } from '@platform/sitespec'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { saveThemeAction, type ThemeEditActionResult, themeEditAction } from './actions'
import type { ThemeSnapshot } from '@/server/site-theme'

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

export function ThemePanel({ overrides, onChange, snapshot, reload, flushRef }: {
  overrides: ThemeOverrides
  onChange: (o: ThemeOverrides) => void
  snapshot?: ThemeSnapshot
  reload: () => Promise<void>
  flushRef: RefObject<(() => Promise<ThemeOverrides>) | null>
}) {
  const t = useTranslations('editor')
  const [eff, setEff] = useState<Effective | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<ColorKey, string>>>({})
  const latest = useRef(overrides)
  const mounted = useRef(true)
  const editFailed = useRef(false)
  const revision = useRef(snapshot?.updatedAt)
  const [saved, setSaved] = useState(snapshot?.overrides)
  const [notice, setNotice] = useState<'saved' | 'conflict' | null>(null)
  const [working, setWorking] = useState(false)
  const workingRef = useRef(false)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef<Partial<Record<ColorKey, string>>>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 串行：每次改动排在前一次之后，并基于前一次返回的最新覆盖项合并，连续快速修改不会丢更新
  const send = useCallback(
    (edit: Edit | ((current: ThemeOverrides) => Edit)): Promise<void> => {
      const run = async (): Promise<void> => {
        if (!mounted.current) return
        const nextEdit = typeof edit === 'function' ? edit(latest.current) : edit
        const r = await themeEditAction(latest.current, nextEdit, snapshot?.siteId).catch(() => ({ ok: false as const, issues: [] }))
        if (!mounted.current) return
        editFailed.current = !r.ok
        if (r.ok) {
          setError(null)
          setEff(r)
          latest.current = r.overrides
          onChange(r.overrides)
        } else setError(r.issues.join('; ') || 'Invalid style')
      }
      const next = queue.current.then(run, run)
      queue.current = next
      return next
    },
    [onChange, snapshot?.siteId],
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
          if (mounted.current) setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([key, value]) => value !== color[key as ColorKey])))
        })
      }, 200)
    },
    [send],
  )
  const cancelPending = (k?: ColorKey): void => {
    if (k) delete pending.current[k]
    else pending.current = {}
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  // 第一次打开时取主题默认值（空编辑）
  useEffect(() => {
    void send({})
  }, [send])

  const flush = useCallback(async (): Promise<ThemeOverrides> => {
    if (Object.values(drafts).some(v => v !== undefined && !HEX.test(v))) throw new Error('invalid style')
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    const color = pending.current
    pending.current = {}
    if (Object.keys(color).length) {
      await send({ color })
      if (mounted.current) setDrafts(d => Object.fromEntries(Object.entries(d).filter(([key, value]) => value !== color[key as ColorKey])))
    }
    await queue.current
    if (editFailed.current) throw new Error('invalid style')
    return latest.current
  }, [drafts, send])
  useEffect(() => {
    flushRef.current = flush
    return () => { if (flushRef.current === flush) flushRef.current = null }
  }, [flush, flushRef])
  const hasOverrides = Object.keys(overrides.color ?? {}).length + Object.keys(overrides.font ?? {}).length > 0
  const resetAll = (): void => {
    cancelPending()
    setDrafts({})
    void send(current => ({
      color: Object.fromEntries(Object.keys(current.color ?? {}).map(k => [k, null])) as Edit['color'],
      font: Object.fromEntries(Object.keys(current.font ?? {}).map(k => [k, null])) as Edit['font'],
    }))
  }
  const save = async (): Promise<void> => {
    if (!snapshot || !revision.current || workingRef.current || notice === 'conflict') return
    workingRef.current = true
    setWorking(true)
    try {
      const value = await flush()
      const result = await saveThemeAction(snapshot.siteId, value, revision.current)
      if (!mounted.current) return
      if (result.ok) {
        revision.current = result.updatedAt
        setSaved(value)
        setNotice('saved')
        setError(null)
      } else if ('conflict' in result) {
        setNotice('conflict')
      } else {
        setError(result.issues.join('; ') || t('themeSaveFailed'))
      }
    } catch { if (mounted.current) setError(t('themeSaveFailed')) }
    finally { workingRef.current = false; if (mounted.current) setWorking(false) }
  }
  const dirty = Object.keys(drafts).length > 0 || JSON.stringify(overrides) !== JSON.stringify(saved ?? {})
  return (
    <details className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-3">
      <summary className="ui-interactive cursor-pointer text-sm font-semibold">{t('themeTitle')}</summary>
      <p className="mt-2 text-sm text-ink-muted">{t(snapshot ? 'themePersistNote' : 'themeSessionNote')}</p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('themeInvalid', { message: error })}
        </p>
      ) : null}
      <fieldset disabled={working} className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
      <div className="mt-3 flex flex-wrap items-start gap-3">
        {snapshot && snapshot.canEdit !== false && <button type="button" className={BTN}
          disabled={working || !eff || !dirty || notice === 'conflict'} onClick={() => void save()}>{t('themeSave')}</button>}
        {snapshot?.canEdit === false && <p role="status">{t('themeReadOnly')}</p>}
        {notice === 'saved' && !dirty && <p role="status">{t('themeSaved')}</p>}
        {notice === 'conflict' && <><p role="alert">{t('themeConflict')}</p>
          <button type="button" className={BTN} disabled={working} onClick={() => void reload()}>{t('themeReload')}</button></>}
        <button type="button" className={BTN} disabled={working || (!hasOverrides && Object.keys(drafts).length === 0)} onClick={resetAll}>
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
