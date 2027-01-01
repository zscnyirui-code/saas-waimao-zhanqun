'use client'
// 整站样式面板（C3-11 / C3-PUCK-D）：品牌色等颜色、标题与正文字体、恢复默认、对比度提示与入库保存（带乐观锁与只读提示）。
import { FONT_FAMILIES, type ThemeOverrides } from '@platform/sitespec'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultBaseTheme } from '@/editor/block-preview'
import { loadThemeAction, saveThemeAction, type ThemeEditActionResult, themeEditAction } from './actions'
import { OneClickTheme } from './one-click-theme'
import { type SiteColours, useSiteColours } from './use-site-colours'

const BTN =
  'ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'
const INPUT = 'ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm'

const COLOR_KEYS = ['primary', 'accent', 'text', 'background'] as const
type ColorKey = (typeof COLOR_KEYS)[number]
// 每次输入都是独立草稿。A → B → A 时，第一次 A 的响应也不能清除第二次 A。
type ColorDrafts = Partial<Record<ColorKey, { value: string }>>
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

type Props = {
  overrides: ThemeOverrides
  onChange: (o: ThemeOverrides) => void
  /** the site's stamp before and after the last change made on this page outside this panel */
  siteRevision?: { from: string; to: string } | null
}

type PanelProps = Props & {
  /** only the ready-made looks, one tap each, without the fine tuning */
  simple?: boolean
  /** a ready-made look was chosen. Without it the page is read again from the server. */
  onThemeChange?: (themeId: string) => void
  /** the theme writes of the easy editor, which the ready-made looks share with its colours; without it the looks have their own */
  colours?: SiteColours
}

export function ThemePanel({ simple = false, colours, onThemeChange, ...props }: PanelProps) {
  if (!simple) return <ThemeTuning {...props} />
  return colours ? <OneClickTheme colours={colours} /> : <LooksAlone {...props} onThemeChange={onThemeChange} />
}

/** The ready-made looks with no colours beside them: they keep the theme themselves and write it in the same way */
function LooksAlone({ overrides, onChange, onThemeChange }: Props & Pick<PanelProps, 'onThemeChange'>) {
  const router = useRouter()
  // the theme of the site is not known before it is read
  const [look, setLook] = useState({ themeId: '', overrides })
  const colours = useSiteColours({
    siteId: null,
    themeId: look.themeId,
    base: defaultBaseTheme(look.themeId).tokens,
    overrides: look.overrides,
    onChange: (next) => {
      setLook((now) => ({ ...now, overrides: next }))
      onChange(next)
    },
    onThemeChange: (themeId) => {
      setLook((now) => ({ ...now, themeId }))
      onThemeChange?.(themeId)
    },
    // nobody draws the new look: the page is read again from the server
    onThemeStored: () => {
      if (!onThemeChange) router.refresh()
    },
    // said in the panel, which is all there is
    onRefused: () => {},
  })
  return <OneClickTheme colours={colours} />
}

function ThemeTuning({ overrides, onChange, siteRevision = null }: Props) {
  const t = useTranslations('editor')
  const [eff, setEff] = useState<Effective | null>(null)
  const [snapshot, setSnapshot] = useState<PersistedSnapshot | null>(null)
  const [notice, setNotice] = useState<'saved' | 'conflict' | null>(null)
  const [saving, setSaving] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<ColorDrafts>({})
  const [validating, setValidating] = useState(0)
  const latest = useRef(overrides)
  latest.current = overrides
  const queue = useRef<Promise<void>>(Promise.resolve())
  const pending = useRef<ColorDrafts>({})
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
    (edit: Edit, batch?: ColorDrafts): Promise<void> => {
      setValidating((count) => count + 1)
      const run = async (): Promise<void> => {
        const r = await themeEditAction(latest.current, edit).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
        if (!mounted.current) return
        setValidating((count) => count - 1)
        if (r.ok) {
          if (batch) {
            setDrafts((current) => {
              const next = { ...current }
              for (const key of COLOR_KEYS) {
                if (batch[key] && current[key] === batch[key]) delete next[key]
              }
              return next
            })
          }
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
      const draft = { value: v }
      setDrafts((d) => ({ ...d, [k]: draft }))
      if (!HEX.test(v)) {
        delete pending.current[k]
        return
      }
      pending.current[k] = draft
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        timer.current = null
        const batch = pending.current
        pending.current = {}
        if (!Object.keys(batch).length) return
        const color = Object.fromEntries(Object.entries(batch).map(([key, draft]) => [key, draft.value]))
        void send({ color }, batch)
      }, 200)
    },
    [send],
  )

  const cancelPending = (k?: ColorKey): void => {
    if (k) delete pending.current[k]
    else {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
      pending.current = {}
    }
  }

  // 首次挂载时读取站点主题与已入库覆盖项（刷新后自动恢复）
  useEffect(() => {
    void loadPersisted()
  }, [loadPersisted])

  // That change left the theme alone. If this panel had read the site just before it, what it read still holds under the new
  // stamp. If not, someone else changed the site in between: the old stamp stays, and saving reports the conflict.
  useEffect(() => {
    if (siteRevision && snapshot?.updatedAt === siteRevision.from) setSnapshot({ ...snapshot, updatedAt: siteRevision.to })
  }, [siteRevision, snapshot])

  const hasOverrides = Object.keys(overrides.color ?? {}).length + Object.keys(overrides.font ?? {}).length > 0
  const hasDrafts = COLOR_KEYS.some((k) => drafts[k] !== undefined)
  const dirty = snapshot !== null && (hasDrafts || JSON.stringify(overrides) !== JSON.stringify(snapshot.savedOverrides))
  // 全量恢复和重读须等已发出的校验结束；尚未发出的颜色可以直接放弃。
  const idle = !saving && !reloading && validating === 0
  const canSave = snapshot?.canEdit && idle && dirty && !hasDrafts && notice !== 'conflict' && eff?.contrast.length === 0

  const reload = async (): Promise<void> => {
    if (!idle) return
    cancelPending()
    setReloading(true)
    await loadPersisted()
    if (mounted.current) setReloading(false)
  }

  const resetAll = (): void => {
    if (!idle) return
    cancelPending()
    setDrafts({})
    const edit: Edit = {
      color: Object.fromEntries(Object.keys(overrides.color ?? {}).map((k) => [k, null])) as Edit['color'],
      font: Object.fromEntries(Object.keys(overrides.font ?? {}).map((k) => [k, null])) as Edit['font'],
    }
    void send(edit)
  }

  const savePersisted = async (): Promise<void> => {
    if (!snapshot || !canSave) return
    setSaving(true)
    setError(null)
    try {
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
      <fieldset disabled={saving || reloading} className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="sr-only">{t('themeTitle')}</legend>
        {COLOR_KEYS.map((k) => {
          const label = t(COLOR_LABEL[k])
          const draft = drafts[k]?.value
          const value = draft ?? eff?.colors[k] ?? ''
          const invalid = draft !== undefined && !HEX.test(draft)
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
                  value={(draft && !invalid ? draft : (eff?.colors[k] ?? '')).toLowerCase().replace(/^(?!#[0-9a-f]{6}$).*$/, '#000000')}
                  disabled={!eff}
                  onChange={(e) => sendColorDebounced(k, e.target.value)}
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
                  onChange={(e) => sendColorDebounced(k, e.target.value)}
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
          <button type="button" className={BTN_PRIMARY} disabled={!canSave} onClick={() => void savePersisted()}>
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
            <button type="button" className={BTN} disabled={!idle} onClick={() => void reload()}>
              {t('themeReload')}
            </button>
          </>
        ) : null}
        <button type="button" className={BTN} disabled={!idle || (!hasOverrides && !hasDrafts)} onClick={resetAll}>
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
