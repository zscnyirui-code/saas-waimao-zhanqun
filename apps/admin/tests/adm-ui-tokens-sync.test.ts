// ADM-UI-TOKENS-SYNC 验收（独立测试，J2-03）：
// 对齐 docs/engineering/DESIGN-STANDARD-UNIFY-2026-12-11.md、DESIGN-COMPLETENESS-AUDIT-2026-12-12.md §4 与 Figma 0:1（Button 3:20 / 7 档字号 / Tokens v2）。
// 覆盖：1) Button 全变体按下态与 danger 变体；2) admin/ops/www 三端 globals.css 令牌、7 档字号与浮层动效统一；
// 3) Sheet / DropdownMenu 浮层动效走令牌并挂 motion-safe；4) instrumentation.ts 在 Edge 下门控 Node-only 导入且保留生产档位守卫。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(ADMIN_ROOT, '../..')

const read = (relFromRepo: string): string => readFileSync(resolve(REPO_ROOT, relFromRepo), 'utf8')
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

function extractThemeBlock(css: string): Record<string, string> {
  const m = /@theme\s*\{([\s\S]*?)\n\}/.exec(stripComments(css))
  const body = m?.[1]
  if (!body) return {}
  const vars: Record<string, string> = {}
  for (const line of body.split('\n')) {
    const kv = /^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/.exec(line)
    if (kv?.[1] && kv[2]) vars[kv[1]] = kv[2].trim()
  }
  return vars
}

describe('ADM-UI-TOKENS-SYNC · Button 3:20 全变体与按下态', () => {
  it('Button 支持 danger 变体且五个变体类名两两不同', async () => {
    const { Button } = await import('@/components/ui/button')
    const variants = ['default', 'secondary', 'ghost', 'outline', 'danger'] as const
    const classes = variants.map((variant) => {
      const html = renderToStaticMarkup(h(Button, { variant }, '操作'))
      return /class="([^"]*)"/.exec(html)?.[1] ?? ''
    })
    for (const c of classes) expect(c.length).toBeGreaterThan(0)
    expect(new Set(classes).size).toBe(variants.length)
  })

  it('Button 五个变体均携带原生可用态门控的 :active 按下反馈，不引入位移或缩放', async () => {
    const { buttonVariants } = await import('@/components/ui/button')
    const cases: Array<[Parameters<typeof buttonVariants>[0], RegExp]> = [
      [{ variant: 'default' }, /active[^\s]*bg-brand-strong/],
      [{ variant: 'secondary' }, /active[^\s]*bg-surface-muted/],
      [{ variant: 'ghost' }, /active[^\s]*bg-surface-muted/],
      [{ variant: 'outline' }, /active[^\s]*bg-surface-muted/],
      [{ variant: 'danger' }, /active[^\s]*bg-danger/],
    ]
    for (const [opts, expected] of cases) {
      const cls = buttonVariants(opts)
      expect(cls, JSON.stringify(opts)).toMatch(expected)
      expect(cls, JSON.stringify(opts)).toContain(':enabled:active:not([aria-disabled=true]):not([aria-busy=true])')
      expect(cls, JSON.stringify(opts)).not.toMatch(/\b(scale-|translate-)/)
    }
    // 对齐 Figma Button 3:20：outline/secondary 按下时边框加深到 --color-line-strong
    expect(buttonVariants({ variant: 'outline' })).toMatch(/active[^\s]*border-line-strong/)
    expect(buttonVariants({ variant: 'secondary' })).toMatch(/active[^\s]*border-line-strong/)
    // 对齐 Figma Button 3:20：禁用 0.45、加载忙碌 0.85
    const base = buttonVariants({ variant: 'default' })
    expect(base).toContain('disabled:opacity-45')
    expect(base).toContain('aria-[busy=true]:opacity-85')
  })
})

describe('ADM-UI-TOKENS-SYNC · 三端 globals.css 令牌、7 档字号与浮层动效一致', () => {
  const adminCss = read('apps/admin/src/app/globals.css')
  const opsCss = read('apps/ops/src/app/globals.css')
  const wwwCss = read('apps/www/src/app/globals.css')

  it('admin / ops / www 三端 @theme 令牌完全一致，含 Tokens v2 与浮层动效变量', () => {
    const adminVars = extractThemeBlock(adminCss)
    const opsVars = extractThemeBlock(opsCss)
    const wwwVars = extractThemeBlock(wwwCss)

    expect(opsVars).toEqual(adminVars)
    expect(wwwVars).toEqual(adminVars)

    // 浮层动效对齐 Figma Site Motion 128:254（overlay enter 320ms / exit 240ms）
    expect(adminVars['--motion-overlay-enter']).toBe('320ms')
    expect(adminVars['--motion-overlay-exit']).toBe('240ms')
    expect(adminVars['--motion-ease-enter']).toBe('cubic-bezier(0, 0, 0, 1)')
    expect(adminVars['--motion-ease-exit']).toBe('cubic-bezier(0.3, 0, 1, 1)')
  })

  it('三端均具备一致的 .ui-press-primary 与 .ui-press-outline 按下规则', () => {
    for (const [name, css] of [
      ['admin', adminCss],
      ['ops', opsCss],
      ['www', wwwCss],
    ] as const) {
      const clean = stripComments(css)
      expect(clean, name).toMatch(/button\.ui-interactive\.ui-press-primary:enabled:active:not\(\[aria-disabled="true"\]\):not\(\[aria-busy="true"\]\)/)
      expect(clean, name).toMatch(/button\.ui-interactive\.ui-press-outline:enabled:active:not\(\[aria-disabled="true"\]\):not\(\[aria-busy="true"\]\)/)
    }
  })

  it('三端均定义 Figma 7 档文字样式（H1/H2/H3/Body/Body-Strong/Caption/Metric），仅 www 额外定义 Display/Hero 与 Display/Section', () => {
    const requiredSeven: Array<[string, RegExp]> = [
      ['.type-h1', /font-size:\s*1\.75rem;[\s\S]*?line-height:\s*2\.25rem;[\s\S]*?font-weight:\s*700;/],
      ['.type-h2', /font-size:\s*1\.25rem;[\s\S]*?line-height:\s*1\.75rem;[\s\S]*?font-weight:\s*700;/],
      ['.type-h3', /font-size:\s*1rem;[\s\S]*?line-height:\s*1\.5rem;[\s\S]*?font-weight:\s*500;/],
      ['.type-body', /font-size:\s*0\.875rem;[\s\S]*?line-height:\s*1\.375rem;[\s\S]*?font-weight:\s*400;/],
      ['.type-body-strong', /font-size:\s*0\.875rem;[\s\S]*?line-height:\s*1\.375rem;[\s\S]*?font-weight:\s*500;/],
      ['.type-caption', /font-size:\s*0\.75rem;[\s\S]*?line-height:\s*1\.125rem;[\s\S]*?font-weight:\s*400;/],
      ['.type-metric', /font-size:\s*1\.75rem;[\s\S]*?line-height:\s*2\.125rem;[\s\S]*?font-weight:\s*700;[\s\S]*?font-variant-numeric:\s*tabular-nums;/],
    ]

    for (const [name, css] of [
      ['admin', adminCss],
      ['ops', opsCss],
      ['www', wwwCss],
    ] as const) {
      const clean = stripComments(css)
      for (const [selector, pattern] of requiredSeven) {
        const block = new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`).exec(clean)?.[1] ?? ''
        expect(block, `${name} 缺少或不符合 ${selector}`).toMatch(pattern)
      }
    }

    // 仅官网允许 Display/Hero（48B/56）与 Display/Section（32B/40）（DESIGN-STANDARD-UNIFY §4）
    const wwwClean = stripComments(wwwCss)
    expect(/\.type-display-hero\s*\{([^}]*)\}/.exec(wwwClean)?.[1] ?? '').toMatch(
      /font-size:\s*3rem;[\s\S]*?line-height:\s*3\.5rem;[\s\S]*?font-weight:\s*700;/,
    )
    expect(/\.type-display-section\s*\{([^}]*)\}/.exec(wwwClean)?.[1] ?? '').toMatch(
      /font-size:\s*2rem;[\s\S]*?line-height:\s*2\.5rem;[\s\S]*?font-weight:\s*700;/,
    )
    expect(stripComments(adminCss)).not.toContain('.type-display-hero')
    expect(stripComments(opsCss)).not.toContain('.type-display-hero')
  })

  it('Sheet 与 DropdownMenu 浮层动效统一引用 --motion-overlay-* 且全挂在 motion-safe 下', () => {
    const sheetSrc = read('apps/admin/src/components/ui/sheet.tsx')
    const menuSrc = read('apps/admin/src/components/ui/dropdown-menu.tsx')
    expect(sheetSrc).toContain('var(--motion-overlay-enter)')
    expect(sheetSrc).toContain('var(--motion-overlay-exit)')
    expect(sheetSrc).not.toMatch(/220ms|180ms/)
    expect(menuSrc).toContain('var(--motion-overlay-enter)')
    expect(sheetSrc).toContain('motion-safe:')
    expect(menuSrc).toContain('motion-safe:')
  })
})

describe('ADM-UI-TOKENS-SYNC · Edge instrumentation.ts 不加载 node:fs 且保留生产档位守卫', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('源码在动态导入 ./server/boot-guard 之前显式门控 NEXT_RUNTIME === "edge" 并提前返回', () => {
    const src = read('apps/admin/src/instrumentation.ts')
    const code = src
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n')
    const edgeIdx = code.search(/process\.env\.NEXT_RUNTIME\s*===\s*['"]edge['"]/)
    const importIdx = code.search(/import\(\s*['"]\.\/server\/boot-guard['"]\s*\)/)
    expect(edgeIdx, '必须在 import("./server/boot-guard") 前判断 NEXT_RUNTIME === "edge"').toBeGreaterThan(-1)
    expect(importIdx).toBeGreaterThan(edgeIdx)
    const between = code.slice(edgeIdx, importIdx)
    expect(between).toMatch(/\breturn\b/)
  })

  it('Edge 运行时：development 下正常完成；production 缺 APP_PROFILE 时仍失败关闭且不触碰 boot-guard', async () => {
    const bootGuardLoaded = vi.fn()
    vi.doMock('@/server/boot-guard', () => {
      bootGuardLoaded()
      return { runBootGuard: vi.fn() }
    })
    const { register } = await import('@/instrumentation')

    vi.stubEnv('NEXT_RUNTIME', 'edge')
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('APP_PROFILE', undefined)
    await expect(register()).resolves.toBeUndefined()
    expect(bootGuardLoaded).not.toHaveBeenCalled()

    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('APP_PROFILE', '   ')
    await expect(register()).rejects.toThrow(/APP_PROFILE/)
    expect(bootGuardLoaded).not.toHaveBeenCalled()

    vi.stubEnv('APP_PROFILE', 'production')
    await expect(register()).resolves.toBeUndefined()
    expect(bootGuardLoaded).not.toHaveBeenCalled()
  })
})
