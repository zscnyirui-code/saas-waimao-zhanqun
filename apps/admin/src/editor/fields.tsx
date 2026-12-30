// 编辑器自定义字段（C3-03 + C3-PUCK-DND-CANVAS）：
// 1. 事实绑定字段（platformKind: 'fact'）：严格只读，永不调用 onChange，对齐 Figma E1 [116:628]；
// 2. 复杂结构字段（保留 platformKind: 'readonly-json' 兼容已锁旧测，附 editorKind 标记）：
//    升级图片（assetId/alt 预览与编辑）、链接（安全协议校验）、按钮、主视觉媒体、枚举多选与列表数组（增删与上下排序）。
import { ICONS, INQUIRY_FIELDS, idSchema, isSafeUrl, type Link } from '@platform/sitespec'
import type { CustomField } from '@puckeditor/core'
import { type CSSProperties, type ReactElement, useState } from 'react'
import type { EditorCatalogChoices } from './catalog-choices.ts'
import { type EditorMediaAsset, evaluateFactualPhotoSelection, getFactualPhotoGuardCopy, isAiOrigin, NOT_APPROVED_COPY } from './factual-photo-guard.ts'

export type EditorLocale = 'zh-CN' | 'en'
export type PlatformKind = 'fact' | 'readonly-json'
export type EditorFieldKind = 'fact' | 'image' | 'link' | 'button' | 'media' | 'list' | 'enum-list' | 'richtext' | 'structured' | 'readonly-json'
export type PlatformField = CustomField<unknown> & {
  platformKind: PlatformKind
  editorKind?: EditorFieldKind
}

const TEXT = {
  'zh-CN': {
    editFact: '不能在这里直接改，去事实账本修改 →',
    openFacts: '打开事实账本 →',
    pickOne: '请选择',
    notListed: '网站上没有这一项，请重新选择',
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
  },
  en: {
    editFact: 'Edit in fact ledger →',
    openFacts: 'Open the fact ledger →',
    pickOne: 'Choose one',
    notListed: 'Not on your site any more: choose another',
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
  },
} as const

export const SAMPLE_ASSET_ID = '00000000-0000-4000-8000-00000000a101'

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

export const cardStyle: CSSProperties = {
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

export const factBoxStyle: CSSProperties = {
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

export const inputStyle: CSSProperties = {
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

export const btnStyle: CSSProperties = {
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

export const btnSoftStyle: CSSProperties = {
  ...btnStyle,
  border: '1px solid var(--color-brand-soft)',
  background: 'var(--color-brand-soft)',
  color: 'var(--color-brand)',
}

export const labelStyle: CSSProperties = {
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

/** 通用只读 JSON 摘要字段（保底回退）；note 说明为什么只读、去哪里改 */
export function makeReadonlyJsonField(locale: EditorLocale, note?: string): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'readonly-json',
    render: ({ value, name }) => (
      <div style={factBoxStyle} data-field={name} data-kind="readonly-json" data-editor-kind="readonly-json">
        {note ? null : summarizeValue(value, locale)}
        {note ? <span>{note}</span> : null}
        {note ? (
          <a href="/facts" style={{ color: 'var(--color-brand)', textDecoration: 'underline', fontSize: 12 }}>
            {TEXT[locale].openFacts}
          </a>
        ) : null}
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
}: {
  value: unknown
  onChange: (next: unknown) => void
  locale: EditorLocale
  allowClear: boolean
  readOnly?: boolean
  idPrefix: string
  factualPhotoSlot?: boolean
  mediaAssets?: readonly EditorMediaAsset[]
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
    onChange({ assetId: asset.assetId, alt: asset.alt ?? alt })
  }

  const handleManualAssetId = (nextRaw: string): void => {
    const nextId = nextRaw.trim()
    if (factualPhotoSlot && mediaAssets && nextId !== '') {
      const matched = mediaAssets.find((a) => a.assetId === nextId)
      if (matched) {
        const decision = evaluateFactualPhotoSelection({ factualPhotoSlot: true, asset: matched, locale, surface: 'desktop' })
        if (!decision.allowed) {
          setGuardError(decision.detail)
          return
        }
      }
    }
    setGuardError(null)
    onChange({ assetId: nextId, alt })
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
              borderColor: blocked ? 'var(--color-danger-soft)' : asset.assetId === assetId ? 'var(--color-info)' : 'var(--color-line-strong)',
              background: blocked ? 'var(--color-danger-soft)' : 'var(--color-surface)',
            }}
          >
            {asset.thumbnailUrl ? (
              // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file the image optimizer cannot read
              <img src={asset.thumbnailUrl} alt="" loading="lazy" style={{ width: 40, height: 30, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }} />
            ) : null}
            <span style={{ minWidth: 0, flex: 1 }}>
              <span
                style={{ display: 'block', fontWeight: 500, color: 'var(--color-ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {asset.label || asset.alt || asset.assetId.slice(0, 13)}
              </span>
              <span style={{ display: 'block', fontSize: 11, color: 'var(--color-ink-muted)' }}>{sourceLabel}</span>
            </span>
            <span
              style={{
                flexShrink: 0,
                padding: '2px 6px',
                borderRadius: 999,
                fontSize: 11,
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
  ) : photoList ? (
    <div data-photo-library="true" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--color-ink)' }}>{t.library}</div>
      {photoList}
    </div>
  ) : null

  const chosen = mediaAssets?.find((asset) => asset.assetId === assetId)
  // the list holds the 200 newest pictures; a full one cannot tell that an older picture is gone
  const missingNote =
    mediaAssets && mediaAssets.length < 200 && assetId !== '' && assetId !== SAMPLE_ASSET_ID && !assetInvalid && !chosen ? (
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
          {chosen?.thumbnailUrl ? (
            // biome-ignore lint/performance/noImgElement: a signed-in, per-tenant file the image optimizer cannot read
            <img src={chosen.thumbnailUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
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
        <button type="button" disabled={readOnly} style={btnStyle} onClick={() => onChange({ assetId: SAMPLE_ASSET_ID, alt: alt || 'Factory showcase' })}>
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
      <label htmlFor={`${idPrefix}-alt`} style={labelStyle}>
        <span>{t.altText}</span>
        <input
          id={`${idPrefix}-alt`}
          type="text"
          maxLength={200}
          disabled={readOnly}
          style={inputStyle}
          value={alt}
          onChange={(e) => onChange({ assetId: assetId || SAMPLE_ASSET_ID, alt: e.target.value })}
        />
      </label>
    </div>
  )
}

export function makeImageField(
  locale: EditorLocale,
  opts: { allowClear?: boolean; factualPhotoSlot?: boolean; mediaAssets?: readonly EditorMediaAsset[] } = {},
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
          onChange={onChange}
          locale={locale}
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

function LinkEditorBody({
  value,
  onChange,
  locale,
  allowClear,
  readOnly,
  idPrefix,
  choices,
}: {
  value: unknown
  onChange: (next: unknown) => void
  locale: EditorLocale
  allowClear: boolean
  readOnly?: boolean
  idPrefix: string
  choices?: EditorCatalogChoices
}): ReactElement {
  const t = TEXT[locale]
  const link = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  const kind = typeof link?.kind === 'string' ? link.kind : ''

  const switchKind = (nextKind: string): void => {
    if (nextKind === '') {
      onChange(undefined)
      return
    }
    if (nextKind === 'inquiry') onChange({ kind: 'inquiry' })
    else if (nextKind === 'url') onChange({ kind: 'url', href: 'https://example.com', newTab: false })
    else if (nextKind === 'page') onChange({ kind: 'page', pageId: SAMPLE_ASSET_ID })
    else if (nextKind === 'product') onChange({ kind: 'product', productId: choices?.products[0]?.id ?? SAMPLE_ASSET_ID })
    else if (nextKind === 'category') onChange({ kind: 'category', categoryId: choices?.categories[0]?.id ?? SAMPLE_ASSET_ID })
  }

  const href = typeof link?.href === 'string' ? link.href : ''
  const urlInvalid = kind === 'url' && href !== '' && !isSafeUrl(href)
  const targetKey = kind === 'page' ? 'pageId' : kind === 'product' ? 'productId' : kind === 'category' ? 'categoryId' : null
  const targetVal = targetKey && typeof link?.[targetKey] === 'string' ? (link[targetKey] as string) : ''
  const targetInvalid = targetKey !== null && targetVal !== '' && !idSchema.safeParse(targetVal).success
  const targets = kind === 'product' ? choices?.products : kind === 'category' ? choices?.categories : undefined

  return (
    <div style={cardStyle}>
      <label htmlFor={`${idPrefix}-kind`} style={labelStyle}>
        <span>{t.linkKind}</span>
        <select id={`${idPrefix}-kind`} disabled={readOnly} style={inputStyle} value={kind} onChange={(e) => switchKind(e.target.value)}>
          {allowClear ? <option value="">{t.empty}</option> : null}
          <option value="inquiry">{t.kindInquiry}</option>
          <option value="url">{t.kindUrl}</option>
          <option value="page">{t.kindPage}</option>
          <option value="product">{choices ? t.kindProduct.replace(' (UUID)', '') : t.kindProduct}</option>
          <option value="category">{choices ? t.kindCategory.replace(' (UUID)', '') : t.kindCategory}</option>
        </select>
      </label>
      {kind === 'url' ? (
        <>
          <label htmlFor={`${idPrefix}-href`} style={labelStyle}>
            <span>{t.hrefLabel}</span>
            <input
              id={`${idPrefix}-href`}
              type="url"
              spellCheck={false}
              autoComplete="off"
              disabled={readOnly}
              aria-invalid={urlInvalid || undefined}
              style={{ ...inputStyle, borderColor: urlInvalid ? 'var(--color-danger)' : 'var(--color-line)' }}
              value={href}
              onChange={(e) => onChange({ kind: 'url', href: e.target.value.trim(), ...(link?.newTab === true ? { newTab: true } : {}) })}
            />
          </label>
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
      {targetKey && targets && targets.length > 0 ? (
        <ChoiceSelect
          id={`${idPrefix}-target`}
          label={kind === 'product' ? t.kindProduct.replace(' (UUID)', '') : t.kindCategory.replace(' (UUID)', '')}
          options={targets}
          value={targetVal}
          readOnly={readOnly}
          locale={locale}
          onPick={(next) => onChange({ kind, [targetKey]: next })}
        />
      ) : targetKey ? (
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

/** One product or category out of the tenant's own; an id that is no longer among them says so */
export function ChoiceSelect({
  id,
  label,
  options,
  value,
  readOnly,
  locale,
  onPick,
}: {
  id: string
  label: string
  options: readonly { id: string; name: string; sku?: string; path?: string }[]
  value: string
  readOnly?: boolean
  locale: EditorLocale
  onPick: (id: string) => void
}): ReactElement {
  const t = TEXT[locale]
  const listed = options.some((o) => o.id === value)
  return (
    <label htmlFor={id} style={labelStyle}>
      <span>{label}</span>
      <select id={id} data-choice-select="true" disabled={readOnly} style={inputStyle} value={value} onChange={(e) => onPick(e.target.value)}>
        {listed ? null : (
          <option value={value} disabled>
            {value === '' ? t.pickOne : t.notListed}
          </option>
        )}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.path ?? (o.sku ? `${o.name} · ${o.sku}` : o.name)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function makeLinkField(locale: EditorLocale, opts: { allowClear?: boolean; choices?: EditorCatalogChoices } = {}): PlatformField {
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'link',
    render: ({ value, onChange, name, id, readOnly }) => (
      <div data-field={name} data-kind="readonly-json" data-editor-kind="link">
        <LinkEditorBody
          value={value}
          onChange={onChange}
          locale={locale}
          allowClear={opts.allowClear ?? true}
          readOnly={readOnly}
          idPrefix={id || name}
          choices={opts.choices}
        />
      </div>
    ),
  }
}

export function makeButtonField(locale: EditorLocale, opts: { allowClear?: boolean; choices?: EditorCatalogChoices } = {}): PlatformField {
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
          <input
            type="text"
            maxLength={40}
            disabled={readOnly}
            aria-label={t.btnLabel}
            style={inputStyle}
            value={label}
            onChange={(e) => onChange({ label: e.target.value, link })}
          />
          <LinkEditorBody
            value={link}
            onChange={(nextLink) => onChange({ label, link: nextLink ?? { kind: 'inquiry' } })}
            locale={locale}
            allowClear={false}
            readOnly={readOnly}
            idPrefix={`${id || name}-btnlink`}
            choices={opts.choices}
          />
        </div>
      )
    },
  }
}

// ---------------------------------------------------------------- Hero Media 编辑器

export function makeHeroMediaField(locale: EditorLocale, opts: { factualPhotoSlot?: boolean; mediaAssets?: readonly EditorMediaAsset[] } = {}): PlatformField {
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
              />
            </div>
          ) : null}
        </div>
      )
    },
  }
}

/** Keyed by position, never by content: a key made from the text changes on every keystroke and drops the focused input. */
export function stableListEntries<T>(items: readonly T[], prefix: string): { item: T; key: string; pos: number }[] {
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

// ---------------------------------------------------------------- 列表数组编辑器（增删 + 上下排序 + 事实字段只读保护）

export interface ArrayFieldSchemaHint {
  minItems?: number
  maxItems?: number
  itemProperties?: Record<string, { type?: string; enum?: unknown[]; properties?: Record<string, unknown>; anyOf?: unknown[] }>
  /** The editor of a property that is not plain text (picture, link, list, product…); null leaves it to the text box */
  renderNested?: (field: {
    propKey: string
    item: Record<string, unknown>
    onItemChange: (next: Record<string, unknown>) => void
    readOnly?: boolean
    idPrefix: string
  }) => ReactElement | null
  /** Fills in what a new entry needs before the page accepts it; null when that cannot be done here */
  completeItem?: (item: Record<string, unknown>, list: readonly unknown[]) => Record<string, unknown> | null
}

function defaultNewArrayItem(schema: ArrayFieldSchemaHint): Record<string, unknown> {
  const props = schema.itemProperties ?? {}
  const out: Record<string, unknown> = {}
  for (const [k, s] of Object.entries(props)) {
    if (s.properties && Object.hasOwn(s.properties, '$fact')) continue
    if (Array.isArray(s.enum) && s.enum.length > 0) out[k] = s.enum[0]
    else if (s.type === 'string') out[k] = k === 'question' ? 'New question' : k === 'title' ? 'New feature' : 'Item'
    else if (s.properties && Object.hasOwn(s.properties, 'blocks')) out[k] = { blocks: [{ type: 'p', children: [{ text: 'Answer' }] }] }
  }
  return out
}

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
    blocks: (lines.length > 0 ? lines : [' ']).map((l) => ({ type: 'p', children: [{ text: l }] })),
  }
}

export function makeArrayField(locale: EditorLocale, schema: ArrayFieldSchemaHint, factValues: Readonly<Record<string, string>> = {}): PlatformField {
  const t = TEXT[locale]
  const minItems = schema.minItems ?? 0
  const maxItems = schema.maxItems
  const itemProps = schema.itemProperties ?? {}
  const hasRequiredFactOnly = Object.values(itemProps).some((s) => s.properties !== undefined && Object.hasOwn(s.properties, '$fact'))

  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'list',
    render: ({ value, onChange, name, id, readOnly }) => {
      const list = Array.isArray(value) ? value : []
      const blank = defaultNewArrayItem(schema)
      const newItem = schema.completeItem ? schema.completeItem(blank, list) : blank
      const canAdd = !readOnly && !hasRequiredFactOnly && newItem !== null && (maxItems === undefined || list.length < maxItems)

      return (
        <div data-field={name} data-kind="readonly-json" data-editor-kind="list" style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--color-ink-muted)' }}>
            <span>{t.items(list.length)}</span>
            {maxItems !== undefined ? <span style={{ color: 'var(--color-ink-subtle)' }}>max {maxItems}</span> : null}
          </div>

          {stableListEntries(list, 'row').map(({ item: raw, key: rowKey, pos: idx }) => {
            const obj = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
            return (
              <div
                key={rowKey}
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

                {obj ? (
                  Object.keys(Object.keys(itemProps).length > 0 ? itemProps : obj).map((propKey) => {
                    const propVal = obj[propKey]
                    const propSchema = itemProps[propKey]
                    // 任何事实引用（或 factOnly 属性）一律只读，绝不提供输入框
                    if (isFactRefObj(propVal) || (propSchema?.properties && Object.hasOwn(propSchema.properties, '$fact'))) {
                      const fid = isFactRefObj(propVal) ? propVal.$fact : ''
                      return (
                        <div key={propKey}>
                          <div style={{ marginBottom: 4, color: 'var(--color-ink-muted)' }}>{propKey}</div>
                          <FactPillReadonly factId={fid} locale={locale} factValues={factValues} />
                        </div>
                      )
                    }
                    if (Array.isArray(propSchema?.enum)) {
                      const opts = propSchema.enum.map(String)
                      return (
                        <label key={propKey} style={labelStyle}>
                          <span>{propKey === 'icon' ? t.icon : propKey}</span>
                          <select
                            disabled={readOnly}
                            style={inputStyle}
                            value={typeof propVal === 'string' ? propVal : (opts[0] ?? '')}
                            onChange={(e) => onChange(updateListItem(list, idx, { ...obj, [propKey]: e.target.value }))}
                          >
                            {opts.map((o) => (
                              <option key={o} value={o}>
                                {o}
                              </option>
                            ))}
                          </select>
                        </label>
                      )
                    }
                    if (propSchema?.properties && Object.hasOwn(propSchema.properties, 'blocks')) {
                      return (
                        <label key={propKey} style={labelStyle}>
                          <span>{propKey === 'answer' ? t.answer : propKey}</span>
                          <textarea
                            rows={2}
                            disabled={readOnly}
                            style={inputStyle}
                            value={richTextToSimpleString(propVal)}
                            onChange={(e) => onChange(updateListItem(list, idx, { ...obj, [propKey]: simpleStringToRichText(e.target.value) }))}
                          />
                        </label>
                      )
                    }
                    const nested = schema.renderNested?.({
                      propKey,
                      item: obj,
                      onItemChange: (next) => onChange(updateListItem(list, idx, next)),
                      readOnly,
                      idPrefix: `${id || name}-${idx}-${propKey}`,
                    })
                    if (nested) return <div key={propKey}>{nested}</div>
                    const labelText =
                      propKey === 'title'
                        ? t.title
                        : propKey === 'text'
                          ? t.text
                          : propKey === 'question'
                            ? t.question
                            : propKey === 'label'
                              ? t.label
                              : propKey
                    return (
                      <label key={propKey} style={labelStyle}>
                        <span>{labelText}</span>
                        <input
                          type="text"
                          disabled={readOnly}
                          style={inputStyle}
                          value={typeof propVal === 'string' ? propVal : ''}
                          onChange={(e) => {
                            const nextObj = { ...obj }
                            if (e.target.value === '' && propKey === 'text') delete nextObj[propKey]
                            else nextObj[propKey] = e.target.value
                            onChange(updateListItem(list, idx, nextObj))
                          }}
                        />
                      </label>
                    )
                  })
                ) : (
                  <span>{summarizeValue(raw, locale)}</span>
                )}
              </div>
            )
          })}

          {canAdd ? (
            <button type="button" data-list-action="add" style={btnSoftStyle} onClick={() => onChange(addListItem(list, newItem, maxItems))}>
              {t.addItem}
            </button>
          ) : null}
        </div>
      )
    },
  }
}

// ---------------------------------------------------------------- 结构化富文本编辑器（保留事实引用只读）

export function makeRichTextField(locale: EditorLocale, factValues: Readonly<Record<string, string>> = {}): PlatformField {
  const t = TEXT[locale]
  return {
    type: 'custom',
    platformKind: 'readonly-json',
    editorKind: 'richtext',
    render: ({ value, onChange, name, readOnly }) => {
      const blocks =
        value !== null && typeof value === 'object' && Array.isArray((value as { blocks?: unknown }).blocks)
          ? (value as { blocks: Record<string, unknown>[] }).blocks
          : []
      const hasFacts = blocks.some((b) => Array.isArray(b.children) && b.children.some(isFactRefObj))
      if (hasFacts) {
        const factIds = blocks.flatMap((b) => (Array.isArray(b.children) ? b.children.filter(isFactRefObj).map((f) => f.$fact) : []))
        return (
          <div data-field={name} data-kind="readonly-json" data-editor-kind="richtext" style={factBoxStyle}>
            <span>{summarizeValue(value, locale)}</span>
            {stableListEntries(factIds, 'rtfact').map(({ item: fid, key: fKey }) => (
              <FactPillReadonly key={fKey} factId={fid} locale={locale} factValues={factValues} />
            ))}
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
              <div
                key={blkKey}
                style={{ display: 'flex', flexDirection: 'column', gap: 4, border: '1px solid var(--color-line)', borderRadius: 6, padding: 6 }}
              >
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
                <textarea
                  rows={2}
                  disabled={readOnly}
                  style={inputStyle}
                  value={text}
                  onChange={(e) => {
                    const nextBlk =
                      type === 'h'
                        ? { type: 'h', level: blk.level === 2 || blk.level === 4 ? blk.level : 3, children: [{ text: e.target.value || ' ' }] }
                        : type === 'quote'
                          ? { type: 'quote', children: [{ text: e.target.value || ' ' }] }
                          : { type: 'p', children: [{ text: e.target.value || ' ' }] }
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
    },
  }
}

export { ICONS }
