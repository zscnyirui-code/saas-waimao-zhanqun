// 编辑器自定义字段（C3-03 + C3-PUCK-DND-CANVAS）：
// 1. 事实绑定字段（platformKind: 'fact'）：严格只读，永不调用 onChange，对齐 Figma E1 [116:628]；
// 2. 复杂结构字段（保留 platformKind: 'readonly-json' 兼容已锁旧测，附 editorKind 标记）：
//    升级图片（assetId/alt 预览与编辑）、链接（安全协议校验）、按钮、主视觉媒体、枚举多选与列表数组（增删与上下排序）。
import { examplePictureSrc, STARTER_CC0_MEDIA, starterCc0ById, starterCc0Label } from '@platform/renderer/example-content'
import { ICONS, INQUIRY_FIELDS, idSchema, isSafeUrl, type Link, linkSchema, type RichTextDoc, richTextSchema } from '@platform/sitespec'
import { AutoField, type CustomField, createUsePuck, type Field, FieldLabel } from '@puckeditor/core'
import { type CSSProperties, type ReactElement, type ReactNode, useContext, useEffect, useState } from 'react'
import { z } from 'zod'
import { type CatalogChoices, loadCatalogChoicesAction } from '@/app/editor/catalog-choices-action'
import windowEn from '@/app/editor/window-messages/en.json'
import windowZhCN from '@/app/editor/window-messages/zh-CN.json'
import { MultiSelect } from '@/components/ui/multi-select'
import { useEditorWindow } from './editor-window-context.tsx'
import {
  type EditorMediaAsset,
  evaluateFactualPhotoSelection,
  getFactualPhotoGuardCopy,
  isAiOrigin,
  isFactualPhotoSlot,
  NOT_APPROVED_COPY,
} from './factual-photo-guard.ts'
import { LimitedField } from './limited-field.tsx'
import { altAfterChange } from './picture-places.ts'
import { propLabel } from './prop-labels.ts'
import { RefusedContext, type RefusedTexts } from './refused-text.ts'
import { RichTextBox } from './rich-text-box.tsx'
import { pieces } from './rich-text-tiptap.ts'
import { partsRefusal } from './text-limit.ts'

export type EditorLocale = 'zh-CN' | 'en'
/** The part of a JSON schema that decides the control of a field in an entry */
export interface PartSchema {
  type?: string
  format?: string
  pattern?: string
  const?: unknown
  enum?: unknown[]
  anyOf?: PartSchema[]
  oneOf?: PartSchema[]
  properties?: Record<string, PartSchema>
  items?: PartSchema
  minItems?: number
  maxItems?: number
  maxLength?: number
  minimum?: number
  maximum?: number
}
export type PlatformKind = 'fact' | 'readonly-json'
export type EditorFieldKind =
  | 'fact'
  | 'image'
  | 'link'
  | 'button'
  | 'media'
  | 'list'
  | 'enum-list'
  | 'richtext'
  | 'catalog'
  | 'words'
  | 'table'
  | 'plan'
  | 'video'
  | 'readonly-json'
export type PlatformField = CustomField<unknown> & {
  platformKind: PlatformKind
  editorKind?: EditorFieldKind
}

const TEXT = {
  'zh-CN': {
    editFact: '不能在这里直接改，去事实账本修改 →',
    factBadge: '🔒 事实账本',
    factMissing: '未找到事实',
    items: (n: number) => `${n} 项`,
    image: '图片',
    object: '结构化内容',
    empty: '空',
    fact: '事实',
    assetId: '素材编号 (UUID)',
    altText: '替代文字 (Alt)',
    clear: '清除',
    addImage: '设置图片',
    samplePreset: '使用示例图片',
    library: '从素材库选择',
    starterLibrary: (n: number) => `内置行业场景图库（${n} 张 CC0 免费商用 WebP）`,
    libraryEmpty: '素材库里还没有照片。',
    libraryUpload: '去上传 →',
    notInLibrary: '素材库里没有这张图片（可能已删除），网站会略去它。请换一张。',
    linkKind: '链接目标',
    kindInquiry: '跳转询盘表单',
    kindUrl: '外部链接 (https/mailto/tel)',
    kindPage: '站内页面 (UUID)',
    kindProduct: '产品详情 (UUID)',
    kindCategory: '产品分类 (UUID)',
    hrefLabel: '链接地址',
    hrefError: '仅允许 https://、mailto: 或 tel: 安全链接',
    uuidError: '请输入合法 UUID',
    newTab: '新窗口打开',
    targetId: '目标编号 (UUID)',
    btnLabel: '按钮文字',
    addBtn: '添加按钮',
    addItem: '＋ 添加一项',
    countedByOrder: '网页按这里的顺序编号：1、2、3。“步骤序号”里的数字不影响网页显示。',
    moveUp: '上移',
    moveDown: '下移',
    remove: '删除',
    mediaKind: '媒体类型',
    mediaNone: '无媒体',
    mediaImage: '单张图片',
    mediaCarousel: '轮播图（2–6 张）',
    mediaVideo: '嵌入视频（点击加载）',
    provider: '视频平台',
    videoId: '视频编号',
    question: '问题',
    answer: '回答正文',
    title: '标题',
    text: '说明文字',
    icon: '图标',
    label: '标签',
    paragraph: '段落',
    heading: '小标题',
    quote: '引用',
    addBlock: '＋ 添加段落',
    unfinished: '还没有保存：先把空着的地方填好。',
    sourceKind: '显示哪些产品',
    sources: {
      all: '全部产品',
      category: '一个分类',
      current_category: '当前页面的分类',
      manual: '自己挑选产品',
      current_product: '当前页面的产品',
      product: '一个产品',
    } as Readonly<Record<string, string>>,
    pickProduct: '选择产品',
    pickCategory: '选择分类',
    search: '搜索',
    noMatch: '没有匹配项',
    unpick: (label: string) => `移除 ${label}`,
    notLive: '未上架',
    gone: '已不在目录里',
    loading: '正在读取…',
    loadFailed: '没能读取你的产品目录。',
    retry: '重试',
    entry: '内容',
    newEntry: '（空）',
    planName: '方案名称',
    planFeatures: '包含内容',
    planButton: '按钮',
    column: (n: number) => `第 ${n} 列`,
    videoLink: 'YouTube 或 Vimeo 视频链接',
    videoInvalid: '还没有保存：请粘贴一个 YouTube 或 Vimeo 视频的链接。',
    yes: '是',
    no: '否',
    readOnlyPart: '这部分不能在这里修改。',
    unreadable: '已保存的内容在这里无法直接编辑；你动手修改之前不会改变。',
    numberInvalid: '还没有保存：请填写允许范围内的数字。',
  },
  en: {
    editFact: 'Edit in fact ledger →',
    factBadge: '🔒 Fact ledger',
    factMissing: 'Fact not found',
    items: (n: number) => `${n} items`,
    image: 'Image',
    object: 'Structured content',
    empty: 'Empty',
    fact: 'Fact',
    assetId: 'Asset ID (UUID)',
    altText: 'Alt text',
    clear: 'Clear',
    addImage: 'Add image',
    samplePreset: 'Use example image',
    library: 'Choose from your photos',
    starterLibrary: (n: number) => `Starter B2B scene photos (${n} CC0 WebP images)`,
    libraryEmpty: 'There are no photos in your library yet.',
    libraryUpload: 'Upload photos →',
    notInLibrary: 'This picture is not in your library (it may have been deleted), so the site leaves it out. Choose another one.',
    linkKind: 'Link target',
    kindInquiry: 'Jump to inquiry form',
    kindUrl: 'External URL (https/mailto/tel)',
    kindPage: 'Internal page (UUID)',
    kindProduct: 'Product detail (UUID)',
    kindCategory: 'Category page (UUID)',
    hrefLabel: 'URL',
    hrefError: 'Only https://, mailto: or tel: links are allowed',
    uuidError: 'Please enter a valid UUID',
    newTab: 'Open in new tab',
    targetId: 'Target ID (UUID)',
    btnLabel: 'Button label',
    addBtn: 'Add button',
    addItem: '+ Add item',
    countedByOrder: 'The page numbers the steps by their order here: 1, 2, 3. The step number box does not change this.',
    moveUp: 'Move up',
    moveDown: 'Move down',
    remove: 'Delete',
    mediaKind: 'Media type',
    mediaNone: 'None',
    mediaImage: 'Single image',
    mediaCarousel: 'Carousel (2–6 images)',
    mediaVideo: 'Video embed (click-to-load)',
    provider: 'Provider',
    videoId: 'Video ID',
    question: 'Question',
    answer: 'Answer',
    title: 'Title',
    text: 'Description',
    icon: 'Icon',
    label: 'Label',
    paragraph: 'Paragraph',
    heading: 'Heading',
    quote: 'Quote',
    addBlock: '+ Add paragraph',
    unfinished: 'Not saved yet: fill in what is still empty first.',
    sourceKind: 'Products to show',
    sources: {
      all: 'All products',
      category: 'One category',
      current_category: 'The category of the page',
      manual: 'Products I choose',
      current_product: 'The product of the page',
      product: 'One product',
    } as Readonly<Record<string, string>>,
    pickProduct: 'Choose a product',
    pickCategory: 'Choose a category',
    search: 'Search',
    noMatch: 'Nothing matches',
    unpick: (label: string) => `Remove ${label}`,
    notLive: 'not live',
    gone: 'No longer in your catalog',
    loading: 'Loading…',
    loadFailed: 'Your catalog could not be read.',
    retry: 'Try again',
    entry: 'Text',
    newEntry: '(empty)',
    planName: 'Plan name',
    planFeatures: 'What is included',
    planButton: 'Button',
    column: (n: number) => `Column ${n}`,
    videoLink: 'Link to a YouTube or Vimeo video',
    videoInvalid: 'Not saved yet: paste the link of a YouTube or Vimeo video.',
    yes: 'Yes',
    no: 'No',
    readOnlyPart: 'This part cannot be changed here.',
    unreadable: 'What is stored cannot be edited as it is. Nothing changes until you change it here.',
    numberInvalid: 'Not saved yet: enter a number that is allowed.',
  },
} as const

/** The longest address a link takes */
const HREF_LIMIT = (
  z.toJSONSchema(linkSchema, { io: 'input', unrepresentable: 'any' }) as { oneOf?: { properties?: { href?: { maxLength?: number } } }[] }
).oneOf?.find((one) => one.properties?.href)?.properties?.href?.maxLength

export const SAMPLE_ASSET_ID = '00000000-0000-4000-8000-00000000a101'

/** What the boxes inside an entry are called where the name of the property is not the word */
export function partWords(locale: EditorLocale): Readonly<Record<string, string>> {
  const t = TEXT[locale]
  return { title: t.title, text: t.text, question: t.question, label: t.label, answer: t.answer, icon: t.icon, image: t.image, alt: t.altText }
}
/** The same for the parts of a price plan and of its button */
export function planWords(locale: EditorLocale): Readonly<Record<string, string>> {
  const t = TEXT[locale]
  return { name: t.planName, features: t.planFeatures, action: t.planButton }
}
export const buttonWord = (locale: EditorLocale): string => TEXT[locale].btnLabel
export const addressWord = (locale: EditorLocale): string => TEXT[locale].hrefLabel

/** 一份只读值的摘要，如“3 项”“图片：<alt>” */
export function summarizeValue(value: unknown, locale: EditorLocale): string {
  const t = TEXT[locale]
  if (value === undefined || value === null) return t.empty
  if (Array.isArray(value)) return t.items(value.length)
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>
    if (typeof v.assetId === 'string') return `${t.image}：${typeof v.alt === 'string' ? v.alt : ''}`
    if (Array.isArray(v.blocks)) return t.items(v.blocks.length)
    if (typeof v.kind === 'string') return String(v.kind)
    return t.object
  }
  return String(value)
}

// ---------------------------------------------------------------- 纯函数：不可变列表编辑与链接校验

export function moveListItem<T>(items: readonly T[], index: number, direction: 'up' | 'down'): T[] {
  const target = direction === 'up' ? index - 1 : index + 1
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items]
  const next = [...items]
  const current = next[index] as T
  const swap = next[target] as T
  next[index] = swap
  next[target] = current
  return next
}

export function addListItem<T>(items: readonly T[], item: T, maxItems?: number): T[] {
  if (maxItems !== undefined && items.length >= maxItems) return [...items]
  return [...items, item]
}

export function removeListItem<T>(items: readonly T[], index: number, minItems = 0): T[] {
  if (index < 0 || index >= items.length || items.length <= minItems) return [...items]
  return items.filter((_, i) => i !== index)
}

export function updateListItem<T>(items: readonly T[], index: number, nextItem: T): T[] {
  if (index < 0 || index >= items.length) return [...items]
  return items.map((item, i) => (i === index ? nextItem : item))
}

export function validateLinkDraft(draft: unknown): { ok: true; link: Link } | { ok: false; message: string } {
  if (draft === null || typeof draft !== 'object' || Array.isArray(draft)) return { ok: false, message: 'invalid link' }
  const obj = draft as Record<string, unknown>
  switch (obj.kind) {
    case 'inquiry':
      return { ok: true, link: { kind: 'inquiry' } }
    case 'url': {
      const href = typeof obj.href === 'string' ? obj.href : ''
      if (!isSafeUrl(href)) return { ok: false, message: 'only https, mailto and tel links are allowed' }
      return { ok: true, link: { kind: 'url', href, ...(obj.newTab === true ? { newTab: true } : {}) } }
    }
    case 'page': {
      const parsed = idSchema.safeParse(obj.pageId)
      if (!parsed.success) return { ok: false, message: 'invalid pageId' }
      return { ok: true, link: { kind: 'page', pageId: parsed.data } }
    }
    case 'product': {
      const parsed = idSchema.safeParse(obj.productId)
      if (!parsed.success) return { ok: false, message: 'invalid productId' }
      return { ok: true, link: { kind: 'product', productId: parsed.data } }
    }
    case 'category': {
      const parsed = idSchema.safeParse(obj.categoryId)
      if (!parsed.success) return { ok: false, message: 'invalid categoryId' }
      return { ok: true, link: { kind: 'category', categoryId: parsed.data } }
    }
    default:
      return { ok: false, message: 'unsupported link kind' }
  }
}

// ---------------------------------------------------------------- Tokens v2 统一样式（严格 12px / 14px 字号档位）

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 10,
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface)',
  fontSize: 12,
  color: 'var(--color-ink)',
}

const factBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 10,
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface-muted)',
  fontSize: 12,
  color: 'var(--color-ink-muted)',
}

const inputStyle: CSSProperties = {
  width: '100%',
  minHeight: 34,
  padding: '6px 8px',
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface)',
  color: 'var(--color-ink)',
  fontSize: 12,
  boxSizing: 'border-box',
}

const btnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 28,
  padding: '4px 8px',
  border: '1px solid var(--color-line)',
  borderRadius: 'var(--radius-control)',
  background: 'var(--color-surface)',
  color: 'var(--color-ink)',
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
}

const btnSoftStyle: CSSProperties = {
  ...btnStyle,
  border: '1px solid var(--color-brand-soft)',
  background: 'var(--color-brand-soft)',
  color: 'var(--color-brand)',
}

const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: 'var(--color-ink-muted)',
}

const isFactRefObj = (v: unknown): v is { $fact: string } =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { $fact?: unknown }).$fact === 'string'

function FactPillReadonly({
  factId,
  locale,
  factValues,
}: {
  factId: string
  locale: EditorLocale
  factValues: Readonly<Record<string, string>>
}): ReactElement {
  const t = TEXT[locale]
  const shown = factId !== '' ? factValues[factId] : undefined
  return (
    <div style={factBoxStyle} data-kind="fact">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 14, color: 'var(--color-ink)', fontWeight: 500 }}>
          {shown ?? (factId !== '' ? `${factId} · ${t.factMissing}` : t.factMissing)}
        </span>
        <span style={{ color: 'var(--color-ok)', fontSize: 12, whiteSpace: 'nowrap' }}>{t.factBadge}</span>
      </div>
      <a href={`/facts?focus=${encodeURIComponent(factId)}`} style={{ color: 'var(--color-brand)', textDecoration: 'underline', fontSize: 12 }}>
        {t.editFact}
      </a>
    </div>
  )
}

/** 事实绑定只读字段（C3-03）：严禁提供输入，onChange 永不被调用 */
export function makeFactField(locale: EditorLocale, factValues: Readonly<Record<string, string>> = {}): PlatformField {
  return {
    type: 'custom',
    platformKind: 'fact',
    editorKind: 'fact',
    render: ({ value, name }) => {
      const factId = isFactRefObj(value) ? value.$fact : ''
      return (
        <div data-field={name} data-kind="fact">
          <FactPillReadonly factId={factId} locale={locale} factValues={factValues} />
        </div>
      )
    },
  }
}

/** 通用只读 JSON 摘要字段（保底回退） */
export function makeReadonlyJsonField(locale: EditorLocale): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'readonly-json',
    render: ({ value, name }) => (
      <div style={factBoxStyle} data-field={name} data-kind="readonly-json" data-editor-kind="readonly-json">
        {summarizeValue(value, locale)}
      </div>
    ),
  }
}

// ---------------------------------------------------------------- 图片编辑器（Figma E1 [116:635]）

function ImageEditorBody({
  value,
  onChange,
  locale,
  allowClear,
  readOnly,
  idPrefix,
  factualPhotoSlot = false,
  mediaAssets,
  contentLocale = 'en',
}: {
  value: unknown
  onChange: (next: unknown) => void
  locale: EditorLocale
  allowClear: boolean
  readOnly?: boolean
  idPrefix: string
  factualPhotoSlot?: boolean
  mediaAssets?: readonly EditorMediaAsset[]
  /** The language of the page, which a starter photo is described in */
  contentLocale?: EditorLocale
}): ReactElement {
  const t = TEXT[locale]
  const guardCopy = getFactualPhotoGuardCopy(locale, 'desktop')
  const [guardError, setGuardError] = useState<string | null>(null)
  const img = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as { assetId?: unknown; alt?: unknown }) : null
  const assetId = typeof img?.assetId === 'string' ? img.assetId : ''
  const alt = typeof img?.alt === 'string' ? img.alt : ''
  const assetInvalid = assetId !== '' && !idSchema.safeParse(assetId).success

  const selectAsset = (asset: EditorMediaAsset): void => {
    const decision = evaluateFactualPhotoSelection({ factualPhotoSlot, asset, locale, surface: 'desktop' })
    if (!decision.allowed) {
      setGuardError(decision.detail)
      return
    }
    setGuardError(null)
    // the locked editGuard test: a photo of the library picked from this list brings its saved words, also over its own
    const before = asset.alt && !starterCc0ById(asset.assetId) ? { ...img, alt: '' } : img
    onChange({ assetId: asset.assetId, alt: altAfterChange(before, asset, contentLocale, mediaAssets) })
  }

  const handleManualAssetId = (nextRaw: string): void => {
    const nextId = nextRaw.trim()
    const cc0Hit = starterCc0ById(nextId)
    const matched: EditorMediaAsset | undefined =
      mediaAssets?.find((a) => a.assetId.toLowerCase() === nextId.toLowerCase()) ??
      (cc0Hit ? { assetId: cc0Hit.assetId, origin: 'STOCK_LICENSED', isFactualDepiction: false, publicReady: true } : undefined)
    if (factualPhotoSlot && matched) {
      const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: true, asset: matched, locale, surface: 'desktop' })
      if (!decision.allowed) {
        setGuardError(decision.detail)
        return
      }
    }
    setGuardError(null)
    onChange({ assetId: nextId, alt: altAfterChange(img, { assetId: nextId, alt: matched?.alt }, contentLocale, mediaAssets) })
  }

  const photoList = !mediaAssets ? null : mediaAssets.length === 0 ? (
    <div style={{ fontSize: 12, color: 'var(--color-ink-muted)' }}>
      {t.libraryEmpty}{' '}
      <a href="/assets" style={{ color: 'var(--color-brand)', textDecoration: 'underline' }}>
        {t.libraryUpload}
      </a>
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
      {mediaAssets.map((asset) => {
        const decision = evaluateFactualPhotoSelection({ factualPhotoSlot, asset, locale, surface: 'desktop' })
        const blocked = !decision.allowed
        const notPublic = !blocked && asset.publicReady === false
        const badgeText = blocked ? guardCopy.blockedBadge : notPublic ? NOT_APPROVED_COPY[locale].badge : guardCopy.allowedBadge
        const sourceLabel = notPublic
          ? NOT_APPROVED_COPY[locale][asset.cannotUse ? 'cannotLabel' : 'label']
          : isAiOrigin(asset.origin)
            ? guardCopy.blockedLabel
            : guardCopy.allowedLabel
        return (
          <button
            key={asset.assetId}
            type="button"
            disabled={readOnly}
            data-asset-option={asset.assetId}
            data-asset-origin={asset.origin}
            data-asset-blocked={blocked ? 'true' : 'false'}
            aria-disabled={blocked ? 'true' : undefined}
            onClick={() => selectAsset(asset)}
            style={{
              ...btnStyle,
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              textAlign: 'left',
              padding: '6px 8px',
              // as tall as its words: a shrunk row spills over the next one, which then takes its clicks
              flexShrink: 0,
              minHeight: 44,
              // in a narrow panel the badge goes below, so that no word is broken apart
              flexWrap: 'wrap',
              borderColor: blocked ? 'var(--color-danger-soft)' : asset.assetId === assetId ? 'var(--color-info)' : 'var(--color-line-strong)',
              background: blocked ? 'var(--color-danger-soft)' : 'var(--color-surface)',
            }}
          >
            {asset.thumbnailUrl ? (
              // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file the image optimizer cannot read
              <img src={asset.thumbnailUrl} alt="" loading="lazy" style={{ width: 40, height: 30, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }} />
            ) : null}
            <span style={{ minWidth: 0, flex: '1 1 112px', overflowWrap: 'anywhere' }}>
              <span
                style={{ display: 'block', fontWeight: 500, color: 'var(--color-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {asset.label || asset.alt || asset.assetId.slice(0, 13)}
              </span>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--color-ink-muted)' }}>{sourceLabel}</span>
            </span>
            <span
              style={{
                flexShrink: 0,
                padding: '2px 6px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                background: blocked ? 'var(--color-danger-soft)' : notPublic ? 'var(--color-warn-soft)' : 'var(--color-ok-soft)',
                color: blocked ? 'var(--color-danger)' : notPublic ? 'var(--color-warn)' : 'var(--color-ok)',
              }}
            >
              {badgeText}
            </span>
          </button>
        )
      })}
    </div>
  )

  const guardPanel = factualPhotoSlot ? (
    <div
      data-edit-guard="true"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: 8,
        borderRadius: 6,
        border: '1px solid var(--color-line)',
        background: 'var(--color-canvas)',
      }}
    >
      <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--color-ink)' }}>{guardCopy.title}</div>
      <div style={{ fontSize: 12, color: 'var(--color-ink-muted)' }}>{guardCopy.description}</div>
      {photoList}
      {guardError ? (
        <span id={`${idPrefix}-guard-error`} role="alert" aria-live="assertive" style={{ color: 'var(--color-danger)', fontSize: 12, fontWeight: 500 }}>
          {guardError}
        </span>
      ) : null}
    </div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {photoList ? (
        <div data-photo-library="true" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--color-ink)' }}>{t.library}</div>
          {photoList}
        </div>
      ) : null}
      <details
        data-starter-cc0-gallery="true"
        style={{ border: '1px solid var(--color-line)', borderRadius: 6, padding: '6px 8px', background: 'var(--color-surface)' }}
      >
        <summary
          style={{
            cursor: 'pointer',
            minHeight: 44,
            padding: '12px 0',
            lineHeight: '20px',
            boxSizing: 'border-box',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--color-ink)',
          }}
        >
          {t.starterLibrary(STARTER_CC0_MEDIA.length)}
        </summary>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))',
            gridAutoRows: 'max-content',
            gap: 6,
            marginTop: 8,
            maxHeight: 220,
            overflowY: 'auto',
          }}
        >
          {STARTER_CC0_MEDIA.map((item) => {
            const label = starterCc0Label(item, locale)
            return (
              <button
                key={item.assetId}
                type="button"
                disabled={readOnly}
                data-cc0-starter-option={item.assetId}
                onClick={() =>
                  selectAsset({
                    assetId: item.assetId,
                    label,
                    alt: label,
                    origin: 'STOCK_LICENSED',
                    isFactualDepiction: false,
                    publicReady: true,
                    thumbnailUrl: item.publicPath,
                  })
                }
                style={{
                  ...btnStyle,
                  padding: 4,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  justifyContent: 'flex-start',
                  minWidth: 0,
                  gap: 4,
                  textAlign: 'left',
                  borderColor: item.assetId === assetId ? 'var(--color-info)' : 'var(--color-line)',
                }}
              >
                {/* biome-ignore lint/performance/noImgElement: public static CC0 WebP starter preview */}
                <img src={item.publicPath} alt="" loading="lazy" style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 4 }} />
                <span
                  style={{
                    fontSize: 12,
                    lineHeight: 1.25,
                    color: 'var(--color-ink-muted)',
                    overflow: 'hidden',
                    overflowWrap: 'anywhere',
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                  }}
                >
                  {label}
                </span>
              </button>
            )
          })}
        </div>
      </details>
    </div>
  )

  const chosen = mediaAssets?.find((asset) => asset.assetId === assetId)
  const previewThumb = chosen?.thumbnailUrl ?? starterCc0ById(assetId)?.publicPath
  // the list holds the 200 newest pictures; a full one cannot tell that an older picture is gone
  const missingNote =
    mediaAssets && mediaAssets.length < 200 && assetId !== '' && assetId !== SAMPLE_ASSET_ID && !examplePictureSrc(assetId) && !assetInvalid && !chosen ? (
      <p role="status" data-photo-missing="true" style={{ margin: 0, color: 'var(--color-warn)', fontSize: 12 }}>
        {t.notInLibrary}
      </p>
    ) : null
  const notPublicNote =
    chosen?.publicReady === false ? (
      <p role="status" data-photo-not-public="true" style={{ margin: 0, color: 'var(--color-warn)', fontSize: 12 }}>
        {chosen.cannotUse ? (
          NOT_APPROVED_COPY[locale][chosen.cannotUse]
        ) : (
          <>
            {NOT_APPROVED_COPY[locale].detail}{' '}
            {chosen.canApprove === false ? (
              NOT_APPROVED_COPY[locale].ask
            ) : (
              <a href={`/assets/photo/${assetId.replaceAll('-', '')}`} style={{ color: 'var(--color-brand)', textDecoration: 'underline' }}>
                {NOT_APPROVED_COPY[locale].approve}
              </a>
            )}
          </>
        )}
      </p>
    ) : null

  if (!img) {
    return (
      <div style={cardStyle}>
        {guardPanel}
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ color: 'var(--color-ink-subtle)' }}>{t.empty}</span>
          <button type="button" disabled={readOnly} style={btnSoftStyle} onClick={() => onChange({ assetId: SAMPLE_ASSET_ID, alt: '' })}>
            {t.addImage}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={cardStyle}>
      {guardPanel}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div
          aria-hidden="true"
          style={{
            width: 56,
            height: 42,
            borderRadius: 6,
            background: 'var(--color-brand-soft)',
            border: '1px solid var(--color-line)',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--color-brand)',
            fontSize: 12,
            flexShrink: 0,
            overflow: 'hidden',
          }}
        >
          {previewThumb ? (
            // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file or static CC0 starter asset
            <img src={previewThumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            'IMG'
          )}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{alt || t.image}</div>
          <div style={{ color: 'var(--color-ink-subtle)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {assetId ? assetId.slice(0, 13) : t.empty}
          </div>
        </div>
        <button
          type="button"
          disabled={readOnly}
          style={btnStyle}
          onClick={() => onChange({ assetId: SAMPLE_ASSET_ID, alt: altAfterChange(img, { assetId: SAMPLE_ASSET_ID }, contentLocale, mediaAssets) })}
        >
          {t.samplePreset}
        </button>
        {allowClear ? (
          <button type="button" disabled={readOnly} style={btnStyle} onClick={() => onChange(null)}>
            {t.clear}
          </button>
        ) : null}
      </div>
      {missingNote}
      {notPublicNote}
      <label htmlFor={`${idPrefix}-asset`} style={labelStyle}>
        <span>{t.assetId}</span>
        <input
          id={`${idPrefix}-asset`}
          type="text"
          spellCheck={false}
          autoComplete="off"
          disabled={readOnly}
          aria-invalid={assetInvalid || Boolean(guardError) || undefined}
          aria-describedby={guardError ? `${idPrefix}-guard-error` : undefined}
          style={{ ...inputStyle, borderColor: assetInvalid || guardError ? 'var(--color-danger)' : 'var(--color-line)' }}
          value={assetId}
          onChange={(e) => handleManualAssetId(e.target.value)}
        />
      </label>
      {assetInvalid ? (
        <span role="alert" style={{ color: 'var(--color-danger)', fontSize: 12 }}>
          {t.uuidError}
        </span>
      ) : null}
      <div style={labelStyle}>
        <label htmlFor={`${idPrefix}-alt`}>{t.altText}</label>
        <LimitedField
          limit={200}
          locale={locale}
          value={alt}
          onChange={(next) => onChange({ assetId: assetId || SAMPLE_ASSET_ID, alt: next })}
          box={{ id: `${idPrefix}-alt`, disabled: readOnly, style: inputStyle }}
        />
      </div>
    </div>
  )
}

export function makeImageField(
  locale: EditorLocale,
  opts: {
    allowClear?: boolean
    /** what Clear leaves: null where the schema takes one, otherwise nothing at all */
    cleared?: null | undefined
    factualPhotoSlot?: boolean
    mediaAssets?: readonly EditorMediaAsset[]
    contentLocale?: EditorLocale
  } = {},
): PlatformField {
  const factualPhotoSlot = opts.factualPhotoSlot === true
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'image',
    render: ({ value, onChange, name, id, readOnly }) => (
      <div data-field={name} data-kind="readonly-json" data-editor-kind="image" data-factual-photo-slot={factualPhotoSlot ? 'true' : 'false'}>
        <ImageEditorBody
          value={value}
          onChange={(next) => onChange(next === null && 'cleared' in opts ? opts.cleared : next)}
          locale={locale}
          contentLocale={opts.contentLocale}
          allowClear={opts.allowClear ?? true}
          readOnly={readOnly}
          idPrefix={id || name}
          factualPhotoSlot={factualPhotoSlot}
          mediaAssets={opts.mediaAssets}
        />
      </div>
    ),
  }
}

// ---------------------------------------------------------------- 链接与按钮编辑器

const LINK_KINDS = ['inquiry', 'url', 'page', 'product', 'category']

export function LinkEditorBody({
  value,
  onChange,
  locale,
  allowClear,
  readOnly,
  idPrefix,
}: {
  value: unknown
  onChange: (next: unknown) => void
  locale: EditorLocale
  allowClear: boolean
  readOnly?: boolean
  idPrefix: string
}): ReactElement {
  const t = TEXT[locale]
  const link = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  const kind = typeof link?.kind === 'string' && LINK_KINDS.includes(link.kind) ? link.kind : ''

  const switchKind = (nextKind: string): void => {
    if (nextKind === '') {
      onChange(undefined)
      return
    }
    if (nextKind === 'inquiry') onChange({ kind: 'inquiry' })
    else if (nextKind === 'url') onChange({ kind: 'url', href: 'https://example.com', newTab: false })
    else if (nextKind === 'page') onChange({ kind: 'page', pageId: SAMPLE_ASSET_ID })
    else if (nextKind === 'product') onChange({ kind: 'product', productId: SAMPLE_ASSET_ID })
    else if (nextKind === 'category') onChange({ kind: 'category', categoryId: SAMPLE_ASSET_ID })
  }

  const href = typeof link?.href === 'string' ? link.href : ''
  const urlInvalid = kind === 'url' && href !== '' && !isSafeUrl(href)
  const targetKey = kind === 'page' ? 'pageId' : kind === 'product' ? 'productId' : kind === 'category' ? 'categoryId' : null
  const targetVal = targetKey && typeof link?.[targetKey] === 'string' ? (link[targetKey] as string) : ''
  const targetInvalid = targetKey !== null && targetVal !== '' && !idSchema.safeParse(targetVal).success

  return (
    <div style={cardStyle}>
      <label htmlFor={`${idPrefix}-kind`} style={labelStyle}>
        <span>{t.linkKind}</span>
        <select id={`${idPrefix}-kind`} disabled={readOnly} style={inputStyle} value={kind} onChange={(e) => switchKind(e.target.value)}>
          {/* a required link that is not there must not show as the first kind */}
          {allowClear || kind === '' ? (
            <option value="" disabled={!allowClear}>
              {t.empty}
            </option>
          ) : null}
          <option value="inquiry">{t.kindInquiry}</option>
          <option value="url">{t.kindUrl}</option>
          <option value="page">{t.kindPage}</option>
          <option value="product">{t.kindProduct}</option>
          <option value="category">{t.kindCategory}</option>
        </select>
      </label>
      {kind === 'url' ? (
        <>
          <div style={labelStyle}>
            <label htmlFor={`${idPrefix}-href`}>{t.hrefLabel}</label>
            <LimitedField
              limit={HREF_LIMIT}
              locale={locale}
              value={href}
              onChange={(next) => {
                onChange({ kind: 'url', href: next.trim(), ...(link?.newTab === true ? { newTab: true } : {}) })
                return next.trim()
              }}
              box={{
                id: `${idPrefix}-href`,
                type: 'url',
                spellCheck: false,
                autoComplete: 'off',
                disabled: readOnly,
                'aria-invalid': urlInvalid || undefined,
                style: { ...inputStyle, borderColor: urlInvalid ? 'var(--color-danger)' : 'var(--color-line)' },
              }}
            />
          </div>
          {urlInvalid ? (
            <span role="alert" style={{ color: 'var(--color-danger)', fontSize: 12 }}>
              {t.hrefError}
            </span>
          ) : null}
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--color-ink-muted)' }}>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={link?.newTab === true}
              onChange={(e) => onChange({ kind: 'url', href, ...(e.target.checked ? { newTab: true } : {}) })}
            />
            <span>{t.newTab}</span>
          </label>
        </>
      ) : null}
      {targetKey ? (
        <>
          <label htmlFor={`${idPrefix}-target`} style={labelStyle}>
            <span>{t.targetId}</span>
            <input
              id={`${idPrefix}-target`}
              type="text"
              spellCheck={false}
              autoComplete="off"
              disabled={readOnly}
              aria-invalid={targetInvalid || undefined}
              style={{ ...inputStyle, borderColor: targetInvalid ? 'var(--color-danger)' : 'var(--color-line)' }}
              value={targetVal}
              onChange={(e) => onChange({ kind, [targetKey]: e.target.value.trim() })}
            />
          </label>
          {targetInvalid ? (
            <span role="alert" style={{ color: 'var(--color-danger)', fontSize: 12 }}>
              {t.uuidError}
            </span>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** What the link control says when it refuses, for whoever asks before writing */
export const linkRefusals = (locale: EditorLocale) => ({ href: TEXT[locale].hrefError, id: TEXT[locale].uuidError })

export function makeLinkField(locale: EditorLocale, opts: { allowClear?: boolean } = {}): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'link',
    render: ({ value, onChange, name, id, readOnly }) => (
      <div data-field={name} data-kind="readonly-json" data-editor-kind="link">
        <LinkEditorBody value={value} onChange={onChange} locale={locale} allowClear={opts.allowClear ?? true} readOnly={readOnly} idPrefix={id || name} />
      </div>
    ),
  }
}

export function makeButtonField(locale: EditorLocale, opts: { allowClear?: boolean } = {}): PlatformField {
  const t = TEXT[locale]
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'button',
    render: ({ value, onChange, name, id, readOnly }) => {
      const btn = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as { label?: unknown; link?: unknown }) : null
      if (!btn) {
        return (
          <div
            data-field={name}
            data-kind="readonly-json"
            data-editor-kind="button"
            style={{ ...cardStyle, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <span style={{ color: 'var(--color-ink-subtle)' }}>{t.empty}</span>
            <button
              type="button"
              disabled={readOnly}
              style={btnSoftStyle}
              onClick={() => onChange({ label: locale === 'zh-CN' ? '联系我们' : 'Contact us', link: { kind: 'inquiry' } })}
            >
              {t.addBtn}
            </button>
          </div>
        )
      }
      const label = typeof btn.label === 'string' ? btn.label : ''
      const link = btn.link ?? { kind: 'inquiry' }
      return (
        <div data-field={name} data-kind="readonly-json" data-editor-kind="button" style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ fontWeight: 500 }}>{t.btnLabel}</span>
            {opts.allowClear ? (
              <button type="button" disabled={readOnly} style={btnStyle} onClick={() => onChange(undefined)}>
                {t.clear}
              </button>
            ) : null}
          </div>
          <LimitedField
            limit={40}
            locale={locale}
            value={label}
            onChange={(next) => onChange({ label: next, link })}
            box={{ disabled: readOnly, 'aria-label': t.btnLabel, style: inputStyle }}
          />
          <LinkEditorBody
            value={link}
            onChange={(nextLink) => onChange({ label, link: nextLink ?? { kind: 'inquiry' } })}
            locale={locale}
            allowClear={false}
            readOnly={readOnly}
            idPrefix={`${id || name}-btnlink`}
          />
        </div>
      )
    },
  }
}

// ---------------------------------------------------------------- Hero Media 编辑器

export function makeHeroMediaField(
  locale: EditorLocale,
  opts: { factualPhotoSlot?: boolean; mediaAssets?: readonly EditorMediaAsset[]; contentLocale?: EditorLocale } = {},
): PlatformField {
  const t = TEXT[locale]
  const factualPhotoSlot = opts.factualPhotoSlot === true
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'media',
    render: ({ value, onChange, name, id, readOnly }) => {
      const m = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { kind: 'none' }
      const kind = typeof m.kind === 'string' ? m.kind : 'none'
      const switchKind = (next: string): void => {
        if (next === 'none') onChange({ kind: 'none' })
        else if (next === 'image') onChange({ kind: 'image', image: { assetId: SAMPLE_ASSET_ID, alt: '' } })
        else if (next === 'carousel')
          onChange({
            kind: 'carousel',
            images: [
              { assetId: SAMPLE_ASSET_ID, alt: 'Slide 1' },
              { assetId: SAMPLE_ASSET_ID, alt: 'Slide 2' },
            ],
          })
        else if (next === 'video')
          onChange({
            kind: 'video',
            video: { provider: 'youtube', videoId: 'dQw4w9WgXcQ' },
            poster: { assetId: SAMPLE_ASSET_ID, alt: 'Video poster' },
          })
      }

      return (
        <div
          data-field={name}
          data-kind="readonly-json"
          data-editor-kind="media"
          data-factual-photo-slot={factualPhotoSlot ? 'true' : 'false'}
          style={cardStyle}
        >
          <label htmlFor={`${id || name}-mkind`} style={labelStyle}>
            <span>{t.mediaKind}</span>
            <select id={`${id || name}-mkind`} disabled={readOnly} style={inputStyle} value={kind} onChange={(e) => switchKind(e.target.value)}>
              <option value="none">{t.mediaNone}</option>
              <option value="image">{t.mediaImage}</option>
              <option value="carousel">{t.mediaCarousel}</option>
              <option value="video">{t.mediaVideo}</option>
            </select>
          </label>
          {kind === 'image' ? (
            <ImageEditorBody
              value={m.image}
              onChange={(nextImg) => onChange({ kind: 'image', image: nextImg ?? { assetId: SAMPLE_ASSET_ID, alt: '' } })}
              locale={locale}
              allowClear={false}
              readOnly={readOnly}
              idPrefix={`${id || name}-img`}
              factualPhotoSlot={factualPhotoSlot}
              mediaAssets={opts.mediaAssets}
              contentLocale={opts.contentLocale}
            />
          ) : null}
          {kind === 'carousel' && Array.isArray(m.images) ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {stableListEntries(m.images, 'slide').map(({ item: imgItem, key: slideKey, pos: idx }) => (
                <div key={slideKey} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>#{idx + 1}</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        data-list-action="move-up"
                        aria-label={`${t.moveUp} #${idx + 1}`}
                        disabled={readOnly || idx === 0}
                        style={btnStyle}
                        onClick={() => onChange({ kind: 'carousel', images: moveListItem(m.images as unknown[], idx, 'up') })}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        data-list-action="move-down"
                        aria-label={`${t.moveDown} #${idx + 1}`}
                        disabled={readOnly || idx === (m.images as unknown[]).length - 1}
                        style={btnStyle}
                        onClick={() => onChange({ kind: 'carousel', images: moveListItem(m.images as unknown[], idx, 'down') })}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        data-list-action="remove"
                        aria-label={`${t.remove} #${idx + 1}`}
                        disabled={readOnly || (m.images as unknown[]).length <= 2}
                        style={btnStyle}
                        onClick={() => onChange({ kind: 'carousel', images: removeListItem(m.images as unknown[], idx, 2) })}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <ImageEditorBody
                    value={imgItem}
                    onChange={(nextImg) => onChange({ kind: 'carousel', images: updateListItem(m.images as unknown[], idx, nextImg) })}
                    locale={locale}
                    allowClear={false}
                    readOnly={readOnly}
                    idPrefix={`${id || name}-slide-${idx}`}
                    factualPhotoSlot={factualPhotoSlot}
                    mediaAssets={opts.mediaAssets}
                    contentLocale={opts.contentLocale}
                  />
                </div>
              ))}
              <button
                type="button"
                data-list-action="add"
                disabled={readOnly || m.images.length >= 6}
                style={btnSoftStyle}
                onClick={() => onChange({ kind: 'carousel', images: addListItem(m.images as unknown[], { assetId: SAMPLE_ASSET_ID, alt: '' }, 6) })}
              >
                {t.addItem}
              </button>
            </div>
          ) : null}
          {kind === 'video' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={labelStyle}>
                <span>{t.provider}</span>
                <select
                  disabled={readOnly}
                  style={inputStyle}
                  value={
                    typeof (m.video as Record<string, unknown> | undefined)?.provider === 'string'
                      ? String((m.video as Record<string, unknown>).provider)
                      : 'youtube'
                  }
                  onChange={(e) =>
                    onChange({
                      ...m,
                      video: { provider: e.target.value, videoId: e.target.value === 'vimeo' ? '123456789' : 'dQw4w9WgXcQ' },
                    })
                  }
                >
                  <option value="youtube">YouTube</option>
                  <option value="vimeo">Vimeo</option>
                </select>
              </label>
              <label style={labelStyle}>
                <span>{t.videoId}</span>
                <input
                  type="text"
                  spellCheck={false}
                  disabled={readOnly}
                  style={inputStyle}
                  value={
                    typeof (m.video as Record<string, unknown> | undefined)?.videoId === 'string' ? String((m.video as Record<string, unknown>).videoId) : ''
                  }
                  onChange={(e) => onChange({ ...m, video: { ...(m.video as Record<string, unknown>), videoId: e.target.value.trim() } })}
                />
              </label>
              <ImageEditorBody
                value={m.poster}
                onChange={(nextPoster) => onChange({ ...m, poster: nextPoster ?? { assetId: SAMPLE_ASSET_ID, alt: '' } })}
                locale={locale}
                allowClear={false}
                readOnly={readOnly}
                idPrefix={`${id || name}-poster`}
                factualPhotoSlot={factualPhotoSlot}
                mediaAssets={opts.mediaAssets}
                contentLocale={opts.contentLocale}
              />
            </div>
          ) : null}
        </div>
      )
    },
  }
}

/** Keyed by position, never by content: a key made from the text changes on every keystroke and drops the focused input. */
function stableListEntries<T>(items: readonly T[], prefix: string): { item: T; key: string; pos: number }[] {
  return items.map((item, pos) => ({ item, key: `${prefix}:${pos}`, pos }))
}

// ---------------------------------------------------------------- 枚举多选列表（如 InquiryForm.extraFields）

export function makeEnumListField(locale: EditorLocale, values: readonly string[]): PlatformField {
  const options = values.length > 0 ? values : [...INQUIRY_FIELDS]
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'enum-list',
    render: ({ value, onChange, name, readOnly }) => {
      const selected = new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
      const toggle = (item: string): void => {
        const next = new Set(selected)
        if (next.has(item)) next.delete(item)
        else next.add(item)
        onChange(options.filter((o) => next.has(o)))
      }
      return (
        <div data-field={name} data-kind="readonly-json" data-editor-kind="enum-list" style={cardStyle}>
          {options.map((opt) => (
            <label key={opt} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--color-ink)', cursor: 'pointer' }}>
              <input type="checkbox" disabled={readOnly} checked={selected.has(opt)} onChange={() => toggle(opt)} />
              <span>{opt === 'attachment' ? (locale === 'zh-CN' ? '文件（图纸、照片）' : 'Files (drawings, photos)') : opt}</span>
            </label>
          ))}
        </div>
      )
    },
  }
}

// ---------------------------------------------------------------- 列表数组编辑器（增删 + 上下排序 + 事实字段只读保护 + 嵌套图片实拍位守卫）

export interface ArrayFieldSchemaHint {
  minItems?: number
  maxItems?: number
  blockType?: string
  mediaAssets?: readonly EditorMediaAsset[]
  itemProperties?: Record<string, PartSchema>
  /** the item schema's `required`: a picture named here cannot be cleared */
  itemRequired?: readonly string[]
  /** the block has column headings: the texts of a list inside an entry are the cells under them, by place */
  columns?: boolean
  /** the language of the page, which a starter photo is described in */
  contentLocale?: EditorLocale
}

const isImagePropSchema = (s: { properties?: Record<string, unknown>; anyOf?: unknown[]; maxLength?: number } | undefined): boolean => {
  if (!s) return false
  if (s.properties && Object.hasOwn(s.properties, 'assetId') && Object.hasOwn(s.properties, 'alt')) return true
  if (Array.isArray(s.anyOf)) {
    return s.anyOf.some((branch) => {
      const bp = branch !== null && typeof branch === 'object' ? (branch as { properties?: Record<string, unknown> }).properties : undefined
      return Boolean(bp && Object.hasOwn(bp, 'assetId') && Object.hasOwn(bp, 'alt'))
    })
  }
  return false
}

const branchesOf = (s: PartSchema | undefined): PartSchema[] => (s ? ((s.oneOf ?? s.anyOf)?.flatMap(branchesOf) ?? [s]) : [])
const isFactSchema = (s: PartSchema): boolean => s.properties !== undefined && Object.hasOwn(s.properties, '$fact')
const textBranch = (s: PartSchema | undefined): PartSchema | undefined =>
  branchesOf(s).find((one) => one.type === 'string' && !one.enum && one.const === undefined)
/** A link: one of several kinds, the inquiry form and an address among them */
const isLinkPart = (s: PartSchema | undefined): boolean => {
  const kinds = branchesOf(s).map((one) => one.properties?.kind?.const ?? one.properties?.kind?.enum?.[0])
  return kinds.includes('inquiry') && kinds.includes('url') && kinds.includes('page')
}
const isRichPart = (s: PartSchema | undefined): boolean => s?.properties !== undefined && Object.hasOwn(s.properties, 'blocks')
/** What the items of a list of plain texts take, beside facts */
const wordItem = (s: PartSchema | undefined): PartSchema | undefined => {
  const item = s?.type === 'array' ? textBranch(s.items) : undefined
  return item && !item.format ? item : undefined
}

/** Fields that tell one entry from another, on the page and in the basket */
const NAMES_AN_ENTRY = /^(id|key|code)$/

/** A first value for a required text, by what the schema asks of it; `taken` holds what the other entries already have */
function newText(key: string, s: PartSchema, taken: readonly unknown[] = []): string {
  const own = NAMES_AN_ENTRY.test(key)
  if (s.format === 'uuid') return own ? (globalThis.crypto?.randomUUID?.() ?? SAMPLE_ASSET_ID) : SAMPLE_ASSET_ID
  // as long as an address: only those are this long
  if (s.maxLength === HREF_LIMIT) return 'https://example.com'
  const words = key === 'question' ? 'New question' : key === 'title' ? 'New feature' : 'Item'
  const pattern = s.pattern ? new RegExp(s.pattern) : null
  const first = pattern ? ([words, 'item', 'item-1', '1'].find((one) => pattern.test(one)) ?? words) : words
  if (!own) return first
  // one more than there are entries is always enough to find a free one
  const numbered = Array.from({ length: taken.length + 1 }, (_, n) => `${first}-${n + 2}`)
  return [first, ...numbered].find((one) => !taken.includes(one)) ?? first
}

/** An entry that the block's schema accepts as it is */
function defaultNewArrayItem(schema: ArrayFieldSchemaHint, list: readonly unknown[]): Record<string, unknown> {
  const props = schema.itemProperties ?? {}
  if (Object.hasOwn(props, 'assetId') && Object.hasOwn(props, 'alt')) {
    return { assetId: SAMPLE_ASSET_ID, alt: '' }
  }
  const out: Record<string, unknown> = {}
  for (const [k, s] of Object.entries(props)) {
    if (isFactSchema(s)) continue
    const required = schema.itemRequired?.includes(k) === true
    const text = textBranch(s)
    const taken = list.map((entry) => asRecord(entry)[k])
    if (isImagePropSchema(s)) out[k] = { assetId: SAMPLE_ASSET_ID, alt: '' }
    else if (Array.isArray(s.enum) && s.enum.length > 0) out[k] = s.enum[0]
    else if (isRichPart(s)) out[k] = { blocks: [{ type: 'p', children: [{ text: 'Answer' }] }] }
    // a text the schema can do without is left out where a made-up one would not be accepted
    else if (s.type === 'string' && (required || !(s.format || s.pattern || s.maxLength === HREF_LIMIT))) out[k] = newText(k, s, taken)
    else if (!required) continue
    else if (text) out[k] = newText(k, text, taken)
    else if (isLinkPart(s)) out[k] = { kind: 'inquiry' }
    else if (s.type === 'boolean') out[k] = false
    else if (s.type === 'number' || s.type === 'integer') {
      // a step number or a place in an order goes on after the highest one; any other number starts at its lowest
      const highest = Math.max(0, ...taken.filter((one): one is number => typeof one === 'number'))
      out[k] = /(number|order)$/i.test(k) && highest > 0 ? Math.min(highest + 1, s.maximum ?? Number.MAX_SAFE_INTEGER) : (s.minimum ?? 1)
    } else if (s.type === 'array') {
      const item = wordItem(s)
      out[k] = item ? Array.from({ length: s.minItems ?? 0 }, () => newText(k, item)) : []
    }
  }
  return out
}

/** The most paragraphs a formatted text takes; its characters have no limit of their own, a long line is stored in pieces */
const MOST_PARAGRAPHS = (z.toJSONSchema(richTextSchema, { io: 'input', unrepresentable: 'any' }) as { properties?: { blocks?: { maxItems?: number } } })
  .properties?.blocks?.maxItems

function richTextToSimpleString(doc: unknown): string {
  if (doc === null || typeof doc !== 'object') return ''
  const blocks = (doc as { blocks?: unknown }).blocks
  if (!Array.isArray(blocks)) return ''
  return blocks
    .map((b) => {
      const children = (b as { children?: unknown }).children
      if (!Array.isArray(children)) return ''
      return children.map((c) => (typeof (c as { text?: unknown })?.text === 'string' ? (c as { text: string }).text : '')).join('')
    })
    .filter(Boolean)
    .join('\n')
}

function simpleStringToRichText(text: string): { blocks: { type: 'p'; children: { text: string }[] }[] } {
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  return {
    blocks: (lines.length > 0 ? lines : [' ']).map((l) => ({ type: 'p', children: pieces(l).map((text) => ({ text })) })),
  }
}

/** Writes a plain text into a formatted one, and answers with the text as it will be shown for it */
function writeLines(text: string, locale: EditorLocale, emit: (doc: unknown) => void): string | { refused: string } {
  const doc = simpleStringToRichText(text)
  if (doc.blocks.length > (MOST_PARAGRAPHS ?? Infinity)) return { refused: partsRefusal(locale) }
  emit(doc)
  return richTextToSimpleString(doc)
}

// ---------------------------------------------------------------- what else an entry holds: lists, links, numbers, yes or no

const partStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, margin: 0, padding: 0, border: 0, minWidth: 0 }
const legendStyle: CSSProperties = { padding: 0, marginBottom: 4, fontSize: 12, color: 'var(--color-ink-muted)' }

/** Words for any stored value, to read only: its texts, its confirmed facts, and the names of its parts */
function ValueWords({ value, locale, factValues }: { value: unknown; locale: EditorLocale; factValues: FactValues }): ReactNode {
  const t = TEXT[locale]
  if (value === undefined || value === null || value === '') return <span>{t.empty}</span>
  if (typeof value === 'boolean') return <span>{value ? t.yes : t.no}</span>
  if (typeof value !== 'object') return <span style={{ overflowWrap: 'anywhere' }}>{String(value)}</span>
  if (isFactRefObj(value)) return <FactPillReadonly factId={value.$fact} locale={locale} factValues={factValues} />
  const record = value as Record<string, unknown>
  // formatted text reads as its lines; its marks are not words
  if (Array.isArray(record.blocks)) {
    const lines = record.blocks.flatMap((block) => {
      const { children, items } = asRecord(block)
      return Array.isArray(items) ? items : [children]
    })
    return stableListEntries(lines, 'line').map(({ item, key }) => {
      const parts = asList(item)
      return (
        <div key={key}>
          <span style={{ overflowWrap: 'anywhere' }}>{parts.map((part) => asText(asRecord(part).text)).join('')}</span>
          {stableListEntries(factIdsIn(parts), 'fact').map(({ item: id, key: factKey }) => (
            <FactPillReadonly key={factKey} factId={id} locale={locale} factValues={factValues} />
          ))}
        </div>
      )
    })
  }
  const named = Array.isArray(value) ? stableListEntries(value, 'v').map((one) => [one.key, one.item] as const) : Object.entries(record)
  return (
    <ul style={{ margin: 0, paddingInlineStart: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {named.map(([key, inner]) => (
        <li key={key}>
          {Array.isArray(value) ? null : <span style={{ color: 'var(--color-ink-muted)' }}>{`${propLabel(key, locale)}: `}</span>}
          <ValueWords value={inner} locale={locale} factValues={factValues} />
        </li>
      ))}
    </ul>
  )
}

function Stored({ note, ...props }: { note: string; value: unknown; locale: EditorLocale; factValues: FactValues }): ReactElement {
  return (
    <div data-stored="true" style={factBoxStyle}>
      <span>{note}</span>
      <ValueWords {...props} />
    </div>
  )
}

/** A text box shows what it can hold: formatted text with nothing but plain paragraphs */
function plainRich(doc: unknown): boolean {
  if (doc === undefined) return true
  const blocks = asRecord(doc).blocks
  if (!Array.isArray(blocks)) return false
  return blocks.every((block) => {
    const { type, children, ...rest } = asRecord(block)
    if (type !== 'p' || Object.keys(rest).length > 0 || !Array.isArray(children)) return false
    const plain = children.every((child) => {
      const { text, ...marks } = asRecord(child)
      return typeof text === 'string' && !text.includes('\n') && Object.keys(marks).length === 0
    })
    return plain && (blocks.length === 1 || children.some((child) => asText(asRecord(child).text).trim() !== ''))
  })
}

interface PartProps extends EditorProps {
  label: string
  schema: PartSchema
  factValues: FactValues
  id: string
  /** the texts of a list are cells by place */
  places?: boolean
  /** where the field stands: list, entry, key */
  where: readonly [string, number, string]
  items: readonly unknown[]
}

/** A list of texts inside an entry: the list editor of a block's own lists */
function HeldWords({ refused, where, items, ...props }: Parameters<typeof WordsEditor>[0] & Pick<PartProps, 'where' | 'items'> & { refused: RefusedTexts }) {
  return <WordsEditor {...props} held={useHeld(refused, where, items, 'lines')} />
}

function PartWords({ value, onChange, readOnly, locale, label, schema, factValues, places, where, items }: PartProps): ReactElement {
  const refused = useContext(RefusedContext)
  const t = TEXT[locale]
  const facts = factIdsIn(value).length > 0
  const damaged = value !== undefined && !(Array.isArray(value) && value.every((one) => typeof one === 'string'))
  // over something that is not a list nothing is written before there is a word
  const min = value !== undefined && !Array.isArray(value) ? Math.max(1, schema.minItems ?? 0) : schema.minItems
  const limits = { minItems: min, maxItems: schema.maxItems, maxLength: wordItem(schema)?.maxLength }
  const editor = { value, onChange, readOnly, locale, places, limits }
  return (
    <fieldset style={partStyle}>
      <legend style={legendStyle}>{label}</legend>
      {facts ? <Stored note={t.readOnlyPart} value={value} locale={locale} factValues={factValues} /> : null}
      {!facts && damaged ? <Stored note={t.unreadable} value={value} locale={locale} factValues={factValues} /> : null}
      {facts ? null : refused ? <HeldWords refused={refused} where={where} items={items} {...editor} /> : <WordsEditor {...editor} />}
    </fieldset>
  )
}

function PartLink({ value, onChange, readOnly, locale, label, factValues, id, allowClear }: PartProps & { allowClear: boolean }): ReactElement {
  const damaged = value !== undefined && value !== null && !LINK_KINDS.includes(asText(asRecord(value).kind))
  return (
    <fieldset style={partStyle}>
      <legend style={legendStyle}>{label}</legend>
      {damaged ? <Stored note={TEXT[locale].unreadable} value={value} locale={locale} factValues={factValues} /> : null}
      <LinkEditorBody value={value} onChange={onChange} locale={locale} allowClear={allowClear} readOnly={readOnly} idPrefix={id} />
    </fieldset>
  )
}

interface Held {
  /** what waits for this field of the entry, wherever the entry is now */
  text: string | undefined
  keep: (text: string) => void
  drop: () => void
}

/** The one way anything of an entry waits (refused-text.ts): it follows its entry, stops Publish and leaving asks first */
function useHeld(refused: RefusedTexts, [list, at, key]: PartProps['where'], items: readonly unknown[], type: 'number' | 'lines'): Held {
  const blockId = useSectionId()
  const held = refused.atEntry(blockId, list, items, at, key)
  return {
    text: held?.content.text,
    keep: (text) => {
      if (!held) waitingTexts += 1
      const field = held?.field ?? `${list}.${key}#${waitingTexts}`
      refused.put({ blockId, field, base: JSON.stringify(items[at]), entry: { list, key, at }, content: { type, text }, problem: 'tooLong' })
    },
    drop: () => {
      if (held) refused.drop(blockId, held.field)
    },
  }
}

/** A number: only one the schema takes is written. What is not one waits, and nothing says "saved" meanwhile. */
function PartNumber(props: PartProps): ReactElement {
  const refused = useContext(RefusedContext)
  return refused ? <HeldNumber {...props} refused={refused} /> : <NumberBox {...props} />
}

function HeldNumber({ refused, ...props }: PartProps & { refused: RefusedTexts }): ReactElement {
  return <NumberBox {...props} held={useHeld(refused, props.where, props.items, 'number')} />
}

function NumberBox({ value, onChange, readOnly, locale, label, schema, factValues, id, held }: PartProps & { held?: Held }): ReactElement {
  const t = TEXT[locale]
  const read = (stored: unknown): string => (typeof stored === 'number' ? String(stored) : '')
  const write = (text: string): number | typeof NOT_YET => {
    const number = Number(text)
    const fits =
      text.trim() !== '' &&
      (schema.type === 'integer' ? Number.isSafeInteger(number) : Number.isFinite(number)) &&
      number >= (schema.minimum ?? -Number.MAX_VALUE) &&
      number <= (schema.maximum ?? Number.MAX_VALUE)
    return fits ? number : NOT_YET
  }
  const { draft, change } = useDraft(value, onChange, read, write)
  // without a held one, a draft that is not stored belongs to an entry that has left this place
  const shown = held?.text ?? (held && write(draft) === NOT_YET ? read(value) : draft)
  // another spelling of the stored number, such as 05 or 1e1, is stored and needs no word
  const unsaved = shown !== read(value) && write(shown) === NOT_YET
  const take = (text: string): void => {
    if (text !== read(value) && write(text) === NOT_YET) held?.keep(text)
    else held?.drop()
    change(text)
  }
  return (
    <div style={labelStyle}>
      <label htmlFor={id}>{label}</label>
      {value !== undefined && typeof value !== 'number' ? <Stored note={t.unreadable} value={value} locale={locale} factValues={factValues} /> : null}
      <input
        id={id}
        type="number"
        min={schema.minimum}
        max={schema.maximum}
        step={schema.type === 'integer' ? 1 : 'any'}
        disabled={readOnly}
        style={{ ...inputStyle, minHeight: 44 }}
        value={shown}
        onChange={(e) => take(e.target.value)}
      />
      {unsaved ? <Unfinished>{t.numberInvalid}</Unfinished> : null}
    </div>
  )
}

function PartYesNo({ value, onChange, readOnly, locale, label, factValues }: PartProps): ReactElement {
  const t = TEXT[locale]
  return (
    <fieldset style={partStyle}>
      <legend style={legendStyle}>{label}</legend>
      {value !== undefined && typeof value !== 'boolean' ? <Stored note={t.unreadable} value={value} locale={locale} factValues={factValues} /> : null}
      <AutoField
        field={{
          type: 'radio',
          options: [
            { label: t.yes, value: true },
            { label: t.no, value: false },
          ],
        }}
        value={value}
        onChange={onChange}
        readOnly={readOnly}
      />
    </fieldset>
  )
}

/** The control of a field of an entry that is no text box, picture or choice; null for a plain text */
function entryPart(propKey: string, allowClear: boolean, props: Omit<PartProps, 'label'>): ReactElement | null {
  const { value, schema, locale, factValues, readOnly, onChange, id } = props
  const t = TEXT[locale]
  const part = { ...props, label: propLabel(propKey, locale) }
  if (isLinkPart(schema)) return <PartLink {...part} allowClear={allowClear} />
  if (wordItem(schema)) return <PartWords {...part} />
  if (schema.items?.enum) {
    const field = makeEnumListField(locale, schema.items.enum.map(String))
    return (
      <fieldset style={partStyle}>
        <legend style={legendStyle}>{part.label}</legend>
        {field.render({ value, onChange, readOnly, name: propKey, id, field })}
      </fieldset>
    )
  }
  if (schema.type === 'number' || schema.type === 'integer') return <PartNumber {...part} />
  if (schema.type === 'boolean') return <PartYesNo {...part} />
  // a list of records, such as results with their confirmed figures, or a group: to read
  if (schema.type === 'array' || schema.type === 'object' || (value !== null && typeof value === 'object')) {
    return (
      <fieldset style={partStyle}>
        <legend style={legendStyle}>{part.label}</legend>
        <Stored note={t.readOnlyPart} value={value} locale={locale} factValues={factValues} />
      </fieldset>
    )
  }
  return null
}

export function makeArrayField(locale: EditorLocale, schema: ArrayFieldSchemaHint, factValues: Readonly<Record<string, string>> = {}): PlatformField {
  const t = TEXT[locale]
  const minItems = schema.minItems ?? 0
  const maxItems = schema.maxItems
  const itemProps = schema.itemProperties ?? {}
  const itemIsDirectImage = Object.hasOwn(itemProps, 'assetId') && Object.hasOwn(itemProps, 'alt')
  const hasRequiredFactOnly = Object.values(itemProps).some((s) => s.properties !== undefined && Object.hasOwn(s.properties, '$fact'))

  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'list',
    render: ({ value, onChange: write, name, readOnly }) => {
      const list = Array.isArray(value) ? value : []
      const canAdd = !readOnly && !hasRequiredFactOnly && (maxItems === undefined || list.length < maxItems)

      return (
        <Following list={name} items={list} write={write}>
          {(onChange) => (
            <div data-field={name} data-kind="readonly-json" data-editor-kind="list" style={cardStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-ink-muted)' }}>
                <span>{t.items(list.length)}</span>
                {maxItems !== undefined ? <span style={{ color: 'var(--color-ink-subtle)' }}>max {maxItems}</span> : null}
              </div>
              {Object.hasOwn(itemProps, 'stepNumber') ? <p style={{ margin: 0, color: 'var(--color-ink-muted)' }}>{t.countedByOrder}</p> : null}

              {stableListEntries(list, 'row').map(({ item: raw, key: rowKey, pos: idx }) => {
                const obj = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
                return (
                  <div
                    key={rowKey}
                    data-entry={idx}
                    style={{
                      border: '1px solid var(--color-line)',
                      borderRadius: 8,
                      padding: 8,
                      background: 'var(--color-canvas)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 500, color: 'var(--color-ink)' }}>#{idx + 1}</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          data-list-action="move-up"
                          aria-label={`${t.moveUp} #${idx + 1}`}
                          disabled={readOnly || idx === 0}
                          style={btnStyle}
                          onClick={() => onChange(moveListItem(list, idx, 'up'))}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          data-list-action="move-down"
                          aria-label={`${t.moveDown} #${idx + 1}`}
                          disabled={readOnly || idx === list.length - 1}
                          style={btnStyle}
                          onClick={() => onChange(moveListItem(list, idx, 'down'))}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          data-list-action="remove"
                          aria-label={`${t.remove} #${idx + 1}`}
                          disabled={readOnly || list.length <= minItems}
                          style={btnStyle}
                          onClick={() => onChange(removeListItem(list, idx, minItems))}
                        >
                          ×
                        </button>
                      </div>
                    </div>

                    {itemIsDirectImage && obj ? (
                      <div data-factual-photo-slot={isFactualPhotoSlot({ blockType: schema.blockType, fieldName: name }) ? 'true' : 'false'}>
                        <ImageEditorBody
                          value={obj}
                          onChange={(nextImg) => onChange(updateListItem(list, idx, nextImg ?? { assetId: SAMPLE_ASSET_ID, alt: '' }))}
                          locale={locale}
                          allowClear={false}
                          readOnly={readOnly}
                          idPrefix={`${name}-item-${idx}`}
                          factualPhotoSlot={isFactualPhotoSlot({ blockType: schema.blockType, fieldName: name })}
                          mediaAssets={schema.mediaAssets}
                          contentLocale={schema.contentLocale}
                        />
                      </div>
                    ) : obj ? (
                      Object.keys(Object.keys(itemProps).length > 0 ? itemProps : obj).map((propKey) => {
                        const drawn = ((): ReactNode => {
                          const propVal = obj[propKey]
                          const propSchema = itemProps[propKey]
                          const setProp = (next: unknown): void => {
                            const nextObj = { ...obj }
                            if (next === undefined) delete nextObj[propKey]
                            else nextObj[propKey] = next
                            onChange(updateListItem(list, idx, nextObj))
                          }
                          // 任何事实引用（或 factOnly 属性）一律只读，绝不提供输入框
                          if (isFactRefObj(propVal) || (propSchema?.properties && Object.hasOwn(propSchema.properties, '$fact'))) {
                            const fid = isFactRefObj(propVal) ? propVal.$fact : ''
                            return (
                              <div key={propKey}>
                                <div style={{ marginBottom: 4, color: 'var(--color-ink-muted)' }}>{propLabel(propKey, locale)}</div>
                                <FactPillReadonly factId={fid} locale={locale} factValues={factValues} />
                              </div>
                            )
                          }
                          if (isImagePropSchema(propSchema)) {
                            const nestedFactual = isFactualPhotoSlot({ blockType: schema.blockType, fieldName: `${name}.${propKey}` })
                            return (
                              <div key={propKey} style={labelStyle} data-factual-photo-slot={nestedFactual ? 'true' : 'false'}>
                                <span>{propKey === 'image' ? t.image : propLabel(propKey, locale)}</span>
                                <ImageEditorBody
                                  value={propVal}
                                  onChange={(nextImg) => {
                                    const nextObj = { ...obj }
                                    if (nextImg === null || nextImg === undefined) delete nextObj[propKey]
                                    else nextObj[propKey] = nextImg
                                    onChange(updateListItem(list, idx, nextObj))
                                  }}
                                  locale={locale}
                                  allowClear={!schema.itemRequired?.includes(propKey)}
                                  readOnly={readOnly}
                                  idPrefix={`${name}-${idx}-${propKey}`}
                                  factualPhotoSlot={nestedFactual}
                                  mediaAssets={schema.mediaAssets}
                                  contentLocale={schema.contentLocale}
                                />
                              </div>
                            )
                          }
                          if (Array.isArray(propSchema?.enum)) {
                            const opts = propSchema.enum.map(String)
                            const odd = propVal !== undefined && !opts.includes(propVal as string)
                            return (
                              <label key={propKey} style={labelStyle}>
                                <span>{propKey === 'icon' ? t.icon : propLabel(propKey, locale)}</span>
                                {odd ? <Stored note={t.unreadable} value={propVal} locale={locale} factValues={factValues} /> : null}
                                <select
                                  disabled={readOnly}
                                  style={inputStyle}
                                  value={odd ? '' : typeof propVal === 'string' ? propVal : (opts[0] ?? '')}
                                  onChange={(e) => onChange(updateListItem(list, idx, { ...obj, [propKey]: e.target.value }))}
                                >
                                  {odd ? (
                                    <option value="" disabled>
                                      {t.empty}
                                    </option>
                                  ) : null}
                                  {opts.map((o) => (
                                    <option key={o} value={o}>
                                      {o}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )
                          }
                          if (isRichPart(propSchema)) {
                            // a plain box would flatten marks, links, lists and facts: such a text is only read here
                            if (!plainRich(propVal)) {
                              return (
                                <fieldset key={propKey} style={partStyle}>
                                  <legend style={legendStyle}>{propKey === 'answer' ? t.answer : propLabel(propKey, locale)}</legend>
                                  <Stored note={t.readOnlyPart} value={propVal} locale={locale} factValues={factValues} />
                                </fieldset>
                              )
                            }
                            return (
                              <div key={propKey} style={labelStyle}>
                                <label htmlFor={`${name}-${idx}-${propKey}`}>{propKey === 'answer' ? t.answer : propLabel(propKey, locale)}</label>
                                <AnswerBox
                                  list={name}
                                  items={list}
                                  at={idx}
                                  part={propKey}
                                  doc={propVal}
                                  locale={locale}
                                  write={(doc) => onChange(updateListItem(list, idx, { ...obj, [propKey]: doc }))}
                                  box={{ id: `${name}-${idx}-${propKey}`, rows: 2, disabled: readOnly, style: inputStyle }}
                                />
                              </div>
                            )
                          }
                          if (propSchema) {
                            const part = entryPart(propKey, !schema.itemRequired?.includes(propKey), {
                              value: propVal,
                              onChange: setProp,
                              readOnly,
                              locale,
                              schema: propSchema,
                              factValues,
                              id: `${name}-${idx}-${propKey}`,
                              places: schema.columns,
                              where: [name, idx, propKey],
                              items: list,
                            })
                            if (part) return part
                          }
                          const labelText =
                            propKey === 'title'
                              ? t.title
                              : propKey === 'text'
                                ? t.text
                                : propKey === 'question'
                                  ? t.question
                                  : propKey === 'label'
                                    ? t.label
                                    : propLabel(propKey, locale)
                          const limit =
                            (propSchema?.anyOf as { maxLength?: number }[] | undefined)?.find((one) => one.maxLength)?.maxLength ?? propSchema?.maxLength
                          return (
                            <div key={propKey} style={labelStyle}>
                              <label htmlFor={`${name}-${idx}-${propKey}`}>{labelText}</label>
                              {propVal !== undefined && propVal !== null && typeof propVal !== 'string' ? (
                                <Stored note={t.unreadable} value={propVal} locale={locale} factValues={factValues} />
                              ) : null}
                              <LimitedField
                                limit={limit}
                                locale={locale}
                                value={typeof propVal === 'string' ? propVal : ''}
                                onChange={(next) => {
                                  const nextObj = { ...obj }
                                  if (next === '' && propKey === 'text') delete nextObj[propKey]
                                  else nextObj[propKey] = next
                                  onChange(updateListItem(list, idx, nextObj))
                                }}
                                box={{ id: `${name}-${idx}-${propKey}`, disabled: readOnly, style: inputStyle }}
                              />
                            </div>
                          )
                        })()
                        return (
                          <div key={propKey} data-prop={propKey}>
                            {drawn}
                          </div>
                        )
                      })
                    ) : (
                      <span>{summarizeValue(raw, locale)}</span>
                    )}
                  </div>
                )
              })}

              {canAdd ? (
                <button
                  type="button"
                  data-list-action="add"
                  style={btnSoftStyle}
                  onClick={() => onChange(addListItem(list, defaultNewArrayItem(schema, list), maxItems))}
                >
                  {t.addItem}
                </button>
              ) : null}
            </div>
          )}
        </Following>
      )
    },
  }
}

// ---------------------------------------------------------------- 结构化富文本编辑器（保留事实引用只读）

export function makeRichTextField(locale: EditorLocale, factValues: Readonly<Record<string, string>> = {}, blockType?: string): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'richtext',
    render: ({ value, onChange, name, readOnly }) => (
      <RichTextFieldView locale={locale} factValues={factValues} blockType={blockType} value={value} onChange={onChange} name={name} readOnly={readOnly} />
    ),
  }
}

interface AnswerProps {
  /** the list, the place of the entry in it, and the text of the entry this is */
  list: string
  items: readonly unknown[]
  at: number
  part: string
  doc: unknown
  locale: EditorLocale
  write: (doc: unknown) => void
  box: NonNullable<Parameters<typeof LimitedField>[0]['box']>
}

/** The plain field of a formatted answer. Lines the page cannot take stay in it, and the editor knows that they wait. */
function AnswerBox(props: AnswerProps) {
  const refused = useContext(RefusedContext)
  return refused ? <HeldAnswer {...props} refused={refused} /> : <PlainAnswer {...props} />
}

function PlainAnswer({ doc, locale, write, box }: AnswerProps) {
  return (
    <LimitedField
      multiline
      limit={undefined}
      locale={locale}
      value={richTextToSimpleString(doc)}
      onChange={(next) => writeLines(next, locale, write)}
      box={box}
    />
  )
}

/** The id of the section whose settings are shown */
function useSectionId(): string {
  const [usePuck] = useState(() => createUsePuck())
  return usePuck((s) => String(s.selectedItem?.props.id ?? ''))
}

let waitingTexts = 0

function HeldAnswer({ refused, list, items, at, part, doc, locale, write, box }: AnswerProps & { refused: RefusedTexts }) {
  const blockId = useSectionId()
  const held = refused.atEntry(blockId, list, items, at, part)
  return (
    <LimitedField
      multiline
      limit={undefined}
      locale={locale}
      value={richTextToSimpleString(doc)}
      waiting={held ? { text: held.content.text ?? '', refused: partsRefusal(locale) } : null}
      onChange={(next) => {
        const answer = writeLines(next, locale, (written) => {
          if (held) refused.drop(blockId, held.field)
          write(written)
        })
        if (typeof answer === 'object') {
          waitingTexts += 1
          const field = held?.field ?? `${list}.${part}#${waitingTexts}`
          refused.put({ blockId, field, base: JSON.stringify(items[at]), entry: { list, key: part, at }, content: { text: next }, problem: 'tooLong' })
        }
        return answer
      }}
      box={box}
    />
  )
}

/**
 * Stands around the editor of a list. Every change it writes (move, delete, add, an edit of an entry) is reported first, so
 * that what is held for an entry stays with that entry.
 */
function Following({ list, items, write, children }: FollowingProps) {
  const refused = useContext(RefusedContext)
  return refused ? (
    <Reporting refused={refused} list={list} items={items} write={write}>
      {children}
    </Reporting>
  ) : (
    children(write)
  )
}

interface FollowingProps {
  list: string
  items: readonly unknown[]
  write: (next: unknown) => void
  children: (write: (next: unknown) => void) => ReactNode
}

function Reporting({ refused, list, items, write, children }: FollowingProps & { refused: RefusedTexts }) {
  const blockId = useSectionId()
  return children((next) => {
    if (Array.isArray(next)) refused.follow(blockId, list, items, next)
    write(next)
  })
}

/** A box of its own for each section and field, so that neither its history nor a refused text crosses to another. */
function SelectedRichText(props: Omit<Parameters<typeof RichTextBox>[0], 'blockId'>) {
  const [usePuck] = useState(() => createUsePuck())
  const blockId = usePuck((s) => String(s.selectedItem?.props.id ?? ''))
  return <RichTextBox key={`${blockId}\n${props.field}`} blockId={blockId} {...props} />
}

interface RichTextFieldViewProps {
  locale: EditorLocale
  factValues: Readonly<Record<string, string>>
  blockType: string | undefined
  value: unknown
  onChange: (next: unknown) => void
  name: string
  readOnly: boolean | undefined
}

/** In the full window the text is edited in the formatted-text box; the advanced editor keeps one field per paragraph. */
function RichTextFieldView({ locale, factValues, blockType, value, onChange, name, readOnly }: RichTextFieldViewProps) {
  const editorWindow = useEditorWindow()
  const t = TEXT[locale]
  const blocks =
    value !== null && typeof value === 'object' && Array.isArray((value as { blocks?: unknown }).blocks)
      ? (value as { blocks: Record<string, unknown>[] }).blocks
      : []
  // the lines of a paragraph, heading or quote, and of every item of a list
  const linesOf = (b: Record<string, unknown>): unknown[] => (Array.isArray(b.children) ? b.children : Array.isArray(b.items) ? b.items.flat() : [])
  const hasFacts = blocks.some((b) => linesOf(b).some(isFactRefObj))
  if (hasFacts) {
    const factIds = blocks.flatMap((b) =>
      linesOf(b)
        .filter(isFactRefObj)
        .map((f) => f.$fact),
    )
    return (
      <div data-field={name} data-kind="readonly-json" data-editor-kind="richtext" style={factBoxStyle}>
        <span>{summarizeValue(value, locale)}</span>
        {stableListEntries(factIds, 'rtfact').map(({ item: fid, key: fKey }) => (
          <FactPillReadonly key={fKey} factId={fid} locale={locale} factValues={factValues} />
        ))}
      </div>
    )
  }
  if (editorWindow && value !== null && typeof value === 'object') {
    return (
      <div data-field={name} data-kind="readonly-json" data-editor-kind="richtext" data-inspector-richtext={blockType} className="space-y-1.5">
        <p className="text-xs font-semibold text-ink">{(locale === 'en' ? windowEn : windowZhCN).richText}</p>
        <SelectedRichText field={name} doc={value as RichTextDoc} onChange={onChange} editable={editorWindow.canEdit && !readOnly} locale={locale} />
      </div>
    )
  }
  return (
    <div data-field={name} data-kind="readonly-json" data-editor-kind="richtext" style={cardStyle}>
      {stableListEntries(blocks, 'rtblk').map(({ item: blk, key: blkKey, pos: idx }) => {
        const type = typeof blk.type === 'string' ? blk.type : 'p'
        const text = Array.isArray(blk.children)
          ? blk.children.map((c) => (typeof (c as { text?: unknown })?.text === 'string' ? (c as { text: string }).text : '')).join('')
          : ''
        return (
          <div key={blkKey} style={{ display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--color-line)', borderRadius: 6, padding: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
              <span style={{ color: 'var(--color-ink-muted)' }}>{type === 'h' ? t.heading : type === 'quote' ? t.quote : t.paragraph}</span>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  data-list-action="move-up"
                  aria-label={`${t.moveUp} #${idx + 1}`}
                  disabled={readOnly || idx === 0}
                  style={btnStyle}
                  onClick={() => onChange({ blocks: moveListItem(blocks, idx, 'up') })}
                >
                  ↑
                </button>
                <button
                  type="button"
                  data-list-action="move-down"
                  aria-label={`${t.moveDown} #${idx + 1}`}
                  disabled={readOnly || idx === blocks.length - 1}
                  style={btnStyle}
                  onClick={() => onChange({ blocks: moveListItem(blocks, idx, 'down') })}
                >
                  ↓
                </button>
                <button
                  type="button"
                  data-list-action="remove"
                  aria-label={`${t.remove} #${idx + 1}`}
                  disabled={readOnly || blocks.length <= 1}
                  style={btnStyle}
                  onClick={() => onChange({ blocks: removeListItem(blocks, idx, 1) })}
                >
                  ×
                </button>
              </div>
            </div>
            <LimitedField
              multiline
              limit={undefined}
              locale={locale}
              value={text}
              box={{ rows: 2, disabled: readOnly, style: inputStyle }}
              onChange={(written) => {
                const children = pieces(written || ' ').map((piece) => ({ text: piece }))
                const nextBlk =
                  type === 'h'
                    ? { type: 'h', level: blk.level === 2 || blk.level === 4 ? blk.level : 3, children }
                    : { type: type === 'quote' ? 'quote' : 'p', children }
                onChange({ blocks: updateListItem(blocks, idx, nextBlk) })
              }}
            />
          </div>
        )
      })}
      <button
        type="button"
        data-list-action="add"
        disabled={readOnly}
        style={btnSoftStyle}
        onClick={() => onChange({ blocks: addListItem(blocks, { type: 'p', children: [{ text: 'Text' }] }, 400) })}
      >
        {t.addBlock}
      </button>
    </div>
  )
}

export { ICONS }

// ---------------------------------------------------------------- Products, word lists, tables, price plans and videos.
// The lists are Puck's own array field (add, order by dragging, copy, delete) and the search is the console's MultiSelect.
// Puck lists hold objects and the page holds plain values, so each editor keeps a draft and saves only what the page accepts.

type Limits = { minItems?: number; maxItems?: number }
type FactValues = Readonly<Record<string, string>>

/** What a draft gives while it cannot be saved: the page keeps its last value and the editor says so */
const NOT_YET = Symbol('not yet')

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const asText = (value: unknown): string => (typeof value === 'string' ? value : '')
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** Saving refuses any change to a value that holds a fact, so such a value is shown and not edited */
function factIdsIn(value: unknown): string[] {
  if (isFactRefObj(value)) return [value.$fact]
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(factIdsIn) : []
}

function useDraft<T>(value: unknown, onChange: (next: unknown) => void, read: (value: unknown) => T, write: (draft: T) => unknown) {
  const [held, setHeld] = useState(() => ({ seen: value, wrote: value, draft: read(value) }))
  let now = held
  if (!same(value, held.seen)) {
    // the page's value moved: to what was written here, or by an undo or another editor, which starts the draft again
    now = same(value, held.wrote) ? { ...held, seen: value } : { seen: value, wrote: value, draft: read(value) }
    setHeld(now)
  }
  const change = (draft: T): void => {
    const next = write(draft)
    if (next === NOT_YET || same(next, now.wrote)) {
      setHeld({ ...now, draft })
      return
    }
    setHeld({ seen: value, wrote: next, draft })
    onChange(next)
  }
  return { draft: now.draft, change, unfinished: write(now.draft) === NOT_YET }
}

interface EditorProps {
  value: unknown
  onChange: (next: unknown) => void
  readOnly?: boolean
  locale: EditorLocale
}

/** A custom field with its name above it; a value that holds facts is shown with them, locked */
function namedField(
  locale: EditorLocale,
  editorKind: EditorFieldKind,
  factValues: FactValues,
  body: (props: EditorProps & { idPrefix: string; metadata: Record<string, unknown> }) => ReactNode,
): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind,
    render: ({ value, onChange, name, id, readOnly, field }) => {
      const facts = factIdsIn(value)
      return (
        <div data-field={name} data-kind="readonly-json" data-editor-kind={editorKind} style={facts.length > 0 ? factBoxStyle : cardStyle}>
          <span style={{ fontWeight: 500, color: 'var(--color-ink)' }}>{field.label ?? name}</span>
          {facts.length > 0
            ? stableListEntries(facts, 'fact').map(({ item, key }) => <FactPillReadonly key={key} factId={item} locale={locale} factValues={factValues} />)
            : body({ value, onChange, readOnly, locale, idPrefix: id || name, metadata: asRecord(field.metadata) })}
        </div>
      )
    },
  }
}

function Unfinished({ children }: { children: ReactNode }): ReactElement {
  return (
    <span role="status" data-unfinished="true" style={{ color: 'var(--color-warn)', fontSize: 12 }}>
      {children}
    </span>
  )
}

/** One line of text inside a Puck list */
function lineField(locale: EditorLocale, label: string, maxLength?: number): Field {
  return {
    type: 'custom',
    label,
    render: ({ value, onChange, id, readOnly }) => (
      <div style={labelStyle}>
        <label htmlFor={id}>
          <span>{label}</span>
        </label>
        {/* the browser stops the typing here too; limited-field.tsx speaks for a paste */}
        <LimitedField
          limit={maxLength}
          locale={locale}
          value={asText(value)}
          onChange={onChange}
          box={{ id, maxLength, disabled: readOnly, style: inputStyle }}
        />
      </div>
    ),
  }
}

interface Line {
  text: string
}
const toLines = (value: unknown): Line[] => asList(value).map((text) => ({ text: asText(text) }))
/** An entry nobody has typed yet is not content */
const toWords = (lines: unknown): string[] =>
  asList(lines)
    .map((line) => asText(asRecord(line).text))
    .filter((text) => text.trim() !== '')

function linesField(locale: EditorLocale, limits: Limits & { maxLength?: number }, label?: string): Field {
  const t = TEXT[locale]
  return {
    type: 'array',
    label,
    min: limits.minItems,
    max: limits.maxItems,
    arrayFields: { text: lineField(locale, t.entry, limits.maxLength) },
    defaultItemProps: { text: '' },
    getItemSummary: (line: Line) => line.text || t.newEntry,
  } as Field
}

/** What a cell that is empty holds: the schema takes no text without a character, and the place must stay */
const EMPTY_CELL = ' '
const toCells = (value: unknown): Line[] => toLines(value).map(({ text }) => ({ text: text === EMPTY_CELL ? '' : text }))
const cellWords = (lines: unknown): string[] => asList(lines).map((line) => asText(asRecord(line).text) || EMPTY_CELL)

/** `places`: a text belongs to its place, so an empty one stays and only the delete button takes it away */
function WordsEditor({
  value,
  onChange,
  readOnly,
  locale,
  limits,
  places,
  held,
}: EditorProps & { limits: Limits & { maxLength?: number }; places?: boolean; held?: Held }): ReactElement {
  const read = places ? toCells : toLines
  const write = (lines: Line[]): string[] | typeof NOT_YET => {
    // over something that is not a list, empty cells alone are nothing to write
    const words = places && (Array.isArray(value) || toWords(lines).length > 0) ? cellWords(lines) : toWords(lines)
    return words.length < (limits.minItems ?? 0) ? NOT_YET : words
  }
  const { draft, change } = useDraft(value, onChange, read, write)
  // as for a number: what cannot be stored yet goes with its entry
  const shown = held?.text !== undefined ? (JSON.parse(held.text) as Line[]) : held && write(draft) === NOT_YET ? read(value) : draft
  const take = (lines: Line[]): void => {
    if (write(lines) === NOT_YET) held?.keep(JSON.stringify(lines))
    else held?.drop()
    change(lines)
  }
  return (
    <>
      <AutoField field={linesField(locale, limits)} value={shown} onChange={take} readOnly={readOnly} />
      {write(shown) === NOT_YET ? <Unfinished>{TEXT[locale].unfinished}</Unfinished> : null}
    </>
  )
}

/** A list of short texts, such as column headings or payment methods */
export function makeWordsField(locale: EditorLocale, limits: Limits & { maxLength?: number }): PlatformField {
  return namedField(locale, 'words', {}, (props) => <WordsEditor {...props} limits={limits} />)
}

type Cells = Record<string, unknown>

function TableRowsEditor({ value, onChange, readOnly, locale, limits, headers }: EditorProps & { limits: Limits; headers: readonly unknown[] }): ReactElement {
  const t = TEXT[locale]
  const width = Math.max(1, headers.length, ...asList(value).map((row) => asList(row).length))
  const cellsOf = (row: Cells): string[] => Array.from({ length: width }, (_, i) => asText(row[`c${i}`]))
  const { draft, change } = useDraft(
    value,
    onChange,
    (rows) => asList(rows).map((row) => Object.fromEntries(asList(row).map((cell, i) => [`c${i}`, cell])) as Cells),
    (rows) =>
      rows.map((row) => {
        const cells = cellsOf(row)
        // a cell past the last heading goes once it is empty
        while (cells.length > Math.max(1, headers.length) && cells.at(-1) === '') cells.pop()
        return cells
      }),
  )
  return (
    <AutoField
      field={
        {
          type: 'array',
          max: limits.maxItems,
          arrayFields: Object.fromEntries(Array.from({ length: width }, (_, i) => [`c${i}`, lineField(locale, asText(headers[i]) || t.column(i + 1), 160)])),
          getItemSummary: (row: Cells) => cellsOf(row).filter(Boolean).join(' · ') || t.newEntry,
        } as Field
      }
      value={draft}
      onChange={change}
      readOnly={readOnly}
    />
  )
}

/** The rows of a table; `metadata.headers` holds the headings that name the cells */
export function makeTableRowsField(locale: EditorLocale, limits: Limits, factValues: FactValues = {}): PlatformField {
  return namedField(locale, 'table', factValues, ({ metadata, ...props }) => <TableRowsEditor {...props} limits={limits} headers={asList(metadata.headers)} />)
}

// ---------------------------------------------------------------- products and categories

function useCatalogChoices(): { choices: CatalogChoices | null | undefined; load: () => void } {
  const [choices, setChoices] = useState<CatalogChoices | null>()
  const load = (): void => {
    setChoices(undefined)
    loadCatalogChoicesAction().then(setChoices, () => setChoices(null))
  }
  useEffect(load, [])
  return { choices, load }
}

interface Picked {
  id: string
}

function CatalogEditor({ value, onChange, readOnly, locale, kinds, limits }: EditorProps & { kinds?: readonly string[]; limits: Limits }): ReactElement {
  const t = TEXT[locale]
  const { choices, load } = useCatalogChoices()
  const { draft, change, unfinished } = useDraft(
    value,
    onChange,
    (saved) => {
      const source = kinds ? asRecord(saved) : { productIds: saved }
      return {
        kind: kinds ? asText(source.kind) : 'manual',
        id: asText(source.categoryId ?? source.productId),
        products: asList(source.productIds).map((id): Picked => ({ id: asText(id) })),
      }
    },
    ({ kind, id, products }) => {
      const productIds = products.map((product) => product.id)
      if (!kinds) return productIds
      if (kind === 'manual') return productIds.length > 0 ? { kind, productIds } : NOT_YET
      if (kind === 'category') return id ? { kind, categoryId: id } : NOT_YET
      if (kind === 'product') return id ? { kind, productId: id } : NOT_YET
      return { kind }
    },
  )

  const products = (choices?.products ?? []).map((p) => {
    const name = locale === 'en' ? (p.nameEn ?? p.nameZh) : p.nameZh
    return { value: p.id, label: `${name}${p.code ? ` · ${p.code}` : ''}${p.live ? '' : ` (${t.notLive})`}` }
  })
  const categories = (choices?.categories ?? []).map((c) => ({ value: c.id, label: locale === 'en' ? `${c.path} (${c.slug})` : c.path }))
  const nameOf = (options: typeof products, id: string): string => options.find((option) => option.value === id)?.label ?? (choices ? t.gone : t.loading)
  const max = limits.maxItems ?? Number.POSITIVE_INFINITY
  const search = { searchPlaceholder: t.search, emptyText: choices ? t.noMatch : t.loading, removeLabel: t.unpick, className: 'w-full' }

  const one = (options: typeof products, placeholder: string): ReactElement => (
    <MultiSelect
      {...search}
      placeholder={placeholder}
      disabled={readOnly}
      options={draft.id && !options.some((option) => option.value === draft.id) ? [{ value: draft.id, label: nameOf(options, draft.id) }, ...options] : options}
      value={draft.id ? [draft.id] : []}
      // the newest pick is last; taking the one away leaves none
      onChange={(next) => change({ ...draft, id: next.at(-1) ?? '' })}
    />
  )

  return (
    <>
      {kinds ? (
        // Puck's public AutoField leaves the label out, so it is put around the field here
        <FieldLabel label={t.sourceKind}>
          <AutoField
            field={{ type: 'select', label: t.sourceKind, options: kinds.map((kind) => ({ label: t.sources[kind] ?? kind, value: kind })) }}
            value={draft.kind}
            onChange={(kind: string) => change({ ...draft, kind, id: kind === draft.kind ? draft.id : '' })}
            readOnly={readOnly}
          />
        </FieldLabel>
      ) : null}
      {draft.kind === 'category' ? one(categories, t.pickCategory) : null}
      {draft.kind === 'product' ? one(products, t.pickProduct) : null}
      {draft.kind === 'manual' ? (
        <>
          {/* the search adds; the chosen products and their order are in the list below it */}
          <MultiSelect
            {...search}
            placeholder={`${t.pickProduct} (${draft.products.length}/${max})`}
            disabled={readOnly || draft.products.length >= max}
            options={products.filter((option) => !draft.products.some((product) => product.id === option.value))}
            value={[]}
            onChange={(next) => change({ ...draft, products: [...draft.products, ...next.map((id) => ({ id }))].slice(0, max) })}
          />
          <AutoField
            field={
              {
                type: 'array',
                min: kinds ? 1 : 0,
                // as many as there are: Puck then offers neither its empty "add" nor a second copy of a product
                max: draft.products.length,
                arrayFields: {},
                getItemSummary: (product: Picked) => nameOf(products, product.id),
              } as Field
            }
            value={draft.products}
            onChange={(next) => change({ ...draft, products: next as Picked[] })}
            readOnly={readOnly}
          />
        </>
      ) : null}
      {choices === null ? (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ color: 'var(--color-danger)' }}>{t.loadFailed}</span>
          <button type="button" style={btnStyle} onClick={load}>
            {t.retry}
          </button>
        </div>
      ) : null}
      {unfinished ? <Unfinished>{t.unfinished}</Unfinished> : null}
    </>
  )
}

/** Products picked by hand, or with `kinds` the choice of where a block takes its products from */
export function makeCatalogField(locale: EditorLocale, opts: Limits & { kinds?: readonly string[] }, factValues: FactValues = {}): PlatformField {
  const { kinds, ...limits } = opts
  return namedField(locale, 'catalog', factValues, (props) => <CatalogEditor {...props} kinds={kinds} limits={limits} />)
}

// ---------------------------------------------------------------- price plans

interface Tier {
  name?: string
  features?: Line[]
  action?: unknown
}

function PlanEditor({ value, onChange, readOnly, locale }: EditorProps): ReactElement {
  const t = TEXT[locale]
  const button = makeButtonField(locale)
  const { draft, change, unfinished } = useDraft(
    value,
    onChange,
    (plan) => asList(asRecord(plan).tiers).map((raw): Tier => ({ ...asRecord(raw), features: toLines(asRecord(raw).features) })),
    (tiers) => {
      const saved = tiers.map(({ name, features, action }) => {
        const { label, link } = asRecord(action)
        const ready = asText(name).trim() !== '' && (!action || (asText(label).trim() !== '' && validateLinkDraft(link).ok))
        return ready ? { name, features: toWords(features), ...(action ? { action } : {}) } : null
      })
      return saved.length === 0 || saved.includes(null) ? NOT_YET : { kind: 'tiers', tiers: saved }
    },
  )
  return (
    <>
      <AutoField
        field={
          {
            type: 'array',
            min: 1,
            max: 4,
            arrayFields: {
              name: lineField(locale, t.planName, 40),
              features: linesField(locale, { maxItems: 8, maxLength: 80 }, t.planFeatures),
              action: {
                ...button,
                render: (props) => (
                  <div style={labelStyle}>
                    <span>{t.planButton}</span>
                    {button.render(props)}
                  </div>
                ),
              } as PlatformField,
            },
            defaultItemProps: { name: '', features: [] },
            getItemSummary: (tier: Tier) => tier.name || t.newEntry,
          } as Field
        }
        value={draft}
        onChange={change}
        readOnly={readOnly}
      />
      {unfinished ? <Unfinished>{t.unfinished}</Unfinished> : null}
    </>
  )
}

/** Price plans without a price; one that shows prices holds facts and is locked */
export function makePlanField(locale: EditorLocale, factValues: FactValues = {}): PlatformField {
  return namedField(locale, 'plan', factValues, (props) => <PlanEditor {...props} />)
}

// ---------------------------------------------------------------- video link

/** The video a pasted link names; null when it is not a YouTube or Vimeo video */
export function videoFromLink(link: string): { provider: 'youtube' | 'vimeo'; videoId: string } | null {
  if (!URL.canParse(link.trim())) return null
  const url = new URL(link.trim())
  const host = url.hostname.replace(/^(www|m)\./, '')
  const parts = url.pathname.split('/').filter(Boolean)
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const id = host === 'youtu.be' ? parts[0] : ['embed', 'shorts', 'live'].includes(parts[0] ?? '') ? parts[1] : url.searchParams.get('v')
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? { provider: 'youtube', videoId: id } : null
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const id = parts.find((part) => /^\d{6,12}$/.test(part))
    return id ? { provider: 'vimeo', videoId: id } : null
  }
  return null
}

function VideoEditor({ value, onChange, readOnly, locale, idPrefix, nullable }: EditorProps & { idPrefix: string; nullable: boolean }): ReactElement {
  const t = TEXT[locale]
  const { draft, change, unfinished } = useDraft(
    value,
    onChange,
    (saved) => {
      const { provider, videoId } = asRecord(saved)
      if (typeof videoId !== 'string') return ''
      return provider === 'vimeo' ? `https://vimeo.com/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`
    },
    (link) => (link.trim() === '' ? (nullable ? null : undefined) : (videoFromLink(link) ?? NOT_YET)),
  )
  return (
    <>
      <label htmlFor={`${idPrefix}-video`} style={labelStyle}>
        <span>{t.videoLink}</span>
        <input
          id={`${idPrefix}-video`}
          type="url"
          spellCheck={false}
          autoComplete="off"
          disabled={readOnly}
          aria-invalid={unfinished || undefined}
          style={{ ...inputStyle, borderColor: unfinished ? 'var(--color-warn)' : 'var(--color-line)' }}
          value={draft}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {unfinished ? <Unfinished>{t.videoInvalid}</Unfinished> : null}
    </>
  )
}

export function makeVideoField(locale: EditorLocale, opts: { nullable: boolean }): PlatformField {
  return namedField(locale, 'video', {}, (props) => <VideoEditor {...props} nullable={opts.nullable} />)
}
