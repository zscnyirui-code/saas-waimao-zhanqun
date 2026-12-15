// @vitest-environment node
// ADM-ADMIN-PLAYWRIGHT-AUDIT 独立验收测试（J2-03 先锁后测，CI 无 Chrome 环境下 100% 稳定运行）：
// 1. 防止 /editor 引入含外部 CDN (@import "https://rsms.me/inter/inter.css") 的 puck.css 导致 CSP 报错；
// 2. 防止 apps/admin 缺失 icon.svg 导致首屏 /login 等路由触发 /favicon.ico 404 控制台报错；
// 3. 确保 layout.tsx 的 viewport.themeColor 与 globals.css Tokens v2 --color-brand (#4f46e5) 一致；
// 4. 守卫 19 个桌面路由与 8 个移动路由文件完整、无外部字体/脚本泄漏，且双端共用路由的桌面/移动 h1 互斥显示。

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const adminRoot = resolve(here, '..')
const appDir = resolve(adminRoot, 'src/app')
const require = createRequire(import.meta.url)

const AUDITED_ROUTE_FILES = [
  'login/page.tsx',
  'page.tsx',
  'onboarding/page.tsx',
  'products/page.tsx',
  'products/catalog/page.tsx',
  'facts/page.tsx',
  'assets/page.tsx',
  'site/page.tsx',
  'site/pages/page.tsx',
  'site/releases/page.tsx',
  'site/theme/page.tsx',
  'site/domains/page.tsx',
  'inquiries/page.tsx',
  'quotes/page.tsx',
  'customers/page.tsx',
  'seo/page.tsx',
  'settings/page.tsx',
  'wallet/page.tsx',
  'editor/page.tsx',
  'mobile/products/page.tsx',
  'mobile/chat/page.tsx',
  'mobile/quotes/page.tsx',
  'mobile/analytics/page.tsx',
  'more/page.tsx',
] as const

describe('ADM-ADMIN-PLAYWRIGHT-AUDIT：真实浏览器审计回归守卫', () => {
  it('/editor 使用 @puckeditor/core/no-external.css，彻底消除 rsms.me 外部样式 CSP 拦截', () => {
    const editorClientPath = resolve(appDir, 'editor/editor-client.tsx')
    const src = readFileSync(editorClientPath, 'utf8')

    expect(src).not.toContain('@puckeditor/core/puck.css')
    expect(src).toContain('@puckeditor/core/no-external.css')

    const noExternalCssPath = require.resolve('@puckeditor/core/no-external.css', { paths: [adminRoot] })
    const css = readFileSync(noExternalCssPath, 'utf8')
    expect(css).not.toMatch(/rsms\.me/i)
    expect(css).not.toMatch(/@import\s+(?:url\()?\s*['"]?https?:\/\//i)
  })

  it('apps/admin/src/app/icon.svg 存在且为合规 Tokens v2 静态矢量图标，杜绝 /favicon.ico 404 控制台报错', () => {
    const iconPath = resolve(appDir, 'icon.svg')
    expect(existsSync(iconPath), 'Missing apps/admin/src/app/icon.svg').toBe(true)

    const svg = readFileSync(iconPath, 'utf8')
    expect(svg).toMatch(/<svg\b[^>]*viewBox="/)
    expect(svg).toContain('#4f46e5')
    expect(svg).not.toMatch(/<script|javascript:|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i)
  })

  it('layout.tsx 的 viewport.themeColor 与 globals.css Tokens v2 --color-brand (#4f46e5) 对齐', () => {
    const globalsCss = readFileSync(resolve(appDir, 'globals.css'), 'utf8')
    const brandMatch = globalsCss.match(/--color-brand:\s*(#[0-9a-fA-F]{6})\b/)
    expect(brandMatch?.[1]?.toLowerCase()).toBe('#4f46e5')

    const layoutSrc = readFileSync(resolve(appDir, 'layout.tsx'), 'utf8')
    expect(layoutSrc).toContain("themeColor: '#4f46e5'")
    expect(layoutSrc).not.toContain('#0b57d0')
    expect(layoutSrc).toContain('MotionProvider')
    expect(layoutSrc).toContain('robots: { index: false, follow: false }')
  })

  it('24 个已审计页面路由（覆盖 19 桌面 + 8 移动视图）均存在且无外部 CDN 字体/脚本引用', () => {
    for (const rel of AUDITED_ROUTE_FILES) {
      const abs = resolve(appDir, rel)
      expect(existsSync(abs), `Missing audited route file: ${rel}`).toBe(true)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${rel} 不应引用外部字体或脚本 CDN`).not.toMatch(/fonts\.googleapis\.com|rsms\.me|unpkg\.com|cdn\.jsdelivr\.net/i)
      if (rel !== 'login/page.tsx') {
        expect(src, `${rel} 必须执行服务端会话守卫`).toContain('requireSession')
      }
    }
  })

  it('AppShell 与双端共用路由满足可访问性基线（跳过导航、main#main 与互斥显隐的单一可见 h1）', () => {
    const appShell = readFileSync(resolve(adminRoot, 'src/components/app-shell.tsx'), 'utf8')
    expect(appShell).toContain('href="#main"')
    expect(appShell).toContain('id="main"')

    // 双端共用页（/assets、/inquiries、/customers）的移动视图与桌面 h1 均受 md:hidden / hidden md:block 互斥控制
    for (const rel of ['assets/page.tsx', 'inquiries/page.tsx', 'customers/page.tsx']) {
      const pageSrc = readFileSync(resolve(appDir, rel), 'utf8')
      expect(pageSrc, `${rel} 移动视图应包裹在 md:hidden 中`).toContain('md:hidden')
    }
    const salesCustomers = readFileSync(resolve(adminRoot, 'src/components/desktop/sales-customers.tsx'), 'utf8')
    expect(salesCustomers).toMatch(/className="[^"]*hidden[^"]*md:block[^"]*"[\s\S]*?<h1/)
  })
})
