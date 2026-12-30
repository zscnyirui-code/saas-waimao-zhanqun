import { randomUUID } from 'node:crypto'
import { scanFactRefs } from '@platform/core'
import type { Db } from '@platform/db'
import { normalizeStoredPage, type PageData } from '@platform/sitespec'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { CanvasSiteProvider } from '@/editor/storefront-block'
import { type EditorAiStatus, readEditorAiStatus } from '@/server/ai-proposer'
import { missingPictures } from '@/server/asset-uses'
import { getDb } from '@/server/db'
import { type ContentLanguageInfo, loadContentLanguage } from '@/server/editor-content-language'
import { listSitePages, type SitePageSummary } from '@/server/editor-lifecycle'
import { displayFactValue, isEditablePageType, type LoadHomeResult, loadHomeDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { recordLoadedPageSiteSettings, resolveInitialCanvasBaseThemeId } from '@/server/site-theme'
import { canvasSiteAction } from './canvas-site-action'
import { CONTENT_LANGUAGE_NAMES, ContentLanguageBar, contentLanguageHref } from './content-language'
import { CreateHome } from './create-home'
import { demoHomePage, type EditorLocale, requiredBlockIdsOf } from './demo-page'
import { EditorClient } from './editor-client'
import { EditorFrame, EditorTools } from './editor-frame'
import { FormInventory } from './form-inventory'
import { MenuPanel } from './menu-panel'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { editorPhotosAction } from './photo-actions'
import { SavedVersions } from './saved-versions'
import windowEn from './window-messages/en.json'
import windowZhCN from './window-messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const USABLE_FACT = "status = 'CONFIRMED' AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)"

type PageDoc = { schemaVersion: number; locales: Record<string, PageData> }
type EditorPageProps = {
  searchParams?: Promise<{ pageId?: string | string[]; locale?: string | string[]; view?: string | string[] }>
}

type PageLanguages = { readonly written: readonly string[]; readonly siteDefault: string; readonly second: string | null }

async function loadPageDraftById(
  db: Db,
  session: { tenantId: string; userId: string },
  pageId: string,
  locale: EditorLocale,
): Promise<(Extract<LoadHomeResult, { status: 'ok' }> & { lockedPageType?: string; languages?: PageLanguages }) | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      id: string
      site_id: string
      route: string
      draft_version: number
      draft_data: PageDoc
      site_settings?: unknown
      site_default_locale?: EditorLocale
      site_locales?: string[]
      can_edit?: boolean
      can_publish?: boolean
      page_type: string
    }>(
      `SELECT id, site_id, route, page_type, draft_version, draft_data,
              app_member_can(tenant_id, 'page.edit', 'write') AS can_edit,
              app_member_can(tenant_id, 'site.publish', 'write') AS can_publish,
              (SELECT s.settings FROM site s WHERE s.id = page.site_id AND s.tenant_id = page.tenant_id) AS site_settings,
              (SELECT s.default_locale FROM site s WHERE s.id = page.site_id AND s.tenant_id = page.tenant_id) AS site_default_locale,
              (SELECT s.locales FROM site s WHERE s.id = page.site_id AND s.tenant_id = page.tenant_id) AS site_locales
         FROM page
        WHERE id = $1 AND tenant_id = $2`,
      [pageId, session.tenantId],
    )
    const row = res.rows[0]
    if (!row) return null
    const main = row.site_default_locale === 'en' || row.site_default_locale === 'zh-CN' ? row.site_default_locale : undefined
    const page = normalizeStoredPage(row.draft_data?.locales?.[locale]) ?? null
    const factValues: Record<string, string> = {}
    if (page) {
      const ids = [...new Set(scanFactRefs(page).refs.map((r) => r.factId))]
      if (ids.length > 0) {
        const facts = await tx.query<{ id: string; value: unknown }>(
          `SELECT id, value FROM fact WHERE tenant_id = $1 AND ${USABLE_FACT} AND id = ANY($2::uuid[])`,
          [session.tenantId, ids],
        )
        for (const f of facts.rows) factValues[f.id] = displayFactValue(f.value, locale)
      }
    }
    const out = {
      status: 'ok' as const,
      pageId: row.id,
      siteId: row.site_id,
      route: row.route,
      draftVersion: row.draft_version,
      page,
      factBindings: [],
      factValues,
      languages: {
        written: Object.keys(row.draft_data?.locales ?? {}),
        siteDefault: String(row.site_default_locale ?? 'en'),
        // the language Site → Languages translates into
        second: row.site_locales?.find((l) => l !== row.site_default_locale) ?? null,
      },
      ...(main ? { defaultLocale: main } : {}),
      ...(row.can_edit === false ? { canEdit: false as const } : {}),
      ...(row.can_publish === false ? { canPublish: false as const } : {}),
      ...(!isEditablePageType(row.page_type) ? { lockedPageType: row.page_type } : {}),
    }
    recordLoadedPageSiteSettings(out, row.site_id, row.site_settings)
    return out
  })
}

export default async function EditorPage(props?: EditorPageProps) {
  const session = await requireSession()
  const t = await getTranslations('editor')
  const resolvedParams = props?.searchParams ? await props.searchParams : undefined
  // 界面语言与内容语言分开：链接可以指明内容语言；没指明时打开网站默认语言的内容，界面仍按界面语言显示
  const requestedLocale = resolvedParams?.locale
  const uiLocale: EditorLocale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const asked = requestedLocale === 'en' || requestedLocale === 'zh-CN' ? requestedLocale : undefined
  let locale: EditorLocale = asked ?? uiLocale
  let language: ContentLanguageInfo | null = null
  const rawPageId = typeof resolvedParams?.pageId === 'string' ? resolvedParams.pageId.trim() : undefined
  const requestedPageId = rawPageId && UUID_RE.test(rawPageId) ? rawPageId : undefined

  // 数据库不可用（连不上、查询失败）或没有站点：退回离线草稿（示例首页，修改不保存）
  let loaded: LoadHomeResult | { status: 'missing' } | null = null
  let initialPages: SitePageSummary[] | undefined
  let initialBaseThemeId: string | undefined
  let aiStatus: EditorAiStatus | undefined
  let missing: readonly string[] = []
  try {
    const db = await getDb()
    if (requestedPageId) {
      // 指定页查无结果时不能改开首页；不区分页面不存在或当前成员不可见。
      loaded = (await loadPageDraftById(db, session, requestedPageId, locale)) ?? { status: 'missing' }
    } else {
      loaded = await loadHomeDraft(db, session, locale)
    }
    // Without ?locale the merchant edits the site's default language, whatever language the console is in
    if (loaded?.status === 'no_page') language = await loadContentLanguage(db, session).catch(() => null)
    const main = loaded && 'defaultLocale' in loaded ? loaded.defaultLocale : language?.defaultLocale
    const fallback = loaded && 'fallbackLocale' in loaded ? loaded.fallbackLocale : undefined
    const preferred = asked ? undefined : (main ?? fallback)
    if ((preferred === 'en' || preferred === 'zh-CN') && preferred !== locale) {
      locale = preferred
      loaded = requestedPageId
        ? ((await loadPageDraftById(db, session, requestedPageId, locale)) ?? { status: 'missing' })
        : await loadHomeDraft(db, session, locale)
    }
    // Read after the draft: it only describes what publishing does, and the page still opens without it
    if (main && !language) language = await loadContentLanguage(db, session).catch(() => null)
    if (loaded?.status === 'ok' && loaded.page) {
      const shown = loaded.page
      try {
        missing = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
          missingPictures(tx, session.tenantId, shown),
        )
      } catch {
        // 读不到素材库时不提示，页面照常打开
      }
      initialBaseThemeId = await resolveInitialCanvasBaseThemeId(db, session, loaded)
      // Without it the panel says nothing about cost until the first answer; the editor still opens
      aiStatus = await readEditorAiStatus(db, session, loaded.page).catch(() => undefined)
      try {
        initialPages = await listSitePages(db, session)
      } catch {
        // 站点页面列表预加载失败时由客户端挂载后再拉取，不阻断编辑器主画布
        initialPages = undefined
      }
    }
  } catch {
    loaded = null
  }

  const canEdit = !(loaded && 'canEdit' in loaded && loaded.canEdit === false)
  const canPublish = !(loaded && 'canPublish' in loaded && loaded.canPublish === false)

  // Pages the editor cannot save say so at once, before anything is typed
  const lockedType = loaded && 'lockedPageType' in loaded ? String(loaded.lockedPageType) : null

  const languages = loaded && 'languages' in loaded ? (loaded.languages as PageLanguages | undefined) : undefined

  let body: React.ReactNode
  let hasCanvas = false
  let note: string
  if (loaded?.status === 'missing') {
    note = (uiLocale === 'en' ? en : zhCN).missing
    body = null
  } else if (lockedType) {
    const copy = uiLocale === 'en' ? en : zhCN
    const locked = {
      ARTICLE: { note: copy.articlePageLocked, href: '/marketing/content-hub', label: copy.openContent },
      ABOUT: { note: copy.companyPageLocked, href: '/facts', label: copy.openCompany },
    }[lockedType] ?? { note: copy.catalogPageLocked, href: '/products/catalog', label: copy.openProducts }
    note = locked.note
    body = (
      <p className="mt-6 text-sm">
        <a href={locked.href} className="inline-flex min-h-11 items-center underline">
          {locked.label}
        </a>
        <a href="/editor" className="ml-4 inline-flex min-h-11 items-center underline">
          {copy.backToEditor}
        </a>
      </p>
    )
  } else if (loaded?.status === 'ok' && loaded.page) {
    // 只有首页沿用“首页草稿”的说法；其他页面按路径点名
    note = loaded.route === '/' ? t('dbMode') : (uiLocale === 'en' ? en : zhCN).editingPage.replace('{route}', () => loaded.route)
    hasCanvas = true
    body = (
      <EditorClient
        initialPage={loaded.page}
        locale={locale}
        uiLocale={uiLocale}
        missingPictures={missing}
        {...(language && locale !== language.defaultLocale && !language.defaultLive
          ? {
              publishGuard: {
                language: CONTENT_LANGUAGE_NAMES[locale],
                defaultLanguage: CONTENT_LANGUAGE_NAMES[language.defaultLocale],
                switchHref: language.defaultDraft ? contentLanguageHref(language.defaultLocale, requestedPageId) : null,
              },
            }
          : {})}
        requiredBlockIds={requiredBlockIdsOf(loaded.page)}
        persisted={{
          siteId: loaded.siteId,
          pageId: loaded.pageId,
          draftVersion: loaded.draftVersion,
          ...(requestedPageId ? { openedById: true } : {}),
        }}
        currentRoute={loaded.route}
        initialPages={initialPages}
        factValues={loaded.factValues}
        {...(initialBaseThemeId ? { baseThemeId: initialBaseThemeId } : {})}
        canEdit={canEdit}
        canPublish={canPublish}
        {...(aiStatus ? { aiStatus } : {})}
        loadPhotos={editorPhotosAction}
      />
    )
  } else if (loaded?.status === 'no_page') {
    note = t('dbMode')
    body = canEdit ? (
      <CreateHome siteId={loaded.siteId} locale={locale} />
    ) : (
      <p className="mt-6 text-sm">{locale === 'en' ? 'Your role cannot edit pages.' : '当前角色没有编辑页面的权限。'}</p>
    )
  } else if (loaded?.status === 'ok' && loaded.route !== '/' && languages) {
    const copy = uiLocale === 'en' ? en : zhCN
    const { written, siteDefault, second } = languages
    const names = new Intl.DisplayNames([uiLocale], { type: 'language' })
    const { route } = loaded
    const fill = (text: string) => text.replace('{route}', () => route).replace('{language}', names.of(locale) ?? locale)
    // Site → Languages lists the pages written in the default language and translates them into the second one
    const translatable = written.includes(siteDefault) && locale !== siteDefault && (second === null || second === locale)
    const other = written.find((l): l is EditorLocale => l === 'en' || l === 'zh-CN')
    note = fill(copy.pageWithoutLanguage)
    body = (
      <div className="mt-6 space-y-2 text-sm">
        <p>{t('noLocalePage')}</p>
        <p>{fill(translatable ? copy.addPageLanguage : copy.noWayToAddPageLanguage)}</p>
        <p className="flex flex-wrap gap-4">
          {translatable ? (
            <a href="/site/languages" className="inline-flex min-h-11 items-center underline">
              {copy.openLanguages}
            </a>
          ) : null}
          {other ? (
            <a href={`/editor?pageId=${loaded.pageId}&locale=${other}`} className="inline-flex min-h-11 items-center underline">
              {copy.editWrittenLanguage.replace('{language}', names.of(other) ?? other)}
            </a>
          ) : null}
          <a href="/editor" className="inline-flex min-h-11 items-center underline">
            {copy.backToEditor}
          </a>
        </p>
      </div>
    )
  } else if (loaded?.status === 'ok') {
    // 首页存在但还没有这门语言：不凭空造内容，提示去别的语言或联系支持
    note = t('dbMode')
    body = <p className="mt-6 text-sm">{t('noLocalePage')}</p>
  } else {
    note = t('notConnected')
    const page = demoHomePage(locale)
    hasCanvas = true
    body = <EditorClient initialPage={page} locale={locale} requiredBlockIds={requiredBlockIdsOf(page)} currentRoute="/" />
  }
  return (
    <AppShell current="/editor" title={t('title')} fullWindow>
      <EditorFrame
        initialView={resolvedParams?.view === 'advanced' ? 'advanced' : 'easy'}
        hasCanvas={hasCanvas}
        closeLabel={uiLocale === 'en' ? windowEn.close : windowZhCN.close}
      >
        <EditorTools>
          <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-ink-muted" role="status">
            {note}
          </p>
          {language && !lockedType ? <ContentLanguageBar info={language} locale={locale} uiLocale={uiLocale} pageId={requestedPageId} /> : null}
          {!lockedType && loaded?.status === 'ok' && loaded.page ? (
            // 历史仅属于本次服务端加载。刷新或切换成员、页面、语言时丢弃旧结果，不把会话标识传给客户端。
            <SavedVersions key={randomUUID()} pageId={loaded.pageId} locale={locale} copy={uiLocale === 'en' ? en : zhCN} />
          ) : null}
          {!lockedType && loaded?.status === 'ok' && loaded.page ? (
            <FormInventory key={randomUUID()} siteId={loaded.siteId} pageId={loaded.pageId} locale={locale} uiLocale={uiLocale} />
          ) : null}
          {!lockedType && loaded?.status === 'ok' && loaded.page ? <MenuPanel key={loaded.siteId} locale={uiLocale} /> : null}
        </EditorTools>
        <CanvasSiteProvider locale={locale} {...(loaded?.status === 'ok' ? { route: loaded.route } : {})} load={canvasSiteAction}>
          {body}
        </CanvasSiteProvider>
      </EditorFrame>
    </AppShell>
  )
}
