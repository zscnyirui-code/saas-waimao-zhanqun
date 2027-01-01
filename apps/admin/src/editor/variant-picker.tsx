// 可视化样式变体卡片选择器（对齐 Figma E1 [116:503]）：
// 2 列卡片网格 + 布局缩略示意图 + 样式名；选中态使用 Tokens v2 主色 #4f46e5，未选中用 #e2e8f0。
import type { ReactElement } from 'react'
import type { EditorLocale } from './fields.tsx'

export type VariantPreviewKind =
  | 'hero-full-bleed'
  | 'hero-split'
  | 'hero-boxed'
  | 'grid-image-top'
  | 'grid-side-by-side'
  | 'grid-overlay'
  | 'bar-classic'
  | 'bar-centered'
  | 'bar-split'
  | 'footer-columns'
  | 'footer-compact'
  | 'generic'

export interface VariantMeta {
  label: string
  description: string
  previewKind: VariantPreviewKind
}

const VARIANT_META: Record<
  string,
  { 'zh-CN': { label: string; description: string }; en: { label: string; description: string }; previewKind: VariantPreviewKind }
> = {
  'full-bleed': {
    'zh-CN': { label: '全幅大图 · Full-bleed', description: '沉浸式背景图与叠字' },
    en: { label: 'Full-bleed', description: 'Full-width hero banner' },
    previewKind: 'hero-full-bleed',
  },
  split: {
    'zh-CN': { label: '左右分栏 · Split', description: '左文右图双栏排版' },
    en: { label: 'Split', description: 'Side-by-side text and media' },
    previewKind: 'hero-split',
  },
  boxed: {
    'zh-CN': { label: '卡片居中 · Boxed', description: '留白边框卡片容器' },
    en: { label: 'Boxed', description: 'Framed surface card' },
    previewKind: 'hero-boxed',
  },
  'image-top': {
    'zh-CN': { label: '上图下文 · Image top', description: '标准卡片网格' },
    en: { label: 'Image top', description: 'Classic vertical product cards' },
    previewKind: 'grid-image-top',
  },
  'side-by-side': {
    'zh-CN': { label: '图文并排 · Side by side', description: '横向图文规格卡' },
    en: { label: 'Side by side', description: 'Horizontal media and details' },
    previewKind: 'grid-side-by-side',
  },
  overlay: {
    'zh-CN': { label: '叠字图卡 · Overlay', description: '图片底部渐变标题' },
    en: { label: 'Overlay', description: 'Full-bleed card with overlay caption' },
    previewKind: 'grid-overlay',
  },
  classic: {
    'zh-CN': { label: '经典左对齐 · Classic', description: '左标志中导航右按钮' },
    en: { label: 'Classic', description: 'Logo left, nav center, CTA right' },
    previewKind: 'bar-classic',
  },
  centered: {
    'zh-CN': { label: '居中排布 · Centered', description: '居中对齐简洁风格' },
    en: { label: 'Centered', description: 'Centered stacked layout' },
    previewKind: 'bar-centered',
  },
  columns: {
    'zh-CN': { label: '多栏页脚 · Columns', description: '分组链接列' },
    en: { label: 'Columns', description: 'Multi-column link groups' },
    previewKind: 'footer-columns',
  },
  compact: {
    'zh-CN': { label: '紧凑单行 · Compact', description: '单行精简展示' },
    en: { label: 'Compact', description: 'Single-row compact layout' },
    previewKind: 'footer-compact',
  },
}

/** The names of looks whose slug means something else in another section, or has no name of its own: [English, Chinese] */
const LOOK_NAMES: Readonly<Record<string, Readonly<Record<string, readonly [string, string]>>>> = {
  FeatureStrip: { columns: ['Columns', '并排多列'], rows: ['Rows', '逐行排列'], panel: ['Framed panel', '边框面板'] },
  CtaBanner: { stacked: ['Stacked', '上下排列'], 'button-beside': ['Button beside', '按钮在旁'], boxed: ['Centred box', '居中方框'] },
  FactoryStats: { tiles: ['Tiles', '卡片'], ribbon: ['Ribbon', '大字一行'], ledger: ['Ledger', '清单对齐'] },
  CertificateWall: { 'plain-list': ['Plain list', '简单列表'], badges: ['Badges', '徽章方格'] },
  Testimonials: { cards: ['Cards', '卡片'], 'lead-quote': ['Lead quote', '首条放大'], 'quote-list': ['Quote list', '引言列表'] },
  CustomerLogos: { 'plain-list': ['Plain list', '简单列表'], 'logo-tiles': ['Logo tiles', '标志方格'], 'logo-row': ['Logo row', '标志一行'] },
  CompanyTimeline: { stacked: ['Stacked', '上下排列'], 'year-line': ['Year line', '年份时间线'], milestones: ['Milestones', '横排节点'] },
  AboutStory: { stacked: ['Stacked', '上下排列'], 'picture-beside': ['Picture beside', '图在旁'], 'summary-beside': ['Summary beside', '摘要在旁'] },
  InquiryForm: { stacked: ['Stacked', '上下排列'], 'two-columns': ['Two columns', '两栏填写'], 'intro-beside': ['Intro beside', '说明在旁'] },
  Image: { plain: ['Plain', '普通'], wide: ['Wide', '通栏'], 'caption-beside': ['Caption beside', '说明在旁'] },
  SpecTable: { table: ['Table', '表格'], 'two-columns': ['Two columns', '两栏'], 'value-tiles': ['Value tiles', '参数卡片'] },
  Header: { 'mega-menu': ['Mega menu', '大型菜单'], transparent: ['Transparent', '透明背景'], 'with-search': ['With search', '带搜索框'] },
  DownloadList: { list: ['List', '列表'], cards: ['Cards', '卡片'], gated: ['List with inquiry', '列表加询盘'] },
  ComparisonTable: { products: ['Equal columns', '各列等宽'], 'us-vs-others': ['Our column set off', '突出我方一列'] },
  FactoryGallery: {
    grid: ['One below another', '逐张排列'],
    masonry: ['Masonry', '瀑布流'],
    carousel: ['Carousel', '轮播'],
    'before-after': ['In pairs', '两两对照'],
  },
  TradeShows: { list: ['List', '列表'], 'next-up': ['First show large', '首场放大'] },
  InquiryCart: { drawer: ['Stacked', '上下排列'], page: ['List beside form', '清单在旁'] },
  ArticleList: {
    'card-grid': ['Card grid', '卡片网格'],
    featured: ['First one large', '首篇放大'],
    list: ['List', '列表'],
    article: ['Reading column', '单栏阅读'],
  },
  TeamGrid: { grid: ['Grid', '网格'], 'sales-contacts': ['Contact cards', '联系人名片'], 'leader-quote': ['Leader quote', '负责人寄语'] },
  StaticMap: { 'map-card': ['Stacked', '上下排列'], offices: ['Address beside map', '地址在旁'] },
  OemProcess: { numbered: ['Numbered', '编号列表'], vertical: ['Timeline', '竖向时间线'], cards: ['Cards', '卡片'], arrows: ['Arrows', '箭头流程'] },
  ChatLauncher: { launchers: ['Banner', '横幅'], floating: ['Floating', '悬浮'], 'inline-card': ['Narrow card', '窄卡片'] },
}

/** 变体的本地化标题、说明与缩略图类型（未登记变体安全回退到通用示意图） */
export function variantDisplayMeta(blockType: string, variant: string, locale: EditorLocale): VariantMeta {
  const key = variant === 'split' && blockType === 'Header' ? 'bar-split' : variant
  if (key === 'bar-split') {
    return {
      label: locale === 'zh-CN' ? '两端分散 · Split' : 'Split',
      description: locale === 'zh-CN' ? '左右分散导航布局' : 'Split header layout',
      previewKind: 'bar-split',
    }
  }
  const own = LOOK_NAMES[blockType]?.[variant]
  if (own) {
    const label = own[locale === 'zh-CN' ? 1 : 0]
    return { label, description: label, previewKind: VARIANT_META[variant]?.previewKind ?? 'generic' }
  }
  const hit = VARIANT_META[variant]
  if (hit) return { label: hit[locale].label, description: hit[locale].description, previewKind: hit.previewKind }
  return {
    label: variant,
    description: locale === 'zh-CN' ? `${blockType} 样式变体` : `${blockType} style variant`,
    previewKind: 'generic',
  }
}

function VariantThumbnail({ kind, active }: { kind: VariantPreviewKind; active: boolean }): ReactElement {
  const accent = active ? 'var(--color-brand, #4f46e5)' : 'var(--color-ink-muted)'
  const soft = active ? 'var(--color-brand-soft)' : 'var(--color-surface-muted)'
  const muted = 'var(--color-line-strong)'
  return (
    <svg aria-hidden="true" viewBox="0 0 120 56" width="100%" height="56" style={{ display: 'block', borderRadius: 4, background: 'var(--color-canvas)' }}>
      {kind === 'hero-full-bleed' ? (
        <>
          <rect x="4" y="4" width="112" height="48" rx="4" fill={accent} opacity="0.9" />
          <rect x="14" y="16" width="54" height="6" rx="2" fill="var(--color-surface)" />
          <rect x="14" y="26" width="38" height="4" rx="2" fill="var(--color-surface)" opacity="0.7" />
          <rect x="14" y="36" width="24" height="8" rx="3" fill="var(--color-surface)" />
        </>
      ) : kind === 'hero-split' ? (
        <>
          <rect x="8" y="14" width="44" height="6" rx="2" fill={accent} />
          <rect x="8" y="24" width="36" height="4" rx="2" fill={muted} />
          <rect x="8" y="34" width="22" height="8" rx="3" fill={accent} />
          <rect x="62" y="8" width="50" height="40" rx="4" fill={soft} stroke={accent} strokeWidth="1.2" />
        </>
      ) : kind === 'hero-boxed' ? (
        <>
          <rect x="14" y="7" width="92" height="42" rx="6" fill="var(--color-surface)" stroke={accent} strokeWidth="1.2" />
          <rect x="24" y="16" width="48" height="6" rx="2" fill={accent} />
          <rect x="24" y="26" width="66" height="4" rx="2" fill={muted} />
          <rect x="24" y="35" width="24" height="7" rx="3" fill={accent} />
        </>
      ) : kind === 'grid-image-top' ? (
        [8, 44, 80].map((x) => (
          <g key={x}>
            <rect x={x} y="6" width="32" height="44" rx="4" fill="var(--color-surface)" stroke={muted} strokeWidth="1" />
            <rect x={x + 3} y="9" width="26" height="20" rx="2" fill={soft} />
            <rect x={x + 3} y="33" width="20" height="4" rx="1.5" fill={accent} />
            <rect x={x + 3} y="40" width="14" height="3" rx="1.5" fill={muted} />
          </g>
        ))
      ) : kind === 'grid-side-by-side' ? (
        [7, 31].map((y) => (
          <g key={y}>
            <rect x="8" y={y} width="104" height="19" rx="4" fill="var(--color-surface)" stroke={muted} strokeWidth="1" />
            <rect x="11" y={y + 3} width="26" height="13" rx="2" fill={soft} />
            <rect x="42" y={y + 5} width="40" height="4" rx="1.5" fill={accent} />
            <rect x="42" y={y + 11} width="54" height="3" rx="1.5" fill={muted} />
          </g>
        ))
      ) : kind === 'grid-overlay' ? (
        [8, 63].map((x) => (
          <g key={x}>
            <rect x={x} y="6" width="49" height="44" rx="4" fill={soft} stroke={accent} strokeWidth="1" />
            <rect x={x} y="34" width="49" height="16" rx="4" fill={accent} opacity="0.85" />
            <rect x={x + 6} y="40" width="28" height="4" rx="1.5" fill="var(--color-surface)" />
          </g>
        ))
      ) : kind === 'bar-centered' ? (
        <>
          <rect x="44" y="10" width="32" height="6" rx="2" fill={accent} />
          <rect x="24" y="24" width="72" height="4" rx="2" fill={muted} />
          <rect x="48" y="34" width="24" height="8" rx="3" fill={soft} stroke={accent} strokeWidth="1" />
        </>
      ) : kind === 'footer-columns' ? (
        <>
          <rect x="6" y="8" width="108" height="40" rx="4" fill={soft} />
          {[12, 42, 72, 94].map((x) => (
            <g key={x}>
              <rect x={x} y="14" width="16" height="4" rx="1" fill={accent} />
              <rect x={x} y="22" width="14" height="3" rx="1" fill={muted} />
              <rect x={x} y="29" width="12" height="3" rx="1" fill={muted} />
            </g>
          ))}
        </>
      ) : (
        <>
          <rect x="8" y="12" width="104" height="32" rx="4" fill={soft} stroke={accent} strokeWidth="1" />
          <rect x="16" y="21" width="44" height="5" rx="2" fill={accent} />
          <rect x="16" y="30" width="68" height="4" rx="2" fill={muted} />
        </>
      )}
    </svg>
  )
}

export interface VariantPickerProps {
  blockType: string
  locale: EditorLocale
  value: unknown
  options: readonly { label: string; value: unknown }[]
  onChange: (value: string) => void
  readOnly?: boolean
}

export function VariantPicker({ blockType, locale, value, options, onChange, readOnly }: VariantPickerProps): ReactElement {
  const current = typeof value === 'string' ? value : ''
  const hint = locale === 'zh-CN' ? `样式 · ${options.length} 种（点一下即换，文字图片保留）` : `Styles · ${options.length} options (content preserved)`

  return (
    <fieldset
      data-variant-picker="true"
      data-block-type={blockType}
      style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <legend style={{ fontSize: 12, fontWeight: 400, color: 'var(--color-ink-muted)', marginBottom: 6, padding: 0 }}>{hint}</legend>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
        {options.map((opt) => {
          const val = String(opt.value)
          const selected = val === current
          const meta = variantDisplayMeta(blockType, val, locale)
          return (
            <button
              key={val}
              type="button"
              disabled={readOnly}
              aria-pressed={selected}
              data-variant-option={val}
              onClick={() => onChange(val)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: 6,
                padding: 6,
                borderRadius: 6,
                border: selected ? '2px solid var(--color-brand, #4f46e5)' : '1px solid var(--color-line)',
                background: selected ? 'var(--color-brand-soft)' : 'var(--color-surface)',
                color: selected ? 'var(--color-brand, #4f46e5)' : 'var(--color-ink-muted)',
                cursor: readOnly ? 'not-allowed' : 'pointer',
                textAlign: 'left',
                fontSize: 12,
                fontWeight: selected ? 600 : 400,
                lineHeight: 1.35,
              }}
            >
              <VariantThumbnail kind={meta.previewKind} active={selected} />
              <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{meta.label}</span>
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}
