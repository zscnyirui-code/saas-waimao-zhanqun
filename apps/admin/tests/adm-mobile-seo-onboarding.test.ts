// @vitest-environment happy-dom
// ADM-MOBILE-SEO-ONBOARDING 独立验收测试（J2-03 TDD 锁测）：
// 覆盖 4 块专属切片：
// 1. /seo（S01–S04 + MS01）：四标签切换、诚实未接入态、逐页表单校验与实时预览、301 跳转规则校验、AI 体检预算表；
// 2. /onboarding（L09/L04/L12/L10/L05/L11）：6 步 Stepper、行业与导入源校验、URL 校验、高风险事实证据锁、3 主题切换、T0 发布后任务中心；
// 3. /analytics（AnalyticsOverviewPanel）：4 张诚实指标卡（—/待接入）+ 时间区间切换器，严格兼容 adm-analytics-traffic-sources.test.ts；
// 4. /mobile/chat（M07）、/mobile/quotes（M09）、/mobile/products（M08 简易发布）、/mobile/analytics（M13 漏斗切片）：>=44px 触控靶（min-h-11）、三态、零假业务数据、双语键一致。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnalyticsOverviewPanel } from '@/app/analytics/overview-panel'
import { MobileAnalyticsDetailPanel } from '@/app/mobile/analytics/mobile-analytics-detail'
import { MobileChatView } from '@/app/mobile/chat/mobile-chat-view'
import { MobileProductsPublishCard } from '@/app/mobile/products/mobile-products-publish'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { SeoWorkbench } from '@/app/seo/seo-workbench'

const here = dirname(fileURLToPath(import.meta.url))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode) {
  await act(async () => root.render(node))
}

function get<T extends HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector)
  if (!el) throw new Error(`Expected element matching ${selector}`)
  return el
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Unable to access native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-MOBILE-SEO-ONBOARDING · 切片 1：SEO 工作台 /seo（S01–S04 + MS01）', () => {
  it('S01 概览与 MS01 移动端诚实展示未接入指标（—），禁止写死 Figma 占位假数', async () => {
    await mount(h(SeoWorkbench, { locale: 'zh-CN' }))
    const tablist = get('[role="tablist"]')
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    expect(tabs.length).toBe(4)
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    const panel = get('[data-seo-panel="overview"]')
    expect(panel.textContent).toContain('—')
    expect(panel.textContent).toContain('本期未接入')
    // 禁止将 Figma 占位示例数字当成真实线上数据
    expect(panel.textContent).not.toContain('47 / 48')
    expect(panel.textContent).not.toContain('312 次')
    expect(panel.textContent).not.toContain('92 个网址')
    expect(get('[data-seo-mobile-summary="ms01"]')).toBeTruthy()
  })

  it('S02 逐页标题与描述编辑支持表单校验、实时搜索预览更新与草稿保存', async () => {
    await mount(h(SeoWorkbench, { locale: 'zh-CN', initialTab: 'pages' }))
    expect(get('[data-seo-panel="pages"]')).toBeTruthy()

    const titleInput = get<HTMLInputElement>('[data-seo-field="title"]')
    const slugInput = get<HTMLInputElement>('[data-seo-field="slug"]')
    const form = get<HTMLFormElement>('[data-seo-form="page-meta"]')

    // 非法路径（未以 / 开头）提交应触发错误提示，不误报保存成功
    await act(async () => {
      setInputValue(slugInput, 'invalid-slug')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(slugInput.getAttribute('aria-invalid')).toBe('true')
    expect(get('[data-seo-error="slug"]').getAttribute('role')).toBe('alert')

    // 修正后保存草稿成功并同步搜索结果预览
    await act(async () => {
      setInputValue(titleInput, 'Industrial LED High Bay | Acme')
      setInputValue(slugInput, '/products/led-high-bay')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(slugInput.getAttribute('aria-invalid')).toBe('false')
    expect(get('[data-seo-preview="serp"]').textContent).toContain('Industrial LED High Bay | Acme')
    expect(get('[data-seo-status="page-saved"]').getAttribute('role')).toBe('status')
  })

  it('S03 301 跳转校验阻断自循环并允许新增合法跳转，S04 AI 体检展示预算表与合规声明', async () => {
    await mount(h(SeoWorkbench, { locale: 'zh-CN', initialTab: 'redirects' }))
    const fromInput = get<HTMLInputElement>('[data-seo-field="redirect-from"]')
    const toInput = get<HTMLInputElement>('[data-seo-field="redirect-to"]')
    const form = get<HTMLFormElement>('[data-seo-form="redirect"]')

    // 自循环拦截
    await act(async () => {
      setInputValue(fromInput, '/same-path')
      setInputValue(toInput, '/same-path')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(get('[data-seo-error="redirect"]').getAttribute('role')).toBe('alert')

    // 合法规则添加成功
    await act(async () => {
      setInputValue(fromInput, '/old-catalog')
      setInputValue(toInput, '/products')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(get('[data-seo-redirect-list]').textContent).toContain('/old-catalog')
    expect(get('[data-seo-redirect-list]').textContent).toContain('/products')
    expect(get('[data-seo-robots]').textContent).toContain('Disallow: /_api/')

    // 切换 S04 页面体检
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    await act(async () => tabs[3]?.click())
    const healthPanel = get('[data-seo-panel="health"]')
    expect(healthPanel.textContent).toContain('LCP')
    expect(healthPanel.textContent).toContain('70 KB')
    expect(healthPanel.textContent).not.toContain('76 / 100')
    expect(healthPanel.textContent).not.toContain('86%')
  })

  it('英文模式无中文泄漏', async () => {
    await mount(h(SeoWorkbench, { locale: 'en' }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('ADM-MOBILE-SEO-ONBOARDING · 切片 2：开通向导 /onboarding（L04–L05 / L09–L12）', () => {
  it('6 步 Stepper 完整覆盖 L09/L04/L12/L10/L05/L11，含证据锁与 3 套主题切换', async () => {
    await mount(h(OnboardingWizard, { locale: 'zh-CN' }))
    const stepperItems = container.querySelectorAll('[data-slot="stepper-item"]')
    expect(stepperItems.length).toBe(6)
    expect(stepperItems[0]?.getAttribute('aria-current')).toBe('step')

    // 步骤 1（L09）：切到步骤 2（L04 上传资料）
    await act(async () => get<HTMLButtonElement>('[data-onboarding-action="next"]').click())
    expect(get('[data-onboarding-step="upload"]')).toBeTruthy()
    expect(get('[data-slot="upload-dropzone"]')).toBeTruthy()

    // L04 旧网址格式校验（非法协议报错，合法 https 通过）
    const urlInput = get<HTMLInputElement>('[data-onboarding-field="source-url"]')
    await act(async () => {
      setInputValue(urlInput, 'ftp://bad-url')
      get<HTMLButtonElement>('[data-onboarding-action="next"]').click()
    })
    expect(get('[data-onboarding-error="source-url"]').getAttribute('role')).toBe('alert')

    await act(async () => {
      setInputValue(urlInput, 'https://example.com')
      get<HTMLButtonElement>('[data-onboarding-action="next"]').click()
    })

    // 步骤 3（L12 手机连拍与高风险事实证据锁）
    expect(get('[data-onboarding-step="capture"]')).toBeTruthy()
    const confirmFactBtn = get<HTMLButtonElement>('[data-onboarding-action="confirm-fact"]')
    expect(confirmFactBtn.disabled).toBe(true)
    const evidenceToggle = get<HTMLInputElement>('[data-onboarding-field="evidence-attached"]')
    await act(async () => evidenceToggle.click())
    expect(confirmFactBtn.disabled).toBe(false)
    await act(async () => confirmFactBtn.click())
    expect(get('[data-onboarding-status="fact-confirmed"]').getAttribute('role')).toBe('status')

    // 步骤 4（L10 费用预估与 3 套主题选型）
    await act(async () => get<HTMLButtonElement>('[data-onboarding-action="next"]').click())
    expect(get('[data-onboarding-step="theme"]')).toBeTruthy()
    const themeBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-onboarding-theme]'))
    expect(themeBtns.length).toBe(3)
    expect(themeBtns[0]?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => themeBtns[1]?.click())
    expect(themeBtns[1]?.getAttribute('aria-pressed')).toBe('true')

    // 步骤 5（L05 生成网站草稿）
    await act(async () => get<HTMLButtonElement>('[data-onboarding-action="next"]').click())
    expect(get('[data-onboarding-step="generate"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('[data-onboarding-action="start-draft"]').click())
    expect(get('[data-onboarding-status="draft-ready"]').getAttribute('role')).toBe('status')

    // 步骤 6（L11 发布后引导任务中心 + T0 提示）
    await act(async () => get<HTMLButtonElement>('[data-onboarding-action="next"]').click())
    const launchPanel = get('[data-onboarding-step="launch"]')
    expect(launchPanel.textContent).toContain('T0')
    expect(launchPanel.textContent).toContain('noindex')
    expect(launchPanel.querySelectorAll('[data-onboarding-task]').length).toBe(6)
  })

  it('英文模式无中文泄漏', async () => {
    await mount(h(OnboardingWizard, { locale: 'en' }))
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

describe('ADM-MOBILE-SEO-ONBOARDING · 切片 3：数据概览 /analytics 诚实升级与锁测兼容', () => {
  it('渲染 4 张诚实指标卡与时间区间切换器，严格不触发既有 TrafficSources 锁测禁用词与元素规则', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      await mount(h(AnalyticsOverviewPanel, { locale }))
      const cards = container.querySelectorAll('[data-analytics-metric]')
      expect(cards.length).toBe(4)
      for (const card of cards) {
        expect(card.textContent).toContain('—')
      }

      const rangeGroup = get('[role="group"]')
      const rangeButtons = Array.from(rangeGroup.querySelectorAll<HTMLButtonElement>('button[type="button"]'))
      expect(rangeButtons.length).toBe(3)
      expect(rangeButtons[1]?.getAttribute('aria-pressed')).toBe('true')
      await act(async () => rangeButtons[2]?.click())
      expect(rangeButtons[2]?.getAttribute('aria-pressed')).toBe('true')

      // 严格对齐 adm-analytics-traffic-sources.test.ts 的 safe(main) 与 empty 约束
      expect(container.textContent).not.toMatch(/umami|pdf|unique visitors|conversion rate|访客数|转化率|商户本地时间/i)
      expect(container.textContent).not.toMatch(/暂无|没有.*记录|no page views|no (?:traffic|data|records)|loading|try again|retry/i)
      expect(container.querySelector('form,input,textarea,select,[download],[contenteditable=true],table')).toBeNull()
      if (locale === 'en') expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

describe('ADM-MOBILE-SEO-ONBOARDING · 切片 4：手机核心页 M07/M08/M09/M13 与 >=44px 触控靶', () => {
  it('M07 /mobile/chat 实时客服接管与快捷回复：无假对话、触控靶 min-h-11、草稿发送校验与三态', async () => {
    await mount(h(MobileChatView, { locale: 'zh-CN', initialState: 'empty' }))
    expect(container.textContent).not.toContain('Marco')
    expect(container.textContent).not.toContain('Rhein Elektro')

    const takeoverBtn = get<HTMLButtonElement>('[data-chat-action="takeover"]')
    expect(takeoverBtn.className).toContain('min-h-11')
    expect(takeoverBtn.getAttribute('aria-pressed')).toBe('false')
    await act(async () => takeoverBtn.click())
    expect(takeoverBtn.getAttribute('aria-pressed')).toBe('true')

    const form = get<HTMLFormElement>('[data-chat-form="composer"]')
    const input = get<HTMLInputElement>('[data-chat-field="message"]')
    // 空内容校验拦截
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(get('[data-chat-error="message"]').getAttribute('role')).toBe('alert')

    // 快捷回复填入并提交草稿预览
    const quickBtn = get<HTMLButtonElement>('[data-chat-quick="spec"]')
    expect(quickBtn.className).toContain('min-h-11')
    await act(async () => quickBtn.click())
    expect(input.value.length).toBeGreaterThan(0)
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(get('[data-chat-timeline]').textContent).toContain(input.defaultValue === '' ? '规格' : '')
    expect(get('[data-chat-status="draft"]').getAttribute('role')).toBe('status')

    // 出错态重试恢复
    await mount(h(MobileChatView, { locale: 'zh-CN', initialState: 'error' }))
    expect(get('[data-view-state="error"] [role="alert"]')).toBeTruthy()
    await act(async () => get<HTMLButtonElement>('button[data-action="retry"]').click())
    expect(get('[data-view-state="empty"]')).toBeTruthy()
  })

  it('M09 /mobile/quotes 报价审批与快捷样品收款单：无假报价、金额实时计算与表单校验、min-h-11', async () => {
    await mount(h(MobileQuotesView, { locale: 'zh-CN', initialState: 'empty' }))
    expect(container.textContent).not.toContain('PI-2026-0043')
    expect(container.textContent).not.toContain('28,400')

    const approveBtn = get<HTMLButtonElement>('[data-quotes-action="approve"]')
    expect(approveBtn.disabled).toBe(true)
    expect(approveBtn.className).toContain('min-h-11')

    const itemInput = get<HTMLInputElement>('[data-quotes-field="sample-item"]')
    const sampleFeeInput = get<HTMLInputElement>('[data-quotes-field="sample-fee"]')
    const courierFeeInput = get<HTMLInputElement>('[data-quotes-field="courier-fee"]')
    const form = get<HTMLFormElement>('[data-quotes-form="sample"]')

    // 空品名阻断
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(get('[data-quotes-error="sample-item"]').getAttribute('role')).toBe('alert')

    // 填写品名与费用后计算总额并生成草稿预览
    await act(async () => {
      setInputValue(itemInput, 'LED Sample Kit')
      setInputValue(sampleFeeInput, '60')
      setInputValue(courierFeeInput, '85')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(get('[data-quotes-total]').textContent).toContain('145.00')
    expect(get('[data-quotes-status="sample-draft"]').getAttribute('role')).toBe('status')
  })

  it('M08 /mobile/products 简易发布管理要求显式勾选同意，M13 /mobile/analytics 移动漏斗切片零假数', async () => {
    await mount(h(MobileProductsPublishCard, { locale: 'zh-CN' }))
    const publishBtn = get<HTMLButtonElement>('[data-mobile-publish-action="submit"]')
    expect(publishBtn.disabled).toBe(true)
    expect(publishBtn.className).toContain('min-h-11')

    const consentCheckbox = get<HTMLInputElement>('[data-mobile-publish-field="consent"]')
    await act(async () => consentCheckbox.click())
    expect(publishBtn.disabled).toBe(false)
    await act(async () => publishBtn.click())
    expect(get('[data-mobile-publish-status="saved"]').getAttribute('role')).toBe('status')

    await mount(h(MobileAnalyticsDetailPanel, { locale: 'zh-CN' }))
    const sliceButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-mobile-analytics-slice]'))
    expect(sliceButtons.length).toBe(3)
    for (const btn of sliceButtons) expect(btn.className).toContain('min-h-11')
    await act(async () => sliceButtons[1]?.click())
    expect(sliceButtons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(container.textContent).toContain('—')
  })

  it('全部 7 个专属路由文件就位，新增双语 JSON 键集完全一致且英文零中文泄漏', () => {
    const appDir = join(here, '../src/app')
    for (const rel of [
      'seo/page.tsx',
      'onboarding/page.tsx',
      'analytics/page.tsx',
      'mobile/products/page.tsx',
      'mobile/analytics/page.tsx',
      'mobile/chat/page.tsx',
      'mobile/quotes/page.tsx',
    ]) {
      expect(existsSync(join(appDir, rel)), `缺少路由 ${rel}`).toBe(true)
    }

    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }

    const messageDirs = [
      'seo/messages',
      'onboarding/messages',
      'analytics/overview-messages',
      'mobile/chat/messages',
      'mobile/quotes/messages',
      'mobile/products/messages',
      'mobile/analytics/messages',
    ]
    for (const dirRel of messageDirs) {
      const dir = join(appDir, dirRel)
      const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
      const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
      const fz = flatten(zh)
      const fe = flatten(en)
      expect(Object.keys(fz).sort(), dirRel).toEqual(Object.keys(fe).sort())
      for (const [k, v] of Object.entries(fe)) {
        expect(v.trim(), `${dirRel}:${k}`).not.toBe('')
        expect(v, `英文文案不应含中文：${dirRel}:${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })
})
