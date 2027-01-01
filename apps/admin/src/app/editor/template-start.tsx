'use client'
// Pick a trade by its picture and get the whole site as a draft. Each picture is the shop's own home page as that template
// would leave it, and what a template does to the shop's pages is said, with its numbers, before the button that does it.
import { INDUSTRY_NAMES, parseIndustry, SIGNUP_INDUSTRIES } from '@platform/core/industries'
import { getBuiltinDemo } from '@platform/renderer/builtin-demos'
import { findBuiltinSiteTemplate } from '@platform/renderer/builtin-site-templates'
import { applyOverrides, checkContrast, type ThemeOverrides } from '@platform/sitespec'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { IndustryIcon } from '@/components/industry-icon'
import { Button } from '@/components/ui/button'
import { defaultBaseTheme } from '@/editor/block-preview'
import { type EditorPlaceProps, useEditorWindow } from '@/editor/editor-window-context'
import { LookThumbnail } from '@/editor/look-thumbnail'
import type { DemoChoice, TemplateChoice, TemplateChoices } from '@/server/site-template-switch'
import { saveSiteLook } from './site-look'
import en from './template-start/en.json'
import { fill, hasOwnLook } from './template-start/words'
import zhCN from './template-start/zh-CN.json'
import { demoChoicesAction, templateChoicesAction } from './template-start-action'

/** A template of a trade, or one of the demo designs: offered, explained and saved the same way */
type Choice = TemplateChoice | DemoChoice
const idOf = (choice: Choice): string => ('demoId' in choice ? choice.demoId : choice.templateId)

/** The save keeps the owner's colors and fonts only where they stay readable; the picture shows the same. */
function lookAfter(choice: Choice, own: ThemeOverrides) {
  const theme = defaultBaseTheme(choice.themeId)
  const stays = checkContrast(applyOverrides(theme.tokens, own)).length === 0
  return { theme, stays, overrides: stays ? own : {} }
}

type Props = EditorPlaceProps & {
  /** the pages were rewritten: read them again */
  onApplied: () => void
}

export function TemplateStart({ uiLocale, contentLocale, canEdit, siteId, onApplied }: Props) {
  const copy = uiLocale === 'en' ? en : zhCN
  const editorWindow = useEditorWindow()
  const [choices, setChoices] = useState<TemplateChoices | 'loading' | 'failed'>('loading')
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const cards = useRef(new Map<string, HTMLButtonElement>())
  const working = useRef(false)
  /** the demos come in an answer of their own, unless the first one already has them */
  const [more, setMore] = useState<TemplateChoices | 'loading' | 'failed' | null>(null)
  const asked = useRef(0)

  // only the answer to the latest question counts: the site or the language may have changed meanwhile
  const loadDemos = useCallback(async () => {
    if (!siteId) return
    const turn = ++asked.current
    setMore('loading')
    let next: TemplateChoices | 'failed' = 'failed'
    try {
      const read = await demoChoicesAction(siteId, contentLocale)
      if (read.ok) next = read
    } catch {
      // said below, with a way to ask again
    }
    if (turn === asked.current) setMore(next)
  }, [siteId, contentLocale])

  const load = useCallback(async () => {
    if (!siteId) return
    asked.current += 1
    const read = await templateChoicesAction(siteId, contentLocale).catch(() => ({ ok: false as const }))
    setChoices(read.ok ? read : 'failed')
    setMore(null)
    if (read.ok && !read.demos?.length) await loadDemos()
  }, [siteId, contentLocale, loadDemos])
  useEffect(() => {
    void load()
  }, [load])

  // the list and the single template replace each other, so the focus is taken along
  useEffect(() => {
    if (pickedId) heading.current?.focus()
  }, [pickedId])
  const goBack = () => {
    const from = pickedId
    setPickedId(null)
    setProblem(null)
    requestAnimationFrame(() => from && cards.current.get(from)?.focus())
  }

  if (!siteId) return <p className="p-4 text-sm text-ink-muted">{copy.noSite}</p>
  if (choices === 'loading') {
    return (
      <p role="status" className="p-4 text-sm text-ink-muted">
        {copy.loading}
      </p>
    )
  }
  if (choices === 'failed') {
    return (
      <div className="space-y-3 p-4">
        <p role="alert" className="text-sm text-danger">
          {copy.loadFailed}
        </p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => {
            setChoices('loading')
            void load()
          }}
        >
          {copy.retry}
        </Button>
      </div>
    )
  }

  const nameOf = (choice: Choice) =>
    ('demoId' in choice ? getBuiltinDemo(choice.demoId) : findBuiltinSiteTemplate(choice.templateId))?.name[uiLocale] ?? idOf(choice)
  const mayUse = canEdit && choices.canEdit
  const extra = typeof more === 'object' ? more : null
  const demos: readonly DemoChoice[] = choices.demos?.length ? choices.demos : (extra?.demos ?? [])
  const factValues = { ...choices.factValues, ...extra?.factValues }
  // a demo may rewrite pages no template touches
  const editing = [...new Map([...choices.editing, ...(extra?.editing ?? [])].map((e) => [`${e.name}${e.route}`, e])).values()]
  const picked = [...choices.choices, ...demos].find((c) => idOf(c) === pickedId)

  const use = async (choice: Choice) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setProblem(null)
    try {
      // what was just typed belongs to the pages the template works on; when it can't be saved the window has said why
      if (editorWindow && !(await editorWindow.saveNow())) return
      const saved = await saveSiteLook(choices, { themeId: choice.themeId, rearrangeBlocks: true })
      if (saved.ok) {
        editorWindow?.notify(fill('demoId' in choice ? copy.demoDone : copy.done, { name: nameOf(choice) }), 'success')
        onApplied()
        return
      }
      setProblem(copy[saved.reason])
      if (saved.reason === 'conflict') await load()
    } finally {
      working.current = false
      setBusy(false)
    }
  }

  const isOwn = (choice: Choice) => choice.industry === choices.industry
  /** the shop's own trade, then the order of the shared list */
  const rank = (choice: Choice) => {
    const code = parseIndustry(choice.industry)
    return isOwn(choice) ? -1 : code ? SIGNUP_INDUSTRIES.indexOf(code) : SIGNUP_INDUSTRIES.length
  }
  /** a template is a whole trade's: its card says which, when its own name doesn't */
  const tradeOf = (choice: Choice) => {
    const code = 'templateId' in choice ? parseIndustry(choice.industry) : undefined
    const trade = code && INDUSTRY_NAMES[code][uiLocale]
    return trade === nameOf(choice) ? undefined : trade
  }
  const grid = (offered: readonly Choice[]) => (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
      {(choices.industry ? offered.toSorted((a, b) => rank(a) - rank(b)) : offered).map((choice) => {
        const id = idOf(choice)
        const look = lookAfter(choice, choices.overrides)
        return (
          <li key={id}>
            <button
              type="button"
              ref={(node) => {
                if (node) cards.current.set(id, node)
                else cards.current.delete(id)
              }}
              data-template-id={'templateId' in choice ? choice.templateId : undefined}
              data-demo-id={'demoId' in choice ? choice.demoId : undefined}
              onClick={() => setPickedId(id)}
              className="ui-interactive flex h-full w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left hover:bg-surface-hover"
            >
              <LookThumbnail sections={choice.home.content} theme={look.theme} overrides={look.overrides} locale={uiLocale} factValues={factValues} ratio={1} />
              <span className="flex min-h-11 items-center gap-2 border-t border-line px-2 py-2 text-sm font-medium">
                <IndustryIcon industry={choice.industry} />
                <span className="min-w-0">
                  {nameOf(choice)}
                  {tradeOf(choice) ? <span className="block text-xs font-normal text-ink-muted">{tradeOf(choice)}</span> : null}
                  {isOwn(choice) ? <span className="block text-xs font-normal text-brand">{copy.yourIndustry}</span> : null}
                  {choice.themeId === choices.themeId && choice.addedPages === 0 ? (
                    <span className="block text-xs font-normal text-ok">{copy.inUse}</span>
                  ) : null}
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )

  if (picked) {
    const look = lookAfter(picked, choices.overrides)
    const n = picked
    const changes = choices.fresh
      ? [fill(copy.fresh, { pages: n.addedPages }), copy.check]
      : [
          ...(n.kept ? [fill(copy.keep, { n: n.kept }), copy.move] : []),
          ...(n.restyled ? [fill(copy.restyle, { n: n.restyled })] : []),
          ...(hasOwnLook(choices.overrides) ? [look.stays ? copy.colorsStay : copy.colorsGo] : []),
          ...(n.replaced ? [fill(copy.replace, { n: n.replaced })] : []),
          ...(n.addedSections ? [fill(copy.addSections, { n: n.addedSections })] : []),
          ...(n.addedPages ? [fill(copy.addPages, { n: n.addedPages })] : []),
          ...(n.addedSections || n.addedPages ? [copy.check] : []),
          copy.undo,
        ]
    return (
      <section
        data-template-picked={'templateId' in picked ? picked.templateId : undefined}
        data-demo-picked={'demoId' in picked ? picked.demoId : undefined}
        className="max-w-2xl space-y-4 p-4"
        aria-busy={busy}
      >
        <Button type="button" variant="ghost" className="min-h-11 px-2" disabled={busy} onClick={goBack}>
          <Icon name="chevronRight" className="rotate-180" />
          {copy.back}
        </Button>
        <h2 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-lg font-semibold outline-none">
          <IndustryIcon industry={picked.industry} />
          {nameOf(picked)}
        </h2>
        <div
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard must reach it
          tabIndex={0}
          aria-label={fill('demoId' in picked ? copy.demoPicture : copy.picture, { name: nameOf(picked) })}
          className="max-h-96 overflow-y-auto overscroll-contain rounded-[var(--radius-card)] border border-line"
        >
          <LookThumbnail sections={picked.home.content} theme={look.theme} overrides={look.overrides} locale={uiLocale} factValues={factValues} ratio="tall" />
        </div>
        <div className="space-y-2 rounded-[var(--radius-card)] bg-warn-soft p-3" data-template-changes="">
          <h3 className="text-sm font-semibold">{copy.changes}</h3>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="text-sm font-medium">{copy.private}</p>
        </div>
        {editing.map((e) => (
          <p key={`${e.name}${e.route}`} role="status" className="text-sm font-medium text-warn">
            {fill(copy.editing, { name: e.name || copy.someone, route: e.route })}
          </p>
        ))}
        {problem ? (
          <p role="alert" className="text-sm font-medium text-danger">
            {problem}
          </p>
        ) : null}
        {mayUse ? (
          <Button type="button" className="min-h-12 w-full text-base" disabled={busy || editing.length > 0} onClick={() => void use(picked)}>
            {busy ? copy.using : copy.use}
          </Button>
        ) : (
          <p className="text-sm text-ink-muted">{copy.readOnly}</p>
        )}
      </section>
    )
  }

  return (
    <section data-template-start="" className="space-y-3 p-4">
      <h2 data-panel-title="" className="text-lg font-semibold">
        {copy.title}
      </h2>
      <p className="text-sm text-ink-muted">{copy.intro}</p>
      {grid(choices.choices)}
      {demos.length || more ? (
        <>
          <h3 className="pt-3 text-base font-semibold">{copy.demos}</h3>
          <p className="text-sm text-ink-muted">{copy.demosIntro}</p>
          {demos.length ? grid(demos) : null}
          {more === 'loading' ? (
            <p role="status" className="text-sm text-ink-muted">
              {copy.demosLoading}
            </p>
          ) : null}
          {more === 'failed' ? (
            <div className="space-y-3">
              <p role="alert" className="text-sm text-danger">
                {copy.demosFailed}
              </p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void loadDemos()}>
                {copy.retry}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
