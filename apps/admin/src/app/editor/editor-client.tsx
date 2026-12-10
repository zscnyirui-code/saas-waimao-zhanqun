'use client'
// 编辑器外壳：桌面（≥1024px）用 Puck 三栏，窄屏默认手机简易模式；预览走服务端渲染器，发布只校验。
import '@puckeditor/core/puck.css'
import { coreRegistry, type PageData, type ThemeOverrides } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildPuckConfig } from '@/editor/puck-config'
import { PUCK_DICTIONARY_ZH } from '@/editor/puck-dictionary'
import { toPuckData } from '@/editor/puck-data'
import { AiPanel } from './ai-panel'
import { loadThemeAction, previewAction, publishAction, saveDraftAction } from './actions'
import type { ThemeSnapshot } from '@/server/site-theme'
import type { EditorLocale } from './demo-page'
import { SimpleMode } from './simple-mode'
import { ThemePanel } from './theme-panel'

const BTN =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

type Props = {
  initialPage: PageData
  locale: EditorLocale
  requiredBlockIds: readonly string[]
  /** 入库模式：页面号与当前草稿版本；缺省为本机演示 */
  persisted?: { pageId: string; draftVersion: number; siteId?: string }
  initialTheme?: ThemeSnapshot
  factValues?: Readonly<Record<string, string>>
}
type SaveNote = { kind: 'ok' | 'conflict' | 'error'; text: string } | null
type Panel = { kind: 'preview'; html: string } | { kind: 'previewError'; message: string } | { kind: 'publish'; issues: string[] } | null

export function EditorClient({ initialPage, locale, requiredBlockIds, persisted, initialTheme, factValues }: Props) {
  const t = useTranslations('editor')
  const [mode, setMode] = useState<'visual' | 'simple' | null>(null)
  const [data, setData] = useState<Data>(() => toPuckData(initialPage))
  const siteId = persisted?.siteId
  const seed = siteId && initialTheme?.siteId === siteId ? initialTheme : undefined
  const [loadedTheme, setSnapshot] = useState<ThemeSnapshot | undefined>(seed)
  const snapshot = loadedTheme?.siteId === siteId ? loadedTheme : undefined
  const [overrides, setOverrides] = useState<ThemeOverrides>(seed?.overrides ?? {})
  const [loadError, setLoadError] = useState(false)
  const [generation, setGeneration] = useState(0)
  const flushTheme = useRef<(() => Promise<ThemeOverrides>) | null>(null)
  const loadGeneration = useRef(0)
  const reloadTheme = useCallback(async () => {
    if (!siteId) return
    const id = ++loadGeneration.current
    const next = await loadThemeAction(siteId).catch(() => null)
    if (id !== loadGeneration.current) return
    if (!next?.ok || next.siteId !== siteId) { setLoadError(true); return }
    setLoadError(false)
    setSnapshot(next)
    setOverrides(next.overrides)
    setGeneration(n => n + 1)
  }, [siteId])
  useEffect(() => {
    if (siteId && !seed) void reloadTheme()
    return () => { ++loadGeneration.current }
  }, [siteId, seed, reloadTheme])
  const [puckKey, setPuckKey] = useState(0)
  const [panel, setPanel] = useState<Panel>(null)
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'preview' | 'publish' | 'save'>('preview')
  const [version, setVersion] = useState(persisted?.draftVersion ?? 0)
  const [saveNote, setSaveNote] = useState<SaveNote>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)

  // 窄屏（< 1024px）默认手机简易模式；挂载后才知道宽度
  useEffect(() => {
    setMode(window.matchMedia('(min-width: 1024px)').matches ? 'visual' : 'simple')
  }, [])
  useEffect(() => {
    const d = dialogRef.current
    if (!d) return
    if (panel && !d.open) d.showModal()
    if (!panel && d.open) d.close()
  }, [panel])

  const config = useMemo(() => buildPuckConfig(coreRegistry, { locale, requiredBlockIds, factValues }), [locale, requiredBlockIds, factValues])
  const viewports = useMemo(
    () => [
      { width: 360, height: 'auto' as const, label: t('viewportMobile'), icon: 'Smartphone' as const },
      { width: 768, height: 'auto' as const, label: t('viewportTablet'), icon: 'Tablet' as const },
      { width: 1280, height: 'auto' as const, label: t('viewportDesktop'), icon: 'Monitor' as const },
    ],
    [t],
  )

  const doPreview = async (d: Data): Promise<void> => {
    setBusyKind('preview')
    setBusy(true)
    const r = await (async () => {
      if (siteId && !snapshot) return { ok: false as const, message: t('themeUnavailable') }
      const draft = flushTheme.current ? await flushTheme.current() : overrides
      return previewAction(d, locale, draft, siteId)
    })().catch(() => ({ ok: false as const, message: t('themeInvalidDraft') }))
    setBusy(false)
    setPanel(r.ok ? { kind: 'preview', html: r.html } : { kind: 'previewError', message: r.message })
  }
  const replaceData = (next: Data): void => {
    setData(next)
    setPuckKey((k) => k + 1)
  }
  const doPublish = async (d: Data): Promise<void> => {
    setBusyKind('publish')
    setBusy(true)
    const r = await publishAction(d, locale).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
    setBusy(false)
    setPanel({ kind: 'publish', issues: r.ok ? [] : r.issues })
  }

  const doSave = async (d: Data): Promise<void> => {
    if (!persisted) return
    setBusyKind('save')
    setBusy(true)
    const r = await saveDraftAction(persisted.pageId, locale, version, d).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
    setBusy(false)
    if (r.ok) {
      setVersion(r.draftVersion)
      setSaveNote({ kind: 'ok', text: t('saved', { version: r.draftVersion }) })
    } else if ('conflict' in r) {
      setSaveNote({ kind: 'conflict', text: t('saveConflict', { version: r.currentVersion }) })
    } else {
      setSaveNote({ kind: 'error', text: t('saveFailed', { message: r.issues.join('; ') }) })
    }
  }

  const actions = (d: Data) => (
    <>
      {persisted ? (
        <button type="button" className={BTN} disabled={busy} onClick={() => void doSave(d)}>
          {t('saveDraft')}
        </button>
      ) : null}
      <button type="button" className={BTN} disabled={busy} onClick={() => void doPreview(d)}>
        {t('preview')}
      </button>
      <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void doPublish(d)}>
        {t('publish')}
      </button>
    </>
  )

  if (mode === null) return <p role="status" className="mt-6 text-sm text-ink-muted">{t('loading')}</p>

  return (
    <div className="mt-4" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} onClick={() => setMode(mode === 'visual' ? 'simple' : 'visual')}>
          {mode === 'visual' ? t('switchToSimple') : t('switchToVisual')}
        </button>
        {busy ? (
          <span role="status" className="text-sm font-medium text-info">
            {busyKind === 'publish' ? t('publishBusy') : busyKind === 'save' ? t('saveBusy') : t('previewBusy')}
          </span>
        ) : null}
        <span className="text-sm text-ink-muted">{mode === 'visual' ? t('desktopMode') : t('mobileMode')}</span>
        {saveNote ? (
          <span role={saveNote.kind === 'ok' ? 'status' : 'alert'} className={`text-sm font-medium ${saveNote.kind === 'ok' ? 'text-ok' : 'text-danger'}`}>
            {saveNote.text}
          </span>
        ) : null}
        {mode === 'simple' ? <span className="ml-auto flex gap-2">{actions(data)}</span> : null}
      </div>

      {siteId && (!snapshot || loadError) && (
        <div role={loadError ? 'alert' : 'status'}>{loadError ? t('themeUnavailable') : t('loading')}
          {loadError && <button type="button" className={BTN} onClick={() => void reloadTheme()}>{t('themeReload')}</button>}
        </div>
      )}
      {(!siteId || snapshot) && <ThemePanel key={generation} overrides={overrides} onChange={setOverrides}
        snapshot={siteId ? snapshot : undefined} reload={reloadTheme} flushRef={flushTheme} />}
      <AiPanel data={data} locale={locale} onReplace={replaceData} />

      {mode === 'visual' ? (
        <div className="mt-3 overflow-hidden rounded-[var(--radius-card)] border border-line" style={{ height: 'calc(100dvh - 12rem)', minHeight: 520 }}>
          <Puck
            key={puckKey}
            config={config}
            dictionary={locale === 'zh-CN' ? PUCK_DICTIONARY_ZH : undefined}
            data={data}
            viewports={viewports}
            height="100%"
            onChange={(d) => setData(d)}
            renderHeaderActions={({ state }) => <div className="flex gap-2">{actions(state.data)}</div>}
            headerTitle={t('title')}
          />
        </div>
      ) : (
        <SimpleMode page={data as unknown as PageData} locale={locale} requiredBlockIds={requiredBlockIds} onChange={(p) => setData(toPuckData(p))} />
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="editor-dialog-title"
        onClose={() => setPanel(null)}
        className="m-auto h-[85dvh] w-[min(1100px,96vw)] rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-floating)] backdrop:bg-scrim"
      >
        <div className="flex h-full flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="editor-dialog-title" className="text-base font-semibold">{panel?.kind === 'publish' ? t('publish') : t('previewTitle')}</h2>
            <button type="button" className={BTN} onClick={() => setPanel(null)}>
              {t('closeEdit')}
            </button>
          </div>
          {panel?.kind === 'preview' ? (
            // 只给 allow-scripts，不给 allow-same-origin：预览页脚本拿不到后台的 Cookie 与存储
            <iframe title={t('previewTitle')} sandbox="allow-scripts" srcDoc={panel.html} className="min-h-0 w-full flex-1 rounded-[var(--radius-control)] border border-line bg-white" />
          ) : null}
          {panel?.kind === 'previewError' ? (
            <p role="alert" className="text-sm text-danger">
              {t('previewFailed', { message: panel.message })}
            </p>
          ) : null}
          {panel?.kind === 'publish' ? (
            panel.issues.length === 0 ? (
              <p role="status" className="text-sm font-medium text-ok">
                {t('publishOk')}
              </p>
            ) : (
              <div role="alert">
                <p className="text-sm font-medium text-danger">{t('publishIssues', { count: panel.issues.length })}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                  {panel.issues.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              </div>
            )
          ) : null}
        </div>
      </dialog>
    </div>
  )
}
