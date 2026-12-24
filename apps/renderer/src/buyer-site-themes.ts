// BUYER-SITE-TEMPLATES-SLICE · 三套行业视觉主题预设（对齐 Figma 20:56 / 20:2628 / 17:2 & 312:119950）
// 与 390px 手机端粘性底部询盘栏（BM/T01）及阿拉伯语 RTL 逻辑属性样式生成器。
// 注意：本模块独立于 builtin-themes.ts 与 compiler.ts，绝不改动既有 6 套主题与视觉基线哈希。

export type BuyerThemePresetId = 'warm-architectural' | 'midnight-technical' | 'industrial-catalog'

export interface BuyerThemeColors {
  readonly bg: string
  readonly surface: string
  readonly surfaceAlt: string
  readonly text: string
  readonly textMuted: string
  readonly primary: string
  readonly onPrimary: string
  readonly primaryHover: string
  readonly accent: string
  readonly onAccent: string
  readonly border: string
  readonly success: string
  readonly successBg: string
  readonly warning: string
  readonly warningBg: string
  readonly danger: string
  readonly dangerBg: string
  readonly badgeBg: string
  readonly badgeText: string
}

export const DEFAULT_HEADING_FONT_SCALE = 1.25
export const MIN_HEADING_FONT_SCALE = 1.1
export const MAX_HEADING_FONT_SCALE = 1.5
export const DEFAULT_BASE_FONT_SIZE_PX = 16

export interface HeadingFontSizes {
  readonly baseSizePx: number
  readonly scale: number
  readonly h1Px: number
  readonly h2Px: number
  readonly h3Px: number
  readonly h4Px: number
}

function roundPx(value: number): number {
  return Math.round(value * 10000) / 10000
}

/**
 * 解析并校验主题标题字号比例（对齐 packages/sitespec/src/theme.ts 区间 [1.1, 1.5]）。
 * 非法、缺失、非有限数或越界值均安全回退到 DEFAULT_HEADING_FONT_SCALE (1.25)。
 */
export function resolveHeadingFontScale(rawScale: unknown): number {
  if (typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale >= MIN_HEADING_FONT_SCALE && rawScale <= MAX_HEADING_FONT_SCALE) {
    return rawScale
  }
  return DEFAULT_HEADING_FONT_SCALE
}

/**
 * 按主题基准字号与字号比例计算 H1..H4 严格单调递减的像素字号阶梯。
 */
export function computeHeadingFontSizes(baseSizePx: number, rawScale: unknown): HeadingFontSizes {
  const safeBase = typeof baseSizePx === 'number' && Number.isFinite(baseSizePx) && baseSizePx > 0 ? baseSizePx : DEFAULT_BASE_FONT_SIZE_PX
  const scale = resolveHeadingFontScale(rawScale)
  return Object.freeze({
    baseSizePx: safeBase,
    scale,
    h1Px: roundPx(safeBase * scale ** 3),
    h2Px: roundPx(safeBase * scale ** 2),
    h3Px: roundPx(safeBase * scale),
    h4Px: roundPx(safeBase),
  })
}

export interface BuyerThemePreset {
  readonly id: BuyerThemePresetId
  readonly figmaNodeId: string
  readonly baseThemeId: string
  readonly industry: 'lighting' | 'small_appliance' | 'industrial'
  readonly name: Readonly<{ 'zh-CN': string; 'zh-TW': string; en: string; ar: string }>
  readonly colors: BuyerThemeColors
  readonly font: Readonly<{
    heading: string
    body: string
    mono: string
    baseSizePx: number
    scale: number
    headingWeight: number
  }>
  readonly radii: Readonly<{ sm: number; md: number; lg: number; pill: number }>
  readonly darkMode: boolean
}

const WARM_ARCHITECTURAL: BuyerThemePreset = Object.freeze({
  id: 'warm-architectural',
  figmaNodeId: '20:56',
  baseThemeId: 'lighting-architectural',
  industry: 'lighting',
  name: Object.freeze({
    'zh-CN': '暖韵建筑光影',
    'zh-TW': '暖韻建築光影',
    en: 'Warm Architectural',
    ar: 'العمارة الدافئة',
  }),
  colors: Object.freeze({
    bg: '#fffdfa',
    surface: '#f3eee5',
    surfaceAlt: '#e7ebdd',
    text: '#29271f',
    textMuted: '#696355',
    primary: '#80552d',
    onPrimary: '#ffffff',
    primaryHover: '#6a4422',
    accent: '#46572d',
    onAccent: '#ffffff',
    border: '#e6ddcf',
    success: '#059669',
    successBg: '#ecfdf5',
    warning: '#b45309',
    warningBg: '#fffbeb',
    danger: '#b91c1c',
    dangerBg: '#fef2f2',
    badgeBg: '#e7ebdd',
    badgeText: '#29271f',
  }),
  font: Object.freeze({
    heading: '"DM Serif Display", "Noto Serif TC", "Noto Serif", Georgia, serif',
    body: '"Noto Sans SC", "Noto Sans TC", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    baseSizePx: 16,
    scale: 1.3,
    headingWeight: 600,
  }),
  radii: Object.freeze({ sm: 2, md: 8, lg: 12, pill: 999 }),
  darkMode: false,
})

const MIDNIGHT_TECHNICAL: BuyerThemePreset = Object.freeze({
  id: 'midnight-technical',
  figmaNodeId: '20:2628',
  baseThemeId: 'lighting-industrial',
  industry: 'lighting',
  name: Object.freeze({
    'zh-CN': '暗夜精密工程',
    'zh-TW': '暗夜精密工程',
    en: 'Midnight Technical',
    ar: 'التقنية الليلية',
  }),
  colors: Object.freeze({
    bg: '#060d17',
    surface: '#0a1321',
    surfaceAlt: '#111e30',
    text: '#f1f5fc',
    textMuted: '#a8b9d0',
    primary: '#75b6ff',
    onPrimary: '#060d17',
    primaryHover: '#9ac9ff',
    accent: '#8fe2b9',
    onAccent: '#060d17',
    border: '#1e324a',
    success: '#34d399',
    successBg: '#0c2920',
    warning: '#fbbf24',
    warningBg: '#2c1e07',
    danger: '#f87171',
    dangerBg: '#321216',
    badgeBg: '#173b34',
    badgeText: '#8fe2b9',
  }),
  font: Object.freeze({
    heading: '"Inter", "Noto Sans SC", "Noto Sans TC", system-ui, -apple-system, sans-serif',
    body: '"Inter", "Noto Sans SC", "Noto Sans TC", system-ui, -apple-system, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    baseSizePx: 16,
    scale: 1.2,
    headingWeight: 600,
  }),
  radii: Object.freeze({ sm: 8, md: 12, lg: 16, pill: 999 }),
  darkMode: true,
})

const INDUSTRIAL_CATALOG: BuyerThemePreset = Object.freeze({
  id: 'industrial-catalog',
  figmaNodeId: '17:2',
  baseThemeId: 'lighting-studio',
  industry: 'industrial',
  name: Object.freeze({
    'zh-CN': '工业目录标准',
    'zh-TW': '工業目錄標準',
    en: 'Industrial Catalog',
    ar: 'الكتالوج الصناعي',
  }),
  colors: Object.freeze({
    bg: '#ffffff',
    surface: '#f8fafc',
    surfaceAlt: '#f1f5f9',
    text: '#0f172a',
    textMuted: '#475569',
    primary: '#4f46e5',
    onPrimary: '#ffffff',
    primaryHover: '#4338ca',
    accent: '#047857',
    onAccent: '#ffffff',
    border: '#cbd5e1',
    success: '#059669',
    successBg: '#ecfdf5',
    warning: '#b45309',
    warningBg: '#fffbeb',
    danger: '#b91c1c',
    dangerBg: '#fef2f2',
    badgeBg: '#eef2ff',
    badgeText: '#4338ca',
  }),
  font: Object.freeze({
    heading: '"Inter", "Noto Sans SC", "Noto Sans TC", system-ui, -apple-system, sans-serif',
    body: '"Inter", "Noto Sans SC", "Noto Sans TC", system-ui, -apple-system, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    baseSizePx: 16,
    scale: 1.25,
    headingWeight: 700,
  }),
  radii: Object.freeze({ sm: 8, md: 12, lg: 16, pill: 999 }),
  darkMode: false,
})

export const BUYER_THEME_PRESETS: Readonly<Record<BuyerThemePresetId, BuyerThemePreset>> = Object.freeze({
  'warm-architectural': WARM_ARCHITECTURAL,
  'midnight-technical': MIDNIGHT_TECHNICAL,
  'industrial-catalog': INDUSTRIAL_CATALOG,
})

export function getBuyerThemePreset(id: BuyerThemePresetId): BuyerThemePreset {
  return BUYER_THEME_PRESETS[id]
}

export function listBuyerThemePresets(): readonly BuyerThemePreset[] {
  return [WARM_ARCHITECTURAL, MIDNIGHT_TECHNICAL, INDUSTRIAL_CATALOG]
}

/**
 * 构建完整买家端主题 CSS：
 * - 零外链（无 @import / url(https://...)）
 * - 全面采用 CSS 逻辑属性（margin-inline / padding-inline / inset-inline / border-inline-start），原生支持 dir="rtl"
 * - 遵循 MWG css-layout / responsive-design / form-factor-adaptation：@container、clamp() 流体字阶、>=44px 触控目标、safe-area-inset
 * - 完整 prefers-reduced-motion: reduce 降级
 */
export function buildBuyerThemeCss(presetId: BuyerThemePresetId, options?: { readonly includeStickyMobileBar?: boolean; readonly fontScale?: number }): string {
  const preset = getBuyerThemePreset(presetId)
  const c = preset.colors
  const r = preset.radii
  const includeSticky = options?.includeStickyMobileBar ?? true
  const rawScale = options !== undefined && 'fontScale' in options ? options.fontScale : preset.font.scale
  const headingSizes = computeHeadingFontSizes(preset.font.baseSizePx, rawScale)

  const lines: string[] = [
    `:root {`,
    `  --bt-bg: ${c.bg};`,
    `  --bt-surface: ${c.surface};`,
    `  --bt-surface-alt: ${c.surfaceAlt};`,
    `  --bt-text: ${c.text};`,
    `  --bt-text-muted: ${c.textMuted};`,
    `  --bt-primary: ${c.primary};`,
    `  --bt-on-primary: ${c.onPrimary};`,
    `  --bt-primary-hover: ${c.primaryHover};`,
    `  --bt-accent: ${c.accent};`,
    `  --bt-on-accent: ${c.onAccent};`,
    `  --bt-border: ${c.border};`,
    `  --bt-success: ${c.success};`,
    `  --bt-success-text: ${preset.darkMode ? c.success : '#047857'};`,
    `  --bt-success-bg: ${c.successBg};`,
    `  --bt-warning: ${c.warning};`,
    `  --bt-warning-bg: ${c.warningBg};`,
    `  --bt-danger: ${c.danger};`,
    `  --bt-danger-bg: ${c.dangerBg};`,
    `  --bt-badge-bg: ${c.badgeBg};`,
    `  --bt-badge-text: ${c.badgeText};`,
    `  --bt-font-heading: ${preset.font.heading};`,
    `  --bt-font-body: ${preset.font.body};`,
    `  --bt-font-mono: ${preset.font.mono};`,
    `  --bt-font-size: ${headingSizes.baseSizePx}px;`,
    `  --bt-font-scale: ${headingSizes.scale};`,
    `  --font-size-h1: ${headingSizes.h1Px}px;`,
    `  --font-size-h2: ${headingSizes.h2Px}px;`,
    `  --font-size-h3: ${headingSizes.h3Px}px;`,
    `  --bt-heading-weight: ${preset.font.headingWeight};`,
    `  --bt-radius-sm: ${r.sm}px;`,
    `  --bt-radius-md: ${r.md}px;`,
    `  --bt-radius-lg: ${r.lg}px;`,
    `  --bt-radius-pill: ${r.pill}px;`,
    `  --bt-container-max: 1280px;`,
    `  --bt-target-min: 44px;`,
    `  color-scheme: ${preset.darkMode ? 'dark' : 'light'};`,
    `}`,
    `*, *::before, *::after { box-sizing: border-box; }`,
    `html { scroll-behavior: smooth; }`,
    `body {`,
    `  margin: 0;`,
    `  min-block-size: 100dvb;`,
    `  font-family: var(--bt-font-body);`,
    `  font-size: var(--bt-font-size);`,
    `  line-height: 1.6;`,
    `  text-align: start;`,
    `  color: var(--bt-text);`,
    `  background: var(--bt-bg);`,
    `  overflow-wrap: anywhere;`,
    `}`,
    `h1, h2, h3, h4 {`,
    `  font-family: var(--bt-font-heading);`,
    `  font-weight: var(--bt-heading-weight);`,
    `  line-height: 1.25;`,
    `  margin-block: 0 0.75rem;`,
    `  text-wrap: balance;`,
    `}`,
    `h1 { font-size: var(--font-size-h1); }`,
    `h2 { font-size: var(--font-size-h2); }`,
    `h3 { font-size: var(--font-size-h3); }`,
    `p, li { text-wrap: pretty; }`,
    `img, svg { max-inline-size: 100%; block-size: auto; display: block; }`,
    `a { color: var(--bt-primary); }`,
    `:focus-visible { outline: 2px solid var(--bt-primary); outline-offset: 2px; }`,
    `.bt-btn-primary:focus-visible { outline-color: var(--bt-text); }`,
    `code, .bt-mono { font-family: var(--bt-font-mono); }`,
    `.bt-skip-link {`,
    `  position: absolute;`,
    `  inset-inline-start: 0.75rem;`,
    `  inset-block-start: -100px;`,
    `  background: var(--bt-primary);`,
    `  color: var(--bt-on-primary);`,
    `  padding-block: 0.5rem;`,
    `  padding-inline: 1rem;`,
    `  border-radius: var(--bt-radius-sm);`,
    `  z-index: 60;`,
    `}`,
    `.bt-skip-link:focus { inset-block-start: 0.75rem; }`,
    `.bt-container {`,
    `  inline-size: 100%;`,
    `  max-inline-size: var(--bt-container-max);`,
    `  margin-inline: auto;`,
    `  padding-inline: 1rem;`,
    `}`,
    `.bt-shell { container: buyer-page / inline-size; }`,
    `.bt-header {`,
    `  background: var(--bt-surface);`,
    `  border-block-end: 1px solid var(--bt-border);`,
    `  padding-block: 0.85rem;`,
    `}`,
    `.bt-header-inner {`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  align-items: center;`,
    `  justify-content: space-between;`,
    `  gap: 0.75rem 1rem;`,
    `}`,
    `.bt-brand {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  gap: 0.5rem;`,
    `  font-family: var(--bt-font-heading);`,
    `  font-size: 1.125rem;`,
    `  font-weight: 700;`,
    `  color: var(--bt-text);`,
    `  text-decoration: none;`,
    `  min-block-size: var(--bt-target-min);`,
    `}`,
    `.bt-nav-list {`,
    `  list-style: none;`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  align-items: center;`,
    `  gap: 0.35rem 0.75rem;`,
    `  margin: 0;`,
    `  padding: 0;`,
    `}`,
    `.bt-nav-list a {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  min-block-size: var(--bt-target-min);`,
    `  padding-inline: 0.5rem;`,
    `  color: var(--bt-text);`,
    `  text-decoration: none;`,
    `  font-size: 0.925rem;`,
    `  font-weight: 500;`,
    `  border-radius: var(--bt-radius-sm);`,
    `}`,
    `.bt-nav-list a[aria-current="page"] {`,
    `  background: var(--bt-badge-bg);`,
    `  color: var(--bt-badge-text);`,
    `  font-weight: 700;`,
    `}`,
    `.bt-header-actions {`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  align-items: center;`,
    `  gap: 0.5rem;`,
    `  margin-inline-start: auto;`,
    `}`,
    `.bt-lang-switch {`,
    `  display: inline-flex;`,
    `  flex-wrap: wrap;`,
    `  gap: 0.25rem;`,
    `}`,
    `.bt-lang-pill {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  justify-content: center;`,
    `  min-block-size: var(--bt-target-min);`,
    `  min-inline-size: var(--bt-target-min);`,
    `  padding-inline: 0.65rem;`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-pill);`,
    `  font-size: 0.8rem;`,
    `  color: var(--bt-text-muted);`,
    `  text-decoration: none;`,
    `}`,
    `.bt-lang-pill[aria-current="true"] {`,
    `  background: var(--bt-primary);`,
    `  border-color: var(--bt-primary);`,
    `  color: var(--bt-on-primary);`,
    `  font-weight: 600;`,
    `}`,
    `.bt-main { padding-block: 1.75rem 3rem; }`,
    `.bt-section { margin-block-end: 1.75rem; }`,
    `.bt-page-head {`,
    `  background: var(--bt-surface);`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-lg);`,
    `  padding-block: 1.25rem;`,
    `  padding-inline: 1.25rem;`,
    `  margin-block-end: 1.5rem;`,
    `}`,
    `.bt-eyebrow {`,
    `  font-size: 0.8rem;`,
    `  font-weight: 700;`,
    `  letter-spacing: 0.04em;`,
    `  text-transform: uppercase;`,
    `  color: var(--bt-primary);`,
    `  margin-block: 0 0.35rem;`,
    `}`,
    `.bt-subtitle { margin-block: 0; color: var(--bt-text-muted); max-inline-size: 68ch; }`,
    `.bt-layout-2col {`,
    `  display: grid;`,
    `  grid-template-columns: minmax(0, 1fr);`,
    `  gap: 1.25rem;`,
    `  align-items: start;`,
    `}`,
    `.bt-layout-sidebar {`,
    `  display: grid;`,
    `  grid-template-columns: minmax(0, 1fr);`,
    `  gap: 1.25rem;`,
    `  align-items: start;`,
    `}`,
    `@container buyer-page (inline-size >= 56rem) {`,
    `  .bt-layout-2col { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }`,
    `  .bt-layout-sidebar { grid-template-columns: minmax(15rem, 18rem) minmax(0, 1fr); }`,
    `}`,
    `.bt-grid {`,
    `  display: grid;`,
    `  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15.5rem), 1fr));`,
    `  gap: 1rem;`,
    `}`,
    `.bt-grid-2 {`,
    `  display: grid;`,
    `  grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr));`,
    `  gap: 1rem;`,
    `}`,
    `.bt-card {`,
    `  min-inline-size: 0;`,
    `  background: var(--bt-surface);`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-md);`,
    `  padding-block: 1.15rem;`,
    `  padding-inline: 1.15rem;`,
    `}`,
    `.bt-card-elevated { background: var(--bt-bg); }`,
    `.bt-badge {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  gap: 0.35rem;`,
    `  padding-block: 0.25rem;`,
    `  padding-inline: 0.65rem;`,
    `  border-radius: var(--bt-radius-pill);`,
    `  font-size: 0.8rem;`,
    `  font-weight: 600;`,
    `  background: var(--bt-badge-bg);`,
    `  color: var(--bt-badge-text);`,
    `}`,
    `.bt-badge-success { background: var(--bt-success-bg); color: var(--bt-success-text); border: 1px solid var(--bt-success); }`,
    `.bt-badge-warning { background: var(--bt-warning-bg); color: var(--bt-warning); border: 1px solid var(--bt-warning); }`,
    `.bt-badge-danger { background: var(--bt-danger-bg); color: var(--bt-danger); border: 1px solid var(--bt-danger); }`,
    `.bt-alert {`,
    `  border-inline-start: 4px solid var(--bt-primary);`,
    `  background: var(--bt-surface-alt);`,
    `  padding-block: 0.9rem;`,
    `  padding-inline: 1rem;`,
    `  border-radius: var(--bt-radius-sm);`,
    `  margin-block: 1rem;`,
    `}`,
    `.bt-alert-danger { border-inline-start-color: var(--bt-danger); background: var(--bt-danger-bg); color: var(--bt-danger); }`,
    `.bt-alert-success { border-inline-start-color: var(--bt-success); background: var(--bt-success-bg); }`,
    `.bt-alert-warning { border-inline-start-color: var(--bt-warning); background: var(--bt-warning-bg); }`,
    `.bt-btn {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  justify-content: center;`,
    `  gap: 0.45rem;`,
    `  min-block-size: var(--bt-target-min);`,
    `  min-inline-size: var(--bt-target-min);`,
    `  padding-block: 0.6rem;`,
    `  padding-inline: 1.15rem;`,
    `  border-radius: var(--bt-radius-md);`,
    `  border: 1px solid transparent;`,
    `  font-family: inherit;`,
    `  font-size: 0.95rem;`,
    `  font-weight: 600;`,
    `  text-decoration: none;`,
    `  cursor: pointer;`,
    `  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;`,
    `}`,
    `.bt-btn-primary { background: var(--bt-primary); color: var(--bt-on-primary); }`,
    `.bt-btn-primary:hover { background: var(--bt-primary-hover); }`,
    `.bt-btn-secondary { background: var(--bt-bg); color: var(--bt-text); border-color: var(--bt-border); }`,
    `.bt-btn-accent { background: var(--bt-accent); color: var(--bt-on-accent); }`,
    `.bt-btn-danger { background: var(--bt-danger); color: #ffffff; }`,
    `.bt-btn-block { inline-size: 100%; }`,
    `.bt-actions { display: flex; flex-wrap: wrap; gap: 0.65rem; align-items: center; margin-block-start: 1rem; }`,
    `.bt-field { display: flex; flex-direction: column; gap: 0.35rem; margin-block-end: 0.9rem; min-inline-size: 0; }`,
    `.bt-field label { font-size: 0.9rem; font-weight: 600; color: var(--bt-text); }`,
    `.bt-field input, .bt-field select, .bt-field textarea {`,
    `  inline-size: 100%;`,
    `  min-block-size: var(--bt-target-min);`,
    `  padding-block: 0.55rem;`,
    `  padding-inline: 0.75rem;`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-sm);`,
    `  background: var(--bt-bg);`,
    `  color: var(--bt-text);`,
    `  font-family: inherit;`,
    `  font-size: 0.95rem;`,
    `}`,
    `.bt-field-hint { font-size: 0.82rem; color: var(--bt-text-muted); margin: 0; }`,
    `.bt-radio-card {`,
    `  display: flex;`,
    `  align-items: flex-start;`,
    `  gap: 0.75rem;`,
    `  padding-block: 0.9rem;`,
    `  padding-inline: 1rem;`,
    `  min-block-size: var(--bt-target-min);`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-md);`,
    `  background: var(--bt-bg);`,
    `  margin-block-end: 0.75rem;`,
    `  cursor: pointer;`,
    `}`,
    `.bt-radio-card input[type="radio"] { margin-block-start: 0.25rem; inline-size: 1.15rem; block-size: 1.15rem; flex: 0 0 auto; }`,
    `.bt-table-wrap { inline-size: 100%; max-inline-size: 100%; overflow-x: auto; }`,
    `.bt-table { inline-size: 100%; border-collapse: collapse; font-size: 0.92rem; }`,
    `.bt-table th, .bt-table td {`,
    `  border-block-end: 1px solid var(--bt-border);`,
    `  padding-block: 0.65rem;`,
    `  padding-inline: 0.75rem;`,
    `  text-align: start;`,
    `  vertical-align: top;`,
    `  overflow-wrap: anywhere;`,
    `}`,
    `.bt-table th { background: var(--bt-surface-alt); font-weight: 700; white-space: nowrap; }`,
    `.bt-kv-list { display: grid; gap: 0.6rem; margin: 0; padding: 0; }`,
    `.bt-kv-row {`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  justify-content: space-between;`,
    `  gap: 0.35rem 1rem;`,
    `  padding-block-end: 0.6rem;`,
    `  border-block-end: 1px solid var(--bt-border);`,
    `}`,
    `.bt-kv-row dt { color: var(--bt-text-muted); font-size: 0.88rem; }`,
    `.bt-kv-row dd { margin: 0; font-weight: 600; text-align: end; }`,
    `.bt-kpi-value { font-family: var(--bt-font-heading); font-size: clamp(1.4rem, 1.1rem + 1.2vw, 2rem); font-weight: 700; margin-block: 0 0.25rem; }`,
    `.bt-tree, .bt-tree ul { list-style: none; margin: 0; padding-inline-start: 0.9rem; }`,
    `.bt-tree { padding-inline-start: 0; }`,
    `.bt-tree li { margin-block: 0.35rem; }`,
    `.bt-chip-row { display: flex; flex-wrap: wrap; gap: 0.45rem; margin-block: 0.5rem; }`,
    `.bt-chip {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  justify-content: center;`,
    `  min-block-size: var(--bt-target-min);`,
    `  min-inline-size: var(--bt-target-min);`,
    `  padding-inline: 0.85rem;`,
    `  border-radius: var(--bt-radius-pill);`,
    `  border: 1px solid var(--bt-border);`,
    `  background: var(--bt-bg);`,
    `  color: var(--bt-text);`,
    `  font-size: 0.85rem;`,
    `  cursor: pointer;`,
    `}`,
    `.bt-chip[aria-pressed="true"] { background: var(--bt-primary); color: var(--bt-on-primary); border-color: var(--bt-primary); }`,
    `.bt-details {`,
    `  border: 1px solid var(--bt-border);`,
    `  border-radius: var(--bt-radius-md);`,
    `  background: var(--bt-surface);`,
    `  padding-block: 0.65rem;`,
    `  padding-inline: 1rem;`,
    `  margin-block-end: 0.65rem;`,
    `}`,
    `.bt-details summary {`,
    `  cursor: pointer;`,
    `  font-weight: 600;`,
    `  min-block-size: var(--bt-target-min);`,
    `  display: flex;`,
    `  align-items: center;`,
    `}`,
    `.bt-steps {`,
    `  list-style: none;`,
    `  display: flex;`,
    `  flex-wrap: wrap;`,
    `  gap: 0.5rem;`,
    `  margin-block: 0 1rem;`,
    `  margin-inline: 0;`,
    `  padding: 0;`,
    `}`,
    `.bt-step {`,
    `  display: inline-flex;`,
    `  align-items: center;`,
    `  gap: 0.35rem;`,
    `  padding-block: 0.35rem;`,
    `  padding-inline: 0.75rem;`,
    `  border-radius: var(--bt-radius-pill);`,
    `  border: 1px solid var(--bt-border);`,
    `  font-size: 0.85rem;`,
    `  background: var(--bt-surface);`,
    `}`,
    `.bt-step-active { border-color: var(--bt-primary); background: var(--bt-badge-bg); color: var(--bt-badge-text); font-weight: 700; }`,
    `.bt-step-done { border-color: var(--bt-success); background: var(--bt-success-bg); color: var(--bt-success-text); font-weight: 600; }`,
    `.bt-footer {`,
    `  background: var(--bt-surface);`,
    `  border-block-start: 1px solid var(--bt-border);`,
    `  padding-block: 1.75rem;`,
    `  color: var(--bt-text-muted);`,
    `  font-size: 0.88rem;`,
    `}`,
    `.bt-footer-inner { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem 1.25rem; }`,
    `.bt-footer-links { display: flex; flex-wrap: wrap; gap: 0.75rem 1rem; }`,
    `.bt-footer a { color: var(--bt-text); text-decoration: none; }`,
  ]

  if (includeSticky) {
    lines.push(
      `.bt-mobile-sticky-bar {`,
      `  display: none;`,
      `}`,
      `@media (max-width: 48rem) {`,
      `  body { padding-block-end: calc(5.5rem + env(safe-area-inset-bottom, 0px)); }`,
      `  .bt-table th { white-space: normal; overflow-wrap: normal; }`,
      `  .bt-mobile-sticky-bar {`,
      `    display: flex;`,
      `    align-items: center;`,
      `    gap: 0.5rem;`,
      `    position: fixed;`,
      `    inset-inline: 0;`,
      `    inset-block-end: 0;`,
      `    z-index: 40;`,
      `    background: var(--bt-surface);`,
      `    border-block-start: 1px solid var(--bt-border);`,
      `    padding-block-start: 0.65rem;`,
      `    padding-block-end: max(0.75rem, env(safe-area-inset-bottom, 0px));`,
      `    padding-inline-start: max(0.75rem, env(safe-area-inset-left, 0px));`,
      `    padding-inline-end: max(0.75rem, env(safe-area-inset-right, 0px));`,
      `  }`,
      `  .bt-mobile-sticky-bar .bt-btn { flex: 1 1 0; min-block-size: 44px; padding-inline: 0.65rem; font-size: 0.88rem; }`,
      `}`,
    )
  }

  lines.push(
    `@media (prefers-reduced-motion: reduce) {`,
    `  html { scroll-behavior: auto; }`,
    `  *, *::before, *::after {`,
    `    animation: none !important;`,
    `    transition: none !important;`,
    `  }`,
    `}`,
  )

  return lines.join('\n')
}
