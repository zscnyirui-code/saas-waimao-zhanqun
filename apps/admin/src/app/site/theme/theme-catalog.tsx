import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import type { Theme } from '@platform/sitespec'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

export type ThemeCatalogLocale = 'zh-CN' | 'en'

const INDUSTRY_LABELS: Readonly<Record<string, { 'zh-CN': string; en: string }>> = {
  lighting: { 'zh-CN': '照明灯具', en: 'Lighting' },
  small_appliance: { 'zh-CN': '小家电', en: 'Small Appliances' },
  machinery: { 'zh-CN': '工业机械', en: 'Industrial Machinery' },
  furniture: { 'zh-CN': '家居家具', en: 'Furniture' },
  textiles: { 'zh-CN': '纺织服饰', en: 'Textiles & Apparel' },
  auto_parts: { 'zh-CN': '汽车配件', en: 'Auto Parts' },
  packaging: { 'zh-CN': '包装制品', en: 'Packaging' },
  electronics: { 'zh-CN': '电子电气', en: 'Electronics' },
  building_materials: { 'zh-CN': '建筑建材', en: 'Building Materials' },
  beauty_personal_care: { 'zh-CN': '美妆个护', en: 'Beauty & Personal Care' },
}

const MODE_LABELS: Readonly<Record<string, { 'zh-CN': string; en: string }>> = {
  midnight: { 'zh-CN': 'Midnight 午夜深色', en: 'Midnight Dark' },
  warm: { 'zh-CN': 'Warm 暖砂明快', en: 'Warm Sand' },
  ruby: { 'zh-CN': 'Ruby 宝石红', en: 'Ruby Editorial' },
  studio: { 'zh-CN': 'Studio 工作室', en: 'Studio Clean' },
  forest: { 'zh-CN': 'Forest 森林绿', en: 'Forest Natural' },
  architectural: { 'zh-CN': 'Architectural 建筑画廊', en: 'Architectural Gallery' },
  industrial: { 'zh-CN': 'Industrial 工业深色', en: 'Industrial Dark' },
  clean: { 'zh-CN': 'Clean 极简目录', en: 'Clean Catalog' },
  pro: { 'zh-CN': 'Pro 工程规格', en: 'Pro Technical' },
}

const LAYOUT_LABELS: Readonly<Record<string, { 'zh-CN': string; en: string }>> = {
  'full-bleed': { 'zh-CN': '通栏首屏', en: 'Full-bleed hero' },
  split: { 'zh-CN': '左右分栏首屏', en: 'Split hero' },
  boxed: { 'zh-CN': '居中盒式首屏', en: 'Boxed hero' },
  'image-top': { 'zh-CN': '上图下文卡片', en: 'Image-top cards' },
  'side-by-side': { 'zh-CN': '图文并列卡片', en: 'Side-by-side cards' },
  overlay: { 'zh-CN': '压图标题卡片', en: 'Overlay cards' },
}

function themeModeLabel(theme: Theme, locale: ThemeCatalogLocale): string {
  const suffix = theme.id.split('-').at(-1) ?? ''
  const matched = MODE_LABELS[suffix]
  if (matched) return matched[locale]
  return theme.layout.hero === 'boxed' ? (locale === 'zh-CN' ? '工程规格模式' : 'Technical Mode') : locale === 'zh-CN' ? '标准品牌模式' : 'Standard Mode'
}

function industryLabel(industry: string, locale: ThemeCatalogLocale): string {
  return INDUSTRY_LABELS[industry]?.[locale] ?? industry
}

function layoutSummary(theme: Theme, locale: ThemeCatalogLocale): string {
  const hero = LAYOUT_LABELS[theme.layout.hero]?.[locale] ?? theme.layout.hero
  const card = LAYOUT_LABELS[theme.layout.productCard]?.[locale] ?? theme.layout.productCard
  const container = `${theme.tokens.spacing.container}px`
  return locale === 'zh-CN' ? `${hero} · ${card} · 容器 ${container}` : `${hero} · ${card} · ${container} container`
}

export function ThemeCatalog({ locale, openEditorLabel }: { locale: ThemeCatalogLocale; openEditorLabel: string }) {
  const zh = locale === 'zh-CN'
  const heading = zh ? `全部 ${ALL_BUILTIN_THEMES.length} 套内置行业主题` : `All ${ALL_BUILTIN_THEMES.length} Built-in Industry Themes`
  const subnote = zh
    ? '涵盖照明、小家电、工业机械、家居、纺织、汽配、包装、电子、建材与美妆个护，每套主题均通过 WCAG 2.2 AA 对比度校验。'
    : 'Covers lighting, small appliances, industrial machinery, furniture, textiles, auto parts, packaging, electronics, building materials, and beauty—every theme passes WCAG 2.2 AA contrast.'

  return (
    <section aria-labelledby="builtin-themes-heading" className="min-w-0 space-y-4">
      <div className="min-w-0 space-y-1">
        <h2 id="builtin-themes-heading" className="type-h2 text-ink">
          {heading}
        </h2>
        <p className="type-body text-ink-muted">{subnote}</p>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {ALL_BUILTIN_THEMES.map((theme) => {
          const name = theme.name[locale] ?? theme.name.en ?? theme.id
          const industry = industryLabel(theme.industry, locale)
          const mode = themeModeLabel(theme, locale)
          const c = theme.tokens.color
          return (
            <article
              key={theme.id}
              data-theme-id={theme.id}
              data-theme-industry={theme.industry}
              className="flex min-w-0 flex-col justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="min-w-0 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex max-w-full truncate rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{industry}</span>
                  <span className="inline-flex max-w-full truncate rounded-full border border-line bg-canvas px-2.5 py-0.5 text-xs text-ink-muted">{mode}</span>
                </div>

                <div className="min-w-0 space-y-1">
                  <h3 className="type-h3 break-words text-ink">{name}</h3>
                  <p className="break-words text-xs leading-relaxed text-ink-muted">{layoutSummary(theme, locale)}</p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="sr-only">{zh ? `${name} 主题色板` : `${name} color palette`}</span>
                  <span
                    className="size-6 shrink-0 rounded-full border border-line"
                    style={{ backgroundColor: c.background }}
                    title={zh ? '背景色' : 'Background'}
                  />
                  <span
                    className="size-6 shrink-0 rounded-full border border-line"
                    style={{ backgroundColor: c.surface }}
                    title={zh ? '卡片底色' : 'Surface'}
                  />
                  <span
                    className="size-6 shrink-0 rounded-full border border-line"
                    style={{ backgroundColor: c.primary }}
                    title={zh ? '品牌主色' : 'Primary'}
                  />
                  <span className="size-6 shrink-0 rounded-full border border-line" style={{ backgroundColor: c.accent }} title={zh ? '强调色' : 'Accent'} />
                  <span className="ml-auto truncate font-mono text-[11px] text-ink-muted">{theme.id}</span>
                </div>
              </div>

              <Button asChild variant="outline" className="min-h-11 w-full">
                <Link href="/editor">{openEditorLabel}</Link>
              </Button>
            </article>
          )
        })}
      </div>
    </section>
  )
}
