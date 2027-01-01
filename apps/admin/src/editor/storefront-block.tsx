'use client'
// The editor canvas draws every block with the storefront's own markup (renderBlock) and stylesheet, so what a merchant
// edits is what buyers get. This file supplies what a block shows of the rest of the site: products, certificates,
// contact details and the platform's wording in the page's language.
import {
  type AttachmentFieldCopy,
  type BlockRenderContext,
  escapeHtml,
  type ResolvedPublicProductCard,
  renderBlock,
  resolveLinkHref,
} from '@platform/renderer/block-html'
import { SHOP_LISTING_ROUTE, showsExampleFigures } from '@platform/renderer/shop-content'
import { localizeSystemLabels } from '@platform/renderer/system-labels'
import { localizeDefaultWording } from '@platform/renderer/unfilled-examples'
import type { BlockDefinition, PageData, Theme } from '@platform/sitespec'
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react'
import { CanvasHtml, type ForeignLink } from './canvas-html.tsx'
import type { DrawWith } from './canvas-targets.ts'
import type { EditorLocale } from './fields.tsx'
import { type EditableValue, editableValues, valueAt, withValueAt } from './inline-edit.ts'

type SpecRows = readonly { readonly label: string; readonly value: string }[]

export interface CanvasSite {
  readonly attachmentCopy: AttachmentFieldCopy
  readonly basketAddLabel: string
  readonly chatCopy: BlockRenderContext['chatCopy']
  /** null when the site could not be read: blocks then show their own content only */
  readonly records: {
    readonly settings: BlockRenderContext['settings']
    readonly pages: readonly { readonly id: string; readonly route: string; readonly type?: string }[]
    readonly products: readonly ResolvedPublicProductCard[]
    readonly productSpecRows: Readonly<Record<string, SpecRows>>
    readonly certificateNames: readonly string[]
    /** The same list for a wall that shows the numbers */
    readonly numberedCertificateNames?: readonly string[]
    /** What the shop has confirmed about itself, which the company page shows in place of example figures */
    readonly companyFigures?: readonly { readonly label: string; readonly value: string }[]
    /** What publishing puts into the product list of the page at /products; absent while nothing is on sale */
    readonly shopListing?: { readonly totalCount: number; readonly items: readonly Readonly<Record<string, unknown>>[] }
    readonly inquiryHref: string | null
    /** whether publishing makes a product list from the records */
    readonly recordsProductList?: boolean | undefined
    readonly inquiryForm?: BlockRenderContext['inquiryForm']
  } | null
}

interface CanvasSiteState {
  /** The language of the page, which can differ from the language of the editor */
  readonly locale?: EditorLocale
  /** The address of the page on the canvas */
  readonly route?: string
  readonly site: CanvasSite | null
  /** Starts the read; the canvas asks once it is on screen, so the phone editor never does */
  readonly request?: () => void
}

const CanvasSiteContext = createContext<CanvasSiteState>({ site: null })

/** Reads the site after the editor is open, so a slow or failed read never holds up editing */
export function CanvasSiteProvider({
  locale,
  route,
  load,
  children,
}: {
  locale: EditorLocale
  route?: string
  load: (locale: EditorLocale) => Promise<CanvasSite | null>
  children: ReactNode
}): ReactNode {
  const [site, setSite] = useState<CanvasSite | null>(null)
  const [wanted, setWanted] = useState(false)
  useEffect(() => {
    if (!wanted) return
    let current = true
    load(locale).then(
      (next) => current && setSite(next),
      () => {},
    )
    return () => {
      current = false
    }
  }, [load, locale, wanted])
  const value = useMemo(() => ({ locale, ...(route ? { route } : {}), site, request: () => setWanted(true) }), [locale, route, site])
  return <CanvasSiteContext.Provider value={value}>{children}</CanvasSiteContext.Provider>
}

export function useCanvasSiteRequest(): void {
  const { request } = useContext(CanvasSiteContext)
  useEffect(() => request?.(), [request])
}

type ShopListing = NonNullable<CanvasSite['records']>['shopListing']

/** Set around the product list that publishing fills with the live products. They are drawn, and are no part of the block. */
export const ShopListingContext = createContext<ShopListing>(undefined)

/** The live products that publishing puts into a product list of this page, once there are any */
export function useShopListing(): ShopListing {
  const { route, site } = useContext(CanvasSiteContext)
  return route === SHOP_LISTING_ROUTE ? site?.records?.shopListing : undefined
}

/** On the company page the shop's confirmed figures stand where the examples of a numbers section would */
function figuresFor(type: string, props: Record<string, unknown>, { route, site }: CanvasSiteState): { items?: readonly object[] } {
  const { pages, companyFigures = [] } = site?.records ?? {}
  const onCompanyPage = pages?.some((page) => page.route === route && page.type === 'FACTORY')
  return onCompanyPage && companyFigures.length > 0 && showsExampleFigures(type, props) ? { items: companyFigures } : {}
}

/** The live products of the site, which are the ones a product section can show, with the address of each one's picture */
export function useCanvasProducts(): readonly { id: string; name: string; picture: string | null }[] {
  const products = useContext(CanvasSiteContext).site?.records?.products
  return useMemo(() => (products ?? []).map(({ id, name, image }) => ({ id, name, picture: image && pictureUrl(image.assetId) })), [products])
}

/** The pages of the site; undefined while they are not known */
export function useCanvasPages(): readonly { readonly id: string }[] | undefined {
  return useContext(CanvasSiteContext).site?.records?.pages
}

/** The ids of the live products; undefined while they are not known */
export function useCanvasProductIds(): readonly string[] | undefined {
  const products = useContext(CanvasSiteContext).site?.records?.products
  return useMemo(() => products?.map(({ id }) => id), [products])
}

/** Whose an address on the canvas is, when the block does not store it: the site's menu or its inquiry form */
function foreignLink(state: CanvasSiteState, anchor: Element): ForeignLink | null {
  const records = state.site?.records
  const locale = state.locale ?? 'en'
  if (!records) return null
  const href = anchor.getAttribute('href') ?? ''
  const words = (anchor.textContent ?? '').trim()
  // the menu is drawn with the same data as the block, so its addresses are the same
  const ctx = {
    locale,
    settings: records.settings,
    pagesById: new Map(records.pages.map((p) => [p.id, p])),
    publicProductsById: new Map(records.products.map((p) => [p.id, p])),
    recordsProductList: records.recordsProductList,
    siteInquiryHref: () => records.inquiryHref,
    hasPageInquiryForm: false,
    keepInquiryAnchor: true,
  } as unknown as BlockRenderContext
  const nav = (records.settings.header.nav ?? []).flatMap((item) => [item, ...(item.children ?? [])])
  const inMenu = nav.some(
    (item) => (item.label[locale] ?? item.label[records.settings.defaultLocale]) === words && item.link && resolveLinkHref(item.link, ctx).href === href,
  )
  if (inMenu) return 'menu'
  return href === records.inquiryHref || href.endsWith('#inquiry') ? 'inquiry' : null
}

const NO_FILES_COPY: AttachmentFieldCopy = {
  basketAttachmentsTitle: 'Attachments',
  basketAttachmentsHint: '',
  attachmentTypeError: '',
  attachmentSizeError: '',
  attachmentCountError: '',
  attachmentInfectedError: '',
  attachmentUnscannableError: '',
  attachmentUnavailableError: '',
  attachmentBusyError: '',
}

/** Library pictures as the member may see them, published or not */
const pictureUrl = (assetId: string): string => `/api/merchant/assets/${encodeURIComponent(assetId.replaceAll('-', ''))}/content`

function withFactValues(value: unknown, factValues: Readonly<Record<string, string>>, locale: EditorLocale): unknown {
  if (Array.isArray(value)) return value.map((item) => withFactValues(item, factValues, locale))
  if (value === null || typeof value !== 'object') return value
  const id = (value as { $fact?: unknown }).$fact
  if (typeof id === 'string') return factValues[id] ?? (locale === 'zh-CN' ? `🔒 事实 ${id.slice(0, 8)}` : `🔒 Fact ${id.slice(0, 8)}`)
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withFactValues(item, factValues, locale)]))
}

/** Wording the published page puts into its own language, as the publish does */
function localized(type: string, props: Record<string, unknown>, locale: EditorLocale): Record<string, unknown> {
  const page = { root: { props: { title: '' } }, content: [{ type, props }] } as unknown as PageData
  const [block] = localizeDefaultWording(localizeSystemLabels(page, 'HOME', locale), locale).content
  return (block?.props ?? props) as Record<string, unknown>
}

type Props = Record<string, unknown>

/** Only what the page stores: the canvas adds helpers of its own to the props it draws with */
export function storedProps(def: BlockDefinition, props: Props): Props {
  const fields = (def.props as { shape?: object }).shape ?? {}
  return Object.fromEntries(Object.entries(props).filter(([key]) => key === 'id' || key.startsWith('_') || Object.hasOwn(fields, key)))
}

function blockHtml(def: BlockDefinition, props: Props, theme: Theme, state: CanvasSiteState): string {
  const locale = state.locale ?? 'en'
  const { site } = state
  const records = site?.records
  const ctx: BlockRenderContext = {
    settings: records?.settings ?? { defaultLocale: locale, contact: {}, header: { inquiryButton: { enabled: true, label: {} } } },
    locale,
    pagesById: new Map(records?.pages.map((p) => [p.id, p])),
    assets: new Map(),
    pictureUrl,
    publicProductsById: new Map(records?.products.map((p) => [p.id, p])),
    productSpecRows: (productId) => records?.productSpecRows[productId] ?? [],
    certificateNames: () => (props.showNumber === true && records?.numberedCertificateNames) || (records?.certificateNames ?? []),
    siteInquiryHref: () => records?.inquiryHref ?? null,
    recordsProductList: records?.recordsProductList,
    attachmentCopy: site?.attachmentCopy ?? NO_FILES_COPY,
    basketAddLabel: site?.basketAddLabel ?? '',
    chatCopy: site?.chatCopy ?? { dialogTitle: '', welcomeMessage: '', launcherLabel: '' },
    theme,
    canonicalUrl: '',
    hasPageInquiryForm: false,
    keepInquiryAnchor: true,
    inquiryAnchorAssigned: false,
    ...(records?.inquiryForm ? { inquiryForm: records.inquiryForm } : {}),
    lcpAssigned: false,
  }
  return renderBlock({ type: def.type, props } as Parameters<typeof renderBlock>[0], ctx)
}

/** Whether a buyer would see anything at all: a word, a picture, an icon, a field or a line */
const showsSomething = (html: string): boolean =>
  /<(?:img|input|textarea|hr|svg)\b/.test(html) ||
  html
    .replace(/<dialog\b[\s\S]*?<\/dialog>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim() !== ''

const EMPTY_NOTE = {
  block: { 'zh-CN': '内容还没填，网站上暂不显示。请在右侧填写。', en: 'Nothing to show on the website yet. Fill it in on the right.' },
  products: { 'zh-CN': '还没有符合条件的已上架产品，网站上这里是空的。', en: 'No published product matches yet, so this is empty on the website.' },
} as const

/** The heading that a grid draws around its live drop zone */
export function GridHeading({ def, props }: { def: BlockDefinition; props: Props }): ReactNode {
  // a container's drop zones are functions on the canvas; they play no part in its heading
  const stored: Props = { ...storedProps(def, props), ...Object.fromEntries((def.slots ?? []).map((slot) => [slot, []])) }
  const title = String(props.title ?? '')
  if (!title) return null
  return (
    <CanvasHtml
      as="h2"
      className="ec-html"
      html={escapeHtml(title)}
      block={{ def, id: String(props.id ?? ''), props: stored }}
      values={() => editableValues(def, stored)}
      draw={(replacements) => escapeHtml(String(replacements[0]?.as ?? title))}
      shown={(value) => value.value}
    />
  )
}

export function StorefrontBlock({
  def,
  props,
  theme,
  factValues,
  locale,
  topLevel,
  fallback,
}: {
  def: BlockDefinition
  props: Props
  theme: Theme
  factValues: Readonly<Record<string, string>>
  /** Language of the editor's own notes */
  locale: EditorLocale
  topLevel: boolean
  /** Shown when the block's data cannot be drawn */
  fallback: ReactNode
}): ReactNode {
  const state = useContext(CanvasSiteContext)
  const listing = useContext(ShopListingContext)
  const stored = storedProps(def, props)
  // what publishing fills in is drawn, but it is not the block's own: only `stored` can be edited
  let drawn: Props
  let html: string
  try {
    drawn = withFactValues(
      localized(def.type, { ...stored, ...listing, ...figuresFor(def.type, stored, state) }, state.locale ?? 'en'),
      factValues,
      locale,
    ) as Props
    html = blockHtml(def, drawn, theme, state)
  } catch {
    return fallback
  }
  const shown = (value: EditableValue): string => String(valueAt(drawn, value.path) ?? '')
  const draw: DrawWith = (replacements) =>
    blockHtml(
      def,
      replacements.reduce((next, { value, as }) => withValueAt(next, value.kind === 'picture' ? [...value.path, 'assetId'] : value.path, as), drawn),
      theme,
      state,
    )
  const noProducts = def.type === 'ProductGrid' && state.site?.records && !html.includes('<article')
  // empty space is what a spacer is for
  const empty = noProducts ? 'products' : def.type === 'Spacer' || showsSomething(html) ? null : 'block'
  return (
    <>
      <CanvasHtml
        className={topLevel ? 'ec-html site-main' : 'ec-html'}
        html={html}
        block={{ def, id: String(props.id ?? ''), props: stored }}
        values={() => editableValues(def, stored)}
        draw={draw}
        shown={shown}
        drawnValue={(path) => valueAt(drawn, path)}
        foreign={(anchor) => foreignLink(state, anchor)}
      />
      {empty ? (
        <p className="ec-empty" data-block-empty={empty}>
          <strong>{def.label[locale]}</strong> {EMPTY_NOTE[empty][locale]}
        </p>
      ) : null}
    </>
  )
}
