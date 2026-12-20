// @vitest-environment happy-dom
// WWW-LAUNCH-POLISH 独立验收测试（J2-03 测试先行）：
// 覆盖：
// 1. RFC 9116 /.well-known/security.txt 路由（纯文本、合法 Contact/Expires/Preferred-Languages，无虚构邮箱/秘密）；
// 2. /join 表单提交失败自动聚焦首个错误字段（company -> email -> inviteCode）与独立页面 metadata；
// 3. 全站无障碍基线：skip link 目标 main#main tabindex="-1"、页脚标题不跳级（h2）、价格/价目表 <caption>、手机抽屉打开聚焦关闭按钮与 icon.svg；
// 4. 全站三态边界（loading.tsx / not-found.tsx / error.tsx）中英双语与字典一致性。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { WwwPricingPage } from '@/components/www-pricing-page'
import { WwwRatesPage } from '@/components/www-rates-page'
import { getWwwCopy, WwwHeader, WwwShell } from '@/components/www-shell'

const localeRef = vi.hoisted(() => ({ current: 'zh-CN' as 'zh-CN' | 'en' }))

vi.mock('next-intl', () => ({
  useLocale: () => localeRef.current,
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.current,
  getTranslations: async () => (key: string) => {
    if (key === 'common.skipToContent') {
      return localeRef.current === 'en' ? 'Skip to content' : '跳到正文'
    }
    return key
  },
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => h('span', null, 'LANG'),
}))

const here = dirname(fileURLToPath(import.meta.url))
const appDir = join(here, '../src/app')

async function loadAppModule<T>(relPath: string): Promise<T> {
  const fullPath = join(appDir, relPath)
  return (await import(/* @vite-ignore */ fullPath)) as T
}

describe('WWW-LAUNCH-POLISH · RFC 9116 /.well-known/security.txt 路由', () => {
  it('路由文件 apps/www/src/app/.well-known/security.txt/route.ts 存在且返回合法 RFC 9116 纯文本', async () => {
    const routeFile = join(appDir, '.well-known/security.txt/route.ts')
    expect(existsSync(routeFile)).toBe(true)

    const mod = await loadAppModule<{ GET: (request?: Request) => Response | Promise<Response> }>('.well-known/security.txt/route.ts')
    expect(typeof mod.GET).toBe('function')

    const res = await mod.GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type') ?? '').toMatch(/^text\/plain;\s*charset=utf-8/i)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')

    const body = await res.text()
    expect(body).toMatch(/^Contact:\s+https:\/\/\S+\/status#security$/m)
    expect(body).toMatch(/^Policy:\s+https:\/\/\S+\/legal\/aup$/m)
    expect(body).toMatch(/^Canonical:\s+https:\/\/\S+\/\.well-known\/security\.txt$/m)
    expect(body).toMatch(/^Preferred-Languages:\s+zh-CN,\s*en$/m)

    const expiresMatch = body.match(/^Expires:\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)$/m)
    expect(expiresMatch).not.toBeNull()
    const expiresMs = Date.parse(expiresMatch?.[1] ?? '')
    expect(Number.isNaN(expiresMs)).toBe(false)
    expect(expiresMs).toBeGreaterThan(Date.now())
    expect(expiresMs - Date.now()).toBeLessThanOrEqual(366 * 24 * 60 * 60 * 1000)

    // 不含虚构邮箱、私钥或原型字样
    expect(body).not.toMatch(/mailto:/i)
    expect(body).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
    expect(body).not.toMatch(/BEGIN\s+.*PRIVATE\s+KEY|原型|模拟|prototype/i)
  })

  it('支持从 HTTPS 请求来源推导规范地址，普通 HTTP 请求仍强制输出 RFC 9116 要求的 https URI', async () => {
    const mod = await loadAppModule<{ GET: (request?: Request) => Response | Promise<Response> }>('.well-known/security.txt/route.ts')

    const httpsRes = await mod.GET(new Request('https://portal.example.invalid/.well-known/security.txt'))
    const httpsBody = await httpsRes.text()
    expect(httpsBody).toContain('Contact: https://portal.example.invalid/status#security')
    expect(httpsBody).toContain('Canonical: https://portal.example.invalid/.well-known/security.txt')

    const httpRes = await mod.GET(new Request('http://127.0.0.1:3200/.well-known/security.txt'))
    const httpBody = await httpRes.text()
    expect(httpBody).not.toContain('Contact: http://')
    expect(httpBody).toMatch(/^Contact:\s+https:\/\//m)
  })
})

describe('WWW-LAUNCH-POLISH · /join 校验错误自动聚焦与独立 Metadata（MWG forms / accessibility）', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function setInputValue(el: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!setter) throw new Error('Missing input value setter')
    await act(async () => {
      setter.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function submitForm() {
    const submitBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (!submitBtn) throw new Error('Missing submit button')
    submitBtn.focus()
    await act(async () => submitBtn.click())
  }

  it.each(['zh-CN', 'en'] as const)('/join %s 提交失败依次聚焦首个错误字段：company -> email -> inviteCode', async (locale) => {
    await act(async () => {
      root.render(h(StrictMode, null, h(JoinFunnel, { locale, adminUrl: 'https://admin.example.invalid' })))
    })

    const company = host.querySelector<HTMLInputElement>('#join-company')
    const email = host.querySelector<HTMLInputElement>('#join-email')
    const invite = host.querySelector<HTMLInputElement>('#join-invite')
    expect(company).not.toBeNull()
    expect(email).not.toBeNull()
    expect(invite).not.toBeNull()
    if (!company || !email || !invite) return

    // 1) 三项全空：焦点移至公司名称
    await submitForm()
    expect(document.activeElement).toBe(company)
    expect(company.getAttribute('aria-invalid')).toBe('true')

    // 2) 公司合法、邮箱非法：焦点移至工作邮箱
    await setInputValue(company, 'Sample Lighting Co.')
    await submitForm()
    expect(document.activeElement).toBe(email)
    expect(company.getAttribute('aria-invalid')).toBe('false')
    expect(email.getAttribute('aria-invalid')).toBe('true')

    // 3) 公司和邮箱合法、邀请码非法：焦点移至邀请码
    await setInputValue(email, 'owner@example.invalid')
    // 所有者 2026-12-18 授权：邀请码/推荐码改为选填，留空合法；此处填入格式错误的码
    await setInputValue(invite, 'ab')
    await submitForm()
    expect(document.activeElement).toBe(invite)
    expect(email.getAttribute('aria-invalid')).toBe('false')
    expect(invite.getAttribute('aria-invalid')).toBe('true')

    // 4) 全部合法：通过核验并呈现状态提示
    await setInputValue(invite, 'INV-2026-01')
    await submitForm()
    expect(invite.getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('[role="status"]')?.textContent).toBe((locale === 'en' ? en : zhCN).join.precheckReady)
  })

  it('/join 路由导出 generateMetadata 并返回中英文独立页面标题与描述', async () => {
    const mod = await loadAppModule<{ generateMetadata?: () => Promise<{ title?: string; description?: string }> }>('join/page.tsx')
    expect(typeof mod.generateMetadata).toBe('function')

    localeRef.current = 'zh-CN'
    const zhMeta = await mod.generateMetadata?.()
    expect(zhMeta?.title).toBe(zhCN.join.title)
    expect(zhMeta?.description).toBe(zhCN.join.subtitle)

    localeRef.current = 'en'
    const enMeta = await mod.generateMetadata?.()
    expect(enMeta?.title).toBe(en.join.title)
    expect(enMeta?.description).toBe(en.join.subtitle)
  })
})

describe('WWW-LAUNCH-POLISH · 全站无障碍基线、抽屉聚焦与站点图标', () => {
  it('WwwShell 的 main#main 设置 tabindex="-1"，WwwFooter 分栏使用 h2 避免 /join 跳级', () => {
    const html = renderToStaticMarkup(
      WwwShell({
        locale: 'zh-CN',
        activePath: '/join',
        adminUrl: 'http://localhost:3100',
        skipToContentLabel: '跳到正文',
        languageSwitcher: h('span', null, 'LANG'),
        children: h(JoinFunnel, { locale: 'zh-CN', adminUrl: 'http://localhost:3100' }),
      }),
    )

    expect(html).toMatch(/<main[^>]*id="main"[^>]*tabindex="-1"/)
    expect(html).toContain('<footer')
    const footerHtml = html.slice(html.indexOf('<footer'))
    expect(footerHtml).toContain('<h2')
    expect(footerHtml).not.toContain('<h3')
  })

  it('/pricing 与 /rates 数据表均提供无障碍 <caption> 与 <th scope="col">', () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const props = {
        locale,
        adminUrl: 'http://localhost:3100',
        skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
        languageSwitcher: h('span', null, 'LANG'),
      }

      const pricingHtml = renderToStaticMarkup(h(WwwPricingPage, props))
      expect(pricingHtml).toContain('<caption')
      expect(pricingHtml).toContain('<th scope="col"')

      const ratesHtml = renderToStaticMarkup(h(WwwRatesPage, props))
      expect(ratesHtml).toContain('<caption')
      expect(ratesHtml).toContain('<th scope="col"')
    }
  })

  it('移动端抽屉打开后将焦点移至抽屉内关闭按钮，关闭后同步 aria-expanded="false"', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    try {
      const copy = getWwwCopy('zh-CN')
      await act(async () => {
        root.render(
          h(
            StrictMode,
            null,
            h(WwwHeader, {
              locale: 'zh-CN',
              activePath: '/',
              adminUrl: 'https://admin.example.invalid',
              languageSwitcher: h('span', null, 'LANG'),
            }),
          ),
        )
      })

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-controls="www-mobile-drawer"]')
      const dialog = host.querySelector<HTMLDialogElement>('dialog#www-mobile-drawer')
      const closeBtn = dialog?.querySelector<HTMLButtonElement>(`button[aria-label="${copy.nav.menuClose}"]`)
      expect(trigger).not.toBeNull()
      expect(dialog).not.toBeNull()
      expect(closeBtn).not.toBeNull()
      if (!trigger || !dialog || !closeBtn) return

      trigger.focus()
      await act(async () => trigger.click())
      expect(dialog.open).toBe(true)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(document.activeElement).toBe(closeBtn)

      await act(async () => closeBtn.click())
      expect(dialog.open).toBe(false)
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('站点图标 apps/www/src/app/icon.svg 存在且采用品牌 Indigo 令牌色，消除浏览器 /favicon.ico 404 报错', () => {
    const iconPath = join(appDir, 'icon.svg')
    expect(existsSync(iconPath)).toBe(true)
    const svg = readFileSync(iconPath, 'utf8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('#4f46e5')
  })
})

describe('WWW-LAUNCH-POLISH · 全站三态边界（loading / not-found / error）与双语一致性', () => {
  it('loading.tsx / not-found.tsx / error.tsx 路由边界文件全部存在', () => {
    expect(existsSync(join(appDir, 'loading.tsx'))).toBe(true)
    expect(existsSync(join(appDir, 'not-found.tsx'))).toBe(true)
    expect(existsSync(join(appDir, 'error.tsx'))).toBe(true)
  })

  it('loading.tsx 渲染无障碍加载骨架（aria-busy="true" 与进度指示）', async () => {
    const mod = await loadAppModule<{ default: () => ReactElement }>('loading.tsx')
    const html = renderToStaticMarkup(h(mod.default))
    expect(html).toContain('aria-busy="true"')
    expect(html).toMatch(/<progress|role="progressbar"/)
  })

  it.each(['zh-CN', 'en'] as const)('not-found.tsx 在 %s 下通过 WwwShell 渲染 404 友好空态与返回入口', async (locale) => {
    localeRef.current = locale
    const mod = await loadAppModule<{ default: () => Promise<ReactElement> }>('not-found.tsx')
    const element = await mod.default()
    const html = renderToStaticMarkup(element)

    expect(html).toContain('<header')
    expect(html).toContain('<footer')
    expect(html).toContain('id="main"')
    expect(html).toContain('href="/"')
    expect(html).toContain('href="/help"')
    if (locale === 'en') {
      expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })

  it.each(['zh-CN', 'en'] as const)('error.tsx 在 %s 下渲染 role="alert"、可点击重试按钮与回首页入口，不泄露原始堆栈', async (locale) => {
    localeRef.current = locale
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const reset = vi.fn()

    try {
      const mod = await loadAppModule<{ default: (props: { error: Error; reset: () => void }) => ReactElement }>('error.tsx')
      await act(async () => {
        root.render(h(StrictMode, null, h(mod.default, { error: new Error('INTERNAL_STACK_SECRET_TOKEN_XYZ'), reset })))
      })

      const alert = host.querySelector('[role="alert"]')
      expect(alert).not.toBeNull()
      expect(host.textContent).not.toContain('INTERNAL_STACK_SECRET_TOKEN_XYZ')
      expect(host.querySelector('a[href="/"]')).not.toBeNull()
      if (locale === 'en') {
        expect(host.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }

      const retryBtn = host.querySelector<HTMLButtonElement>('button[type="button"]')
      expect(retryBtn).not.toBeNull()
      if (retryBtn) {
        await act(async () => retryBtn.click())
        expect(reset).toHaveBeenCalledTimes(1)
      }
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
