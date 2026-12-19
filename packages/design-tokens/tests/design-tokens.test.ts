// DS-DESIGN-TOKENS-PKG 验收测试（J2-03 先写并锁定）：
// 对齐 docs/engineering/DESIGN-STANDARD-UNIFY-2026-12-11.md（Tokens v2 · 01 Slate Daylight）
// 与 docs/engineering/frontend-ui-launch-2026-12-14/DISPATCH-2026-12-15.md §4。
// 覆盖：
//   1. packages/design-tokens 包结构与导出契约，导出全部 37 个 Tokens v2 语义令牌声明（TS 常量 + CSS 变量，零硬编码漂移）；
//   2. apps/admin、apps/www、apps/ops 三端 globals.css 与 package.json 均接入 @platform/design-tokens 单一来源，
//      不再重复维护 --color-* 等硬编码令牌定义，三端有效色值与 Tokens v2 基线零漂移；
//   3. 关键前景色/背景色对比度满足 WCAG 2.1 AA（正文 >= 4.5:1，次要大字/控件 >= 3:1）及语义完整度校验。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(PKG_ROOT, '../..')

const readRepo = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8')
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) throw new Error(`Unsupported hex color: ${hex}`)
  return [Number.parseInt(clean.slice(0, 2), 16), Number.parseInt(clean.slice(2, 4), 16), Number.parseInt(clean.slice(4, 6), 16)]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexToRgb(hex).map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0)
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function extractCssDecls(css: string): Array<[string, string]> {
  const decls: Array<[string, string]> = []
  for (const line of stripComments(css).split('\n')) {
    const m = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/.exec(line)
    if (m?.[1] && m[2]) decls.push([m[1], m[2].trim()])
  }
  return decls
}

describe('DS-DESIGN-TOKENS-PKG · 包结构与 37 个 Tokens v2 声明导出契约', () => {
  it('package.json 为 private ESM 工作区包并导出主入口与 tokens.css', () => {
    const pkg = JSON.parse(readRepo('packages/design-tokens/package.json')) as {
      name?: string
      private?: boolean
      type?: string
      exports?: Record<string, string>
    }
    expect(pkg.name).toBe('@platform/design-tokens')
    expect(pkg.private).toBe(true)
    expect(pkg.type).toBe('module')
    expect(pkg.exports?.['.']).toBe('./src/index.ts')
    expect(pkg.exports?.['./tokens.css']).toBe('./src/tokens.css')
    expect(existsSync(resolve(PKG_ROOT, 'src/tokens.css'))).toBe(true)
    expect(existsSync(resolve(PKG_ROOT, 'src/tokens.ts'))).toBe(true)
    expect(existsSync(resolve(PKG_ROOT, 'src/index.ts'))).toBe(true)
  })

  it('TS 常量与 src/tokens.css 均包含全部 37 个 Tokens v2 声明且值一一对应零漂移', async () => {
    const mod = await import('../src/index.ts')
    const css = readRepo('packages/design-tokens/src/tokens.css')
    const cssDecls = extractCssDecls(css)

    expect(cssDecls.length).toBe(37)
    expect(mod.TOKEN_DECLARATION_COUNT).toBe(37)
    expect(Object.keys(mod.THEME_TOKENS).length).toBe(35)
    expect(mod.RESPONSIVE_TARGET_SIZE_TOKENS).toEqual({
      default: '24px',
      coarsePointer: '44px',
    })

    // 逐项核对 @theme 的 35 个变量与 TS 单一来源一致
    const themeMap = new Map<string, string>()
    for (const [k, v] of cssDecls) {
      if (k !== '--target-size') themeMap.set(k, v)
    }
    expect(themeMap.size).toBe(35)
    for (const [name, value] of Object.entries(mod.THEME_TOKENS)) {
      expect(themeMap.get(name), `tokens.css 与 THEME_TOKENS 不一致: ${name}`).toBe(value)
    }

    // 核对 responsive --target-size 的 2 条声明
    const targetSizes = cssDecls.filter(([k]) => k === '--target-size').map(([, v]) => v)
    expect(targetSizes).toEqual(['24px', '44px'])

    // 核对 01 Slate Daylight 基线关键色值未被篡改
    expect(mod.COLOR_TOKENS['--color-canvas']).toBe('#f8fafc')
    expect(mod.COLOR_TOKENS['--color-surface']).toBe('#ffffff')
    expect(mod.COLOR_TOKENS['--color-ink']).toBe('#0f172a')
    expect(mod.COLOR_TOKENS['--color-ink-muted']).toBe('#475569')
    expect(mod.COLOR_TOKENS['--color-brand']).toBe('#4f46e5')
    expect(mod.COLOR_TOKENS['--color-brand-strong']).toBe('#4338ca')
    expect(mod.COLOR_TOKENS['--color-on-brand']).toBe('#ffffff')
    expect(mod.COLOR_TOKENS['--color-ok']).toBe('#059669')
    expect(mod.COLOR_TOKENS['--color-warn']).toBe('#b45309')
    expect(mod.COLOR_TOKENS['--color-danger']).toBe('#dc2626')
    expect(mod.COLOR_TOKENS['--color-info']).toBe('#2563eb')

    // Tailwind preset 导出完整
    expect(mod.tailwindPreset).toBeDefined()
    expect(mod.tailwindPreset.theme?.extend?.colors?.brand).toBe('var(--color-brand)')
  })
})

describe('DS-DESIGN-TOKENS-PKG · admin / www / ops 三端接入单一来源且零漂移', () => {
  const apps = ['admin', 'www', 'ops'] as const

  it('三端 package.json 均声明 @platform/design-tokens workspace 依赖', () => {
    for (const app of apps) {
      const pkg = JSON.parse(readRepo(`apps/${app}/package.json`)) as {
        dependencies?: Record<string, string>
      }
      expect(pkg.dependencies?.['@platform/design-tokens'], `${app} 缺少 @platform/design-tokens 依赖`).toBe('workspace:*')
    }
  })

  it('三端 globals.css 均通过 @import 引用 @platform/design-tokens/tokens.css，且不再本地重复定义 --color-* / --radius-* / --shadow-* / --font-sans / --target-size', () => {
    for (const app of apps) {
      const css = readRepo(`apps/${app}/src/app/globals.css`)
      const clean = stripComments(css)
      expect(clean, `${app} 必须引入 @platform/design-tokens/tokens.css`).toMatch(/@import\s+["']@platform\/design-tokens\/tokens\.css["'];/)
      expect(clean, `${app} 不得再本地定义 --color-*`).not.toMatch(/^\s*--color-[a-z0-9-]+\s*:/m)
      expect(clean, `${app} 不得再本地定义 --radius-*`).not.toMatch(/^\s*--radius-[a-z0-9-]+\s*:/m)
      expect(clean, `${app} 不得再本地定义 --shadow-*`).not.toMatch(/^\s*--shadow-[a-z0-9-]+\s*:/m)
      expect(clean, `${app} 不得再本地定义 --font-sans`).not.toMatch(/^\s*--font-sans\s*:/m)
      expect(clean, `${app} 不得再本地定义 --target-size`).not.toMatch(/^\s*--target-size\s*:/m)
    }
  })
})

describe('DS-DESIGN-TOKENS-PKG · 语义完整度与 WCAG 2.1 AA 对比度', () => {
  it('核心文本/背景与品牌主按钮组合满足 WCAG 2.1 AA 对比度标准', async () => {
    const { COLOR_TOKENS } = await import('../src/index.ts')

    // 正文文字对画布/卡片表面 >= 4.5:1
    expect(contrastRatio(COLOR_TOKENS['--color-ink'], COLOR_TOKENS['--color-canvas'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-ink'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-ink-muted'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-ink-muted'], COLOR_TOKENS['--color-canvas'])).toBeGreaterThanOrEqual(4.5)

    // 品牌按钮前景对背景 >= 4.5:1
    expect(contrastRatio(COLOR_TOKENS['--color-on-brand'], COLOR_TOKENS['--color-brand'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-on-brand'], COLOR_TOKENS['--color-brand-strong'])).toBeGreaterThanOrEqual(4.5)

    // 深色侧边栏前景对背景 >= 4.5:1
    expect(contrastRatio(COLOR_TOKENS['--color-sidebar-ink'], COLOR_TOKENS['--color-sidebar'])).toBeGreaterThanOrEqual(4.5)

    // 状态文字色对白色表面 >= 3:1（大字/图标/徽标；danger/warn/info 通常 >= 4.5:1）
    expect(contrastRatio(COLOR_TOKENS['--color-warn'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-danger'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-info'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(COLOR_TOKENS['--color-ok'], COLOR_TOKENS['--color-surface'])).toBeGreaterThanOrEqual(3.0)
  })
})
