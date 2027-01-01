// C1-04 预置行业主题库：lighting 3 套 + small_appliance 3 套（均满足 WCAG 2.2 AA 4.5:1 对比度且同行业任意两套 layoutDistance >= 2）。
// C1-TPL-T03-T10-THEMES：另加 Figma 模板 T03–T10 的 8 个行业各 1 套（machinery、furniture、textiles、auto_parts、packaging、electronics、building_materials、beauty_personal_care）。

import { type Theme, themeSchema } from '@platform/sitespec'
import { DEMO_THEMES } from './builtin-demo-themes.ts'

const RAW_THEMES: readonly Theme[] = [
  {
    id: 'lighting-studio',
    version: 1,
    name: { 'zh-CN': '照明工作室', en: 'Lighting Studio' },
    industry: 'lighting',
    tokens: {
      color: {
        primary: '#0b4f8a',
        onPrimary: '#ffffff',
        accent: '#8a3b0b',
        onAccent: '#ffffff',
        background: '#ffffff',
        surface: '#f4f6f8',
        text: '#141a21',
        textMuted: '#4a5568',
        border: '#cbd5e1',
      },
      font: {
        heading: 'inter',
        body: 'system',
        baseSize: 16,
        scale: 1.25,
        headingWeight: 700,
      },
      radius: { sm: 4, md: 8, lg: 16 },
      spacing: { unit: 8, section: 'normal', container: 1200 },
      shadow: 'soft',
    },
    layout: {
      header: 'classic',
      hero: 'full-bleed',
      productCard: 'image-top',
      footer: 'columns',
    },
    blockVariants: {
      Hero: 'full-bleed',
      ProductGrid: 'image-top',
    },
  },
  {
    id: 'lighting-architectural',
    version: 1,
    name: { 'zh-CN': '建筑光影', en: 'Architectural Light' },
    industry: 'lighting',
    tokens: {
      color: {
        primary: '#1f2937',
        onPrimary: '#ffffff',
        accent: '#7c2d12',
        onAccent: '#ffffff',
        background: '#fafaf9',
        surface: '#f0efec',
        text: '#1c1917',
        textMuted: '#57534e',
        border: '#d6d3d1',
      },
      font: {
        heading: 'noto-serif',
        body: 'source-sans',
        baseSize: 17,
        scale: 1.3,
        headingWeight: 600,
      },
      radius: { sm: 0, md: 2, lg: 6 },
      spacing: { unit: 6, section: 'spacious', container: 1320 },
      shadow: 'none',
    },
    layout: {
      header: 'centered',
      hero: 'split',
      productCard: 'side-by-side',
      footer: 'compact',
    },
    blockVariants: {
      Hero: 'split',
      ProductGrid: 'side-by-side',
    },
  },
  {
    id: 'lighting-industrial',
    version: 1,
    name: { 'zh-CN': '工业强光', en: 'Industrial High-Bay' },
    industry: 'lighting',
    tokens: {
      color: {
        primary: '#f59e0b',
        onPrimary: '#111827',
        accent: '#38bdf8',
        onAccent: '#0f172a',
        background: '#0f172a',
        surface: '#1e293b',
        text: '#f8fafc',
        textMuted: '#cbd5e1',
        border: '#334155',
      },
      font: {
        heading: 'ibm-plex-sans',
        body: 'ibm-plex-sans',
        baseSize: 16,
        scale: 1.2,
        headingWeight: 800,
      },
      radius: { sm: 2, md: 4, lg: 8 },
      spacing: { unit: 4, section: 'compact', container: 1280 },
      shadow: 'strong',
    },
    layout: {
      header: 'split',
      hero: 'boxed',
      productCard: 'overlay',
      footer: 'centered',
    },
    blockVariants: {
      Hero: 'boxed',
      ProductGrid: 'overlay',
    },
  },
  {
    id: 'appliance-minimal',
    version: 1,
    name: { 'zh-CN': '极简家电', en: 'Minimal Appliance' },
    industry: 'small_appliance',
    tokens: {
      color: {
        primary: '#0f766e',
        onPrimary: '#ffffff',
        accent: '#1d4ed8',
        onAccent: '#ffffff',
        background: '#ffffff',
        surface: '#f1f5f9',
        text: '#0f172a',
        textMuted: '#475569',
        border: '#cbd5e1',
      },
      font: {
        heading: 'manrope',
        body: 'inter',
        baseSize: 16,
        scale: 1.25,
        headingWeight: 700,
      },
      radius: { sm: 6, md: 12, lg: 20 },
      spacing: { unit: 8, section: 'spacious', container: 1200 },
      shadow: 'soft',
    },
    layout: {
      header: 'classic',
      hero: 'full-bleed',
      productCard: 'image-top',
      footer: 'columns',
    },
    blockVariants: {
      Hero: 'full-bleed',
      ProductGrid: 'image-top',
    },
  },
  {
    id: 'appliance-warmhome',
    version: 1,
    name: { 'zh-CN': '暖居厨电', en: 'Warm Kitchen' },
    industry: 'small_appliance',
    tokens: {
      color: {
        primary: '#9a3412',
        onPrimary: '#ffffff',
        accent: '#3f6212',
        onAccent: '#ffffff',
        background: '#fffdf9',
        surface: '#f7f1e8',
        text: '#292018',
        textMuted: '#5c4d3f',
        border: '#dfd3c3',
      },
      font: {
        heading: 'noto-sans',
        body: 'noto-sans',
        baseSize: 16,
        scale: 1.2,
        headingWeight: 600,
      },
      radius: { sm: 8, md: 16, lg: 24 },
      spacing: { unit: 6, section: 'normal', container: 1140 },
      shadow: 'soft',
    },
    layout: {
      header: 'centered',
      hero: 'split',
      productCard: 'side-by-side',
      footer: 'compact',
    },
    blockVariants: {
      Hero: 'split',
      ProductGrid: 'side-by-side',
    },
  },
  {
    id: 'appliance-precision',
    version: 1,
    name: { 'zh-CN': '精密智造', en: 'Precision Engineering' },
    industry: 'small_appliance',
    tokens: {
      color: {
        primary: '#1e3a8a',
        onPrimary: '#ffffff',
        accent: '#b91c1c',
        onAccent: '#ffffff',
        background: '#f8fafc',
        surface: '#e2e8f0',
        text: '#0f172a',
        textMuted: '#334155',
        border: '#94a3b8',
      },
      font: {
        heading: 'ibm-plex-sans',
        body: 'source-sans',
        baseSize: 15,
        scale: 1.33,
        headingWeight: 700,
      },
      radius: { sm: 2, md: 6, lg: 10 },
      spacing: { unit: 4, section: 'compact', container: 1360 },
      shadow: 'strong',
    },
    layout: {
      header: 'split',
      hero: 'boxed',
      productCard: 'overlay',
      footer: 'centered',
    },
    blockVariants: {
      Hero: 'boxed',
      ProductGrid: 'overlay',
    },
  },
]

// ---- C1-TPL-T03-T10-THEMES：Figma 112:254 模板 T03–T10（主题变量集 96:254 的 Midnight/Warm/Ruby/Studio/Forest 模式）。
// 颜色取自各模板首页实际填充与描边；字体按买家站标准用 Inter；版式由首页 Header/Hero/Products/Footer 样式经
// builtin-site-templates.ts 的 FIGMA_LAYOUT_MAP 归并到 themeSchema 已有枚举。每个新行业目前只有 1 套主题，单独放在 TEMPLATE_THEMES。

type Palette = Theme['tokens']['color']

/** Figma Site Theme 模式的颜色（同一模式在不同行业模板里取值一致） */
const FIGMA_MODES = {
  Midnight: {
    primary: '#38bdf8',
    onPrimary: '#0b1120',
    accent: '#f1f5f9',
    onAccent: '#0b1120',
    background: '#0b1120',
    surface: '#131c31',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    border: '#1f2a44',
  },
  Warm: {
    primary: '#9a3412',
    onPrimary: '#ffffff',
    accent: '#1c1917',
    onAccent: '#faf7f2',
    background: '#faf7f2',
    surface: '#f2ece3',
    text: '#1c1917',
    textMuted: '#57534e',
    border: '#e7ded2',
  },
  Ruby: {
    primary: '#9d2b55',
    onPrimary: '#ffffff',
    accent: '#2a1a20',
    onAccent: '#fbf2f4',
    background: '#fffdfb',
    surface: '#f8f1ef',
    text: '#2a1a20',
    textMuted: '#6e5a61',
    border: '#ebdde0',
  },
  Studio: {
    primary: '#0b4f8a',
    onPrimary: '#ffffff',
    accent: '#0f172a',
    onAccent: '#f8fafc',
    background: '#ffffff',
    surface: '#f4f6f8',
    text: '#0f172a',
    textMuted: '#475569',
    border: '#e2e8f0',
  },
  Forest: {
    primary: '#1f6f4a',
    onPrimary: '#ffffff',
    accent: '#0f2a1d',
    onAccent: '#f1f7f2',
    background: '#ffffff',
    surface: '#f3f6f2',
    text: '#14221a',
    textMuted: '#55645a',
    border: '#dce5dd',
  },
} as const satisfies Record<string, Palette>

/** 设计稿卡片圆角（md）：Midnight 12、Warm 2、Ruby 16、Studio 8、Forest 6 */
const FIGMA_RADIUS = {
  Midnight: { sm: 6, md: 12, lg: 20 },
  Warm: { sm: 2, md: 2, lg: 2 },
  Ruby: { sm: 8, md: 16, lg: 20 },
  Studio: { sm: 4, md: 8, lg: 16 },
  Forest: { sm: 3, md: 6, lg: 12 },
} as const satisfies Record<keyof typeof FIGMA_MODES, Theme['tokens']['radius']>

interface FigmaThemeSpec {
  id: string
  industry: string
  zh: string
  en: string
  mode: keyof typeof FIGMA_MODES
  /** 设计稿首页有投影（DROP_SHADOW）时为 soft，否则 none */
  shadow: Theme['tokens']['shadow']
  layout: Theme['layout']
}

const FIGMA_THEME_SPECS: readonly FigmaThemeSpec[] = [
  {
    id: 'machinery-midnight',
    industry: 'machinery',
    zh: '机械 · 午夜',
    en: 'Machinery Midnight',
    mode: 'Midnight',
    shadow: 'none',
    layout: { header: 'classic', hero: 'split', productCard: 'side-by-side', footer: 'centered' },
  },
  {
    id: 'furniture-warm',
    industry: 'furniture',
    zh: '家居 · 暖砂',
    en: 'Furniture Warm',
    mode: 'Warm',
    shadow: 'soft',
    layout: { header: 'classic', hero: 'split', productCard: 'image-top', footer: 'columns' },
  },
  {
    id: 'textiles-ruby',
    industry: 'textiles',
    zh: '纺织 · 宝石红',
    en: 'Textiles Ruby',
    mode: 'Ruby',
    shadow: 'none',
    layout: { header: 'classic', hero: 'split', productCard: 'image-top', footer: 'compact' },
  },
  {
    id: 'auto-parts-studio',
    industry: 'auto_parts',
    zh: '汽配 · 工作室',
    en: 'Auto Parts Studio',
    mode: 'Studio',
    shadow: 'none',
    layout: { header: 'centered', hero: 'full-bleed', productCard: 'overlay', footer: 'centered' },
  },
  {
    id: 'packaging-forest',
    industry: 'packaging',
    zh: '包装 · 森林',
    en: 'Packaging Forest',
    mode: 'Forest',
    shadow: 'none',
    layout: { header: 'split', hero: 'full-bleed', productCard: 'side-by-side', footer: 'columns' },
  },
  {
    id: 'electronics-midnight',
    industry: 'electronics',
    zh: '电子 · 午夜',
    en: 'Electronics Midnight',
    mode: 'Midnight',
    shadow: 'none',
    layout: { header: 'classic', hero: 'boxed', productCard: 'image-top', footer: 'compact' },
  },
  {
    id: 'building-warm',
    industry: 'building_materials',
    zh: '建材 · 暖砂',
    en: 'Building Warm',
    mode: 'Warm',
    shadow: 'none',
    layout: { header: 'classic', hero: 'split', productCard: 'image-top', footer: 'centered' },
  },
  {
    id: 'beauty-ruby',
    industry: 'beauty_personal_care',
    zh: '美妆 · 宝石红',
    en: 'Beauty Ruby',
    mode: 'Ruby',
    shadow: 'soft',
    layout: { header: 'classic', hero: 'split', productCard: 'overlay', footer: 'columns' },
  },
]

function figmaTemplateThemes(): Theme[] {
  return FIGMA_THEME_SPECS.map((s) => ({
    id: s.id,
    version: 1,
    name: { 'zh-CN': s.zh, en: s.en },
    industry: s.industry,
    tokens: {
      color: { ...FIGMA_MODES[s.mode] },
      font: { heading: 'inter', body: 'inter', baseSize: 16, scale: 1.25, headingWeight: 700 },
      radius: { ...FIGMA_RADIUS[s.mode] },
      spacing: { unit: 8, section: 'normal', container: 1200 },
      shadow: s.shadow,
    },
    layout: { ...s.layout },
    blockVariants: { Hero: s.layout.hero, ProductGrid: s.layout.productCard },
  }))
}

export const BUILTIN_THEMES: readonly Theme[] = Object.freeze(RAW_THEMES.map((t) => Object.freeze(themeSchema.parse(t))))

/** Figma T03–T10 的 8 套行业主题。BUILTIN_THEMES 保持原 6 套不变（已锁定测试要求），新主题单独导出 */
export const TEMPLATE_THEMES: readonly Theme[] = Object.freeze(figmaTemplateThemes().map((t) => Object.freeze(themeSchema.parse(t))))

/** 全部内置主题：原 6 套 + T03–T10 的 8 套，id 全局唯一 */
export const ALL_BUILTIN_THEMES: readonly Theme[] = Object.freeze([...BUILTIN_THEMES, ...TEMPLATE_THEMES])

export function getThemesForIndustry(industry: string): readonly Theme[] {
  return ALL_BUILTIN_THEMES.filter((t) => t.industry === industry)
}

/** A theme a site can carry: one of the fourteen, or that of a demo (demo1 to demo20). */
export function getBuiltinThemeById(id: string): Theme | undefined {
  return ALL_BUILTIN_THEMES.find((t) => t.id === id) ?? DEMO_THEMES.find((t) => t.id === id)
}
