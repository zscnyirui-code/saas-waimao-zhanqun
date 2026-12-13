// WWW-FULL-PAGES-SLICE 独立验收测试（Figma 2:5 平台官网完整多页切片）。
// 覆盖：统一导航壳（WwwHeader/WwwFooter）与 390px 手机原生 <dialog> 抽屉语义、
// /features、/pricing、/rates、/cases、/templates、/help、/status 全路由导出与中英文案、
// 示例场景免责标注、状态页严禁伪造实时可用率数字。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WwwCasesPage } from '@/components/www-cases-page'
import { WwwFeaturesPage } from '@/components/www-features-page'
import { WwwHelpPage } from '@/components/www-help-page'
import { WwwLanding } from '@/components/www-landing'
import { WwwPricingPage } from '@/components/www-pricing-page'
import { WwwRatesPage } from '@/components/www-rates-page'
import { WWW_PRIMARY_NAV_ROUTES, WwwHeader } from '@/components/www-shell'
import { WwwStatusPage } from '@/components/www-status-page'
import { WwwTemplatesPage } from '@/components/www-templates-page'

const here = dirname(fileURLToPath(import.meta.url))

const baseProps = (locale: 'zh-CN' | 'en') => ({
  locale,
  adminUrl: 'http://localhost:3100',
  skipToContentLabel: locale === 'en' ? 'Skip to content' : '跳到正文',
  languageSwitcher: h('span', null, 'LANG'),
})

describe('WWW-FULL-PAGES-SLICE · 路由文件完备性', () => {
  const routes = [
    'page.tsx',
    'features/page.tsx',
    'pricing/page.tsx',
    'rates/page.tsx',
    'cases/page.tsx',
    'templates/page.tsx',
    'help/page.tsx',
    'status/page.tsx',
    'join/page.tsx',
  ]

  it.each(routes)('路由文件 apps/www/src/app/%s 存在', (rel) => {
    const appDir = join(here, '../src/app')
    expect(existsSync(join(appDir, rel))).toBe(true)
  })
})

describe('WWW-FULL-PAGES-SLICE · 统一导航壳与原生 <dialog> 手机抽屉（MWG navbar / navigation-drawer / dialog）', () => {
  it('首页顶栏接入真实子页路由（非首页锚点），包含全部子页链接与手机原生 <dialog> 导航抽屉语义', () => {
    const html = renderToStaticMarkup(h(WwwLanding, baseProps('zh-CN')))

    expect(WWW_PRIMARY_NAV_ROUTES).toEqual(['/features', '/pricing', '/rates', '/cases', '/templates', '/help', '/status'])
    for (const route of ['/features', '/pricing', '/rates', '/cases', '/templates', '/help', '/status', '/join']) {
      expect(html).toContain(`href="${route}"`)
    }
    expect(html).toContain('aria-controls="www-mobile-drawer"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('<dialog id="www-mobile-drawer"')
    expect(html).not.toContain('role="dialog"')
    expect(html).not.toContain('aria-modal="true"')
  })

  it('WwwHeader 对当前路由正确设置 aria-current="page"，中英双语一致', () => {
    const zhHtml = renderToStaticMarkup(
      h(WwwHeader, {
        locale: 'zh-CN',
        activePath: '/pricing',
        adminUrl: 'http://localhost:3100',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )
    expect(zhHtml).toContain('href="/pricing" aria-current="page"')

    const enHtml = renderToStaticMarkup(
      h(WwwHeader, {
        locale: 'en',
        activePath: '/status',
        adminUrl: 'https://admin.example.test',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )
    expect(enHtml).toContain('href="/status" aria-current="page"')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('WWW-FULL-PAGES-SLICE · /features 核心功能与事实溯源全链路页（Figma 54:24 / 237:73399）', () => {
  it('zh-CN 覆盖资料上传 → 事实账本人工确认 → 静态建站 → 询盘报价与零抽佣收款全链路', () => {
    const html = renderToStaticMarkup(h(WwwFeaturesPage, baseProps('zh-CN')))

    expect(html).toContain('href="/features" aria-current="page"')
    expect(html).toContain('从资料到经营工作台')
    expect(html).toContain('事实账本')
    expect(html).toContain('人工确认')
    expect(html).toContain('不抽佣')
    expect(html).toContain('TikTok')
    expect(html).toContain('href="/cases"')
    expect(html).toContain('href="/join"')
    expect(html).not.toMatch(/原型|模拟|prototype/i)
  })

  it('en 版本无中文残留且保留全链路核心结构', () => {
    const html = renderToStaticMarkup(h(WwwFeaturesPage, baseProps('en')))

    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    expect(html).toContain('Fact Ledger')
    expect(html).toContain('href="/features" aria-current="page"')
    expect(html).not.toMatch(/prototype/i)
  })
})

describe('WWW-FULL-PAGES-SLICE · /pricing 价格方案与 /rates 模型公开价目表（Figma 15:119 / 237:73445 / 54:54 / 237:73497）', () => {
  it('/pricing 清晰呈现按量计费、无订阅费、原价 +30%、1.5 倍预估确认与非报价说明，无虚假促销', () => {
    const zh = renderToStaticMarkup(h(WwwPricingPage, baseProps('zh-CN')))
    expect(zh).toContain('按量付费')
    expect(zh).toContain('不收订阅费')
    expect(zh).toContain('30%')
    expect(zh).toContain('1.5')
    expect(zh).toContain('计量单位 · 非报价')
    expect(zh).toContain('href="/rates"')
    expect(zh).not.toMatch(/限时折扣|买一送一|立减|原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwPricingPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('30%')
    expect(en).toContain('1.5')
    expect(en).toContain('href="/rates"')
  })

  it('/rates 呈现 30 天涨价公告承诺、× 1.30 公式、输入输出 token 分计与模型合规规则，不伪造实时报价', () => {
    const zh = renderToStaticMarkup(h(WwwRatesPage, baseProps('zh-CN')))
    expect(zh).toContain('涨价提前 30 天公告承诺')
    expect(zh).toContain('1.30')
    expect(zh).toContain('token')
    expect(zh).toContain('国际模型')
    expect(zh).toContain('境内模型')
    expect(zh).toContain('X 默认不发布带链接帖子')
    expect(zh).toContain('href="/pricing"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwRatesPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('30')
    expect(en).toContain('1.30')
    expect(en).toContain('token')
  })
})

describe('WWW-FULL-PAGES-SLICE · /cases 经营示例与 /templates 买家站双模板（Figma 54:79 / 237:73549 / 237:73595..73691）', () => {
  it('/cases 显式标明「示例场景 · 非真实客户背书」，包含灯饰与小家电双行业示例', () => {
    const zh = renderToStaticMarkup(h(WwwCasesPage, baseProps('zh-CN')))
    expect(zh).toContain('示例场景 · 非真实客户背书')
    expect(zh).toContain('灯饰')
    expect(zh).toContain('IES/LDT')
    expect(zh).toContain('小家电')
    expect(zh).toContain('LFGB/FDA')
    expect(zh).toContain('20GP/40HQ')
    expect(zh).toContain('href="/templates"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwCasesPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('Not real customer endorsements')
    expect(en).toContain('IES/LDT')
    expect(en).toContain('20GP/40HQ')
  })

  it('/templates 显式标明「示例场景 · 非真实客户背书」，呈现工程灯饰（DL-12）与小家电目录双模板卡片', () => {
    const zh = renderToStaticMarkup(h(WwwTemplatesPage, baseProps('zh-CN')))
    expect(zh).toContain('示例场景 · 非真实客户背书')
    expect(zh).toContain('工程灯饰模板')
    expect(zh).toContain('DL-12')
    expect(zh).toContain('小家电目录模板')
    expect(zh).toContain('href="/join"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwTemplatesPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('Not real customer endorsements')
    expect(en).toContain('DL-12')
  })
})

describe('WWW-FULL-PAGES-SLICE · /help 帮助文档与 /status 公开状态页（Figma 54:107 / 237:73737 / 54:128）', () => {
  it('/help 覆盖域名与企业邮箱保护（不删 MX、不转售邮箱）、收款连接与社媒主屏推送', () => {
    const zh = renderToStaticMarkup(h(WwwHelpPage, baseProps('zh-CN')))
    expect(zh).toContain('按任务找帮助')
    expect(zh).toContain('CNAME')
    expect(zh).toContain('MX')
    expect(zh).toContain('Google Workspace')
    expect(zh).toContain('Airwallex')
    expect(zh).toContain('PayPal')
    expect(zh).toContain('Instagram')
    expect(zh).toContain('Safari')
    expect(zh).toContain('href="/status"')
    expect(zh).not.toMatch(/原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwHelpPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('MX')
    expect(en).toContain('Airwallex')
    expect(en).toContain('PayPal')
  })

  it('/status 显式标注「状态源待接入 / 静态说明」，严禁出现 99.99% 等假监控数字，保留子处理方与安全披露', () => {
    const zh = renderToStaticMarkup(h(WwwStatusPage, baseProps('zh-CN')))
    expect(zh).toContain('状态源待接入 / 静态说明')
    expect(zh).toContain('Cloudflare')
    expect(zh).toContain('AWS SES')
    expect(zh).toContain('30 天')
    expect(zh).toContain('/.well-known/security.txt')
    expect(zh).not.toMatch(/99\.\d+%|100%\s*(可用|在线|uptime)|原型|模拟|prototype/i)

    const en = renderToStaticMarkup(h(WwwStatusPage, baseProps('en')))
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).toContain('Status source pending integration / Static notice')
    expect(en).toContain('Cloudflare')
    expect(en).toContain('AWS SES')
    expect(en).toContain('/.well-known/security.txt')
    expect(en).not.toMatch(/99\.\d+%|100%\s*uptime|prototype/i)
  })
})

describe('WWW-FULL-PAGES-SLICE · 双语字典一致性', () => {
  it('zh-CN.json 与 en.json 全量键集合一致、无空值、英文无中文残留且不含原型/模拟字样', () => {
    const dir = join(here, '../src/components/messages')
    const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, k).not.toMatch(/原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, k).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, k).not.toMatch(/prototype/i)
    }
  })
})
