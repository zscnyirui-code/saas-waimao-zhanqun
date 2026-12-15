// C1-TPL-T03-T10-THEMES 独立验收测试（J2-03）：T03–T10 八个行业内置主题与 8 页模板组合。
// 期望值直接抄自 Figma 文件 7mr9fvY1SlHWP3QUu2ndvK 页 112:254（REST API 读出的模板标题、首页 Header/Hero/Products/Footer 样式与配色），
// 测试只核对：主题能被行业选到、通过 themeSchema 与 WCAG 4.5:1、版式与设计稿样式一致、8 页区块全部落在已有区块类型上、
// 换上新主题后静态编译产物确实使用新主题颜色；BUILTIN_THEMES 仍只有既有 6 套（已锁定测试要求），新主题在 TEMPLATE_THEMES。

import type { Theme } from '@platform/sitespec'
import { checkContrast, themeSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { ALL_BUILTIN_THEMES, BUILTIN_THEMES, getBuiltinThemeById, getThemesForIndustry, TEMPLATE_THEMES } from '../src/builtin-themes.ts'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../src/extended-blocks.ts'
import { createStaticSiteRenderer } from '../src/index.ts'

type SiteTemplatesModule = typeof import('../src/builtin-site-templates.ts')
const loadTemplates = (): Promise<SiteTemplatesModule> => import('../src/builtin-site-templates.ts')

/** Figma 112:254 的模板标题与首页样式（T03–T10） */
const FIGMA = [
  {
    id: 'T03',
    industry: 'machinery',
    zh: '工业机械',
    en: 'Machinery',
    mode: 'Midnight',
    label: '113:1917',
    home: '113:1918',
    themeId: 'machinery-midnight',
    header: 'With Search',
    hero: 'Stats',
    products: 'Featured',
    footer: 'Centered',
    primary: '#38bdf8',
    background: '#0b1120',
    surface: '#131c31',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    border: '#1f2a44',
    radius: 12,
  },
  {
    id: 'T04',
    industry: 'furniture',
    zh: '家具家居',
    en: 'Furniture',
    mode: 'Warm',
    label: '113:3681',
    home: '113:3682',
    themeId: 'furniture-warm',
    header: 'With Search',
    hero: 'Form',
    products: 'Grid',
    footer: 'Columns',
    primary: '#9a3412',
    background: '#faf7f2',
    surface: '#f2ece3',
    text: '#1c1917',
    textMuted: '#57534e',
    border: '#e7ded2',
    radius: 2,
  },
  {
    id: 'T05',
    industry: 'textiles',
    zh: '纺织服装',
    en: 'Textiles',
    mode: 'Ruby',
    label: '114:5321',
    home: '114:5322',
    themeId: 'textiles-ruby',
    header: 'Classic',
    hero: 'Split',
    products: 'Spec Cards',
    footer: 'Compact',
    primary: '#9d2b55',
    background: '#fffdfb',
    surface: '#f8f1ef',
    text: '#2a1a20',
    textMuted: '#6e5a61',
    border: '#ebdde0',
    radius: 16,
  },
  {
    id: 'T06',
    industry: 'auto_parts',
    zh: '汽车配件',
    en: 'Auto Parts',
    mode: 'Studio',
    label: '114:7003',
    home: '114:7004',
    themeId: 'auto-parts-studio',
    header: 'Centered',
    hero: 'Full-bleed',
    products: 'Overlay',
    footer: 'Centered',
    primary: '#0b4f8a',
    background: '#ffffff',
    surface: '#f4f6f8',
    text: '#0f172a',
    textMuted: '#475569',
    border: '#e2e8f0',
    radius: 8,
  },
  {
    id: 'T07',
    industry: 'packaging',
    zh: '包装材料',
    en: 'Packaging',
    mode: 'Forest',
    label: '114:8593',
    home: '114:8594',
    themeId: 'packaging-forest',
    header: 'Split',
    hero: 'Centered',
    products: 'Featured',
    footer: 'Columns',
    primary: '#1f6f4a',
    background: '#ffffff',
    surface: '#f3f6f2',
    text: '#14221a',
    textMuted: '#55645a',
    border: '#dce5dd',
    radius: 6,
  },
  {
    id: 'T08',
    industry: 'electronics',
    zh: '消费电子',
    en: 'Electronics',
    mode: 'Midnight',
    label: '115:254',
    home: '115:255',
    themeId: 'electronics-midnight',
    header: 'With Search',
    hero: 'Boxed',
    products: 'Grid',
    footer: 'Compact',
    primary: '#38bdf8',
    background: '#0b1120',
    surface: '#131c31',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    border: '#1f2a44',
    radius: 12,
  },
  {
    id: 'T09',
    industry: 'building_materials',
    zh: '建材五金',
    en: 'Building Materials',
    mode: 'Warm',
    label: '115:2117',
    home: '115:2118',
    themeId: 'building-warm',
    header: 'With Search',
    hero: 'Stats',
    products: 'Spec Cards',
    footer: 'Centered',
    primary: '#9a3412',
    background: '#faf7f2',
    surface: '#f2ece3',
    text: '#1c1917',
    textMuted: '#57534e',
    border: '#e7ded2',
    radius: 2,
  },
  {
    id: 'T10',
    industry: 'beauty_personal_care',
    zh: '美妆个护',
    en: 'Beauty & Personal Care',
    mode: 'Ruby',
    label: '115:3749',
    home: '115:3750',
    themeId: 'beauty-ruby',
    header: 'Classic',
    hero: 'Form',
    products: 'Overlay',
    footer: 'Columns',
    primary: '#9d2b55',
    background: '#fffdfb',
    surface: '#f8f1ef',
    text: '#2a1a20',
    textMuted: '#6e5a61',
    border: '#ebdde0',
    radius: 16,
  },
] as const

const ORIGINAL_SIX = ['lighting-studio', 'lighting-architectural', 'lighting-industrial', 'appliance-minimal', 'appliance-warmhome', 'appliance-precision']
const PAGE_KINDS = ['home', 'products', 'product', 'factory', 'oem', 'certifications', 'resources', 'contact']

function themeById(id: string): Theme {
  const theme = getBuiltinThemeById(id)
  if (!theme) throw new Error(`missing builtin theme ${id}`)
  return theme
}

describe('C1-TPL-T03-T10-THEMES 内置主题：T03–T10 八个行业', () => {
  it('BUILTIN_THEMES 仍是既有 6 套；新增 8 套在 TEMPLATE_THEMES，ALL_BUILTIN_THEMES 合并后 id 全局唯一', () => {
    expect(BUILTIN_THEMES.map((t) => t.id)).toEqual(ORIGINAL_SIX)
    expect(TEMPLATE_THEMES.map((t) => t.id)).toEqual(FIGMA.map((f) => f.themeId))
    expect(ALL_BUILTIN_THEMES.map((t) => t.id)).toEqual([...ORIGINAL_SIX, ...FIGMA.map((f) => f.themeId)])
    expect(new Set(ALL_BUILTIN_THEMES.map((t) => t.id)).size).toBe(ALL_BUILTIN_THEMES.length)
    expect(getThemesForIndustry('lighting').map((t) => t.id)).toEqual(['lighting-studio', 'lighting-architectural', 'lighting-industrial'])
    expect(getBuiltinThemeById('no-such-theme')).toBeUndefined()
  })

  it.each(FIGMA)('$id $zh：按行业键 $industry 能选到主题，通过 themeSchema 与 WCAG 2.2 AA 4.5:1', (f) => {
    const themes = getThemesForIndustry(f.industry)
    expect(themes.map((t) => t.id)).toEqual([f.themeId])
    const theme = themeById(f.themeId)
    expect(themeSchema.parse(theme).id).toBe(f.themeId)
    expect(theme.industry).toBe(f.industry)
    expect(theme.name.en).toContain(f.mode)
    expect(checkContrast(theme.tokens), `contrast failure in ${f.themeId}`).toEqual([])
    expect(Object.isFrozen(theme)).toBe(true)
  })

  it.each(FIGMA)('$id 配色取自 Figma $mode 模式：主色/底色/卡片/正文/次要文字/描边/圆角', (f) => {
    const { color, radius, font } = themeById(f.themeId).tokens
    expect(color.primary).toBe(f.primary)
    expect(color.background).toBe(f.background)
    expect(color.surface).toBe(f.surface)
    expect(color.text).toBe(f.text)
    expect(color.textMuted).toBe(f.textMuted)
    expect(color.border).toBe(f.border)
    expect(radius.md).toBe(f.radius)
    // 买家站文字一律 Inter（DESIGN-STANDARD-UNIFY：买家站 Site Theme + Inter）
    expect(font.heading).toBe('inter')
    expect(font.body).toBe('inter')
  })

  it.each(FIGMA)('$id 版式按 Figma 首页样式映射到已有枚举（Header $header / Hero $hero / Products $products / Footer $footer）', async (f) => {
    const { FIGMA_LAYOUT_MAP } = await loadTemplates()
    const theme = themeById(f.themeId)
    expect(theme.layout).toEqual({
      header: FIGMA_LAYOUT_MAP.header[f.header],
      hero: FIGMA_LAYOUT_MAP.hero[f.hero],
      productCard: FIGMA_LAYOUT_MAP.productCard[f.products],
      footer: FIGMA_LAYOUT_MAP.footer[f.footer],
    })
    expect(theme.blockVariants.Hero).toBe(theme.layout.hero)
    expect(theme.blockVariants.ProductGrid).toBe(theme.layout.productCard)
  })

  it('同一 Figma 主题模式的两个行业（Midnight/Warm/Ruby）配色一致但版式不同', () => {
    for (const [a, b] of [
      ['machinery-midnight', 'electronics-midnight'],
      ['furniture-warm', 'building-warm'],
      ['textiles-ruby', 'beauty-ruby'],
    ] as const) {
      const left = themeById(a)
      const right = themeById(b)
      expect(left.tokens.color).toEqual(right.tokens.color)
      expect(left.layout).not.toEqual(right.layout)
    }
  })
})

describe('C1-TPL-T03-T10-THEMES 模板：8 页区块组合只用已有区块', () => {
  it('登记 T03–T10 共 8 个模板，行业、名称、Figma 节点与主题一一对应', async () => {
    const { BUILTIN_SITE_TEMPLATES, getSiteTemplate, getSiteTemplateTheme, getSiteTemplatesForIndustry } = await loadTemplates()
    expect(BUILTIN_SITE_TEMPLATES.map((t) => t.id)).toEqual(FIGMA.map((f) => f.id))
    for (const f of FIGMA) {
      const tpl = getSiteTemplate(f.id)
      expect(tpl).toBeDefined()
      if (!tpl) continue
      expect(tpl.industry).toBe(f.industry)
      expect(tpl.name).toEqual({ 'zh-CN': f.zh, en: f.en })
      expect(tpl.figmaThemeMode).toBe(f.mode)
      expect(tpl.figmaLabelNodeId).toBe(f.label)
      expect(tpl.themeId).toBe(f.themeId)
      expect(getSiteTemplateTheme(tpl).id).toBe(f.themeId)
      expect(getSiteTemplatesForIndustry(f.industry).map((t) => t.id)).toEqual([f.id])
    }
    expect(getSiteTemplate('T99')).toBeUndefined()
    expect(getSiteTemplatesForIndustry('lighting')).toEqual([])
  })

  it('每个模板正好 8 页、顺序固定，首页节点与 Figma 一致', async () => {
    const { BUILTIN_SITE_TEMPLATES } = await loadTemplates()
    for (const tpl of BUILTIN_SITE_TEMPLATES) {
      expect(tpl.pages.map((p) => p.kind)).toEqual(PAGE_KINDS)
      expect(new Set(tpl.pages.map((p) => p.figmaNodeId)).size).toBe(8)
      for (const p of tpl.pages) expect(p.figmaNodeId).toMatch(/^\d+:\d+$/)
      expect(tpl.pages[0]?.figmaNodeId).toBe(FIGMA.find((f) => f.id === tpl.id)?.home)
    }
  })

  it('首页 Header/Hero/Products/Footer 的 Figma 样式与主题版式来源一致', async () => {
    const { BUILTIN_SITE_TEMPLATES } = await loadTemplates()
    for (const tpl of BUILTIN_SITE_TEMPLATES) {
      const f = FIGMA.find((x) => x.id === tpl.id)
      const home = tpl.pages[0]
      if (!f || !home) throw new Error(`missing ${tpl.id}`)
      const style = (name: string) => home.blocks.find((b) => b.figma === name)?.figmaStyle
      expect([style('Header'), style('Hero'), style('Products'), style('Footer')]).toEqual([f.header, f.hero, f.products, f.footer])
    }
  })

  it('全部区块映射到渲染器已有区块类型；唯一未落代码的是 Chat（D5 站内 AI 客服）', async () => {
    const { BUILTIN_SITE_TEMPLATES } = await loadTemplates()
    const unmapped = new Set<string>()
    let total = 0
    for (const tpl of BUILTIN_SITE_TEMPLATES) {
      for (const p of tpl.pages) {
        for (const b of p.blocks) {
          total += 1
          if (b.blockType === null) unmapped.add(b.figma)
          else expect(FULL_BLOCK_REGISTRY.has(b.blockType), `${tpl.id}/${p.kind}: ${b.figma}/${b.figmaStyle} → ${b.blockType}`).toBe(true)
        }
      }
    }
    expect(total).toBeGreaterThan(8 * 8 * 8)
    expect([...unmapped]).toEqual(['Chat'])
  })

  it('每页以 Header 开头、以 Footer 结尾（首页 Announcement 在 Header 之前），且包含询盘入口', async () => {
    const { BUILTIN_SITE_TEMPLATES } = await loadTemplates()
    const inquiryTypes = new Set(['InquiryForm', 'InquiryBar', 'CtaBanner', 'WhatsAppButton', 'ContactForm', 'Consult'])
    for (const tpl of BUILTIN_SITE_TEMPLATES) {
      for (const p of tpl.pages) {
        const types = p.blocks.map((b) => b.blockType)
        const body = p.kind === 'home' ? types.slice(1) : types
        if (p.kind === 'home') expect(types[0]).toBe('Announcement')
        expect(body[0], `${tpl.id}/${p.kind}`).toBe('Header')
        expect(types.at(-1), `${tpl.id}/${p.kind}`).toBe('Footer')
        expect(types.filter((t) => t === 'Footer')).toHaveLength(1)
        if (p.kind !== 'resources')
          expect(
            types.some((t) => t !== null && inquiryTypes.has(t)),
            `${tpl.id}/${p.kind} inquiry`,
          ).toBe(true)
      }
    }
  })

  it('未登记的 Figma 组件直接报错，不静默映射', async () => {
    const { resolveFigmaBlockType } = await loadTemplates()
    expect(resolveFigmaBlockType('Trust', 'Logos')).toBe('CustomerLogos')
    expect(resolveFigmaBlockType('Trust', 'Certificates')).toBe('CertificateWall')
    expect(resolveFigmaBlockType('Inquiry', 'RFQ Steps')).toBe('InquiryForm')
    expect(resolveFigmaBlockType('Chat', 'Launchers')).toBeNull()
    expect(() => resolveFigmaBlockType('Hologram', 'Default')).toThrow(/unmapped Figma block/)
  })
})

describe('C1-TPL-T03-T10-THEMES 静态编译：换上新主题后产物使用新主题颜色', () => {
  it.each(FIGMA)('$id 用 $themeId 编译演示站点，CSS 变量带出 Figma 主色与底色', (f) => {
    const theme = themeById(f.themeId)
    const input = buildDemoCompileInput()
    const site = { ...input.site, settings: { ...input.site.settings, theme: { id: theme.id } } }
    const artifact = createStaticSiteRenderer().compileStaticSiteRelease({ ...input, site, theme })
    const css = Object.entries(artifact.files)
      .filter(([path]) => path.endsWith('.css') || path.endsWith('.html'))
      .map(([, file]) => String(file.content))
      .join('\n')
    expect(css).toContain(`--color-primary: ${f.primary};`)
    expect(css).toContain(`--color-bg: ${f.background};`)
    expect(css).toContain(`--color-border: ${f.border};`)
    expect(artifact.files['index.html']?.content).toContain('<html')
  })
})
