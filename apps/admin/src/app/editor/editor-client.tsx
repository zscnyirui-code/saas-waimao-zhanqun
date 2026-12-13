'use client'
// 编辑器外壳：桌面（≥1024px）用 Puck 三栏所见即所得画布，窄屏默认手机简易模式；预览走服务端渲染器，发布只校验。
import '@puckeditor/core/puck.css'
import { coreRegistry, type PageData, type ThemeOverrides } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_NESTING_DEPTH, MAX_TOTAL_BLOCKS, measurePageTree, validateCanvasTransition } from '@/editor/dnd-guards'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { buildPuckConfig } from '@/editor/puck-config'
import { toPuckData } from '@/editor/puck-data'
import { PUCK_DICTIONARY_ZH } from '@/editor/puck-dictionary'
import { previewAction, publishAction, saveDraftAction } from './actions'
import { AiPanel } from './ai-panel'
import type { EditorLocale } from './demo-page'
import { LocaleCoverage } from './locale-coverage'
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
  persisted?: { pageId: string; draftVersion: number }
  factValues?: Readonly<Record<string, string>>
}
type SaveNote = { kind: 'ok'; text: string; edit: number } | { kind: 'conflict' | 'error'; text: string } | null
type Panel = { kind: 'preview'; html: string } | { kind: 'previewError'; message: string } | { kind: 'publish'; issues: string[] } | null

export function EditorClient({ initialPage, locale, requiredBlockIds, persisted, factValues }: Props) {
  const t = useTranslations('editor')
  const [mode, setMode] = useState<'visual' | 'simple' | null>(null)
  const [data, setData] = useState<Data>(() => toPuckData(initialPage))
  // 整站样式覆盖项：实时透传到画布 Site Theme CSS 变量；puckKey 变化时重挂载 Puck 以装入外部/回滚数据
  const [overrides, setOverrides] = useState<ThemeOverrides>({})
  const [puckKey, setPuckKey] = useState(0)
  const [panel, setPanel] = useState<Panel>(null)
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'preview' | 'publish' | 'save'>('preview')
  const [version, setVersion] = useState(persisted?.draftVersion ?? 0)
  // 服务端版本供下次显式保存使用；成功提示只属于发起保存时的本地编辑序号。
  const [edit, setEdit] = useState(0)
  const [saveNote, setSaveNote] = useState<SaveNote>(null)
  const [guardNote, setGuardNote] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const lastValidDataRef = useRef<Data>(data)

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

  const treeMetrics = useMemo(() => measurePageTree(data, { requiredBlockIds }), [data, requiredBlockIds])

  const config = useMemo(
    () =>
      buildPuckConfig(coreRegistry, {
        locale,
        requiredBlockIds,
        factValues,
        themeOverrides: overrides,
        depthByBlockId: treeMetrics.depthByBlockId,
      }),
    [locale, requiredBlockIds, factValues, overrides, treeMetrics.depthByBlockId],
  )

  const editorOverrides = useMemo(
    () =>
      createEditorOverrides({
        locale,
        requiredBlockIds,
        registry: coreRegistry,
        depthByBlockId: treeMetrics.depthByBlockId,
      }),
    [locale, requiredBlockIds, treeMetrics.depthByBlockId],
  )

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
    const r = await previewAction(d, locale, overrides).catch((e: unknown) => ({ ok: false as const, message: String(e) }))
    setBusy(false)
    setPanel(r.ok ? { kind: 'preview', html: r.html } : { kind: 'previewError', message: r.message })
  }
  const acceptData = (next: Data): void => {
    lastValidDataRef.current = next
    setGuardNote(null)
    setData(next)
    setEdit((n) => n + 1)
  }
  const replaceData = (next: Data): void => {
    acceptData(next)
    setPuckKey((k) => k + 1)
  }
  const handleCanvasChange = (next: Data): void => {
    const check = validateCanvasTransition(lastValidDataRef.current as unknown as PageData, next, coreRegistry, { requiredBlockIds })
    if (!check.ok && (check.reason === 'max_depth' || check.reason === 'max_blocks' || check.reason === 'required_block')) {
      const msg =
        check.reason === 'max_depth'
          ? locale === 'zh-CN'
            ? `已拦截：嵌套层数不可超过 ${MAX_NESTING_DEPTH} 层`
            : `Blocked: maximum nesting depth is ${MAX_NESTING_DEPTH}`
          : check.reason === 'max_blocks'
            ? locale === 'zh-CN'
              ? `已拦截：单页区块总数不可超过 ${MAX_TOTAL_BLOCKS} 个`
              : `Blocked: maximum block count is ${MAX_TOTAL_BLOCKS}`
            : locale === 'zh-CN'
              ? '已拦截：必需区块（询盘入口）不可删除或隐藏'
              : 'Blocked: required inquiry block cannot be removed or hidden'
      setGuardNote(msg)
      setData(lastValidDataRef.current)
      setPuckKey((k) => k + 1)
      return
    }
    acceptData(next)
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
      setSaveNote({ kind: 'ok', edit, text: t('saved', { version: r.draftVersion }) })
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

  if (mode === null)
    return (
      <p role="status" className="mt-6 text-sm text-ink-muted">
        {t('loading')}
      </p>
    )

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
        <span className="text-xs text-ink-muted" data-canvas-metrics="true">
          {locale === 'zh-CN'
            ? `区块 ${treeMetrics.totalBlocks}/${MAX_TOTAL_BLOCKS} · 层级 ${treeMetrics.maxDepth}/${MAX_NESTING_DEPTH} · 🔒 ${requiredBlockIds.length}`
            : `Blocks ${treeMetrics.totalBlocks}/${MAX_TOTAL_BLOCKS} · Depth ${treeMetrics.maxDepth}/${MAX_NESTING_DEPTH} · 🔒 ${requiredBlockIds.length}`}
        </span>
        {guardNote ? (
          <span role="alert" className="text-xs font-medium text-danger">
            {guardNote}
          </span>
        ) : null}
        {saveNote && (saveNote.kind !== 'ok' || saveNote.edit === edit) ? (
          <span role={saveNote.kind === 'ok' ? 'status' : 'alert'} className={`text-sm font-medium ${saveNote.kind === 'ok' ? 'text-ok' : 'text-danger'}`}>
            {saveNote.text}
          </span>
        ) : null}
        {mode === 'simple' ? <span className="ml-auto flex gap-2">{actions(data)}</span> : null}
      </div>

      <ThemePanel overrides={overrides} onChange={setOverrides} />
      <AiPanel data={data} locale={locale} onReplace={replaceData} />
      {persisted ? <LocaleCoverage key={`${locale}:${version}`} persisted={persisted} locale={locale} /> : null}

      {mode === 'visual' ? (
        <div className="mt-3 overflow-hidden rounded-[var(--radius-card)] border border-line" style={{ height: 'calc(100dvh - 12rem)', minHeight: 520 }}>
          <Puck
            key={puckKey}
            config={config}
            overrides={editorOverrides}
            dictionary={locale === 'zh-CN' ? PUCK_DICTIONARY_ZH : undefined}
            data={data}
            viewports={viewports}
            dnd={{ enableDragHandle: true, behavior: 'auto' }}
            height="100%"
            onChange={handleCanvasChange}
            renderHeaderActions={({ state }) => <div className="flex gap-2">{actions(state.data)}</div>}
            headerTitle={t('title')}
          />
        </div>
      ) : (
        <SimpleMode page={data as unknown as PageData} locale={locale} requiredBlockIds={requiredBlockIds} onChange={(p) => replaceData(toPuckData(p))} />
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby="editor-dialog-title"
        onClose={() => setPanel(null)}
        className="m-auto h-[85dvh] w-[min(1100px,96vw)] rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-floating)] backdrop:bg-scrim"
      >
        <div className="flex h-full flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="editor-dialog-title" className="text-base font-semibold">
              {panel?.kind === 'publish' ? t('publish') : t('previewTitle')}
            </h2>
            <button type="button" className={BTN} onClick={() => setPanel(null)}>
              {t('closeEdit')}
            </button>
          </div>
          {panel?.kind === 'preview' ? (
            // 只给 allow-scripts，不给 allow-same-origin：预览页脚本拿不到后台的 Cookie 与存储
            <iframe
              title={t('previewTitle')}
              sandbox="allow-scripts"
              srcDoc={panel.html}
              className="min-h-0 w-full flex-1 rounded-[var(--radius-control)] border border-line bg-white"
            />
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
