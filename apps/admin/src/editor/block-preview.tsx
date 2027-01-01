// 真区块所见即所得画布（C3-PUCK-DND-CANVAS）：全部区块用买家站自己的标记与样式渲染（storefront-block.tsx），
// 三个容器在此接上拖放插槽；零第三方外链脚本（C1-05），视频仅显示点击加载占位（C1-07），异常属性安全回退到占位视图。
import { SHADOW_TOKENS } from '@platform/design-tokens'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { scaleFontSizes } from '@platform/renderer/font-scale'
import { buildEditorCss, FONT_STACK } from '@platform/renderer/storefront-css'
import { applyOverrides, type BlockDefinition, type Theme, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react'
import { COLUMN_EDGE_CSS, ColumnsRow } from './columns-resize.tsx'
import { columnsActiveSlots, disallowForSlotDepth } from './dnd-guards.ts'
import type { EditorLocale } from './fields.tsx'
import { GRID_ITEM_CSS } from './grid-resize.tsx'
import { renderPlaceholder } from './placeholder.tsx'
import { GridHeading, StorefrontBlock, useCanvasSiteRequest } from './storefront-block.tsx'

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

/**
 * What the editor adds around the blocks: hidden and required marks, slot hints, notes. The look of the blocks themselves
 * is the storefront's own stylesheet (buildEditorCss); nothing of it is copied here.
 */
export function buildCanvasStylesheet(): string {
  return `
.editor-canvas-root { container-type: inline-size; min-height: 100%; }
.ec-page { min-height: 100%; -webkit-font-smoothing: auto; }
.ec-block { position: relative; }
.ec-block[data-hidden="true"] { opacity: 0.45; }
/* sections below the first screens are drawn when they come near; they stay in the keyboard's and a screen reader's order */
[data-puck-dropzone="root:default-zone"] > [data-puck-component]:nth-child(n + 5) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 500px;
  overflow-clip-margin: 8px;
}
/* a card that floats on the site stays where it stands in the page, so that it can be selected and moved */
.ec-page .ec-block .chat-launcher-floating { position: static; inline-size: auto; }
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

/* 空插槽才显示提示；放入区块后画布与网站版式一致 */
.ec-slot-label { display: none; }
.ec-slot-box:not(:has([data-puck-component])) {
  border: 1.5px dashed var(--color-focus-ring);
  border-radius: var(--radius-md);
  padding: 10px;
  background: var(--color-brand-soft);
}
.ec-slot-box:not(:has([data-puck-component])) > .ec-slot-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--color-brand);
  margin-bottom: 6px;
}
.ec-empty {
  margin: 0;
  padding: 12px 16px;
  border: 1.5px dashed var(--color-focus-ring);
  /* the tint lets a dark look through, so it lies on a solid color the ink can be read on */
  background: linear-gradient(var(--color-brand-soft), var(--color-brand-soft)) var(--color-on-brand);
  color: var(--color-ink);
  font-size: 13px;
}

/* 图片读取中或已不在素材库时仍看得出位置 */
.ec-html :is(.hero-full-bleed, .hero-split, .hero-boxed) .hero-media img,
.ec-html .product-grid-side-by-side .card-img { background: var(--color-surface); }

/* the editor's reset makes every icon a block of its own; on the website it stands in a line of text, which is taller */
:where(.ec-html) svg { display: inline; vertical-align: baseline; }

${COLUMN_EDGE_CSS}

${GRID_ITEM_CSS}

/* click to edit: what the pointer is on, and the words being typed */
/* Puck takes the pointer away from everything inside a section; click editing has to know what is under it */
.ec-html[data-ec-on], .ec-html[data-ec-on] :not(input, select, textarea, iframe, video) { pointer-events: auto; -webkit-user-drag: none; }
[data-puck-dragging] .ec-html[data-ec-on], [data-puck-dragging] .ec-html[data-ec-on] * { pointer-events: none; }
.ec-html[data-ec-at] * { cursor: pointer; }
.ec-html[data-ec-at="text"] *, h2.ec-html[data-ec-at="text"] { cursor: text; }
.ec-html[data-ec-at="fact"] * { cursor: not-allowed; }
.ec-html [data-ec-edit], .ec-html[data-ec-edit] { outline: 2px solid var(--color-brand); outline-offset: 2px; }
.ec-html [data-ec-edit="picture"] { outline-width: 4px; outline-offset: -4px; }
.ec-html [data-ec-typing], .ec-html[data-ec-typing] { outline: 2px solid var(--color-brand); outline-offset: 4px; white-space: pre-wrap; cursor: text; -webkit-user-select: text; user-select: text; }
.ec-html span[data-ec-typing] { display: inline-block; min-width: 1ch; }
@media (prefers-reduced-motion: reduce) {
  .ec-html * { transition: none !important; }
}
`.trim()
}

/**
 * The console's base styles reach into the canvas frame and would strip a block's headings, lists and buttons of the
 * browser's own look, which the storefront builds on. Undone at zero weight, so the storefront's rules still win.
 */
const BROWSER_BASE = ':where(.ec-html, .ec-html *:not(img, svg, svg *, video, iframe)) { all: revert; }'

const asString = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
type SlotRenderFn = (p?: { disallow?: string[]; minEmptyHeight?: number; style?: CSSProperties; className?: string }) => ReactNode

function renderSlotBox(
  slotKey: string,
  slotProp: unknown,
  label: string,
  depth: number,
  containerTypes: readonly string[],
  locale: EditorLocale,
  slotClass?: string,
): ReactNode {
  const Slot = typeof slotProp === 'function' ? (slotProp as SlotRenderFn) : null
  const disallow = disallowForSlotDepth(depth, containerTypes)
  const atLimit = disallow.length > 0
  return (
    <div className="ec-slot-box" data-slot-key={slotKey} data-slot-depth={depth + 1}>
      <div className="ec-slot-label">
        <span>{label}</span>
        {atLimit ? <span className="ec-pill ec-pill-warn">{locale === 'zh-CN' ? '这里只能放简单的内容' : 'Only simple sections fit in here'}</span> : null}
      </div>
      {Slot ? <Slot disallow={disallow} minEmptyHeight={48} className={slotClass} /> : null}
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

  const topLevel = depth <= 1
  const wrap = (body: ReactNode, hostClass = '') => (
    <div
      className={`ec-block${hostClass}`}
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
  const layout = (body: ReactNode) => wrap(body, topLevel ? ' site-main' : '')

  // The three containers hold live drop zones, so they are drawn here with the class names and markup of renderBlock.
  // Every other block is the storefront's markup as it is.
  switch (def.type) {
    case 'Section': {
      const slotLabel = locale === 'zh-CN' ? '把内容拖到这里' : 'Drag a section here'
      return layout(
        <section
          className={`block-section bg-${asString(props.background, 'default')} width-${asString(props.width, 'container')} pad-${asString(props.padding, 'normal')}`}
        >
          <div className="container">{renderSlotBox('children', props.children, slotLabel, depth, containerTypes, locale)}</div>
        </section>,
      )
    }

    case 'Columns': {
      const ratio = asString(props.ratio, '1:1')
      const slots = columnsActiveSlots(ratio, props)
      const colNames =
        locale === 'zh-CN'
          ? { first: '第 1 栏：把内容拖到这里', second: '第 2 栏：把内容拖到这里', third: '第 3 栏：把内容拖到这里' }
          : { first: 'Column 1: drag a section here', second: 'Column 2: drag a section here', third: 'Column 3: drag a section here' }
      return layout(
        <ColumnsRow
          blockId={blockId}
          ratio={ratio}
          stackOrder={asString(props.stackOrder, 'first')}
          editable={(props.puck as { isEditing?: boolean } | undefined)?.isEditing === true}
          locale={locale}
        >
          {slots.map((slotKey) => (
            <div key={slotKey} className="col">
              {renderSlotBox(slotKey, props[slotKey], colNames[slotKey], depth, containerTypes, locale)}
            </div>
          ))}
        </ColumnsRow>,
      )
    }

    case 'Grid': {
      const cols = typeof props.columns === 'number' ? props.columns : 3
      const label = locale === 'zh-CN' ? '把内容拖到这里' : 'Drag a section here'
      return layout(
        <section className={`block-grid cols-${cols}`} data-gap={asString(props.gap, 'md')}>
          <GridHeading def={def} props={props} />
          {renderSlotBox('items', props.items, label, depth, containerTypes, locale, 'grid-items')}
        </section>,
      )
    }

    default:
      return wrap(
        <StorefrontBlock
          def={def}
          props={props}
          theme={defaultTheme ?? defaultBaseTheme()}
          factValues={factValues}
          locale={locale}
          topLevel={topLevel}
          fallback={renderPlaceholder(def.label[locale], def.slots ?? [], props)}
        />,
      )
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
  useCanvasSiteRequest()
  const theme = baseTheme ?? defaultBaseTheme()
  const vars = buildCanvasThemeVars(theme.tokens, themeOverrides)
  return (
    <div className="editor-canvas-root" data-editor-canvas="true" style={vars as CSSProperties}>
      <style>{`${BROWSER_BASE}\n${scaleFontSizes(buildEditorCss(theme, themeOverrides, '.ec-page'))}\n${buildCanvasStylesheet()}`}</style>
      <div className="ec-page">{children}</div>
    </div>
  )
}
