// 真区块所见即所得画布预览渲染（C3-PUCK-DND-CANVAS）：
// 挂载当前 Site Theme CSS 变量与容器查询响应式规则，支持 360/768/1280 视口实时预览，
// 零第三方外链脚本（C1-05），视频仅显示点击加载占位（C1-07），异常属性安全回退到占位视图。
import { SHADOW_TOKENS } from '@platform/design-tokens'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { scaleFontSizes } from '@platform/renderer/font-scale'
import { applyOverrides, type BlockDefinition, type Theme, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { columnsActiveSlots, columnsGridTemplate, disallowForSlotDepth, MAX_NESTING_DEPTH } from './dnd-guards.ts'
import type { EditorLocale } from './fields.tsx'
import { renderPlaceholder } from './placeholder.tsx'

const FONT_STACK: Record<string, string> = {
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  inter: '"Inter", system-ui, -apple-system, sans-serif',
  'noto-sans': '"Noto Sans", system-ui, sans-serif',
  'noto-serif': '"Noto Serif", Georgia, serif',
  'source-sans': '"Source Sans 3", system-ui, sans-serif',
  'ibm-plex-sans': '"IBM Plex Sans", system-ui, sans-serif',
  manrope: '"Manrope", system-ui, sans-serif',
}

const SHADOW_VALUE: Record<ThemeTokens['shadow'], string> = {
  none: 'none',
  soft: SHADOW_TOKENS['--shadow-card'],
  strong: SHADOW_TOKENS['--shadow-floating'],
}

const SECTION_PADDING: Record<ThemeTokens['spacing']['section'], string> = {
  compact: '2rem',
  normal: '3.5rem',
  spacious: '5rem',
}

export function defaultBaseTheme(themeId?: string): Theme {
  return (themeId ? getBuiltinThemeById(themeId) : undefined) ?? (ALL_BUILTIN_THEMES[0] as Theme)
}

/** 将 Site Theme tokens + 会话覆盖项映射为与 apps/renderer 完全一致的 CSS 变量集合（不改入参） */
export function buildCanvasThemeVars(baseTokens: ThemeTokens, overrides?: ThemeOverrides): Record<string, string> {
  const t = applyOverrides(baseTokens, overrides)
  const c = t.color
  return {
    '--color-primary': c.primary,
    '--color-on-primary': c.onPrimary,
    '--color-accent': c.accent,
    '--color-on-accent': c.onAccent,
    '--color-bg': c.background,
    '--color-surface': c.surface,
    '--color-text': c.text,
    '--color-text-muted': c.textMuted,
    '--color-border': c.border,
    '--font-heading': FONT_STACK[t.font.heading] ?? 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-body': FONT_STACK[t.font.body] ?? 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    '--font-size-base': `${t.font.baseSize}px`,
    '--font-scale': String(t.font.scale),
    '--heading-weight': String(t.font.headingWeight),
    '--radius-sm': `${t.radius.sm}px`,
    '--radius-md': `${t.radius.md}px`,
    '--radius-lg': `${t.radius.lg}px`,
    '--space-unit': `${t.spacing.unit}px`,
    '--section-pad': SECTION_PADDING[t.spacing.section],
    '--container-max': `${t.spacing.container}px`,
    '--shadow-card': SHADOW_VALUE[t.shadow],
    '--motion-press': '80ms',
    '--motion-hover': '120ms',
    '--motion-state': '200ms',
    '--motion-overlay': '320ms',
    '--motion-slide': '480ms',
    '--motion-ease': 'cubic-bezier(0.2, 0, 0, 1)',
  }
}

/** 画布内置样式表：容器查询自适应 360/768/1280 视口，严格使用 Site Theme 变量，无任何远程资源 */
export function buildCanvasStylesheet(): string {
  return `
.editor-canvas-root {
  container-type: inline-size;
  font-family: var(--font-body);
  font-size: var(--font-size-base);
  line-height: 1.6;
  color: var(--color-text);
  background: var(--color-bg);
  min-height: 100%;
}
.editor-canvas-root *, .editor-canvas-root *::before, .editor-canvas-root *::after {
  box-sizing: border-box;
}
.editor-canvas-root h1, .editor-canvas-root h2, .editor-canvas-root h3, .editor-canvas-root h4 {
  font-family: var(--font-heading);
  font-weight: var(--heading-weight);
  line-height: 1.25;
  margin: 0 0 0.75rem;
}
.ec-container { width: 100%; max-width: var(--container-max); margin: 0 auto; padding-inline: 1rem; }
.ec-block { position: relative; }
.ec-block[data-hidden="true"] { opacity: 0.45; }
.ec-badge-row {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 2;
  display: flex;
  gap: 6px;
  pointer-events: none;
}
.ec-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  background: var(--color-brand-soft);
  color: var(--color-brand);
  border: 1px solid var(--color-brand-soft);
}
.ec-pill-warn { background: var(--color-warn-soft); color: var(--color-warn); border-color: var(--color-warn-soft); }
.ec-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.65rem 1.25rem;
  border-radius: var(--radius-md);
  font-weight: 600;
  font-size: 0.9375rem;
  text-decoration: none;
  border: 1px solid transparent;
}
.ec-btn-primary { background: var(--color-primary); color: var(--color-on-primary); }
.ec-btn-accent { background: var(--color-accent); color: var(--color-on-accent); }
.ec-btn-secondary { background: var(--color-surface); color: var(--color-text); border-color: var(--color-border); }

/* Hero 变体 */
.ec-hero { padding-block: var(--section-pad); }
.ec-hero-inner { display: grid; gap: 1.75rem; align-items: center; }
.ec-hero.align-center .ec-hero-copy { text-align: center; margin-inline: auto; }
.ec-hero.align-center .ec-hero-actions { justify-content: center; }
.ec-hero-eyebrow { font-size: 0.85rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; opacity: 0.85; margin: 0 0 0.5rem; }
.ec-hero h1 { font-size: clamp(1.5rem, 4cqi, 2.5rem); }
.ec-hero-sub { font-size: 1rem; color: var(--color-text-muted); margin: 0 0 1.25rem; max-width: 42rem; }
.ec-hero-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; }
.ec-hero.hero-full-bleed { background: var(--color-primary); color: var(--color-on-primary); }
.ec-hero.hero-full-bleed .ec-hero-sub { color: var(--color-on-primary); opacity: 0.88; }
.ec-hero.hero-full-bleed .ec-btn-primary { background: var(--color-on-primary); color: var(--color-primary); }
.ec-hero.hero-boxed .ec-hero-inner { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-lg); padding: 1.75rem; box-shadow: var(--shadow-card); }
.ec-hero.hero-split .ec-hero-inner { grid-template-columns: 1fr; }
@container (min-width: 680px) {
  .ec-hero.hero-split .ec-hero-inner { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); }
}

/* Section / Columns / Grid 嵌套插槽 */
.ec-section.bg-default { background: var(--color-bg); color: var(--color-text); }
.ec-section.bg-surface { background: var(--color-surface); color: var(--color-text); }
.ec-section.bg-primary { background: var(--color-primary); color: var(--color-on-primary); }
.ec-section.pad-none { padding-block: 0; }
.ec-section.pad-compact { padding-block: 1.25rem; }
.ec-section.pad-normal { padding-block: var(--section-pad); }
.ec-section.pad-spacious { padding-block: calc(var(--section-pad) * 1.35); }
.ec-section.width-wide > .ec-container { max-width: calc(var(--container-max) + 120px); }
.ec-section.width-full > .ec-container { max-width: none; padding-inline: 0.5rem; }

.ec-slot-box {
  position: relative;
  min-height: 64px;
  border: 1.5px dashed var(--color-focus-ring);
  border-radius: var(--radius-md);
  padding: 10px;
  background: color-mix(in srgb, var(--color-brand-soft) 50%, transparent);
  transition: border-color var(--motion-hover) var(--motion-ease), background-color var(--motion-hover) var(--motion-ease);
}
.ec-slot-box:hover {
  border-color: var(--color-brand);
  background: var(--color-brand-soft);
}
.ec-slot-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-brand);
  margin-bottom: 6px;
}

.ec-columns-grid {
  display: grid;
  gap: 1rem;
  align-items: start;
}
@container (max-width: 640px) {
  .ec-columns-grid { grid-template-columns: 1fr !important; }
  .ec-columns-grid[data-stack-order="last"] > :first-child { order: 2; }
}

.ec-grid-slot > div {
  display: grid;
  gap: var(--ec-grid-gap, 1rem);
  grid-template-columns: repeat(var(--ec-grid-cols, 3), minmax(0, 1fr));
}
@container (max-width: 640px) {
  .ec-grid-slot > div { grid-template-columns: 1fr; }
}

/* 卡片、网格、表格、表单 */
.ec-card-grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
.ec-card { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: 1rem; box-shadow: var(--shadow-card); }
.product-grid-side-by-side .ec-card { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 0.85rem; align-items: center; }
.product-grid-overlay .ec-card { position: relative; padding: 0; overflow: hidden; min-height: 160px; display: flex; align-items: flex-end; background: var(--color-primary); color: var(--color-on-primary); }
.product-grid-overlay .ec-card-body { width: 100%; padding: 0.85rem; background: linear-gradient(transparent, color-mix(in srgb, var(--color-ink) 78%, transparent)); color: var(--color-on-brand); }
.ec-table { width: 100%; border-collapse: collapse; margin-top: 0.75rem; font-size: 0.9375rem; }
.ec-table th, .ec-table td { border: 1px solid var(--color-border); padding: 0.6rem 0.85rem; text-align: start; }
.ec-table.is-striped tbody tr:nth-child(even) { background: var(--color-surface); }
.ec-form-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 0.75rem; }
.ec-form-field input, .ec-form-field textarea {
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-bg);
  color: var(--color-text);
  font-size: 0.875rem;
}
.ec-media-frame {
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  overflow: hidden;
  min-height: 150px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  text-align: center;
  color: var(--color-text-muted);
}

@media (prefers-reduced-motion: reduce) {
  .ec-slot-box, .ec-btn, .ec-card { transition: none !important; animation: none !important; }
}
`.trim()
}

const asRecord = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

function resolveTextOrFact(v: unknown, factValues: Readonly<Record<string, string>>, locale: EditorLocale): { text: string; isFact: boolean } {
  if (typeof v === 'string') return { text: v, isFact: false }
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { $fact?: unknown }).$fact === 'string') {
    const id = (v as { $fact: string }).$fact
    const resolved = factValues[id]
    return {
      text: resolved ?? (locale === 'zh-CN' ? `🔒 事实 ${id.slice(0, 8)}` : `🔒 Fact ${id.slice(0, 8)}`),
      isFact: true,
    }
  }
  return { text: '', isFact: false }
}

function stableEntries<T>(items: readonly T[], prefix: string, describe: (item: T) => string): { item: T; key: string; pos: number }[] {
  const counts = new Map<string, number>()
  return items.map((item, pos) => {
    const base = `${prefix}:${describe(item)}`
    const seen = (counts.get(base) ?? 0) + 1
    counts.set(base, seen)
    return { item, key: `${base}#${seen}`, pos }
  })
}

function renderRichTextNodes(docInput: unknown, factValues: Readonly<Record<string, string>>, locale: EditorLocale): ReactNode {
  const doc = asRecord(docInput)
  const blocks = asArray(doc.blocks)
  if (blocks.length === 0) return null
  const renderInlines = (nodes: unknown[]): ReactNode =>
    stableEntries(nodes, 'in', (n) => (typeof n === 'string' ? n : asString(asRecord(n).text) || asString(asRecord(n).$fact))).map(({ item: node, key }) => {
      if (typeof node === 'string') return node
      const r = asRecord(node)
      if (typeof r.$fact === 'string') {
        const { text } = resolveTextOrFact(r, factValues, locale)
        return (
          <span key={key} className="ec-pill" style={{ marginInline: 2 }}>
            {text}
          </span>
        )
      }
      const txt = asString(r.text)
      if (!txt) return null
      let el: ReactNode = txt
      if (r.bold === true) el = <strong>{el}</strong>
      if (r.italic === true) el = <em>{el}</em>
      return <span key={key}>{el}</span>
    })

  return stableEntries(blocks, 'rt', (raw) => `${asString(asRecord(raw).type)}:${JSON.stringify(raw).slice(0, 48)}`).map(({ item: raw, key }) => {
    const b = asRecord(raw)
    if (b.type === 'h') {
      const children = renderInlines(asArray(b.children))
      if (b.level === 2) return <h2 key={key}>{children}</h2>
      if (b.level === 4) return <h4 key={key}>{children}</h4>
      return <h3 key={key}>{children}</h3>
    }
    if (b.type === 'ul') {
      return (
        <ul key={key} style={{ paddingInlineStart: '1.25rem', margin: '0.5rem 0' }}>
          {stableEntries(asArray(b.items), 'li', (it) => JSON.stringify(it).slice(0, 48)).map(({ item: it, key: liKey }) => (
            <li key={liKey}>{renderInlines(asArray(it))}</li>
          ))}
        </ul>
      )
    }
    if (b.type === 'ol') {
      return (
        <ol key={key} style={{ paddingInlineStart: '1.25rem', margin: '0.5rem 0' }}>
          {stableEntries(asArray(b.items), 'oli', (it) => JSON.stringify(it).slice(0, 48)).map(({ item: it, key: liKey }) => (
            <li key={liKey}>{renderInlines(asArray(it))}</li>
          ))}
        </ol>
      )
    }
    if (b.type === 'quote') {
      return (
        <blockquote
          key={key}
          style={{ borderInlineStart: '3px solid var(--color-primary)', margin: '0.75rem 0', paddingInlineStart: '1rem', color: 'var(--color-text-muted)' }}
        >
          {renderInlines(asArray(b.children))}
        </blockquote>
      )
    }
    return (
      <p key={key} style={{ margin: '0 0 0.75rem' }}>
        {renderInlines(asArray(b.children))}
      </p>
    )
  })
}

function renderMediaPreview(media: Record<string, unknown>, locale: EditorLocale): ReactNode {
  const kind = asString(media.kind, 'none')
  if (kind === 'none') return null
  if (kind === 'video') {
    const video = asRecord(media.video)
    const provider = asString(video.provider, 'video')
    const videoId = asString(video.videoId)
    return (
      <div className="ec-media-frame" data-media-kind="video" data-provider={provider}>
        <span className="ec-pill" style={{ marginBottom: 8 }}>
          ▶ {provider.toUpperCase()} {videoId ? `· ${videoId}` : ''}
        </span>
        <span style={{ fontSize: 12 }}>{locale === 'zh-CN' ? '点击加载视频占位（零外链脚本）' : 'Click-to-load video placeholder'}</span>
      </div>
    )
  }
  if (kind === 'carousel') {
    const imgs = asArray(media.images)
    return (
      <div className="ec-media-frame" data-media-kind="carousel">
        <span className="ec-pill" style={{ marginBottom: 6 }}>
          {locale === 'zh-CN' ? `轮播图 · ${imgs.length} 张` : `Carousel · ${imgs.length} slides`}
        </span>
        <span style={{ fontSize: 12 }}>{asString(asRecord(imgs[0]).alt, locale === 'zh-CN' ? '首张轮播图' : 'First slide')}</span>
      </div>
    )
  }
  const img = asRecord(media.image)
  const alt = asString(img.alt)
  const assetId = asString(img.assetId)
  return (
    <div className="ec-media-frame" data-media-kind="image">
      <span className="ec-pill" style={{ marginBottom: 6 }}>
        {locale === 'zh-CN' ? '主视觉配图' : 'Hero image'}
      </span>
      <span style={{ fontSize: 12 }}>{alt || (assetId ? `asset:${assetId.slice(0, 8)}` : locale === 'zh-CN' ? '未选择图片' : 'No image')}</span>
    </div>
  )
}

type SlotRenderFn = (p?: { disallow?: string[]; minEmptyHeight?: number; style?: CSSProperties; className?: string }) => ReactNode

function renderSlotBox(
  slotKey: string,
  slotProp: unknown,
  label: string,
  depth: number,
  containerTypes: readonly string[],
  locale: EditorLocale,
  extraClass?: string,
): ReactNode {
  const Slot = typeof slotProp === 'function' ? (slotProp as SlotRenderFn) : null
  const disallow = disallowForSlotDepth(depth, containerTypes)
  const atLimit = disallow.length > 0
  return (
    <div className={`ec-slot-box${extraClass ? ` ${extraClass}` : ''}`} data-slot-key={slotKey} data-slot-depth={depth + 1}>
      <div className="ec-slot-label">
        <span>{label}</span>
        {atLimit ? (
          <span className="ec-pill ec-pill-warn">
            {locale === 'zh-CN' ? `层级 ${depth}/${MAX_NESTING_DEPTH} · 仅可放内容块` : `Depth ${depth}/${MAX_NESTING_DEPTH} · leaf blocks only`}
          </span>
        ) : null}
      </div>
      {Slot ? (
        <Slot disallow={disallow} minEmptyHeight={48} />
      ) : (
        <div style={{ fontSize: 12, color: 'var(--color-ink-subtle)' }}>{locale === 'zh-CN' ? '拖入区块至此' : 'Drop blocks here'}</div>
      )}
    </div>
  )
}

export interface RenderBlockPreviewOptions {
  def: BlockDefinition
  props: Record<string, unknown>
  locale: EditorLocale
  factValues: Readonly<Record<string, string>>
  required: boolean
  depth: number
  containerTypes: readonly string[]
  defaultTheme?: Theme
}

function renderBlockInner(opts: RenderBlockPreviewOptions): ReactNode {
  const { def, props, locale, factValues, required, depth, containerTypes, defaultTheme } = opts
  const hidden = props.hidden === true
  const variant = asString(props._variant) || defaultTheme?.blockVariants[def.type] || (def.variants?.[0] ?? '')
  const blockId = asString(props.id)

  const badges =
    hidden || required ? (
      <div className="ec-badge-row">
        {required ? (
          <span className="ec-pill" data-required-badge="true">
            🔒 {locale === 'zh-CN' ? '必需区块' : 'Required'}
          </span>
        ) : null}
        {hidden ? <span className="ec-pill ec-pill-warn">{locale === 'zh-CN' ? '已隐藏' : 'Hidden'}</span> : null}
      </div>
    ) : null

  const wrap = (body: ReactNode, extraClass = '') => (
    <div
      className={`ec-block${extraClass ? ` ${extraClass}` : ''}`}
      data-block-type={def.type}
      data-block-id={blockId}
      data-variant={variant || undefined}
      data-hidden={hidden ? 'true' : undefined}
      data-required-block={required ? 'true' : undefined}
    >
      {badges}
      {body}
    </div>
  )

  switch (def.type) {
    case 'Section': {
      const bg = asString(props.background, 'default')
      const width = asString(props.width, 'container')
      const padding = asString(props.padding, 'normal')
      const anchor = asString(props.anchor)
      const slotLabel = locale === 'zh-CN' ? `区段插槽${anchor ? ` #${anchor}` : ''}` : `Section slot${anchor ? ` #${anchor}` : ''}`
      return wrap(
        <section className={`ec-section bg-${bg} width-${width} pad-${padding}`}>
          <div className="ec-container">{renderSlotBox('children', props.children, slotLabel, depth, containerTypes, locale)}</div>
        </section>,
      )
    }

    case 'Columns': {
      const ratio = asString(props.ratio, '1:1')
      const stackOrder = asString(props.stackOrder, 'first')
      const slots = columnsActiveSlots(ratio, props)
      const colNames =
        locale === 'zh-CN' ? { first: '第 1 栏', second: '第 2 栏', third: '第 3 栏' } : { first: 'Column 1', second: 'Column 2', third: 'Column 3' }
      return wrap(
        <div className="ec-container" style={{ paddingBlock: '1rem' }} data-ratio={ratio}>
          <div className="ec-columns-grid" data-ratio={ratio} data-stack-order={stackOrder} style={{ gridTemplateColumns: columnsGridTemplate(ratio) }}>
            {slots.map((slotKey) => (
              <div key={slotKey}>{renderSlotBox(slotKey, props[slotKey], `${colNames[slotKey]} (${ratio})`, depth, containerTypes, locale)}</div>
            ))}
          </div>
        </div>,
      )
    }

    case 'Grid': {
      const title = asString(props.title)
      const cols = typeof props.columns === 'number' && props.columns >= 2 && props.columns <= 4 ? props.columns : 3
      const gap = asString(props.gap, 'md')
      const gapCss = gap === 'sm' ? '0.5rem' : gap === 'lg' ? '1.5rem' : '1rem'
      const label = locale === 'zh-CN' ? `网格插槽（${cols} 列）` : `Grid slot (${cols} cols)`
      return wrap(
        <section className="ec-container" style={{ paddingBlock: '1.5rem' }}>
          {title ? <h2>{title}</h2> : null}
          <div style={{ '--ec-grid-cols': String(cols), '--ec-grid-gap': gapCss } as CSSProperties}>
            {renderSlotBox('items', props.items, label, depth, containerTypes, locale, 'ec-grid-slot')}
          </div>
        </section>,
      )
    }

    case 'Spacer': {
      const size = asString(props.size, 'md')
      const heights: Record<string, number> = { xs: 12, sm: 24, md: 40, lg: 64, xl: 96 }
      const h = heights[size] ?? 40
      return wrap(
        <div className="ec-container" style={{ height: h, display: 'flex', alignItems: 'center' }}>
          {props.divider === true ? <hr style={{ width: '100%', border: 0, borderTop: '1px solid var(--color-border)' }} /> : null}
        </div>,
      )
    }

    case 'Hero': {
      const eyebrow = asString(props.eyebrow)
      const headline = asString(props.headline, 'Headline')
      const subheadline = asString(props.subheadline)
      const align = asString(props.align, 'start')
      const media = asRecord(props.media)
      const primary = asRecord(props.primaryAction)
      const secondary = asRecord(props.secondaryAction)
      const heroVariant = variant || 'full-bleed'
      return wrap(
        <section className={`ec-hero hero-${heroVariant} align-${align}`}>
          <div className="ec-container ec-hero-inner">
            <div className="ec-hero-copy">
              {eyebrow ? <p className="ec-hero-eyebrow">{eyebrow}</p> : null}
              <h1>{headline}</h1>
              {subheadline ? <p className="ec-hero-sub">{subheadline}</p> : null}
              {asString(primary.label) || asString(secondary.label) ? (
                <div className="ec-hero-actions">
                  {asString(primary.label) ? <span className="ec-btn ec-btn-primary">{asString(primary.label)}</span> : null}
                  {asString(secondary.label) ? <span className="ec-btn ec-btn-secondary">{asString(secondary.label)}</span> : null}
                </div>
              ) : null}
            </div>
            {renderMediaPreview(media, locale)}
          </div>
        </section>,
      )
    }

    case 'FeatureStrip': {
      if (!Array.isArray(props.items)) {
        return renderPlaceholder(def.label[locale], def.slots ?? [], props)
      }
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container ec-card-grid">
            {stableEntries(props.items, 'feat', (raw) => `${asString(asRecord(raw).icon)}:${asString(asRecord(raw).title)}`).map(({ item: raw, key }) => {
              const item = asRecord(raw)
              const resolved = resolveTextOrFact(item.text, factValues, locale)
              return (
                <div key={key} className="ec-card" data-icon={asString(item.icon)}>
                  <div style={{ fontSize: 12, color: 'var(--color-primary)', fontWeight: 600, marginBottom: 4 }}>{asString(item.icon)}</div>
                  <h3 style={{ fontSize: '1.05rem', marginBottom: 4 }}>{asString(item.title)}</h3>
                  {resolved.text ? (
                    <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>
                      {resolved.isFact ? <span className="ec-pill">{resolved.text}</span> : resolved.text}
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>,
      )
    }

    case 'ProductGrid': {
      const title = asString(props.title)
      const pgVariant = variant || 'image-top'
      const cols = typeof props.columns === 'number' && props.columns >= 2 && props.columns <= 4 ? props.columns : 3
      const limit = typeof props.limit === 'number' ? Math.min(Math.max(1, props.limit), cols) : cols
      const showBtn = props.showInquiryButton !== false
      const items = Array.from({ length: limit }, (_, i) => i + 1)
      return wrap(
        <section className={`product-grid-${pgVariant}`} style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            {title ? <h2>{title}</h2> : null}
            <div className="ec-card-grid" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${pgVariant === 'side-by-side' ? 280 : 200}px, 1fr))` }}>
              {items.map((n) => (
                <article key={n} className="ec-card">
                  {pgVariant !== 'overlay' ? (
                    <div
                      style={{
                        height: 96,
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-border)',
                        marginBottom: 8,
                      }}
                    />
                  ) : null}
                  <div className="ec-card-body">
                    <h3 style={{ fontSize: '1rem', marginBottom: 4 }}>{locale === 'zh-CN' ? `示例产品 #${n}` : `Sample Product #${n}`}</h3>
                    {showBtn ? (
                      <span className="ec-btn ec-btn-primary" style={{ padding: '0.35rem 0.75rem', fontSize: 12 }}>
                        {locale === 'zh-CN' ? '索取报价' : 'Inquire'}
                      </span>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>,
      )
    }

    case 'SpecTable': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      const striped = props.striped === true
      const rows =
        source.kind === 'rows' && Array.isArray(source.rows)
          ? source.rows.map((r) => {
              const row = asRecord(r)
              return { label: asString(row.label), value: resolveTextOrFact(row.value, factValues, locale).text }
            })
          : [
              {
                label: locale === 'zh-CN' ? '材质 / 规格' : 'Specification',
                value: locale === 'zh-CN' ? '来自产品已确认事实' : 'From confirmed product facts',
              },
              { label: locale === 'zh-CN' ? '起订量 (MOQ)' : 'MOQ', value: locale === 'zh-CN' ? '来自事实账本' : 'From fact ledger' },
            ]
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            {title ? <h2>{title}</h2> : null}
            <table className={`ec-table${striped ? ' is-striped' : ''}`}>
              <tbody>
                {stableEntries(rows, 'spec', (row) => `${row.label}:${row.value}`).map(({ item: row, key }) => (
                  <tr key={key}>
                    <th scope="row">{row.label}</th>
                    <td>{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>,
      )
    }

    case 'CertificateWall': {
      const title = asString(props.title)
      const source = asRecord(props.source)
      const certs =
        source.kind === 'selected' && Array.isArray(source.certificates)
          ? source.certificates.map((c) => resolveTextOrFact(c, factValues, locale).text)
          : [locale === 'zh-CN' ? '已确认且未过期的证书将自动展示' : 'Confirmed, unexpired certificates appear here']
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            {title ? <h2>{title}</h2> : null}
            <div className="ec-card-grid">
              {stableEntries(certs, 'cert', (label) => label).map(({ item: label, key }) => (
                <div key={key} className="ec-card" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="ec-pill">✓</span>
                  <span style={{ fontSize: '0.9rem', fontWeight: 500 }}>{label}</span>
                </div>
              ))}
            </div>
          </div>
        </section>,
      )
    }

    case 'FactoryStats': {
      const title = asString(props.title)
      const items = Array.isArray(props.items) ? props.items : []
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            {title ? <h2>{title}</h2> : null}
            {items.length === 0 ? (
              <div className="ec-card" style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                {locale === 'zh-CN' ? '尚未绑定工厂数字（请在事实账本绑定已确认数字）' : 'No factory stats bound yet'}
              </div>
            ) : (
              <dl className="ec-card-grid" style={{ margin: 0 }}>
                {stableEntries(items, 'stat', (raw) => asString(asRecord(raw).label)).map(({ item: raw, key }) => {
                  const item = asRecord(raw)
                  const resolved = resolveTextOrFact(item.value, factValues, locale)
                  return (
                    <div key={key} className="ec-card">
                      <dt style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{asString(item.label)}</dt>
                      <dd style={{ margin: '4px 0 0', fontSize: '1.5rem', fontWeight: 700, color: 'var(--color-primary)' }}>{resolved.text}</dd>
                    </div>
                  )
                })}
              </dl>
            )}
          </div>
        </section>,
      )
    }

    case 'InquiryForm': {
      const title = asString(props.title, 'Send us an inquiry')
      const intro = asString(props.intro)
      const extraFields = asArray(props.extraFields).filter((f): f is string => typeof f === 'string')
      const submitLabel = asString(props.submitLabel, 'Send inquiry')
      const consentText = asString(props.consentText)
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container" style={{ maxWidth: 680 }}>
            <div className="ec-card">
              <h2>{title}</h2>
              {intro ? <p style={{ marginTop: 0, color: 'var(--color-text-muted)' }}>{intro}</p> : null}
              <div className="ec-form-field">
                <span>{locale === 'zh-CN' ? '姓名 *' : 'Name *'}</span>
                <input type="text" readOnly tabIndex={-1} value="" placeholder={locale === 'zh-CN' ? '买家姓名' : 'Buyer name'} />
              </div>
              <div className="ec-form-field">
                <span>{locale === 'zh-CN' ? '邮箱 *' : 'Email *'}</span>
                <input type="email" readOnly tabIndex={-1} value="" placeholder="buyer@example.com" />
              </div>
              {extraFields
                .filter((field) => field !== 'attachment')
                .map((field) => (
                  <div key={field} className="ec-form-field">
                    <span>{field}</span>
                    <input type="text" readOnly tabIndex={-1} value="" placeholder={field} />
                  </div>
                ))}
              <div className="ec-form-field">
                <span>{locale === 'zh-CN' ? '询盘内容 *' : 'Message *'}</span>
                <textarea rows={2} readOnly tabIndex={-1} value="" />
              </div>
              {extraFields.includes('attachment') ? (
                <div className="ec-form-field">
                  <span>{locale === 'zh-CN' ? '文件（图纸、照片）' : 'Files (drawings, photos)'}</span>
                  <input type="file" disabled tabIndex={-1} />
                </div>
              ) : null}
              {consentText ? <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '0.5rem 0 1rem' }}>☐ {consentText}</p> : null}
              <span className="ec-btn ec-btn-primary">{submitLabel}</span>
            </div>
          </div>
        </section>,
      )
    }

    case 'InquiryBar': {
      return wrap(
        <aside style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)', paddingBlock: '1rem' }}>
          <div className="ec-container" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
            <span style={{ fontWeight: 600 }}>{asString(props.text, 'Need a quote?')}</span>
            <div style={{ display: 'flex', gap: 8 }}>
              {props.showWhatsapp === true ? <span className="ec-btn ec-btn-secondary">WhatsApp</span> : null}
              <span className="ec-btn ec-btn-accent">{asString(props.buttonLabel, 'Get a quote')}</span>
            </div>
          </div>
        </aside>,
      )
    }

    case 'CtaBanner': {
      const action = asRecord(props.action)
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            <div className="ec-card" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)', padding: '2rem', border: 0 }}>
              <h2>{asString(props.headline, 'Call to action')}</h2>
              {asString(props.text) ? <p style={{ opacity: 0.9, marginTop: 0 }}>{asString(props.text)}</p> : null}
              {asString(action.label) ? <span className="ec-btn ec-btn-accent">{asString(action.label)}</span> : null}
            </div>
          </div>
        </section>,
      )
    }

    case 'RichText': {
      const width = asString(props.width, 'normal')
      return wrap(
        <section style={{ paddingBlock: '1.75rem' }}>
          <div className="ec-container" style={{ maxWidth: width === 'narrow' ? 720 : undefined }}>
            {renderRichTextNodes(props.content, factValues, locale)}
          </div>
        </section>,
      )
    }

    case 'Image': {
      const img = asRecord(props.image)
      const caption = asString(props.caption)
      const aspect = asString(props.aspect, 'auto')
      const assetId = asString(img.assetId)
      const alt = asString(img.alt)
      return wrap(
        <figure className="ec-container" style={{ paddingBlock: '1.5rem', margin: '0 auto' }}>
          <div className="ec-media-frame" data-aspect={aspect}>
            <span className="ec-pill" style={{ marginBottom: 6 }}>
              {locale === 'zh-CN' ? `图片 · ${aspect}` : `Image · ${aspect}`}
            </span>
            <span style={{ fontSize: 12 }}>
              {alt || (assetId ? `asset:${assetId.slice(0, 8)}` : locale === 'zh-CN' ? '在右侧属性面板选择或填写图片' : 'Select image in properties panel')}
            </span>
          </div>
          {caption ? <figcaption style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>{caption}</figcaption> : null}
        </figure>,
      )
    }

    case 'Video': {
      const title = asString(props.title, 'Video')
      const video = asRecord(props.video)
      const provider = asString(video.provider)
      const videoId = asString(video.videoId)
      return wrap(
        <section className="ec-container" style={{ paddingBlock: '1.5rem' }}>
          <h2>{title}</h2>
          <div className="ec-media-frame" data-provider={provider} data-video-id={videoId}>
            <span className="ec-pill" style={{ marginBottom: 6 }}>
              ▶ {provider ? `${provider.toUpperCase()} · ${videoId}` : locale === 'zh-CN' ? '未配置视频编号' : 'No video configured'}
            </span>
            <span style={{ fontSize: 12 }}>
              {locale === 'zh-CN' ? '点击后加载播放器（首屏不加载第三方脚本）' : 'Click-to-load video (zero upfront scripts)'}
            </span>
          </div>
        </section>,
      )
    }

    case 'Faq': {
      const title = asString(props.title)
      if (!Array.isArray(props.items)) {
        return renderPlaceholder(def.label[locale], def.slots ?? [], props)
      }
      return wrap(
        <section style={{ paddingBlock: '2rem' }}>
          <div className="ec-container">
            {title ? <h2>{title}</h2> : null}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {stableEntries(props.items, 'faq', (raw) => asString(asRecord(raw).question)).map(({ item: raw, key, pos }) => {
                const item = asRecord(raw)
                return (
                  <details key={key} open={pos === 0} className="ec-card" style={{ padding: '0.85rem 1rem' }}>
                    <summary style={{ fontWeight: 600, cursor: 'pointer' }}>{asString(item.question)}</summary>
                    <div style={{ marginTop: 8, color: 'var(--color-text-muted)' }}>{renderRichTextNodes(item.answer, factValues, locale)}</div>
                  </details>
                )
              })}
            </div>
          </div>
        </section>,
      )
    }

    default: {
      // 其余扩展区块统一以主题卡片 + 插槽安全渲染，确保绝不回退成粗糙白框
      const slots = def.slots ?? []
      const heading = asString(props.title) || asString(props.headline) || asString(props.brandName) || def.label[locale]
      const sub = asString(props.text) || asString(props.intro) || asString(props.companySummary) || asString(props.label)
      return wrap(
        <section style={{ paddingBlock: '1.5rem' }}>
          <div className="ec-container">
            <div className="ec-card">
              <div style={{ fontSize: 12, color: 'var(--color-primary)', fontWeight: 600, marginBottom: 4 }}>
                {def.label[locale]}
                {variant ? ` · ${variant}` : ''}
              </div>
              <h3 style={{ marginBottom: sub ? 6 : 0 }}>{heading}</h3>
              {sub ? <p style={{ margin: 0, color: 'var(--color-text-muted)' }}>{sub}</p> : null}
              {slots.map((slotKey) => (
                <div key={slotKey} style={{ marginTop: 12 }}>
                  {renderSlotBox(slotKey, props[slotKey], slotKey, depth, containerTypes, locale)}
                </div>
              ))}
            </div>
          </div>
        </section>,
      )
    }
  }
}

interface BoundaryProps {
  fallbackLabel: string
  slots: readonly string[]
  rawProps: Record<string, unknown>
  children: ReactNode
}

interface BoundaryState {
  hasError: boolean
}

class BlockErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { hasError: false }

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // 静默降级至安全占位视图，不破坏编辑器画布
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return renderPlaceholder(this.props.fallbackLabel, this.props.slots, this.props.rawProps)
    }
    return this.props.children
  }
}

/** 安全渲染单个买家站区块预览（含 SSR 异常兜底与客户端错误边界回退） */
export function renderBlockPreview(opts: RenderBlockPreviewOptions): ReactNode {
  try {
    const node = renderBlockInner(opts)
    return (
      <BlockErrorBoundary fallbackLabel={opts.def.label[opts.locale]} slots={opts.def.slots ?? []} rawProps={opts.props}>
        {node}
      </BlockErrorBoundary>
    )
  } catch {
    return renderPlaceholder(opts.def.label[opts.locale], opts.def.slots ?? [], opts.props)
  }
}

/** 画布根节点：注入 Site Theme CSS 变量与容器查询样式表，支持 360/768/1280 视口无缝响应 */
export function CanvasRootRender({
  children,
  baseTheme,
  themeOverrides,
}: {
  children?: ReactNode
  baseTheme?: Theme
  themeOverrides?: ThemeOverrides
}): ReactNode {
  const theme = baseTheme ?? defaultBaseTheme()
  const vars = buildCanvasThemeVars(theme.tokens, themeOverrides)
  return (
    <div className="editor-canvas-root" data-editor-canvas="true" style={vars as CSSProperties}>
      <style>{scaleFontSizes(buildCanvasStylesheet())}</style>
      {children}
    </div>
  )
}
