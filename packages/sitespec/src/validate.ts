// 校验：同一套校验用在三处——模型输出进库之前、编辑器保存时、发布质检时（C1-02、C2-09、C6-02）。
// 这里只做结构层面的检查；“事实是否已确认”“声明扫描”“断链探测”在 packages/guards 里，它们要查库。

import { type FactRefLocation, MAX_CONTENT_DEPTH, scanFactRefs, type SiteLocale } from '@platform/core'
import type { z } from 'zod'
import type { BlockRegistry } from './block.ts'
import { type ComponentData, componentSchema, isValidRoute, PAGE_TYPES, type PageData, type PageType, pageDataSchema, pageDocumentSchema, REQUIRED_PAGE_TYPES, SINGLETON_PAGE_TYPES, walkBlocks } from './page.ts'
import { idSchema, MAX_BLOCKS_PER_PAGE } from './primitives.ts'
import { type SiteSettings, siteSettingsSchema } from './site.ts'

export type IssueLevel = 'error' | 'warning'

export interface Issue {
  level: IssueLevel
  code: string
  /** RFC 6901 指针；站点级的问题以 /settings 或 /pages/<页面编号> 开头 */
  pointer: string
  message: string
  blockId?: string
  blockType?: string
}

export const MAX_BLOCK_DEPTH = 4
export { MAX_BLOCKS_PER_PAGE }

const escapePointer = (segment: string): string => segment.replace(/~/g, '~0').replace(/\//g, '~1')
const toPointer = (base: string, path: readonly PropertyKey[]): string => base + path.map((p) => `/${escapePointer(String(p))}`).join('')
const zodIssues = (error: z.ZodError, base: string, code: string, extra: Partial<Issue> = {}): Issue[] =>
  error.issues.map((i) => ({ level: 'error' as const, code, pointer: toPointer(base, i.path), message: i.message, ...extra }))

/** 会碰到对象原型的键名。JSON.parse 出来的 "__proto__" 是个普通的键，但各种库对它的处理不一致，干脆不许出现。 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * 在做任何别的校验之前先看一眼原始 JSON：嵌套不能太深，键名不能碰原型。
 * 数据来自模型输出、导入器和编辑器的保存请求，不能信任它的形状；这里不递归，嵌套再深也不会把调用栈撑爆。
 */
function inspectJson(root: unknown, base: string): Issue[] {
  const issues: Issue[] = []
  const stack: [unknown, string, number][] = [[root, base, 0]]
  while (stack.length > 0 && issues.length < 20) {
    const [node, pointer, depth] = stack.pop() as [unknown, string, number]
    if (node === null || typeof node !== 'object') continue
    if (depth >= MAX_CONTENT_DEPTH) {
      issues.push({ level: 'error', code: 'too_deep', pointer, message: `data is nested deeper than ${MAX_CONTENT_DEPTH} levels` })
      continue
    }
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push([node[i], `${pointer}/${i}`, depth + 1])
      continue
    }
    for (const key of Object.keys(node)) {
      if (FORBIDDEN_KEYS.has(key)) issues.push({ level: 'error', code: 'forbidden_key', pointer: `${pointer}/${escapePointer(key)}`, message: `key ${key} is not allowed` })
      else stack.push([(node as Record<string, unknown>)[key], `${pointer}/${escapePointer(key)}`, depth + 1])
    }
  }
  return issues
}

export interface PageValidation {
  ok: boolean
  issues: Issue[]
  /** 结构合法时才有 */
  data: PageData | null
  blockCount: number
  blockTypes: string[]
  /** 算作询盘入口的区块个数 */
  inquiryEntries: number
  factRefs: FactRefLocation[]
}

/** 校验单种语言的页面数据 */
export function validatePageData(input: unknown, registry: BlockRegistry): PageValidation {
  const out: PageValidation = { ok: false, issues: [], data: null, blockCount: 0, blockTypes: [], inquiryEntries: 0, factRefs: [] }
  const hostile = inspectJson(input, '')
  if (hostile.length > 0) {
    out.issues.push(...hostile)
    return out
  }
  const parsed = pageDataSchema.safeParse(input)
  if (!parsed.success) {
    out.issues.push(...zodIssues(parsed.error, '', 'invalid_shape'))
    return out
  }
  const data = parsed.data
  const seenIds = new Set<string>()
  const types = new Set<string>()
  const err = (code: string, pointer: string, message: string, block?: ComponentData): void => {
    out.issues.push({ level: 'error', code, pointer, message, ...(block ? { blockId: block.props.id, blockType: block.type } : {}) })
  }

  walkBlocks(
    data,
    (type) => registry.get(type)?.slots ?? [],
    ({ block, pointer, depth }) => {
      out.blockCount++
      types.add(block.type)
      const shape = componentSchema.safeParse(block)
      if (!shape.success) {
        out.issues.push(...zodIssues(shape.error, pointer, 'invalid_shape'))
        return
      }
      if (seenIds.has(block.props.id)) err('duplicate_id', `${pointer}/props/id`, `block id ${block.props.id} is used more than once`, block)
      seenIds.add(block.props.id)
      if (depth > MAX_BLOCK_DEPTH) err('too_deep', pointer, `blocks may be nested at most ${MAX_BLOCK_DEPTH} levels`, block)

      const def = registry.get(block.type)
      if (!def) {
        err('unknown_block', `${pointer}/type`, `unknown block type ${block.type}`, block)
        return
      }
      const version = block.props._v ?? 1
      if (version > def.version) err('future_block_version', `${pointer}/props/_v`, `${block.type} is at version ${def.version}, data says ${version}`, block)
      else if (version < def.version) err('outdated_block', `${pointer}/props/_v`, `${block.type} data is at version ${version}, current is ${def.version}; migrate first`, block)

      const { id: _id, _v, _variant, _style, _devices, _place, _motion, ...rest } = block.props as Record<string, unknown>
      if (_variant !== undefined && !(def.variants ?? []).includes(_variant as string)) {
        err('unknown_variant', `${pointer}/props/_variant`, `${block.type} has no style ${String(_variant)}`, block)
      }
      const props = def.props.safeParse(rest)
      if (!props.success) out.issues.push(...zodIssues(props.error, `${pointer}/props`, 'invalid_props', { blockId: block.props.id, blockType: block.type }))
      for (const s of def.slots ?? []) {
        const children = rest[s]
        if (!Array.isArray(children)) continue
        children.forEach((child, i) => {
          const c = componentSchema.safeParse(child)
          if (!c.success) out.issues.push(...zodIssues(c.error, `${pointer}/props/${escapePointer(s)}/${i}`, 'invalid_shape', { blockId: block.props.id, blockType: block.type }))
        })
      }
      if (def.inquiryEntry) out.inquiryEntries++
    },
  )

  if (out.blockCount > MAX_BLOCKS_PER_PAGE) err('too_many_blocks', '/content', `a page may hold at most ${MAX_BLOCKS_PER_PAGE} blocks`)
  const scan = scanFactRefs(data)
  for (const pointer of scan.malformed) err('malformed_fact_ref', pointer, 'a fact reference must be exactly {"$fact": "<uuid>"}')
  out.factRefs = scan.refs
  out.blockTypes = [...types].sort()
  out.ok = out.issues.every((i) => i.level !== 'error')
  out.data = out.ok ? data : null
  return out
}

// ---------------------------------------------------------------- 整站

export interface SitePageInput {
  id: string
  type: PageType
  route: string
  /** pageDocumentSchema：各语言一份数据 */
  document: unknown
}

export interface KnownIds {
  /** 传了就核对：链接和图片指向的东西是否存在。不传就不查（留给发布质检去查库）。 */
  productIds?: ReadonlySet<string>
  categoryIds?: ReadonlySet<string>
  assetIds?: ReadonlySet<string>
  themeIds?: ReadonlySet<string>
}

export interface SiteValidation {
  ok: boolean
  issues: Issue[]
  settings: SiteSettings | null
  /** 页面编号 → 语言 → 引用到的事实 */
  factRefs: { pageId: string; locale: SiteLocale; refs: FactRefLocation[] }[]
  /** 站点设置里引用到的事实（联系方式等绑定公司事实），位置从 /settings 起算。发布质检核对事实时要连同它一起查 */
  settingsFactRefs: FactRefLocation[]
  inquiryEntries: number
}

type TargetKind = 'page' | 'product' | 'category' | 'asset'
const TARGET_KEYS: Record<string, TargetKind> = {
  pageId: 'page',
  pageIds: 'page',
  productId: 'product',
  productIds: 'product',
  categoryId: 'category',
  categoryIds: 'category',
  assetId: 'asset',
  assetIds: 'asset',
}

/**
 * 找出一份 JSON 里所有指向页面、产品、分类、素材的编号。属性已经过结构校验，这里按键名认：
 * 不管它出现在链接里、图片里，还是“手工挑选的产品”这样的编号列表里。
 */
function collectTargets(root: unknown, base: string): { pointer: string; kind: TargetKind; id: string }[] {
  const found: { pointer: string; kind: TargetKind; id: string }[] = []
  const walk = (node: unknown, pointer: string): void => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((n, i) => {
        walk(n, `${pointer}/${i}`)
      })
      return
    }
    for (const [k, v] of Object.entries(node)) {
      const here = `${pointer}/${escapePointer(k)}`
      const kind = TARGET_KEYS[k]
      // 单个编号报在它所在的对象上（那个链接、那张图片）；编号列表报到具体是第几个
      if (kind && typeof v === 'string') found.push({ pointer, kind, id: v })
      else if (kind && Array.isArray(v)) {
        v.forEach((id, i) => {
          if (typeof id === 'string') found.push({ pointer: `${here}/${i}`, kind, id })
        })
      } else walk(v, here)
    }
  }
  walk(root, base)
  return found
}

/**
 * 校验整站：站点设置、每一页、以及它们之间的关系（必需页面、法律链接、询盘入口、站内链接、语言）。
 * 发布质检的“必需区块缺失”“缺隐私政策或联系方式”（C6-02）就是这里的 error。
 */
/** settings 与 pages 都是不可信输入（页面清单来自模型，C2-02）：签名收 unknown，函数里逐项校验，不会抛异常 */
export function validateSite(input: { settings: unknown; pages: unknown }, registry: BlockRegistry, known: KnownIds = {}): SiteValidation {
  const out: SiteValidation = { ok: false, issues: [], settings: null, factRefs: [], settingsFactRefs: [], inquiryEntries: 0 }
  const push = (level: IssueLevel, code: string, pointer: string, message: string): void => {
    out.issues.push({ level, code, pointer, message })
  }

  // 页面清单本身也是不可信输入（C2-02 由模型给出）：条目不像样的先报出来并排除，后面的处理只碰合格的条目，不会抛 TypeError
  const rawPages: readonly unknown[] = Array.isArray(input.pages) ? input.pages : []
  if (!Array.isArray(input.pages)) push('error', 'invalid_shape', '/pages', 'pages must be an array')
  const pages: SitePageInput[] = []
  for (const [i, p] of rawPages.entries()) {
    const e = p as Partial<SitePageInput> | null
    const ok = !!e && typeof e === 'object' && idSchema.safeParse(e.id).success && typeof e.route === 'string' && (PAGE_TYPES as readonly unknown[]).includes(e.type)
    if (ok) pages.push(e as SitePageInput)
    else push('error', 'invalid_page_entry', `/pages/${i}`, 'a page entry needs a uuid id, a string route and a known page type')
  }

  // 站点设置和每一页的文档都先过一遍原始 JSON 的检查；有问题就到此为止，后面的递归处理不碰这份数据
  const hostile = [...inspectJson(input.settings, '/settings'), ...pages.flatMap((p) => inspectJson(p.document, `/pages/${p.id}/document`))]
  if (hostile.length > 0) {
    out.issues.push(...hostile)
    return out
  }
  const parsed = siteSettingsSchema.safeParse(input.settings)
  if (!parsed.success) out.issues.push(...zodIssues(parsed.error, '/settings', 'invalid_shape'))
  const settings = parsed.success ? parsed.data : null
  out.settings = settings
  if (settings) out.settingsFactRefs = scanFactRefs(settings).refs.map((r) => ({ pointer: `/settings${r.pointer}`, factId: r.factId }))

  // 页面清单
  const byId = new Map<string, SitePageInput>()
  const routes = new Map<string, string>()
  const typeCount = new Map<PageType, number>()
  for (const p of pages) {
    const base = `/pages/${p.id}`
    if (byId.has(p.id)) push('error', 'duplicate_page_id', base, `page id ${p.id} appears more than once`)
    byId.set(p.id, p)
    if (!isValidRoute(p.route, p.type)) push('error', 'invalid_route', `${base}/route`, `route ${p.route} is not valid for a ${p.type} page`)
    else if (routes.has(p.route)) push('error', 'duplicate_route', `${base}/route`, `route ${p.route} is already used by page ${routes.get(p.route)}`)
    else routes.set(p.route, p.id)
    typeCount.set(p.type, (typeCount.get(p.type) ?? 0) + 1)
  }
  for (const t of REQUIRED_PAGE_TYPES) if (!typeCount.has(t)) push('error', 'missing_required_page', '/pages', `a ${t} page is required`)
  for (const t of SINGLETON_PAGE_TYPES) if ((typeCount.get(t) ?? 0) > 1) push('error', 'duplicate_singleton_page', '/pages', `only one ${t} page is allowed`)

  if (settings) {
    const locales = new Set(settings.locales)
    if (locales.size !== settings.locales.length) push('error', 'duplicate_locale', '/settings/locales', 'locales must be unique')
    if (!locales.has(settings.defaultLocale)) push('error', 'default_locale_not_listed', '/settings/defaultLocale', 'defaultLocale must be one of locales')
    if (known.themeIds && !known.themeIds.has(settings.theme.id)) push('error', 'unknown_theme', '/settings/theme/id', `unknown theme ${settings.theme.id}`)

    // 站点级文案：默认语言必须有，其余语言缺了只是警告（渲染时回退到默认语言）
    const walkLocalized = (node: unknown, pointer: string): void => {
      if (node === null || typeof node !== 'object') return
      if (Array.isArray(node)) {
        node.forEach((n, i) => {
          walkLocalized(n, `${pointer}/${i}`)
        })
        return
      }
      for (const [k, v] of Object.entries(node)) {
        const here = `${pointer}/${escapePointer(k)}`
        if ((k === 'label' || k === 'title' || k === 'copyright' || k === 'titleTemplate' || k === 'defaultDescription') && v !== null && typeof v === 'object' && !Array.isArray(v)) {
          const text = v as Record<string, unknown>
          const required = k !== 'label' || !pointer.endsWith('/inquiryButton') || settings.header.inquiryButton.enabled
          if (required && typeof text[settings.defaultLocale] !== 'string') push('error', 'missing_default_locale_text', here, `text for ${settings.defaultLocale} is required`)
          for (const l of settings.locales) if (l !== settings.defaultLocale && typeof text[l] !== 'string' && required) push('warning', 'missing_translation', here, `no ${l} text; falls back to ${settings.defaultLocale}`)
        } else walkLocalized(v, here)
      }
    }
    walkLocalized({ header: settings.header, footer: settings.footer, seo: settings.seo }, '/settings')

    // 法律链接
    const legal: [string, string, PageType][] = [
      ['privacyPageId', settings.footer.legal.privacyPageId, 'PRIVACY'],
      ['termsPageId', settings.footer.legal.termsPageId, 'TERMS'],
    ]
    for (const [key, pageId, type] of legal) {
      const page = byId.get(pageId)
      if (!page) push('error', 'legal_link_missing_page', `/settings/footer/legal/${key}`, `page ${pageId} does not exist`)
      else if (page.type !== type) push('error', 'legal_link_wrong_page', `/settings/footer/legal/${key}`, `must point to the ${type} page`)
    }
    for (const [i, pageId] of (settings.footer.legal.morePageIds ?? []).entries()) {
      if (!byId.has(pageId)) push('error', 'broken_link', `/settings/footer/legal/morePageIds/${i}`, `page ${pageId} does not exist`)
    }
    if (settings.header.inquiryButton.enabled) out.inquiryEntries++
  }

  const checkTargets = (root: unknown, base: string): void => {
    for (const t of collectTargets(root, base)) {
      if (t.kind === 'page' && !byId.has(t.id)) push('error', 'broken_link', t.pointer, `page ${t.id} does not exist`)
      else if (t.kind === 'product' && known.productIds && !known.productIds.has(t.id)) push('error', 'broken_link', t.pointer, `product ${t.id} does not exist`)
      else if (t.kind === 'category' && known.categoryIds && !known.categoryIds.has(t.id)) push('error', 'broken_link', t.pointer, `category ${t.id} does not exist`)
      else if (t.kind === 'asset' && known.assetIds && !known.assetIds.has(t.id)) push('error', 'missing_asset', t.pointer, `asset ${t.id} does not exist`)
    }
  }
  if (settings) checkTargets(settings, '/settings')

  // 每一页、每种语言
  for (const p of pages) {
    const base = `/pages/${p.id}`
    const doc = pageDocumentSchema.safeParse(p.document)
    if (!doc.success) {
      const raw = p.document as { schemaVersion?: unknown; locales?: Record<string, unknown> } | null
      const shellOk = !!raw && typeof raw === 'object' && raw.schemaVersion === 1 && !!raw.locales && typeof raw.locales === 'object' && !Array.isArray(raw.locales)
      // 外壳层面的问题（版本不对、多了结构之外的键、语言代码不认识）在这里报；
      // 某种语言的页面数据内部的问题留给下面逐种语言校验，位置报得更准
      const shellIssues = doc.error.issues.filter((i) => !(i.path[0] === 'locales' && i.path.length >= 3))
      if (!shellOk || shellIssues.length > 0) out.issues.push(...shellIssues.map((i) => ({ level: 'error' as const, code: 'invalid_shape', pointer: toPointer(`${base}/document`, i.path), message: i.message })))
      if (!shellOk) continue
    }
    const localesInDoc = Object.entries(((p.document as { locales: Record<string, unknown> }).locales ?? {}) as Record<string, unknown>)
    const present = new Set(localesInDoc.map(([l]) => l))
    if (settings) {
      if (!present.has(settings.defaultLocale)) push('error', 'missing_default_locale_page', `${base}/document/locales`, `page has no ${settings.defaultLocale} version`)
      for (const l of settings.locales) if (l !== settings.defaultLocale && !present.has(l)) push('warning', 'missing_translation', `${base}/document/locales`, `page has no ${l} version`)
      for (const l of present) if (!(settings.locales as string[]).includes(l)) push('warning', 'unused_locale', `${base}/document/locales/${l}`, `${l} is not one of the site's locales`)
    }
    for (const [locale, data] of localesInDoc) {
      const v = validatePageData(data, registry)
      const prefix = `${base}/document/locales/${locale}`
      for (const issue of v.issues) out.issues.push({ ...issue, pointer: `${prefix}${issue.pointer}` })
      if (v.data) {
        out.factRefs.push({ pageId: p.id, locale: locale as SiteLocale, refs: v.factRefs })
        checkTargets(v.data, prefix)
        if (!settings || locale === settings.defaultLocale) out.inquiryEntries += v.inquiryEntries
      }
    }
  }

  if (out.inquiryEntries === 0) push('error', 'no_inquiry_entry', '/settings/header/inquiryButton', 'the site needs at least one inquiry entry: the header button or an inquiry block on a page')
  out.ok = out.issues.every((i) => i.level !== 'error')
  return out
}
