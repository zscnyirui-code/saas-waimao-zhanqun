'use client'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
// 编辑器统一外壳：桌面（≥1024px）用 Puck 三栏所见即所得画布，窄屏默认手机简易模式；
// 对齐 Figma E1 [116:254]/[116:256] 顶栏与 Tokens v2，挂载自动保存（C3-06）、编辑锁（C3-07）、
// 版本差异与回滚（C3-08）、多页管理与 301 重定向（C3-10）、整站样式（ThemePanel）与 AI 一句话修改（AiPanel）。
import { FixPlaceLink, type PublishNoticeView } from '@/components/publish-notices'
import '@puckeditor/core/no-external.css'
import type { PageData, ThemeOverrides } from '@platform/sitespec'
import { type Data, Puck } from '@puckeditor/core'
import { useTranslations } from 'next-intl'
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { EditorBlockPropsWorkbench, type EditorBlockSchema, type EditorFactLedgerEntry, type LocalizedBlockPropsMap } from '@/components/editor'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { useToast } from '@/components/ui/toast-viewport'
import { useUnsavedLeaveGuard } from '@/components/ui/use-unsaved-leave-guard'
import { AUTOSAVE_DEBOUNCE_MS, type AutosaveController, type AutosaveState, createAutosaveController } from '@/editor/autosave'
import { defaultBaseTheme } from '@/editor/block-preview'
import { MAX_NESTING_DEPTH, MAX_TOTAL_BLOCKS, measurePageTree, sameDepths, validateCanvasTransition } from '@/editor/dnd-guards'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { useEditorPlugins } from '@/editor/editor-plugins'
import type { EditorPlaceProps } from '@/editor/editor-window-context'
import type { EditorMediaAsset } from '@/editor/factual-photo-guard'
import type { MobileSaveStatus } from '@/editor/mobile-simple'
import { replaceOldStarters, samplesShown } from '@/editor/old-starters'
import { buildPuckConfig } from '@/editor/puck-config'
import { irreplaceableIds, readFactRefusal, requiredBlockIdsOf, toPuckData, typesOfBlocks } from '@/editor/puck-data'
import { PUCK_DICTIONARY_ZH } from '@/editor/puck-dictionary'
import {
  followEntries,
  overtakenRefusals,
  pendingRefusals,
  RefusedContext,
  type RefusedText,
  type RefusedTexts,
  refusedAtEntry,
  refusedKey,
} from '@/editor/refused-text'
import {
  factSentence,
  findTooLong,
  type Jump,
  JumpContext,
  JumpInside,
  type LongText,
  SaveProblem,
  stillThere,
  textLabel,
  textNow,
  tooLongSentence,
  withText,
} from '@/editor/save-problem'
import { sectionName } from '@/editor/section-catalog'
import { counterFrom } from '@/editor/text-limit'
import { deepEqual, findBlockById } from '@/editor/tree'
import type { EditorAiStatus } from '@/server/ai-proposer'
import type { EditLockStatus, SitePageSummary } from '@/server/editor-lifecycle'
import { previewAction, saveDraftAction } from './actions'
import { AiPanel } from './ai-panel'
import type { EditorLocale } from './demo-page'
import { EditConflictCard } from './edit-conflict-card'
import { useEditorFrame } from './editor-frame'
import { EditorWindow, type PublishLine } from './editor-window'
import {
  acquireLockAction,
  createPageAction,
  deletePageAction,
  duplicatePageAction,
  listPagesAction,
  lockStatusAction,
  releaseLockAction,
  renamePageRouteAction,
  renewLockAction,
  restoreVersionAction,
  versionDiffAction,
  versionHistoryAction,
} from './lifecycle-actions'
import { LifecyclePanel, type VersionEntry } from './lifecycle-panel'
import { LocaleCoverage } from './locale-coverage'
import lookEn from './one-click-theme/en.json'
import lookZhCN from './one-click-theme/zh-CN.json'
import { pageTypeName } from './page-type-names'
import { draftStateAction } from './preview-actions'
import { PreviewFrame, type PreviewSource, previewCopy } from './preview-frame'
import { type PublishArtifactMode, publishReleaseAction } from './publish-action'
import { waitForRelease } from './publish-check'
import publishEn from './publish-messages/en.json'
import publishZhCN from './publish-messages/zh-CN.json'
import { SimpleMode } from './simple-mode'
import { ThemePanel } from './theme-panel'
import { useSiteColours } from './use-site-colours'
import windowEn from './window-messages/en.json'
import windowZhCN from './window-messages/zh-CN.json'

const LOCK_HEARTBEAT_MS = 45_000
const RESULT_TOAST_MS = 8_000
/** How long to go on asking whether the site went live after the connection broke: a minute in all */
const LIVE_CHECK_PAUSES_MS = [3_000, 7_000, 15_000, 35_000]

type Props = {
  initialPage: PageData
  locale: EditorLocale
  requiredBlockIds: readonly string[]
  /** 入库模式：所属站点号、页面号与当前草稿版本；缺省为离线草稿（不保存） */
  persisted?: { siteId?: string; pageId: string; draftVersion: number; openedById?: boolean }
  /** 当前页面路由（用于顶栏页选占位展示） */
  currentRoute?: string
  /** 服务端预加载的站点页面摘要（可选，挂载后仍会通过 listPagesAction 刷新） */
  initialPages?: readonly SitePageSummary[]
  factValues?: Readonly<Record<string, string>>
  /** 当前站点内置主题 ID（支持 ALL_BUILTIN_THEMES 全部 14 套主题） */
  baseThemeId?: string
  /** 站点媒体素材清单（用于桌面 editGuard 与手机 mobGuard 实拍位守卫） */
  mediaAssets?: readonly EditorMediaAsset[]
  /** pictures the stored page names that are no longer in the library; said for as long as the page still names one */
  missingPictures?: readonly string[]
  /** Reads that list once the editor is open; null when it could not be read */
  loadPhotos?: (locale: EditorLocale) => Promise<EditorMediaAsset[] | null>
  /** 切换页面回调（缺省走浏览器导航至 /editor?pageId=...） */
  onNavigatePage?: (pageId: string) => void
  /** 版本回滚完成回调（缺省触发当前页刷新以加载回滚后的草稿） */
  onVersionRestored?: (info: { pageId: string; draftVersion: number; restoredFrom: number }) => void
  /** 离开编辑器导航回调（缺省走浏览器跳转，如 /site/pages） */
  onLeaveEditor?: (targetPath: string) => void
  /** 界面语言；缺省与内容语言 locale 相同。内容语言只决定编辑、保存和发布哪一份内容 */
  uiLocale?: EditorLocale
  /** 正在编辑的不是网站默认语言、默认语言又从未发布时传入：发布前必须由商户明确选择 */
  publishGuard?: PublishGuard
  /** False for roles without page.edit: every write control is shown read-only. */
  canEdit?: boolean
  /** false: the member may edit but not publish (site.publish), known before the click */
  canPublish?: boolean
  aiStatus?: EditorAiStatus
}
export type PublishGuard = { language: string; defaultLanguage: string; switchHref: string | null }
const READ_ONLY_PERMISSIONS = { delete: false, drag: false, duplicate: false, edit: false, insert: false }
type SaveNote = { kind: 'ok'; text: string; edit: number } | { kind: 'conflict' | 'error'; text: string } | null
type PreviewRequest = {
  kind: 'previewRequest'
  pageId: string | undefined
  locale: EditorLocale
  edit: number
  overrides: ThemeOverrides
  result?: PreviewShown
  /** stays on screen while it is made again */
  previous?: PreviewShown
}
type PreviewShown =
  | { kind: 'preview'; html: string; source: PreviewSource; older: boolean; made: number; edit: number; overrides: ThemeOverrides; note?: string }
  | { kind: 'previewError'; message: string }
type PublishFeedback =
  | {
      kind: 'ok'
      version: number
      releaseId: string
      status: string
      storagePrefix: string | null
      artifactMode?: PublishArtifactMode
      hostname?: string | null
      artifactFileCount?: number
      notices?: readonly PublishNoticeView[]
    }
  | { kind: 'validation_failed'; issues: string[]; fixes?: readonly string[] }
  | { kind: 'no_site'; message: string }
  | { kind: 'conflict'; message: string; withdrawn?: boolean }
  | { kind: 'forbidden'; message: string }
  | { kind: 'failed'; message: string; previousVersion?: number | null }
  /** the connection broke, and no new version was seen going live since */
  | { kind: 'unknown' }
type Panel = PreviewRequest | { kind: 'publish'; result: PublishFeedback } | null
type LifecycleNotice = { kind: 'ok' | 'error'; text: string } | null
type PagesView = {
  pageId: string | undefined
  locale: EditorLocale
  initialPages: Props['initialPages']
  pages: readonly SitePageSummary[]
  read: { status: 'idle' | 'loading' | 'failed' | 'ready' }
}
type HistoryView = {
  pageId: string | undefined
  locale: EditorLocale
  read: { status: 'idle' | 'loading' | 'failed' } | { status: 'ready'; versions: readonly VersionEntry[] }
}
type Comparison = {
  pageId: string
  locale: EditorLocale
  fromVersion: number
  toVersion: number
  result?: Awaited<ReturnType<typeof versionDiffAction>>
}

const RESTORE_HINT = 'editor.restore-hint:'

/** A restore reloads the editor; its warning is kept for that one load. Storage can be unavailable: then it is not shown. */
function keepRestoreHint(pageId: string, hint: string): void {
  try {
    window.sessionStorage.setItem(RESTORE_HINT + pageId, hint)
  } catch {}
}

function takeRestoreHint(pageId: string): string | null {
  try {
    const hint = window.sessionStorage.getItem(RESTORE_HINT + pageId)
    window.sessionStorage.removeItem(RESTORE_HINT + pageId)
    return hint
  } catch {
    return null
  }
}

function navigateToEditorPage(pageId: string): void {
  try {
    const now = new URLSearchParams(window.location.search)
    const asked = now.get('locale')
    const view = now.get('view') === 'advanced' ? '&view=advanced' : ''
    window.location.assign(`/editor?pageId=${encodeURIComponent(pageId)}${asked === 'en' || asked === 'zh-CN' ? `&locale=${asked}` : ''}${view}`)
  } catch {
    // 非浏览器导航环境忽略
  }
}

/** A status is read out when words come into it, so it stands empty on the page a moment before them */
function LateStatus({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 50)
    return () => clearTimeout(timer)
  }, [])
  return (
    // no room of its own while empty: the easy editor gives every notice a margin
    <div role="status" className="!m-0">
      {ready ? children : null}
    </div>
  )
}

export function EditorClient({
  initialPage,
  locale,
  uiLocale: uiLocaleProp,
  requiredBlockIds: requiredWhenOpened,
  persisted,
  publishGuard,
  currentRoute = '/',
  initialPages,
  factValues,
  baseThemeId: openedThemeId,
  mediaAssets: givenMediaAssets,
  loadPhotos,
  onNavigatePage,
  onVersionRestored,
  onLeaveEditor,
  canEdit = true,
  canPublish = true,
  aiStatus,
  missingPictures,
}: Props) {
  const t = useTranslations('editor')
  const uiLocale = uiLocaleProp ?? locale
  const zh = uiLocale !== 'en'
  const [confirmPublish, setConfirmPublish] = useState<Data | null>(null)
  const publishCopy = zh ? publishZhCN : publishEn
  const windowCopy = zh ? windowZhCN : windowEn
  const frame = useEditorFrame()
  const { pushToast } = useToast()
  const pageSelectId = useId()
  const [mode, setMode] = useState<'visual' | 'simple' | null>(null)
  // Untouched old starter sections are shown as today's samples: a change like any other, stored only when the merchant saves
  const [opened] = useState(() => {
    const stored = toPuckData(initialPage)
    const filled = canEdit && persisted ? replaceOldStarters(initialPage, locale) : null
    return filled?.replaced.length ? { stored, data: toPuckData(filled.page), replaced: filled.replaced } : { stored, data: stored, replaced: [] }
  })
  // until they are stored. They are no change of the merchant's own: leaving asks nothing about them
  const [waiting, setWaiting] = useState(opened.replaced.length > 0)
  const [noteClosed, setNoteClosed] = useState(false)
  const [data, setData] = useState<Data>(opened.data)
  const [loadedPhotos, setLoadedPhotos] = useState<readonly EditorMediaAsset[] | null>(null)
  const mediaAssets = givenMediaAssets ?? loadedPhotos ?? undefined
  useEffect(() => {
    let current = true
    loadPhotos?.(locale).then(
      (photos) => current && setLoadedPhotos(photos),
      () => {},
    )
    return () => {
      current = false
    }
  }, [loadPhotos, locale])
  // 整站样式覆盖项：实时透传到画布 Site Theme CSS 变量；puckKey 变化时重挂载 Puck 以装入外部/回滚数据
  const [overrides, setOverrides] = useState<ThemeOverrides>({})
  // a ready-made look chosen in the easy editor, until the page is read again with its site's look
  const [chosenTheme, setChosenTheme] = useState<{ over: string | undefined; id: string } | null>(null)
  const baseThemeId = chosenTheme && chosenTheme.over === openedThemeId ? chosenTheme.id : openedThemeId
  const setBaseThemeId = useCallback((id: string) => setChosenTheme({ over: openedThemeId, id }), [openedThemeId])
  const [puckKey, setPuckKey] = useState(0)
  const [activePanel, setPanel] = useState<Panel>(null)
  const panel = activePanel?.kind === 'previewRequest' ? (activePanel.result ?? activePanel.previous) : activePanel
  // said once instead of a preview that belongs to the page or language left behind
  const [previewLeft, setPreviewLeft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'preview' | 'publish' | 'checking' | 'save'>('preview')
  // what the easy editor keeps saying about the last publish
  const [publishLine, setPublishLine] = useState<PublishLine | null>(null)
  const [publishResult, setPublishResult] = useState<PublishFeedback | null>(null)
  const publishStartRef = useRef(0)
  const [version, setVersion] = useState(persisted?.draftVersion ?? 0)
  // 服务端版本供下次显式保存使用；成功提示只属于发起保存时的本地编辑序号。
  const [edit, setEdit] = useState(0)
  const [cleanEdit, setCleanEdit] = useState(0)
  const [saveNote, setSaveNote] = useState<SaveNote>(null)
  // 手动保存返回的版本冲突（基于的版本 / 服务器当前版本）；成功保存或回滚后清除
  const [manualConflict, setManualConflict] = useState<{ base: number; current: number } | null>(null)
  const [guardNote, setGuardNote] = useState<string | null>(null)
  const [propsWorkbenchOpen, setPropsWorkbenchOpen] = useState(false)
  const [lastLiveVersion, setLastLiveVersion] = useState<number | null>(null)

  // C3-06 自动保存 / C3-07 编辑锁 / C3-08 版本历史差异与回滚 / C3-10 多页管理
  const [autosaveState, setAutosaveState] = useState<AutosaveState>({ kind: 'idle', version: persisted?.draftVersion ?? 0 })
  const [lock, setLock] = useState<EditLockStatus>({ locked: false })
  const [deletingPageId, setDeletingPageId] = useState<string | null>(null)
  const [pageList, setPageList] = useState<PagesView>({
    pageId: persisted?.pageId,
    locale,
    initialPages,
    pages: initialPages ?? [],
    read: { status: initialPages ? 'ready' : 'idle' },
  })
  const [history, setHistory] = useState<HistoryView>({ pageId: persisted?.pageId, locale, read: { status: 'idle' } })
  const [comparison, setComparison] = useState<Comparison | null>(null)
  const [lifecycleNotice, setLifecycleNotice] = useState<LifecycleNotice>(null)
  const openedPageId = persisted?.pageId
  // The standing line below says it for as long as it is true; this one-load warning covers a load that could not tell.
  const told = (missingPictures?.length ?? 0) > 0
  useEffect(() => {
    const hint = openedPageId ? takeRestoreHint(openedPageId) : null
    if (hint && !told) setLifecycleNotice({ kind: 'error', text: hint })
  }, [openedPageId, told])

  const dialogRef = useRef<HTMLDialogElement>(null)
  const leaveTriggerRef = useRef<HTMLAnchorElement>(null)
  const lastValidDataRef = useRef<Data>(data)
  // what the server holds: it judges the next save against this
  const savedDataRef = useRef<Data>(opened.stored)
  // Puck may keep an earlier render's buttons: Preview reads the conflict from here
  const manualConflictRef = useRef(manualConflict)
  manualConflictRef.current = manualConflict
  const autosaveRef = useRef<AutosaveController<Data> | null>(null)
  // the texts that are too long for the page to be saved, as the last refused save had them
  const [tooLong, setTooLong] = useState<readonly LongText[] | null>(null)
  // what the last refused save said about a confirmed fact: the message of that save, in every editor
  const [factHeld, setFactHeld] = useState<string | null>(null)
  const [jump, setJump] = useState<Jump | null>(null)
  // the text being put right in the message itself: it stays there while it is still typed at its limit
  const [inHand, setInHand] = useState<LongText | null>(null)
  // set on every render: the autosave keeps its first view of the language and of which editor is open
  const sayTooLong = useRef<(long: readonly LongText[]) => string>(() => '')
  const plainWords = useRef<string | null>(null)
  const sayFact = useRef<(page: Data, issue: string) => string>((_page, issue) => issue)
  /**
   * What is said of a refused page, for every place that says so: when a text on it is too long, one plain sentence takes
   * the place of the schema's own words about texts. Whatever else was refused stays as it came.
   */
  const refusedFor = useCallback((page: Data, issues: readonly string[]): string[] => {
    const tooBig = /Too big: expected string/
    // a page can hold a text that is too long and yet be refused for something else only
    const long = issues.some((issue) => tooBig.test(issue)) ? findTooLong(page, FULL_BLOCK_REGISTRY) : []
    setTooLong(long.length > 0 ? long : null)
    // a refusal for a confirmed fact is said in the merchant's words, once per field, and first: the red box says it
    const said = [...new Set(issues.map((issue) => sayFact.current(page, issue)))]
    const fact = said.find((words) => !issues.includes(words)) ?? null
    plainWords.current = long.length > 0 ? sayTooLong.current(long) : fact
    if (plainWords.current === null) return said
    return [plainWords.current, ...said.filter((issue) => issue !== plainWords.current && !tooBig.test(issue))]
  }, [])
  /** What a reason holds besides that sentence, which the red box says */
  const besides = (reason: string): string =>
    plainWords.current !== null && reason.startsWith(plainWords.current) ? reason.slice(plainWords.current.length).replace(/^; /, '') : reason
  /** A reason inside a sentence of its own, unless it already says by itself that the page is not saved */
  const inWords = (reason: string, wrap: (reason: string) => string): string =>
    plainWords.current !== null && reason.startsWith(plainWords.current) ? reason : wrap(reason)
  const savingForPreviewRef = useRef(false)
  const savingByHandRef = useRef(false)
  const previewsMadeRef = useRef(0)
  const editRef = useRef(edit)
  editRef.current = edit
  const heldByMeRef = useRef(false)
  const isReadOnlyByLock = lock.locked && !lock.heldByMe
  const isReadOnly = !canEdit || isReadOnlyByLock
  const isReadOnlyRef = useRef(isReadOnly)
  isReadOnlyRef.current = isReadOnly
  const persistedPageId = persisted?.pageId
  const initialDraftVersion = persisted?.draftVersion ?? 0

  const hasUnsavedChanges = edit > cleanEdit || autosaveState.kind === 'dirty' || autosaveState.kind === 'error'
  // formatted texts the site cannot take: they wait in their sections and are part of no draft
  const [refusedByKey, setRefusedByKey] = useState<ReadonlyMap<string, RefusedText>>(new Map())
  /** text that was never saved does not go without a word */
  const tellDropped = useCallback(
    (type: string) => {
      const name = sectionName(type, uiLocale)
      pushToast({ tone: 'warn', message: windowCopy.rtDropped.replace('{name}', () => name), durationMs: RESULT_TOAST_MS })
    },
    [pushToast, uiLocale, windowCopy],
  )
  const refused = useMemo<RefusedTexts>(
    () => ({
      get: (blockId, field) => refusedByKey.get(refusedKey(blockId, field)),
      atEntry: (blockId, list, items, at, key) => refusedAtEntry(refusedByKey, blockId, list, items, at, key),
      follow: (blockId, list, before, after) => {
        // an entry that was taken out takes what waited in it along
        const kept = followEntries(refusedByKey, blockId, list, before, after)
        if (kept.size < refusedByKey.size) tellDropped(findBlockById(data, blockId)?.type ?? '')
        setRefusedByKey((now) => followEntries(now, blockId, list, before, after))
      },
      put: (text) => setRefusedByKey((now) => new Map(now).set(refusedKey(text.blockId, text.field), text)),
      drop: (blockId, field) =>
        setRefusedByKey((now) => {
          if (!now.has(refusedKey(blockId, field))) return now
          const next = new Map(now)
          next.delete(refusedKey(blockId, field))
          return next
        }),
    }),
    [refusedByKey, data, tellDropped],
  )
  // the box takes the text as it is now, so the words that waited in it go: the merchant hears it, open box or not
  const dataBefore = useRef(data)
  useEffect(() => {
    const before = dataBefore.current
    dataBefore.current = data
    if (before === data) return
    for (const { type, text, now } of overtakenRefusals(refusedByKey, before, data)) {
      if (now) {
        refused.put(now)
        continue
      }
      refused.drop(text.blockId, text.field)
      tellDropped(type)
    }
  }, [data, refusedByKey, refused, tellDropped])
  const leaveGuard = useUnsavedLeaveGuard({
    dirty: hasUnsavedChanges || pendingRefusals(refusedByKey, data).length > 0,
    currentPath: '/editor',
    onLeave: (targetPath) => {
      let released: Promise<unknown> = Promise.resolve()
      if (heldByMeRef.current && persistedPageId) {
        heldByMeRef.current = false
        released = releaseLockAction(persistedPageId).catch(() => {})
      }
      if (onLeaveEditor) {
        onLeaveEditor(targetPath)
      } else {
        const go = (): void => {
          try {
            window.location.assign(targetPath)
          } catch {
            // 非浏览器导航环境忽略
          }
        }
        // opened in a window of its own: closing it brings the admin page behind it back
        if (frame && window.opener) {
          void Promise.race([released, new Promise((done) => setTimeout(done, 1_000))]).then(() => {
            window.close()
            setTimeout(go, 300)
          })
        } else go()
      }
    },
  })

  // 只在视图提交后更换标记。离开不撤销服务端新建，但切回也不能再消费旧回执。
  const createScope = useRef<{ pageId: string; locale: EditorLocale } | null>(null)
  useLayoutEffect(() => {
    createScope.current = persistedPageId ? { pageId: persistedPageId, locale } : null
    return () => {
      createScope.current = null
    }
  }, [persistedPageId, locale])

  // 复制和随后刷新共用一把本地互斥锁；切页、换语言或卸载即作废，切回也不接旧回执。
  const duplicateScope = useRef<{ pageId: string; locale: EditorLocale; pending: boolean } | null>(null)
  const [duplicating, setDuplicating] = useState(false)
  useLayoutEffect(() => {
    duplicateScope.current = persistedPageId ? { pageId: persistedPageId, locale, pending: false } : null
    setDuplicating(false)
    return () => {
      duplicateScope.current = null
    }
  }, [persistedPageId, locale])

  const hasRealSite = Boolean(persisted?.siteId && persistedPageId)
  // 真实站点预览显示所保存的那一版（内容/样式改动时提示可刷新，切页/切语言提示已停止）；无真实站点的合成离线草稿切走即丢弃旧回包。
  if (activePanel?.kind === 'previewRequest') {
    if (hasRealSite) {
      if (activePanel.pageId !== persistedPageId || activePanel.locale !== locale) {
        if (!activePanel.result) setPreviewLeft(true)
        setPanel(null)
      }
    } else if (
      activePanel.pageId !== persistedPageId ||
      activePanel.locale !== locale ||
      activePanel.edit !== edit ||
      !deepEqual(activePanel.overrides, overrides)
    ) {
      setPanel(null)
    }
  }

  // 当前路由不是站点清单。新页面、语言或服务端预载到达时，旧读取不再属于这个视图。
  if (pageList.pageId !== persistedPageId || pageList.locale !== locale || pageList.initialPages !== initialPages) {
    setPageList({ pageId: persistedPageId, locale, initialPages, pages: initialPages ?? [], read: { status: initialPages ? 'ready' : 'idle' } })
  }
  const { pages } = pageList

  // 切页或切换语言即使随后切回，也不复用先前的历史或在途请求。仅切换语言不触发额外加载。
  if (history.pageId !== persistedPageId || history.locale !== locale) setHistory({ pageId: persistedPageId, locale, read: { status: 'idle' } })
  const versions = history.read.status === 'ready' ? history.read.versions : []

  // 离开本次选择就丢弃它，不在切回同页、同语言或同版本对时恢复旧反馈。
  if (
    comparison &&
    (comparison.pageId !== persistedPageId ||
      comparison.locale !== locale ||
      comparison.toVersion !== versions[0]?.version ||
      !versions.some((v) => v.version === comparison.fromVersion))
  )
    setComparison(null)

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

  const loadPages = useCallback(async (): Promise<void> => {
    // 同一视图仅接收最后一次读取；刷新失败时保留真实的预载或上次列表。
    const request = { status: 'loading' as const }
    setPageList((view) => ({ ...view, read: request }))
    const res = await listPagesAction().catch(() => null)
    setPageList((view) => {
      if (view.read !== request) return view
      return res?.ok ? { ...view, pages: res.pages, read: { status: 'ready' } } : { ...view, read: { status: 'failed' } }
    })
  }, [])

  const loadVersions = useCallback(async (pageId: string): Promise<void> => {
    // 每轮读取独占一个占位；即便返回相同版本对，也不接回上一轮的对比。
    const request = { status: 'loading' as const }
    setHistory((view) => (view.pageId === pageId ? { ...view, read: request } : view))
    setComparison((current) => (current?.pageId === pageId ? null : current))
    const res = await versionHistoryAction(pageId).catch(() => null)
    setHistory((view) => {
      if (view.read !== request) return view
      return { ...view, read: res?.ok ? { status: 'ready', versions: res.versions } : { status: 'failed' } }
    })
  }, [])

  // C3-06：2 秒防抖自动保存控制器（仅入库模式启用；版本冲突停写、网络异常保留待存稿并在重连后 flush）
  useEffect(() => {
    if (!persistedPageId) {
      autosaveRef.current = null
      setAutosaveState({ kind: 'idle', version: 0 })
      return
    }
    const ctrl = createAutosaveController<Data>({
      initialVersion: initialDraftVersion,
      debounceMs: AUTOSAVE_DEBOUNCE_MS,
      save: async (payload, baseVersion) => {
        if (isReadOnlyRef.current) {
          return {
            ok: false,
            issues: [zh ? '当前页面正在由他人编辑，已暂停自动保存' : 'Page is locked by another editor'],
          }
        }
        const editAtSaveStart = editRef.current
        const r = await (savingForPreviewRef.current
          ? saveDraftAction(persistedPageId, locale, baseVersion, payload, true)
          : saveDraftAction(persistedPageId, locale, baseVersion, payload))
        if (r.ok) {
          setTooLong(null)
          setFactHeld(null)
          // what an earlier "Save draft" was refused for is not in the page any more
          setSaveNote((note) => (note?.kind === 'error' ? null : note))
          savedDataRef.current = payload
          setWaiting(false)
          setVersion(r.draftVersion)
          setManualConflict(null)
          setCleanEdit((prev) => Math.max(prev, editAtSaveStart))
          void loadVersions(persistedPageId)
          return { ok: true, draftVersion: r.draftVersion }
        }
        if ('conflict' in r) {
          // 读取真实版本记录，供冲突卡片做只读比较
          void loadVersions(persistedPageId)
          return { ok: false, conflict: true, currentVersion: r.currentVersion }
        }
        const fact = r.issues.find((issue) => readFactRefusal(issue))
        setFactHeld(fact ? sayFact.current(payload, fact) : null)
        return { ok: false, issues: refusedFor(payload, r.issues) }
      },
      onStateChange: (next) => setAutosaveState(next),
    })
    autosaveRef.current = ctrl
    setAutosaveState(ctrl.getState())

    const onOnline = (): void => {
      if (ctrl.getState().kind === 'error' && !isReadOnlyRef.current) {
        void ctrl.flush()
      }
    }
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('online', onOnline)
      ctrl.dispose()
      autosaveRef.current = null
    }
  }, [persistedPageId, initialDraftVersion, locale, zh, loadVersions, refusedFor])

  // C3-07 / C3-08 / C3-10：挂载时申请编辑锁 + 心跳续期 + 卸载释放 + 加载站点页面与版本历史
  useEffect(() => {
    if (!persistedPageId) return
    let cancelled = false

    const initLifecycle = async (): Promise<void> => {
      const lockRes = await acquireLockAction(persistedPageId).catch(() => null)
      if (!cancelled && lockRes?.ok) {
        heldByMeRef.current = lockRes.acquired
        setLock({
          locked: true,
          heldByMe: lockRes.acquired,
          holderUserId: lockRes.holderUserId,
          holderName: lockRes.holderName,
          expiresAt: lockRes.expiresAt,
        })
        // locked by a colleague: the page as it is stored, with nothing waiting to be saved
        // what was typed or stored meanwhile stays on the screen
        if (!lockRes.acquired && opened.replaced.length && lastValidDataRef.current === opened.data && savedDataRef.current === opened.stored) {
          lastValidDataRef.current = opened.stored
          setData(opened.stored)
          setWaiting(false)
          setPuckKey((k) => k + 1)
        }
      }
      if (!cancelled) {
        await Promise.all([loadPages(), loadVersions(persistedPageId)])
      }
    }
    void initLifecycle()

    const heartbeat = setInterval(() => {
      if (!heldByMeRef.current) return
      void renewLockAction(persistedPageId)
        .then(async (r) => {
          if (cancelled || !r.ok) return
          if (!r.renewed) {
            heldByMeRef.current = false
            const st = await lockStatusAction(persistedPageId).catch(() => null)
            if (!cancelled && st?.ok) setLock(st.status)
          }
        })
        .catch(() => {})
    }, LOCK_HEARTBEAT_MS)

    return () => {
      cancelled = true
      clearInterval(heartbeat)
      if (heldByMeRef.current) {
        heldByMeRef.current = false
        void releaseLockAction(persistedPageId).catch(() => {})
      }
    }
  }, [persistedPageId, loadPages, loadVersions, opened])

  // locked on the canvas; with several forms on the page each can go: every change is checked against the stored page
  const requiredBlockIds = useMemo(() => irreplaceableIds(initialPage, requiredWhenOpened), [initialPage, requiredWhenOpened])
  const treeMetrics = useMemo(() => measurePageTree(data, { requiredBlockIds }), [data, requiredBlockIds])
  // Puck mounts a new input whenever `config` or `overrides` changes identity, so typing must not rebuild them:
  // the depth map keeps its identity until a block is added, removed or moved.
  const depthRef = useRef(treeMetrics.depthByBlockId)
  if (!sameDepths(depthRef.current, treeMetrics.depthByBlockId)) depthRef.current = treeMetrics.depthByBlockId
  const depthByBlockId = depthRef.current

  const baseTheme = useMemo(() => defaultBaseTheme(baseThemeId), [baseThemeId])

  const requiredTypes = useMemo(() => typesOfBlocks(initialPage, requiredBlockIds), [initialPage, requiredBlockIds])
  const config = useMemo(
    () =>
      buildPuckConfig(FULL_BLOCK_REGISTRY, {
        locale: uiLocale,
        contentLocale: locale,
        requiredBlockIds,
        requiredTypes,
        factValues,
        baseTheme,
        themeOverrides: overrides,
        depthByBlockId,
        mediaAssets,
        // the owner's choice of Dec 30, 2026: what is inserted publishes as it is
        sampleContent: true,
      }),
    [uiLocale, locale, requiredBlockIds, requiredTypes, factValues, baseTheme, overrides, depthByBlockId, mediaAssets],
  )

  const editorOverrides = useMemo(
    () =>
      createEditorOverrides({
        locale: uiLocale,
        requiredBlockIds,
        registry: FULL_BLOCK_REGISTRY,
        depthByBlockId,
      }),
    [uiLocale, requiredBlockIds, depthByBlockId],
  )

  const [siteRevision, setSiteRevision] = useState<{ from: string; to: string } | null>(null)
  const colours = useSiteColours({
    siteId: persisted?.siteId ?? null,
    themeId: baseTheme.id,
    base: baseTheme.tokens,
    overrides,
    onChange: setOverrides,
    onThemeChange: setBaseThemeId,
    onRefused: ({ of, why }) => {
      const message = of === 'look' ? (zh ? lookZhCN : lookEn)[why] : t(why === 'conflict' ? 'themeConflict' : 'themeSaveFailed')
      pushToast({ tone: 'danger', message, durationMs: RESULT_TOAST_MS })
    },
  })
  // a page that belongs to no site yet has nowhere to keep a combination
  const editorPlugins = useEditorPlugins(
    uiLocale,
    persisted?.siteId
      ? { siteId: persisted.siteId, canEdit: !isReadOnly, registry: FULL_BLOCK_REGISTRY, requiredBlockIds, onSiteChange: setSiteRevision }
      : null,
  )

  const siteId = persisted?.siteId ?? null
  const place = useMemo<EditorPlaceProps>(
    () => ({ uiLocale, contentLocale: locale, canEdit: !isReadOnly, siteId, pageId: persistedPageId ?? null, requiredBlockIds }),
    [uiLocale, locale, isReadOnly, siteId, persistedPageId, requiredBlockIds],
  )
  const notify = useCallback(
    (message: string, tone: 'success' | 'danger' | 'info' = 'success') => {
      pushToast({ tone, message })
    },
    [pushToast],
  )

  const viewports = useMemo(
    () => [
      { width: 360, height: 'auto' as const, label: t('viewportMobile'), icon: 'Smartphone' as const },
      { width: 768, height: 'auto' as const, label: t('viewportTablet'), icon: 'Tablet' as const },
      { width: 1280, height: 'auto' as const, label: t('viewportDesktop'), icon: 'Monitor' as const },
    ],
    [t],
  )

  const blockReadOnlyEdit = (): void => {
    setGuardNote(zh ? '当前页面由他人编辑中，已拦截修改（只读模式）' : 'Blocked: page is locked in read-only mode by another editor')
    setData(lastValidDataRef.current)
    setPuckKey((k) => k + 1)
  }

  /** Saves first, then shows the page as that saved version has it. On the practice page nothing is saved. */
  const doPreview = async (previous?: PreviewShown): Promise<void> => {
    setBusyKind('preview')
    setBusy(true)
    // the colours picked just now are on the preview: they are stored before it is made
    if (!colours.settled()) await colours.flush()
    // a colour the site refused has left the canvas, and is on no preview
    const look = colours.current()
    const note = colours.refused() ? windowCopy.colourNotPreviewed : undefined
    const request: PreviewRequest = {
      kind: 'previewRequest',
      pageId: persistedPageId,
      locale,
      edit: editRef.current,
      overrides: look,
      ...(previous ? { previous } : {}),
    }
    const finish = (result: PreviewShown): void => {
      setBusy(false)
      setPanel((current) => (current === request ? { ...request, result } : current))
    }
    setPreviewLeft(false)
    setPanel(request)
    const d = lastValidDataRef.current
    if (hasRealSite) {
      // a preview that lacks the newest edits is not shown as if it had them
      const words = previewCopy(zh)
      const lost = manualConflictRef.current ? words.conflict : isReadOnlyRef.current && !deepEqual(d, savedDataRef.current) ? words.lockedOut : null
      const refused = lost ? words.notSaved.replace('{reason}', lost) : isReadOnlyRef.current ? null : await saveForPreview()
      if (refused) return finish({ kind: 'previewError', message: refused })
    }
    const stored = hasRealSite && persistedPageId ? (autosaveRef.current?.getVersion() ?? version) : 0
    const r = await (hasRealSite && persistedPageId && stored > 0
      ? previewAction(d, locale, look, persistedPageId, stored)
      : persisted?.openedById && persistedPageId
        ? previewAction(d, locale, look, persistedPageId)
        : previewAction(d, locale, look)
    ).catch((e: unknown) => ({ ok: false as const, message: String(e) }))
    if (!r.ok) {
      const why = refusedFor(d, r.message.split('; ')).join(' ')
      return finish({ kind: 'previewError', message: inWords(why, () => t('previewFailed', { message: r.message })) })
    }
    const source = hasRealSite && persistedPageId && stored > 0 ? { pageId: persistedPageId, version: stored, locale, overrides: look } : null
    const older = 'older' in r && r.older === true
    finish({ kind: 'preview', html: r.html, source, older, made: ++previewsMadeRef.current, edit: request.edit, overrides: look, note })
  }

  const acceptData = (next: Data): void => {
    if (isReadOnlyRef.current) {
      blockReadOnlyEdit()
      return
    }
    lastValidDataRef.current = next
    setGuardNote(null)
    setData(next)
    setEdit((n) => n + 1)
    autosaveRef.current?.schedule(next)
  }

  const replaceData = (next: Data): boolean => {
    if (isReadOnlyRef.current) {
      blockReadOnlyEdit()
      return false
    }
    acceptData(next)
    setPuckKey((k) => k + 1)
    return true
  }

  // Asks the server: another editor may have taken the lock since the last heartbeat.
  const lockHolderNow = async (): Promise<string | null> => {
    if (!persistedPageId) return null
    // A tab that holds no lock cannot lose one unnoticed: the lock it last read is the answer
    if (!heldByMeRef.current) return lock.locked && !lock.heldByMe ? lock.holderName : null
    const st = await lockStatusAction(persistedPageId)
    if (!st.ok) throw new Error('lock status unavailable')
    if (!st.status.locked || st.status.heldByMe) return null
    heldByMeRef.current = false
    setLock(st.status)
    return st.status.holderName
  }

  const handleCanvasChange = (next: Data): void => {
    // Puck may report a change while mounting; a role that cannot edit keeps the stored draft without a lock warning.
    if (!canEdit) return
    if (isReadOnlyRef.current) {
      blockReadOnlyEdit()
      return
    }
    const stored = savedDataRef.current as unknown as PageData
    const check = validateCanvasTransition(stored, next, FULL_BLOCK_REGISTRY, {
      requiredBlockIds: [...new Set([...requiredBlockIds, ...requiredBlockIdsOf(stored)])],
    })
    if (!check.ok && (check.reason === 'max_depth' || check.reason === 'max_blocks' || check.reason === 'required_block')) {
      const msg =
        check.reason === 'max_depth'
          ? zh
            ? `已拦截：嵌套层数不可超过 ${MAX_NESTING_DEPTH} 层`
            : `Blocked: maximum nesting depth is ${MAX_NESTING_DEPTH}`
          : check.reason === 'max_blocks'
            ? zh
              ? `已拦截：单页区块总数不可超过 ${MAX_TOTAL_BLOCKS} 个`
              : `Blocked: maximum block count is ${MAX_TOTAL_BLOCKS}`
            : zh
              ? '已拦截：必需区块（询盘入口）不可删除或隐藏'
              : 'Blocked: required inquiry block cannot be removed or hidden'
      setGuardNote(msg)
      setData(lastValidDataRef.current)
      setPuckKey((k) => k + 1)
      return
    }
    acceptData(next)
  }

  const easy = frame?.view === 'easy' && frame.wide === true
  const initialHistory = opened.replaced.length && data === opened.data ? { histories: [{ state: { data: opened.stored } }] } : undefined
  const noted = useMemo(
    () => (waiting && !isReadOnly ? samplesShown(data as unknown as PageData, locale, opened.replaced) : 0),
    [waiting, isReadOnly, data, locale, opened],
  )

  /** Every publish ends here, so it always ends with a message: a toast, and what happened in the dialog or the bar. */
  const showPublishResult = (result: PublishFeedback): void => {
    setPublishResult(result)
    if (result.kind === 'ok') {
      const time = new Intl.DateTimeFormat(uiLocale, { timeStyle: 'short' }).format(new Date())
      const details = (result.notices?.length ?? 0) > 0
      setLastLiveVersion(result.version)
      setPublishLine({ kind: 'live', hostname: result.hostname ?? null, time, details })
      pushToast({ tone: 'success', message: windowCopy.published, durationMs: RESULT_TOAST_MS })
      // the easy editor's bar says it and links to the site; the dialog comes only with something to act on
      setPanel(easy && !details ? null : { kind: 'publish', result })
    } else if (result.kind === 'unknown') {
      setPublishLine({ kind: 'unknown', hostname: null })
      pushToast({ tone: 'warn', message: windowCopy.unknown, durationMs: RESULT_TOAST_MS })
      setPanel(easy ? null : { kind: 'publish', result })
    } else {
      setPublishLine({ kind: 'failed', details: true })
      pushToast({ tone: 'danger', message: windowCopy.notPublished, durationMs: RESULT_TOAST_MS })
      setPanel({ kind: 'publish', result })
    }
  }

  /** The answer was lost: the live version says what happened. */
  const showWhatIsLive = async (pausesMs: readonly number[]): Promise<void> => {
    setBusyKind('checking')
    setBusy(true)
    const live = await waitForRelease(() => performance.now() - publishStartRef.current, pausesMs)
    setBusy(false)
    showPublishResult(
      live
        ? { kind: 'ok', version: live.version, releaseId: live.releaseId, status: 'LIVE', storagePrefix: null, hostname: live.hostname }
        : { kind: 'unknown' },
    )
  }

  /** Nothing goes live while a section holds a text that is not in the page: says which one */
  const stopForRefused = (d: Data): boolean => {
    const waiting = pendingRefusals(refusedByKey, d)[0]
    if (!waiting) return false
    // the advanced editor has no box for this text: the way back to the one that has is named
    const why = (waiting.text.content.type === 'number' ? windowCopy.numberBlocked : easy ? windowCopy.rtBlocked : windowCopy.rtBlockedAdvanced)
      .replace('{name}', () => sectionName(waiting.type, uiLocale))
      .replace('{simple}', windowCopy.simple)
    setPublishLine({ kind: 'failed', why, details: false })
    pushToast({ tone: 'danger', message: why, durationMs: RESULT_TOAST_MS })
    return true
  }

  const namedSection = (type: string): string => (easy ? sectionName(type, uiLocale) : (FULL_BLOCK_REGISTRY.get(type)?.label[uiLocale] ?? type))
  sayTooLong.current = (long) => tooLongSentence(long, uiLocale, namedSection)
  sayFact.current = (page, issue) => factSentence(issue, page, uiLocale, namedSection)
  // the editor for phones has no field for a section inside a section, an entry of a list or the page itself
  const phone = !easy && mode === 'simple'
  // a section that has been deleted since is not spoken of any more
  const long = tooLong ? stillThere(data, tooLong) : []
  const held = phone && inHand && stillThere(data, [inHand]).length > 0 && textNow(data, inHand).length >= counterFrom(inHand.max)
  const first = held ? inHand : long[0]
  const sectionLabel = (type: string): string => FULL_BLOCK_REGISTRY.get(type)?.label[uiLocale] ?? type
  const saveProblem = first ? (
    <SaveProblem
      words={long.length > 0 ? sayTooLong.current(long) : textLabel(first, uiLocale, sectionLabel)}
      said={long.length > 0}
      locale={uiLocale}
      onGo={() => setJump({ to: { ...first, text: textNow(data, first) } })}
      {...(phone
        ? {
            edit: {
              to: first,
              value: textNow(data, first),
              sectionName: sectionLabel,
              onChange: (text: string) => void replaceData(withText(data, first, text)),
              onHold: (on: boolean) => setInHand(on ? first : null),
            },
          }
        : {})}
    />
  ) : factHeld ? (
    <SaveProblem words={factHeld} locale={uiLocale} />
  ) : null

  const doPublish = async (d: Data, draftVersion = version): Promise<void> => {
    if (isReadOnlyRef.current) {
      setGuardNote(windowCopy.readOnly)
      pushToast({ tone: 'danger', message: windowCopy.readOnly })
      return
    }
    if (stopForRefused(d)) return
    const editAtPublishStart = editRef.current
    setPublishLine(null)
    setBusyKind('publish')
    setBusy(true)
    // a picked colour goes live with the page: without it, nothing is published
    if (!colours.settled() && !(await colours.flush())) {
      setBusy(false)
      setPublishLine({ kind: 'failed', why: t('themeSaveFailed'), details: false })
      pushToast({ tone: 'danger', message: windowCopy.notPublished, durationMs: RESULT_TOAST_MS })
      return
    }
    publishStartRef.current = performance.now()
    const publishTarget = persisted
      ? { siteId: persisted.siteId ?? null, pageId: persisted.pageId, expectedDraftVersion: draftVersion }
      : { siteId: null, pageId: null, expectedDraftVersion: null }
    const r = await publishReleaseAction(d, locale, publishTarget).catch(() => null)
    if (r === null) {
      await showWhatIsLive(LIVE_CHECK_PAUSES_MS)
      return
    }
    setBusy(false)
    if (r.ok) {
      setWaiting(false)
      setCleanEdit((prev) => Math.max(prev, editAtPublishStart))
      if (editRef.current === editAtPublishStart) {
        autosaveRef.current?.resetVersion(draftVersion)
      }
      showPublishResult({
        kind: 'ok',
        version: r.version,
        releaseId: r.releaseId,
        status: r.status,
        storagePrefix: r.storagePrefix,
        artifactMode: r.artifactMode,
        hostname: r.hostname,
        artifactFileCount: r.artifactFileCount,
        notices: r.notices,
      })
    } else if (r.code === 'validation_failed') {
      const issues = refusedFor(d, r.issues)
      // each way to put one right stays with its own issue
      const fixes = 'fixes' in r ? issues.map((issue) => r.fixes?.[r.issues.indexOf(issue)] ?? '') : undefined
      showPublishResult({ kind: 'validation_failed', issues, ...(fixes ? { fixes } : {}) })
    } else if (r.code === 'no_site') {
      showPublishResult({ kind: 'no_site', message: r.message })
    } else if (r.code === 'conflict') {
      const withdrawn = 'reason' in r && r.reason === 'withdrawn_while_publishing'
      showPublishResult({ kind: 'conflict', message: r.message, ...(withdrawn ? { withdrawn } : {}) })
    } else if (r.code === 'forbidden') {
      showPublishResult({ kind: 'forbidden', message: r.message })
    } else {
      showPublishResult({ kind: 'failed', message: r.message, previousVersion: lastLiveVersion })
    }
  }

  const draftStateOf = async (of: number) => (persistedPageId ? await draftStateAction(persistedPageId, of).catch(() => 'other' as const) : 'other')

  /** The autosave knows only of changes: what was filled in on opening is handed to it when something has to be stored */
  const scheduleUnsent = (controller: AutosaveController<Data>): void => {
    const { kind } = controller.getState()
    if ((kind === 'idle' || kind === 'saved') && !deepEqual(lastValidDataRef.current, savedDataRef.current)) controller.schedule(lastValidDataRef.current)
  }

  /** Saves what is on the canvas, after a save that is still on its way; false when it is not stored. */
  const saveNow = async (): Promise<boolean> => {
    const controller = autosaveRef.current
    if (!controller || isReadOnlyRef.current) return false
    scheduleUnsent(controller)
    const unsent = controller.getState().kind !== 'saved' && controller.getState().kind !== 'idle'
    await controller.flush()
    // nothing new to send, but what Preview stored would be cleared again: it is saved once more, to stay
    if (!unsent && (await draftStateOf(controller.getVersion())) !== 'kept') {
      controller.schedule(lastValidDataRef.current)
      await controller.flush()
    }
    const { kind } = controller.getState()
    if (kind !== 'saved' && kind !== 'idle') return false
    setManualConflict(null)
    return true
  }

  /** Stores what is not stored yet, as a version that is cleared again after a while; why not, when that fails. */
  const saveForPreview = async (): Promise<string | null> => {
    const controller = autosaveRef.current
    if (!controller) return null
    if (!isReadOnlyRef.current) scheduleUnsent(controller)
    savingForPreviewRef.current = true
    await controller.flush().finally(() => {
      savingForPreviewRef.current = false
    })
    // typing on while it is saved is fine: the preview shows what was stored and says so
    const state = controller.getState()
    const why = state.kind === 'conflict' ? previewCopy(zh).conflict : state.kind === 'error' ? state.message : null
    return why === null ? null : inWords(why, (reason) => previewCopy(zh).notSaved.replace('{reason}', () => reason))
  }

  /** The easy editor has no separate step for saving: publishing stores the page first. */
  const saveAndPublish = async (): Promise<void> => {
    if (stopForRefused(lastValidDataRef.current)) return
    if (persisted && !isReadOnlyRef.current) {
      setBusyKind('save')
      setBusy(true)
      const saved = await saveNow()
      setBusy(false)
      if (!saved) {
        const state = autosaveRef.current?.getState()
        const why =
          state?.kind === 'conflict'
            ? windowCopy.saveConflict
            : state?.kind === 'error'
              ? // the sentence stands in the red box already
                besides(state.message) === state.message
                ? windowCopy.saveRefused.replace('{reason}', () => state.message)
                : besides(state.message) || undefined
              : undefined
        setPublishLine({ kind: 'failed', why, details: false })
        pushToast({ tone: 'danger', message: windowCopy.notPublished, durationMs: RESULT_TOAST_MS })
        return
      }
    }
    const d = lastValidDataRef.current
    if (publishGuard) setConfirmPublish(d)
    else await doPublish(d, autosaveRef.current?.getVersion() ?? version)
  }

  /** Save draft. The autosave waits meanwhile, and takes up whatever was typed since. */
  const doSave = async (): Promise<void> => {
    if (!persisted || isReadOnlyRef.current || savingByHandRef.current) return
    savingByHandRef.current = true
    const controller = autosaveRef.current
    setBusyKind('save')
    setBusy(true)
    try {
      // the draft is saved after the theme choices before it
      if (!colours.settled()) await colours.flush()
      await controller?.hold()
      await saveByHand(persisted.pageId, lastValidDataRef.current, controller)
    } finally {
      savingByHandRef.current = false
      const newest = lastValidDataRef.current
      controller?.resume(deepEqual(newest, savedDataRef.current) ? null : newest)
      setBusy(false)
    }
  }

  const saveByHand = async (pageId: string, d: Data, controller: AutosaveController<Data> | null): Promise<void> => {
    const editAtStart = editRef.current
    // the version of the autosave that was waited for, which this render may not know yet
    const base = controller?.getVersion() ?? version
    // stored as it is, to stay: pressing Save draft again adds nothing
    if (deepEqual(d, savedDataRef.current) && (await draftStateOf(base)) === 'kept') {
      controller?.resetVersion(base, true)
      setTooLong(null)
      setFactHeld(null)
      setManualConflict(null)
      setCleanEdit((prev) => Math.max(prev, editAtStart))
      setSaveNote({ kind: 'ok', edit: editAtStart, text: t('saved', { version: base }) })
      return
    }
    const r = await saveDraftAction(pageId, locale, base, d).catch((e: unknown) => ({ ok: false as const, issues: [String(e)] }))
    if (r.ok) {
      setTooLong(null)
      setFactHeld(null)
      savedDataRef.current = d
      setWaiting(false)
      setVersion(r.draftVersion)
      setCleanEdit((prev) => Math.max(prev, editAtStart))
      setManualConflict(null)
      setSaveNote({ kind: 'ok', edit: editAtStart, text: t('saved', { version: r.draftVersion }) })
      // what waited to be saved by itself is in this save: Preview must not store it once more
      controller?.resetVersion(r.draftVersion, true)
      void loadVersions(pageId)
    } else if ('conflict' in r) {
      setManualConflict({ base, current: r.currentVersion })
      setSaveNote({ kind: 'conflict', text: t('saveConflict', { version: r.currentVersion }) })
      // 读取真实版本记录，供冲突卡片做只读比较
      void loadVersions(pageId)
    } else {
      const fact = r.issues.find((issue) => readFactRefusal(issue))
      setFactHeld(fact ? sayFact.current(d, fact) : null)
      const rest = besides(refusedFor(d, r.issues).join('; '))
      setSaveNote(rest ? { kind: 'error', text: t('saveFailed', { message: rest }) } : null)
    }
  }

  const handleTakeoverLock = async (): Promise<void> => {
    if (!persistedPageId) return
    const res = await acquireLockAction(persistedPageId).catch((e: unknown) => ({ ok: false as const, message: String(e) }))
    if (res.ok) {
      heldByMeRef.current = res.acquired
      setLock({
        locked: true,
        heldByMe: res.acquired,
        holderUserId: res.holderUserId,
        holderName: res.holderName,
        expiresAt: res.expiresAt,
      })
      if (res.acquired) {
        setGuardNote(null)
        setLifecycleNotice({ kind: 'ok', text: zh ? '已获取编辑锁，恢复可编辑状态' : 'Edit lock acquired' })
      }
    } else {
      setLifecycleNotice({ kind: 'error', text: res.message })
    }
  }

  /** Leaves once a picked colour is stored; if it could not be, stays and says so */
  const leaveAfterColours = (leave: () => void): void => {
    void colours.flush().then((stored) => (stored ? leave() : pushToast({ tone: 'danger', message: t('themeSaveFailed') })))
  }

  const handleSelectPage = (nextPageId: string): void => {
    if (!nextPageId || nextPageId === persistedPageId) return
    if (!colours.settled()) {
      // leave once the colour is stored; if it could not be, stay where the message is
      leaveAfterColours(() => handleSelectPage(nextPageId))
      return
    }
    if (heldByMeRef.current && persistedPageId) {
      heldByMeRef.current = false
      void releaseLockAction(persistedPageId).catch(() => {})
    }
    if (onNavigatePage) onNavigatePage(nextPageId)
    else navigateToEditorPage(nextPageId)
  }

  const handleCreatePage = async (input: { route: string; title: string }): Promise<boolean> => {
    const scope = createScope.current
    if (!scope || scope.pageId !== persistedPageId || scope.locale !== locale || isReadOnlyRef.current) return false
    let res: Awaited<ReturnType<typeof createPageAction>>
    try {
      res = await createPageAction({ route: input.route, pageType: 'CUSTOM', locale, title: input.title })
    } catch {
      if (scope !== createScope.current) return false
      setLifecycleNotice({
        kind: 'error',
        text: zh ? '无法确认是否已创建页面，请先核对站点页面列表。' : 'Could not confirm creation. Check the site pages before trying again.',
      })
      return false
    }
    if (scope !== createScope.current) return false
    if (res.ok) {
      await loadPages()
      if (scope !== createScope.current) return false
      setLifecycleNotice({ kind: 'ok', text: zh ? `已新建页面 ${res.route}` : `Created page ${res.route}` })
      handleSelectPage(res.pageId)
    } else {
      setLifecycleNotice({ kind: 'error', text: res.message })
    }
    return res.ok
  }

  /** Said when a page is copied or moved to the address only the not-found page is served at */
  const notFoundRouteRefusal = (route: string) =>
    !['/404', '/not-found'].includes(route)
      ? null
      : zh
        ? `${route} 是站点“找不到页面”专用地址，其他页面放在这里访客永远看不到。请换一个路径。`
        : `${route} is kept for the site's not-found page: visitors would never see another page there. Choose a different path.`

  const handleDuplicatePage = async (sourcePageId: string, newRoute: string): Promise<void> => {
    const scope = duplicateScope.current
    if (!scope || scope.pending || isReadOnlyRef.current) return
    scope.pending = true
    setDuplicating(true)
    setLifecycleNotice(null)
    try {
      let res: Awaited<ReturnType<typeof duplicatePageAction>> | null
      try {
        res = await duplicatePageAction(sourcePageId, newRoute)
      } catch {
        res = null
      }
      if (scope !== duplicateScope.current) return
      if (res?.ok === false) {
        setLifecycleNotice({
          kind: 'error',
          text:
            notFoundRouteRefusal(newRoute) ??
            (zh ? '复制失败，请核对页面路径和编辑权限。' : 'Could not duplicate the page. Check the path and your edit permissions.'),
        })
        return
      }
      if (
        res?.ok !== true ||
        res.route !== newRoute ||
        res.draftVersion !== 1 ||
        !z.uuidv4().safeParse(res.pageId).success ||
        res.pageId === scope.pageId ||
        pages.some((p) => p.pageId === res.pageId)
      ) {
        setLifecycleNotice({
          kind: 'error',
          text: zh ? '复制结果尚不确定，请先核对站点页面列表。' : 'Could not confirm duplication. Check the site pages before trying again.',
        })
        return
      }
      await loadPages()
      if (scope !== duplicateScope.current) return
      setLifecycleNotice({ kind: 'ok', text: zh ? `已复制生成新页面 ${res.route}` : `Duplicated page to ${res.route}` })
      handleSelectPage(res.pageId)
    } finally {
      if (scope === duplicateScope.current) {
        scope.pending = false
        setDuplicating(false)
      }
    }
  }

  const handleRenameRoute = async (pageId: string, newRoute: string): Promise<LifecycleNotice> => {
    if (!persistedPageId || pageId !== persistedPageId || isReadOnlyRef.current) return null
    const res = await renamePageRouteAction(pageId, newRoute, version, locale)
    if (res?.ok === false) {
      if ('conflict' in res) return { kind: 'error', text: t('saveConflict', { version: res.currentVersion }) }
      return {
        kind: 'error',
        text:
          notFoundRouteRefusal(newRoute) ??
          (zh ? '路由更改失败，请核对路径和编辑权限。' : 'Could not change the route. Check the path and your edit permissions.'),
      }
    }
    // 原路径不变时也可能成功，只有实际回执列出的路径才有 301。
    if (
      res?.ok !== true ||
      res.route !== newRoute ||
      !Array.isArray(res.redirectsCreated) ||
      !res.redirectsCreated.every((path) => typeof path === 'string' && path.startsWith('/'))
    )
      return null
    const confirmed = zh ? `当前路由：${res.route}` : `Current route: ${res.route}`
    const redirects = res.redirectsCreated.join(', ')
    return { kind: 'ok', text: redirects ? `${confirmed} · ${zh ? '301 重定向来源' : '301 redirects from'}: ${redirects}` : confirmed }
  }

  const handleDeletePage = async (pageId: string): Promise<void> => {
    if (!persistedPageId || isReadOnlyRef.current) return
    const res = await deletePageAction(pageId).catch((e: unknown) => ({ ok: false as const, message: String(e) }))
    if (res.ok) {
      setLifecycleNotice({ kind: 'ok', text: zh ? '已删除页面' : 'Page deleted' })
      await loadPages()
      if (pageId === persistedPageId) {
        const homePage = pages.find((p) => p.pageType === 'HOME')
        if (homePage) handleSelectPage(homePage.pageId)
      }
    } else {
      setLifecycleNotice({ kind: 'error', text: res.message })
    }
  }

  const handleCompareVersion = async (fromVersion: number, toVersion: number): Promise<void> => {
    if (!persistedPageId) return
    // 每次点击用独立对象占位：即使重复选择同一对，也只接受最后一次的结果。
    const request = { pageId: persistedPageId, locale, fromVersion, toVersion }
    setComparison(request)
    const failure = { ok: false as const, message: zh ? '版本对比失败，请重试。' : 'Unable to compare versions. Please try again.' }
    const result = await versionDiffAction(persistedPageId, fromVersion, toVersion, locale, locale).catch(() => failure)
    setComparison((current) => {
      if (current !== request) return current
      if (result.ok && (result.diff.fromVersion !== fromVersion || result.diff.toVersion !== toVersion || result.diff.locale !== locale)) {
        return { ...request, result: failure }
      }
      return { ...request, result }
    })
  }

  const handleRestoreVersion = async (targetVersion: number): Promise<void> => {
    if (!persistedPageId || isReadOnlyRef.current) return
    const res = await restoreVersionAction(persistedPageId, targetVersion, version, locale).catch((e: unknown) => ({
      ok: false as const,
      issues: [String(e)],
    }))
    if (res.ok) {
      setVersion(res.draftVersion)
      autosaveRef.current?.resetVersion(res.draftVersion)
      setComparison(null)
      setManualConflict(null)
      setLifecycleNotice(
        res.hint
          ? { kind: 'error', text: res.hint }
          : {
              kind: 'ok',
              text: zh
                ? `已将第 ${res.restoredFrom} 版恢复为新草稿（第 ${res.draftVersion} 版）`
                : `Restored v${res.restoredFrom} as new draft v${res.draftVersion}`,
            },
      )
      void loadVersions(persistedPageId)
      if (onVersionRestored) {
        onVersionRestored({ pageId: persistedPageId, draftVersion: res.draftVersion, restoredFrom: res.restoredFrom })
      } else {
        if (res.hint) keepRestoreHint(persistedPageId, res.hint)
        navigateToEditorPage(persistedPageId)
      }
    } else if ('conflict' in res) {
      setLifecycleNotice({ kind: 'error', text: t('saveConflict', { version: res.currentVersion }) })
    } else {
      setLifecycleNotice({ kind: 'error', text: res.issues.join('; ') })
    }
  }

  const autosaveLabel = !persisted
    ? zh
      ? '离线草稿 · 修改不会保存'
      : 'Offline draft · changes are not saved'
    : autosaveState.kind === 'saving'
      ? zh
        ? '正在自动保存…'
        : 'Auto-saving…'
      : autosaveState.kind === 'saved'
        ? zh
          ? `已自动保存 · ${autosaveState.savedAt}`
          : `Auto-saved · ${autosaveState.savedAt}`
        : autosaveState.kind === 'dirty'
          ? zh
            ? '有未保存修改（2 秒后自动保存）'
            : 'Unsaved edits (auto-saves in 2s)'
          : autosaveState.kind === 'conflict'
            ? zh
              ? `版本冲突：库里已是第 ${autosaveState.currentVersion} 版`
              : `Conflict: server is at v${autosaveState.currentVersion}`
            : autosaveState.kind === 'error'
              ? zh
                ? `自动保存失败${besides(autosaveState.message) && `：${besides(autosaveState.message)}`}`
                : `Autosave failed${besides(autosaveState.message) && `: ${besides(autosaveState.message)}`}`
              : zh
                ? `草稿第 ${version} 版`
                : `Draft v${version}`

  // formatted text the page cannot take waits in its box: nothing says "saved" meanwhile
  const textWaits = pendingRefusals(refusedByKey, data).length > 0
  const autosaveIsAlert = autosaveState.kind === 'conflict' || autosaveState.kind === 'error'
  const conflict = manualConflict ?? (autosaveState.kind === 'conflict' ? { base: autosaveState.version, current: autosaveState.currentVersion } : null)
  const conflictComparison = conflict && comparison?.fromVersion === conflict.base && comparison.toVersion === conflict.current ? comparison : null
  const mobileSaveStatus: MobileSaveStatus | undefined = !persisted
    ? undefined
    : autosaveState.kind === 'saving'
      ? { kind: 'saving' }
      : autosaveState.kind === 'saved'
        ? { kind: 'saved', savedAt: autosaveState.savedAt, version: autosaveState.version }
        : undefined

  const actions = (d: Data) => (
    <>
      {persisted ? (
        <Button type="button" variant="outline" className="min-h-10" disabled={busy || isReadOnly} onClick={() => void doSave()}>
          {t('saveDraft')}
        </Button>
      ) : null}
      <Button type="button" variant="outline" className="min-h-10" disabled={busy} onClick={() => void doPreview()}>
        {t('preview')}
      </Button>
      <Button
        type="button"
        variant="default"
        // on a phone a row of its own, well away from Preview: it goes live on one tap
        className="min-h-10 max-sm:mt-3 max-sm:w-full"
        disabled={busy || isReadOnly || !canPublish}
        aria-describedby={canEdit && !canPublish ? 'editor-publish-who' : undefined}
        // samples that wait are saved first, as the easy editor saves before every publish
        onClick={() => (waiting ? void saveAndPublish() : publishGuard ? setConfirmPublish(d) : void doPublish(d))}
      >
        {t('publish')}
      </Button>
    </>
  )

  if (mode === null)
    return (
      <p role="status" className="mt-6 text-sm text-ink-muted">
        {t('loading')}
      </p>
    )

  // what both editors show: lines that stand for as long as they are true, the last refusal, a version conflict, the dialogs
  const standing = (
    <>
      {!canEdit ? (
        <p
          role="status"
          data-editor-role-readonly="true"
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-xs text-warn"
        >
          {zh ? '当前角色只能查看此页面，不能编辑或发布。' : 'Your role can view this page but cannot edit or publish it.'}
        </p>
      ) : null}
      {canEdit && !canPublish ? (
        <p
          id="editor-publish-who"
          data-editor-publish-who=""
          className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-xs text-warn"
        >
          {zh
            ? '只有所有者、管理员或获得发布授权的编辑可以发布。请先保存草稿，再请他们发布。'
            : 'Only the owner, an admin or an editor given publishing permission can publish. Save the draft, then ask one of them to publish it.'}
        </p>
      ) : null}
      {isReadOnlyByLock ? (
        <div
          role="alert"
          data-edit-lock-readonly="true"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-xs text-warn"
        >
          <span>
            {zh ? `当前页面正在由 ${lock.holderName} 编辑，你现在为只读模式。` : `Currently being edited by ${lock.holderName}. You are in read-only mode.`}
          </span>
          <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => void handleTakeoverLock()}>
            {zh ? '检查锁状态' : 'Check lock'}
          </Button>
        </div>
      ) : null}

      {opened.replaced.length ? (
        <LateStatus>
          {noted && !noteClosed ? (
            <div
              data-old-starters=""
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink [[data-editor-window]_&]:m-2"
            >
              <p className="min-w-0 flex-1">{(noted === 1 ? windowCopy.oldStarterOne : windowCopy.oldStarterMany).replace('{count}', String(noted))}</p>
              <Button type="button" variant="ghost" className="min-h-11" onClick={() => setNoteClosed(true)}>
                {windowCopy.close}
              </Button>
            </div>
          ) : null}
        </LateStatus>
      ) : null}

      {missingPictures?.some((id) => JSON.stringify(data).toLowerCase().includes(id)) ? (
        <p role="alert" data-editor-missing-picture="" className="rounded-[var(--radius-control)] border border-danger/25 px-3 py-2 text-xs text-danger">
          {zh
            ? '页面里有一张图片已经不在素材库。请换一张图片后再保存。'
            : 'A picture on this page is no longer in your library. Choose another picture, then save.'}
        </p>
      ) : null}
    </>
  )
  const previewLine = previewLeft ? (
    <p role="status" data-preview-left="" className="text-sm font-medium text-info">
      {previewCopy(zh).left}
    </p>
  ) : null
  const guardLine = guardNote ? (
    <p role="alert" className="text-xs font-medium text-danger">
      {guardNote}
    </p>
  ) : null
  const conflictCard =
    persisted && conflict ? (
      <EditConflictCard
        locale={uiLocale}
        baseVersion={conflict.base}
        currentVersion={conflict.current}
        versions={versions}
        canCompare={versions[0]?.version === conflict.current && versions.some((v) => v.version === conflict.base)}
        comparing={conflictComparison !== null && conflictComparison.result === undefined}
        diff={conflictComparison?.result?.ok ? conflictComparison.result.diff : null}
        diffError={conflictComparison?.result?.ok === false ? conflictComparison.result.message : null}
        onCompare={() => void handleCompareVersion(conflict.base, conflict.current)}
        onOpenLatest={() => navigateToEditorPage(persisted.pageId)}
      />
    ) : null
  const dialogs = (
    <>
      <dialog
        ref={dialogRef}
        aria-labelledby="editor-dialog-title"
        // closed while a preview is being made: that one still opens when it is ready
        onClose={() => setPanel((current) => (current?.kind === 'previewRequest' && !current.result && !current.previous ? current : null))}
        className="m-auto h-[85dvh] w-[min(1100px,96vw)] overscroll-contain rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-floating)] backdrop:bg-scrim"
      >
        <div className="flex h-full flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="editor-dialog-title" className="text-base font-semibold">
              {panel?.kind === 'publish' ? t('publish') : t('previewTitle')}
            </h2>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setPanel(null)}>
              {t('closeEdit')}
            </Button>
          </div>
          {panel?.kind === 'preview' && panel.note ? (
            <p role="alert" className="text-sm font-medium text-warn">
              {panel.note}
            </p>
          ) : null}
          {panel?.kind === 'preview' ? (
            <PreviewFrame
              // a new preview starts at its first page again
              key={panel.made}
              zh={zh}
              title={t('previewTitle')}
              html={panel.html}
              source={panel.source}
              older={panel.older}
              stale={panel.edit !== edit || !deepEqual(panel.overrides, overrides)}
              refreshing={busy && busyKind === 'preview'}
              onRefresh={() => void doPreview(panel)}
              onClose={() => setPanel(null)}
            />
          ) : null}
          {panel?.kind === 'previewError' ? (
            <p role="alert" className="text-sm text-danger">
              {panel.message}
            </p>
          ) : null}
          {panel?.kind === 'publish' ? (
            <div className="min-w-0 flex-1 overflow-y-auto">
              {panel.result.kind === 'ok' ? (
                <div
                  role="status"
                  data-publish-status="ok"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft p-3 text-sm text-ok"
                >
                  <p className="font-medium">{publishCopy.okTitle.replace('{version}', String(panel.result.version))}</p>
                  {panel.result.notices?.map((notice) => (
                    <p key={notice.text} role="alert" className="text-xs text-warning [overflow-wrap:anywhere]">
                      {notice.text}
                      {notice.href ? <FixPlaceLink href={notice.href} locale={uiLocale} /> : null}
                    </p>
                  ))}
                  {panel.result.hostname ? (
                    <>
                      <p data-publish-hostname={panel.result.hostname} className="break-all font-mono text-xs text-ink-muted">
                        {publishCopy.activeHostname.replace('{hostname}', panel.result.hostname)}
                      </p>
                      <Button asChild className="min-h-11">
                        <a data-publish-open-site="" href={`https://${panel.result.hostname}`} target="_blank" rel="noopener">
                          {publishCopy.openSite}
                        </a>
                      </Button>
                    </>
                  ) : null}
                  {/* For support requests: the merchant needs only the address above */}
                  <details className="text-ink-muted">
                    <summary className="flex min-h-11 cursor-pointer items-center text-xs">{publishCopy.details}</summary>
                    <p className="break-all text-xs text-ink-muted">{publishCopy.releaseId.replace('{releaseId}', panel.result.releaseId)}</p>
                    {panel.result.storagePrefix ? (
                      <p data-publish-storage-prefix={panel.result.storagePrefix} className="break-all font-mono text-xs text-ink-muted">
                        {publishCopy.storagePrefix.replace('{storagePrefix}', panel.result.storagePrefix)}
                      </p>
                    ) : null}
                    {panel.result.artifactMode || panel.result.storagePrefix ? (
                      <p data-publish-artifact-mode={panel.result.artifactMode ?? 'standard'} className="text-xs text-ink">
                        {panel.result.artifactMode === 'static_root'
                          ? typeof panel.result.artifactFileCount === 'number' && panel.result.artifactFileCount > 0
                            ? publishCopy.staticRootModeWithCount.replace('{count}', String(panel.result.artifactFileCount))
                            : publishCopy.staticRootMode
                          : publishCopy.standardArtifactMode.replace('{status}', panel.result.status)}
                      </p>
                    ) : null}
                  </details>
                </div>
              ) : panel.result.kind === 'validation_failed' ? (
                <div
                  role="alert"
                  data-publish-status="validation_failed"
                  className="space-y-2 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-3"
                >
                  <p className="text-sm font-medium text-danger">
                    {publishCopy.qaBlockedTitle.replace('{issuesSummary}', t('publishIssues', { count: panel.result.issues.length }))}
                  </p>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
                    {panel.result.issues.map((i, index) => {
                      const fix = panel.result.kind === 'validation_failed' ? panel.result.fixes?.[index] : undefined
                      return (
                        <li key={i} className="break-words">
                          {i}
                          {fix ? <FixPlaceLink href={fix} locale={uiLocale} /> : null}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ) : panel.result.kind === 'conflict' ? (
                <div
                  role="alert"
                  data-publish-status="conflict"
                  className="space-y-1 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft p-3 text-sm text-warn"
                >
                  <p className="font-medium">{panel.result.withdrawn ? publishCopy.withdrawnTitle : publishCopy.conflictTitle}</p>
                  <p className="break-words text-xs text-ink-muted">{panel.result.message}</p>
                </div>
              ) : panel.result.kind === 'no_site' ? (
                <div
                  role="alert"
                  data-publish-status="no_site"
                  className="space-y-1 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft p-3 text-sm text-warn"
                >
                  <p className="font-medium">{publishCopy.noSiteTitle}</p>
                  <p className="break-words text-xs text-ink-muted">{panel.result.message}</p>
                </div>
              ) : panel.result.kind === 'forbidden' ? (
                <div
                  role="alert"
                  data-publish-status="forbidden"
                  className="space-y-1 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-3 text-sm text-danger"
                >
                  <p className="font-medium">{publishCopy.forbiddenTitle}</p>
                  <p className="break-words text-xs text-ink-muted">{panel.result.message}</p>
                </div>
              ) : panel.result.kind === 'unknown' ? (
                <div
                  role="alert"
                  data-publish-status="unknown"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft p-3 text-sm text-warn"
                >
                  <p className="font-medium">{windowCopy.unknown}</p>
                  <p className="text-ink">{windowCopy.unknownHelp}</p>
                  <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void showWhatIsLive([])}>
                    {windowCopy.checkAgain}
                  </Button>
                </div>
              ) : (
                <div
                  role="alert"
                  data-publish-status="failed"
                  className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft p-3 text-sm text-danger"
                >
                  <p className="font-medium">
                    {typeof panel.result.previousVersion === 'number'
                      ? publishCopy.failedPreservedVersionTitle.replace('{version}', String(panel.result.previousVersion))
                      : publishCopy.failedPreservedExistingTitle}
                  </p>
                  <p data-publish-rollback-note="true" className="text-xs text-ink">
                    {publishCopy.rollbackGuaranteeNote}
                  </p>
                  <p data-publish-error-detail="true" className="break-words text-xs text-ink-muted">
                    {panel.result.message}
                  </p>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </dialog>

      <ConfirmDialog
        open={deletingPageId !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingPageId(null)
        }}
        locale={uiLocale}
        tone="danger"
        title={zh ? '删除这个页面？' : 'Delete this page?'}
        description={pageList.pages.find((p) => p.pageId === deletingPageId)?.route ?? ''}
        consequences={[
          zh ? '页面及其草稿、已保存版本会立即删除，无法恢复。' : 'The page, its draft and its saved versions are deleted now and cannot be brought back.',
          zh ? '公开网站暂时不变，下次发布后这个页面才会下线。' : 'The public site does not change yet; the page leaves it at your next publish.',
        ]}
        confirmLabel={zh ? '删除页面' : 'Delete page'}
        onConfirm={async () => {
          const pageId = deletingPageId
          setDeletingPageId(null)
          if (pageId) await handleDeletePage(pageId)
        }}
      />

      {publishGuard ? (
        <ConfirmDialog
          open={confirmPublish !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmPublish(null)
          }}
          locale={uiLocale}
          tone="default"
          title={zh ? `${publishGuard.defaultLanguage} 版本还没有发布过` : `The ${publishGuard.defaultLanguage} version has not been published yet`}
          description={
            publishGuard.switchHref
              ? zh
                ? `首页 / 是给默认语言（${publishGuard.defaultLanguage}）访客看的。请切换到 ${publishGuard.defaultLanguage} 版本发布；${publishGuard.language} 版本之后可以单独发布。`
                : `The home page / is what ${publishGuard.defaultLanguage} visitors see. Switch to the ${publishGuard.defaultLanguage} version and publish it; publish ${publishGuard.language} afterwards.`
              : zh
                ? `网站还没有 ${publishGuard.defaultLanguage} 内容。现在发布，首页 / 会显示 ${publishGuard.language} 内容。`
                : `The site has no ${publishGuard.defaultLanguage} content yet. If you publish now, the home page / will show ${publishGuard.language} content.`
          }
          cancelLabel={zh ? '先不发布' : 'Do not publish'}
          confirmLabel={
            publishGuard.switchHref
              ? zh
                ? `切换到 ${publishGuard.defaultLanguage} 版本`
                : `Switch to ${publishGuard.defaultLanguage}`
              : zh
                ? `仍然让 / 显示 ${publishGuard.language}`
                : `Show ${publishGuard.language} on /`
          }
          onCancel={() => setConfirmPublish(null)}
          onConfirm={() => {
            const d = confirmPublish
            setConfirmPublish(null)
            if (publishGuard.switchHref) window.location.assign(publishGuard.switchHref)
            else if (d) void doPublish(d)
          }}
        />
      ) : null}

      <ConfirmDialog
        role="alertdialog"
        open={leaveGuard.leaveDialogOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) leaveGuard.cancelLeave()
        }}
        locale={uiLocale}
        tone="danger"
        title={zh ? '放弃未保存的修改并离开？' : 'Discard unsaved edits and leave?'}
        description={
          zh ? '当前画布仍有未保存的修改，离开编辑器后这些改动将不会被保留。' : 'You have unsaved canvas edits. Leaving the editor now will discard them.'
        }
        consequences={[
          zh ? '未保存的区块内容与排版改动将丢失。' : 'Unsaved block content and layout edits will be lost.',
          zh ? '若需保留，请先点击「保存草稿」后再离开。' : 'To keep your work, cancel and click Save draft first.',
        ]}
        cancelLabel={zh ? '留在编辑器' : 'Stay in editor'}
        confirmLabel={zh ? '放弃修改并离开' : 'Discard and leave'}
        returnFocusRef={leaveTriggerRef}
        onCancel={leaveGuard.cancelLeave}
        onConfirm={leaveGuard.confirmLeave}
      />
    </>
  )

  if (easy && frame)
    return (
      <RefusedContext value={refused}>
        <JumpContext value={jump}>
          <EditorWindow
            place={place}
            registry={FULL_BLOCK_REGISTRY}
            depthByBlockId={depthByBlockId}
            canvasKey={puckKey}
            initialHistory={initialHistory}
            config={config}
            data={data}
            onChange={handleCanvasChange}
            plugins={editorPlugins}
            permissions={canEdit ? undefined : READ_ONLY_PERMISSIONS}
            dictionary={uiLocale === 'zh-CN' ? PUCK_DICTIONARY_ZH : undefined}
            stylePanel={<ThemePanel simple colours={colours} overrides={overrides} onChange={setOverrides} />}
            colours={colours}
            refused={refused}
            pages={pages}
            onSelectPage={handleSelectPage}
            notices={
              <>
                {standing}
                {previewLine}
                {guardLine}
                {lifecycleNotice?.kind === 'error' ? (
                  <p role="alert" className="text-sm font-medium text-danger">
                    {lifecycleNotice.text}
                  </p>
                ) : null}
                {conflictCard}
                {saveProblem}
              </>
            }
            draft={{
              kind: !persisted
                ? 'offline'
                : conflict
                  ? 'conflict'
                  : autosaveState.kind === 'saving'
                    ? 'saving'
                    : autosaveState.kind === 'dirty'
                      ? 'unsaved'
                      : autosaveState.kind === 'error' || textWaits
                        ? 'problem'
                        : waiting
                          ? 'unsaved'
                          : 'saved',
              // filled in on opening: no autosave is on its way
              held: factHeld !== null || (autosaveState.kind === 'idle' && waiting),
            }}
            busy={busy ? busyKind : null}
            canSave={persisted !== undefined && !isReadOnly}
            canPublish={!isReadOnly && canPublish}
            // the draft is saved after the theme choices before it
            onSave={async () => {
              if (!colours.settled()) await colours.flush()
              return saveNow()
            }}
            onPreview={() => void doPreview()}
            onPublish={() => void saveAndPublish()}
            onClose={() => {
              if (colours.settled()) leaveGuard.requestNavigation('/site')
              else leaveAfterColours(() => leaveGuard.requestNavigation('/site'))
            }}
            // the advanced panel reads the site: the colour is there first
            onAdvanced={() => (colours.settled() ? frame.setView('advanced') : leaveAfterColours(() => frame.setView('advanced')))}
            publishLine={publishLine}
            onHidePublishLine={() => setPublishLine(null)}
            onShowPublishDetails={() => {
              if (publishResult) setPanel({ kind: 'publish', result: publishResult })
            }}
            onCheckAgain={() => void showWhatIsLive([])}
            onApplied={() => window.location.reload()}
            onSiteChange={setSiteRevision}
            notify={notify}
          />
          {dialogs}
        </JumpContext>
      </RefusedContext>
    )

  return (
    <div className="mt-4" aria-busy={busy}>
      {/* Figma E1 [116:256] 顶栏（56px）：页选 + 模式/指标 + 自动保存状态（12/400 #94a3b8）+ 动作按钮 */}
      <div
        role="toolbar"
        aria-label={zh ? '编辑器顶栏工具' : 'Editor toolbar'}
        className="flex min-h-14 flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-3 py-2 shadow-[var(--shadow-card)]"
      >
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <a
            ref={leaveTriggerRef}
            href="/site/pages"
            data-editor-leave="true"
            onClick={(event) => {
              event.preventDefault()
              leaveGuard.requestNavigation('/site/pages')
            }}
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {zh ? '返回站点页' : 'Back to site pages'}
          </a>
          {persisted && pages.some((p) => p.pageId === persisted.pageId) ? (
            /* a select is as wide as its longest option, here a page address: it may shrink instead */
            <div className="flex min-w-0 max-w-full items-center">
              <label htmlFor={pageSelectId} className="sr-only">
                {zh ? '切换编辑页面' : 'Select page'}
              </label>
              <select
                id={pageSelectId}
                data-page-switcher="true"
                value={persisted.pageId}
                onChange={(e) => handleSelectPage(e.target.value)}
                className="ui-interactive min-h-9 min-w-0 max-w-full text-ellipsis rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-sm font-normal text-ink"
              >
                {pages.map((p) => (
                  <option key={p.pageId} value={p.pageId}>
                    {p.pageType === 'HOME' ? `${pageTypeName(p.pageType, zh)} · ${p.route}` : `${p.route} · ${pageTypeName(p.pageType, zh)}`}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <span className="inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-2.5 text-sm text-ink">
              {persisted ? currentRoute : zh ? `首页 · ${currentRoute}` : `Home · ${currentRoute}`}
            </span>
          )}

          {frame?.wide ? (
            <Button type="button" variant="outline" data-editor-easy="" className="min-h-11" onClick={() => frame.setView('easy')}>
              {windowCopy.simple}
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="min-h-10" onClick={() => setMode(mode === 'visual' ? 'simple' : 'visual')}>
            {mode === 'visual' ? t('switchToSimple') : t('switchToVisual')}
          </Button>
          <Button
            type="button"
            variant={propsWorkbenchOpen ? 'default' : 'outline'}
            data-editor-props-toggle="true"
            aria-expanded={propsWorkbenchOpen}
            className="min-h-11"
            onClick={() => setPropsWorkbenchOpen((prev) => !prev)}
          >
            {zh ? '区块属性与多语预览' : 'Block props & i18n'}
          </Button>
          <span className="text-sm text-ink-muted">{mode === 'visual' ? t('desktopMode') : t('mobileMode')}</span>
          <span className="text-xs text-ink-muted" data-canvas-metrics="true">
            {zh
              ? `区块 ${treeMetrics.totalBlocks}/${MAX_TOTAL_BLOCKS} · 层级 ${treeMetrics.maxDepth}/${MAX_NESTING_DEPTH} · 🔒 ${requiredBlockIds.length}`
              : `Blocks ${treeMetrics.totalBlocks}/${MAX_TOTAL_BLOCKS} · Depth ${treeMetrics.maxDepth}/${MAX_NESTING_DEPTH} · 🔒 ${requiredBlockIds.length}`}
          </span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Figma [116:276] 自动保存状态：12/400 #94a3b8（text-xs font-normal text-ink-subtle） */}
          <span
            data-autosave-status={textWaits && autosaveState.kind === 'saved' ? 'dirty' : autosaveState.kind}
            role={autosaveIsAlert ? 'alert' : 'status'}
            aria-live={autosaveIsAlert ? 'assertive' : autosaveState.kind === 'saved' ? 'polite' : 'off'}
            className={autosaveIsAlert ? 'text-xs font-medium text-danger' : 'text-xs font-normal text-ink-subtle'}
          >
            {textWaits && autosaveState.kind === 'saved' ? (zh ? '有内容尚未保存' : 'Something is not saved') : autosaveLabel}
          </span>
          {autosaveState.kind === 'error' ? (
            <Button type="button" variant="outline" size="sm" className="min-h-9" onClick={() => void autosaveRef.current?.flush()}>
              {zh ? '立即重试保存' : 'Retry save'}
            </Button>
          ) : null}
          {mode === 'simple' ? <span className="flex flex-wrap items-center gap-2">{actions(data)}</span> : null}
        </div>
      </div>

      {propsWorkbenchOpen ? (
        <section
          aria-label={zh ? '区块属性与多语种双视口预览' : 'Block properties and multi-locale viewport preview'}
          className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <fieldset disabled={!canEdit} className="min-w-0">
            {(() => {
              // The panel edits the same draft as the canvas: the page's hero block, in the language being edited.
              const hero = data.content.find((block) => block.type === 'Hero')
              if (!hero) {
                return (
                  <p className="text-sm text-ink-muted">
                    {zh ? '此页面没有主视觉区块。请在画布上点击区块进行编辑。' : 'This page has no hero block. Click a block on the canvas to edit it.'}
                  </p>
                )
              }
              const stored = {
                headline: typeof hero.props.headline === 'string' ? hero.props.headline : '',
                subheadline: typeof hero.props.subheadline === 'string' ? hero.props.subheadline : '',
              }
              const schema: EditorBlockSchema = {
                blockId: String(hero.props.id),
                blockType: hero.type,
                title: { 'zh-CN': `${hero.type} 区块属性`, en: `${hero.type} block properties` },
                fields: [
                  {
                    key: 'headline',
                    kind: 'localized-text',
                    label: { 'zh-CN': '主标题', en: 'Headline' },
                    required: true,
                    maxLength: 90,
                  },
                  {
                    key: 'subheadline',
                    kind: 'localized-text',
                    label: { 'zh-CN': '副标题 / 卖点摘要', en: 'Subheadline' },
                    multiline: true,
                    maxLength: 220,
                  },
                ],
              }
              const writeHero = (next: LocalizedBlockPropsMap): void => {
                const values = next[locale] ?? {}
                const changed = Object.fromEntries(
                  (['headline', 'subheadline'] as const).flatMap((key) => {
                    const value = values[key]
                    return typeof value === 'string' && value !== stored[key] ? [[key, value]] : []
                  }),
                )
                if (Object.keys(changed).length === 0) return
                replaceData({
                  ...data,
                  content: data.content.map((block) => (block === hero ? { ...block, props: { ...block.props, ...changed } } : block)),
                })
              }
              const ledgerFacts: EditorFactLedgerEntry[] = Object.entries(factValues ?? {}).map(([key, val]) => ({
                id: `fact-${key}`,
                attributeKey: key,
                category: /cert|iso|ce|ul|rohs/i.test(key) ? 'certificate' : 'metric',
                label: { 'zh-CN': key, en: key },
                status: 'CONFIRMED',
                localizedValues: { en: val, 'zh-CN': val },
              }))
              return (
                <EditorBlockPropsWorkbench
                  key={`${locale}:${schema.blockId}`}
                  locale={zh ? 'zh-CN' : 'en'}
                  schema={schema}
                  siteLocales={[locale]}
                  initialValueByLocale={{}}
                  valueByLocale={{ [locale]: stored }}
                  onChangeValueByLocale={writeHero}
                  onSaveBlockProps={persisted ? () => void doSave() : undefined}
                  facts={ledgerFacts}
                  utcToday={new Date().toISOString().slice(0, 10)}
                />
              )
            })()}
          </fieldset>
        </section>
      ) : null}

      {/* 独立 Live Regions（位于 toolbar 之外，避免被工具栏焦点/语义干扰） */}
      <div className="mt-2 space-y-2">
        {standing}

        {busy ? (
          <p role="status" className="text-sm font-medium text-info">
            {busyKind === 'publish'
              ? zh
                ? '正在发布…'
                : 'Publishing…'
              : busyKind === 'checking'
                ? windowCopy.checking
                : busyKind === 'save'
                  ? t('saveBusy')
                  : t('previewBusy')}
          </p>
        ) : null}

        {previewLine}
        {guardLine}

        {saveProblem}

        {saveNote && (saveNote.kind !== 'ok' || saveNote.edit === edit) ? (
          <p role={saveNote.kind === 'ok' ? 'status' : 'alert'} className={`text-sm font-medium ${saveNote.kind === 'ok' ? 'text-ok' : 'text-danger'}`}>
            {saveNote.text}
          </p>
        ) : null}

        {conflictCard}
      </div>

      <ThemePanel overrides={overrides} onChange={setOverrides} siteRevision={siteRevision} />
      {canEdit ? (
        // the server reads the home draft by itself; only a page opened by its id is named to the AI action
        <AiPanel
          data={data}
          locale={locale}
          refusal={refusedFor}
          onReplace={replaceData}
          pageId={persisted?.openedById ? persistedPageId : undefined}
          lockHolderNow={lockHolderNow}
          {...(aiStatus ? { status: aiStatus } : {})}
        />
      ) : null}
      {persisted ? (
        <LifecyclePanel
          locale={uiLocale}
          currentPageId={persisted.pageId}
          autosave={autosaveState}
          lock={lock}
          pages={pages}
          pagesStatus={pageList.read.status}
          versions={versions}
          historyStatus={history.read.status}
          diff={comparison?.result?.ok ? comparison.result.diff : null}
          diffError={comparison?.result?.ok === false ? comparison.result.message : null}
          notice={lifecycleNotice}
          hideStatusBar
          hideLockBanner
          onSelectPage={handleSelectPage}
          onCreatePage={canEdit ? handleCreatePage : undefined}
          duplicating={duplicating}
          onDuplicatePage={canEdit ? (sourceId, route) => void handleDuplicatePage(sourceId, route) : undefined}
          onRenameRoute={canEdit ? handleRenameRoute : undefined}
          onDeletePage={canEdit ? setDeletingPageId : undefined}
          onCompareVersion={(fromV, toV) => void handleCompareVersion(fromV, toV)}
          onRestoreVersion={canEdit ? (targetV) => void handleRestoreVersion(targetV) : undefined}
          onRetryAutosave={() => void autosaveRef.current?.flush()}
          onTakeoverLock={() => void handleTakeoverLock()}
          onOpenPages={() => void loadPages()}
          onOpenVersions={() => void loadVersions(persisted.pageId)}
        />
      ) : null}
      {persisted ? <LocaleCoverage key={`${locale}:${version}`} persisted={persisted} locale={uiLocale} /> : null}

      {mode === 'visual' ? (
        <div
          data-readonly-lock={isReadOnly ? 'true' : undefined}
          className="mt-3 overflow-hidden rounded-[var(--radius-card)] border border-line"
          style={{ height: 'calc(100dvh - 12rem)', minHeight: 520 }}
        >
          <RefusedContext value={refused}>
            <JumpContext value={jump}>
              <Puck
                key={puckKey}
                initialHistory={initialHistory}
                config={config}
                overrides={editorOverrides}
                plugins={editorPlugins}
                permissions={canEdit ? undefined : READ_ONLY_PERMISSIONS}
                dictionary={uiLocale === 'zh-CN' ? PUCK_DICTIONARY_ZH : undefined}
                data={data}
                viewports={viewports}
                dnd={{ enableDragHandle: true, behavior: 'auto' }}
                height="100%"
                onChange={handleCanvasChange}
                renderHeaderActions={({ state }) => (
                  <div className="flex items-center gap-2">
                    <JumpInside />
                    {actions(state.data)}
                  </div>
                )}
                headerTitle={t('title')}
              />
            </JumpContext>
          </RefusedContext>
        </div>
      ) : (
        // A disabled fieldset turns off every control of the simple editor at once.
        <fieldset disabled={!canEdit} className="min-w-0">
          <SimpleMode
            page={data as unknown as PageData}
            locale={uiLocale}
            contentLocale={locale}
            requiredBlockIds={irreplaceableIds(data as unknown as PageData, requiredBlockIdsOf(data as unknown as PageData))}
            saveStatus={mobileSaveStatus}
            mediaAssets={mediaAssets}
            onChange={(p) => replaceData(toPuckData(p))}
            jump={jump}
          />
        </fieldset>
      )}

      {dialogs}
    </div>
  )
}
