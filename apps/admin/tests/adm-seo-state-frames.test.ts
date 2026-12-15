// @vitest-environment happy-dom
// ADM-SEO-STATE-FRAMES 独立验收测试（J2-03 TDD 锁测）：
// 覆盖 Figma 7mr9fvY1SlHWP3QUu2ndvK 页面 139:10226 的 7 个状态画框：
// seoVerify / seoVerifyFail / seoReceipt / redirect / redirectFail / seoReview / seoSaved。
// 严格核验：真实前置校验（不伪造外部站长已接通）、无原型腔文案、无障碍 role/aria 属性、
// >=44px 触控靶（min-h-11）、双语键对齐且英文零中文泄漏、零网络请求。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SeoTabKey, SeoWorkbench } from '@/app/seo/seo-workbench'

const here = dirname(fileURLToPath(import.meta.url))
const seoMsgDir = resolve(here, '../src/app/seo/messages')

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('Unexpected network request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector)
  if (!el) throw new Error(`Missing element: ${selector}`)
  return el
}

async function mount(locale: 'zh-CN' | 'en', initialTab: SeoTabKey = 'overview', width = 1440) {
  const view = window as unknown as { happyDOM?: { setViewport(size: { width: number; height: number }): void } }
  view.happyDOM?.setViewport({ width, height: 900 })
  await act(async () => root.render(h(SeoWorkbench, { locale, initialTab })))
}

async function click(el: HTMLButtonElement) {
  expect(el.disabled).toBe(false)
  await act(async () => el.click())
}

async function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  await act(async () => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object') Object.assign(out, flattenStrings(v, key))
  }
  return out
}

for (const locale of ['zh-CN', 'en'] as const) {
  const isEn = locale === 'en'
  const viewportWidth = isEn ? 1440 : 390

  describe(`ADM-SEO-STATE-FRAMES (${locale} · ${viewportWidth}px)`, () => {
    it('站长工具与站点地图：seoVerify -> seoVerifyFail（诚实未接入/非法 TXT）-> seoReceipt（合法 sitemap 入队）', async () => {
      await mount(locale, 'overview', viewportWidth)

      const openBtn = get<HTMLButtonElement>('[data-seo-action="open-webmaster-verify"]')
      expect(openBtn.className).toContain('min-h-11')
      await click(openBtn)

      const verifyCard = get('[data-seo-state="seoVerify"]')
      expect(verifyCard.textContent).toMatch(isEn ? /Webmaster Tools & Sitemap/i : /站长工具与站点地图/)
      expect(verifyCard.textContent).toMatch(/MX/)

      const txtInput = get<HTMLInputElement>('[data-seo-field="verify-txt"]')
      const sitemapInput = get<HTMLInputElement>('[data-seo-field="verify-sitemap"]')
      expect(txtInput.className).toContain('min-h-11')
      expect(sitemapInput.className).toContain('min-h-11')

      // 1) 空 TXT 记录触发校验失败 -> seoVerifyFail
      await click(get<HTMLButtonElement>('[data-seo-action="verify-check"]'))
      const failCard = get('[data-seo-state="seoVerifyFail"]')
      expect(failCard.querySelector('[role="alert"]')).toBeTruthy()
      expect(failCard.textContent).toMatch(isEn ? /Verification Not Passed/i : /站长验证暂未通过/)

      // 返回重试保留输入
      await click(get<HTMLButtonElement>('[data-seo-action="verify-retry"]'))
      expect(host.querySelector('[data-seo-state="seoVerifyFail"]')).toBeNull()
      expect(get('[data-seo-state="seoVerify"]')).toBeTruthy()

      // 2) 合法格式 TXT 但外部站长平台未配置 -> 仍诚实进入 seoVerifyFail，不伪造已通过
      await setInput(get<HTMLInputElement>('[data-seo-field="verify-txt"]'), 'google-site-verification=abc123token')
      await click(get<HTMLButtonElement>('[data-seo-action="verify-check"]'))
      const unconfiguredFail = get('[data-seo-state="seoVerifyFail"]')
      expect(unconfiguredFail.querySelector('[role="alert"]')).toBeTruthy()
      expect(unconfiguredFail.textContent).toMatch(isEn ? /not connected|not configured/i : /未配置|尚未接入|未接通/)

      // 回到 seoVerify 并校验非法 sitemap 路径
      await click(get<HTMLButtonElement>('[data-seo-action="verify-retry"]'))
      expect(get<HTMLInputElement>('[data-seo-field="verify-txt"]').value).toBe('google-site-verification=abc123token')
      await setInput(get<HTMLInputElement>('[data-seo-field="verify-sitemap"]'), 'bad-sitemap.txt')
      await click(get<HTMLButtonElement>('[data-seo-action="submit-sitemap-queue"]'))
      expect(get('[data-seo-state="seoVerifyFail"]')).toBeTruthy()

      // 3) 修正为合法 sitemap 路径 -> 进入 seoReceipt（提交已受理）
      await click(get<HTMLButtonElement>('[data-seo-action="verify-retry"]'))
      await setInput(get<HTMLInputElement>('[data-seo-field="verify-sitemap"]'), '/sitemap.xml')
      await click(get<HTMLButtonElement>('[data-seo-action="submit-sitemap-queue"]'))
      const receiptCard = get('[data-seo-state="seoReceipt"]')
      expect(receiptCard.querySelector('[role="status"]')).toBeTruthy()
      expect(receiptCard.textContent).toMatch(isEn ? /Submission Queued/i : /提交已受理/)
      expect(receiptCard.textContent).toContain('/sitemap.xml')

      // 返回站长工具 & 返回概览
      await click(get<HTMLButtonElement>('[data-seo-action="receipt-back-verify"]'))
      expect(get('[data-seo-state="seoVerify"]')).toBeTruthy()
      await click(get<HTMLButtonElement>('[data-seo-action="verify-close"]'))
      expect(host.querySelector('[data-seo-state="seoVerify"]')).toBeNull()

      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })

    it('301 跳转：redirect 与 redirectFail 状态画框、错误聚焦与返回修正/回列表', async () => {
      await mount(locale, 'redirects', viewportWidth)
      expect(get('[data-seo-state="redirect"]')).toBeTruthy()

      const fromInput = get<HTMLInputElement>('[data-seo-field="redirect-from"]')
      const toInput = get<HTMLInputElement>('[data-seo-field="redirect-to"]')
      const submitBtn = get<HTMLButtonElement>('[data-seo-form="redirect"] button[type="submit"]')

      // 先添加一条合法规则，验证失败时旧规则保持不变
      await setInput(fromInput, '/old-catalog')
      await setInput(toInput, '/products')
      await click(submitBtn)
      expect(host.querySelector('[data-seo-state="redirectFail"]')).toBeNull()

      // 1) 源与目标相同 -> 触发 redirectFail
      await setInput(fromInput, '/same-url')
      await setInput(toInput, '/same-url')
      await click(submitBtn)

      const failCard = get('[data-seo-state="redirectFail"]')
      expect(failCard.textContent).toMatch(isEn ? /Cannot Save Redirect/i : /不能保存此跳转/)
      expect(failCard.textContent).toContain('/same-url')
      expect(get('[data-seo-error="redirect"][role="alert"]')).toBeTruthy()

      // 点击“返回修正”收起失败引导卡并保留用户输入
      const fixBtn = get<HTMLButtonElement>('[data-seo-action="redirect-fix"]')
      expect(fixBtn.className).toContain('min-h-11')
      await click(fixBtn)
      expect(host.querySelector('[data-seo-state="redirectFail"]')).toBeNull()
      expect(fromInput.value).toBe('/same-url')

      // 2) 构成循环跳转 -> 再次进入 redirectFail，点“回跳转列表”清空错误输入且保留既有规则
      await setInput(fromInput, '/products')
      await setInput(toInput, '/old-catalog')
      await click(submitBtn)
      expect(get('[data-seo-state="redirectFail"]')).toBeTruthy()

      const backListBtn = get<HTMLButtonElement>('[data-seo-action="redirect-back-list"]')
      expect(backListBtn.className).toContain('min-h-11')
      await click(backListBtn)
      expect(host.querySelector('[data-seo-state="redirectFail"]')).toBeNull()
      expect(fromInput.value).toBe('')
      expect(toInput.value).toBe('')
      expect(get('[data-seo-redirect-list]').textContent).toContain('/old-catalog')

      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })

    it('逐页编辑：seoReview（审核页面修改）与 seoSaved（变更已保存）流转与跨语种清理', async () => {
      await mount(locale, 'pages', viewportWidth)

      const openReviewBtn = get<HTMLButtonElement>('[data-seo-action="open-review"]')
      expect(openReviewBtn.className).toContain('min-h-11')
      await click(openReviewBtn)

      const reviewCard = get('[data-seo-state="seoReview"]')
      expect(reviewCard.textContent).toMatch(isEn ? /Review Page Changes/i : /审核页面修改/)

      // 在审核卡片中确认保存到草稿 -> 展示 seoSaved 画框与既有 page-saved 状态
      const reviewSaveBtn = get<HTMLButtonElement>('[data-seo-action="review-save"]')
      expect(reviewSaveBtn.className).toContain('min-h-11')
      await click(reviewSaveBtn)

      expect(get('[data-seo-status="page-saved"][role="status"]')).toBeTruthy()
      const savedCard = get('[data-seo-state="seoSaved"]')
      expect(savedCard.textContent).toMatch(isEn ? /Changes Saved/i : /变更已保存/)
      expect(savedCard.textContent).toMatch(/canonical/i)

      // 修改标题后 seoSaved 自动收起，不冒用旧保存态
      await setInput(get<HTMLInputElement>('[data-seo-field="title"]'), 'Updated Verified Title')
      expect(host.querySelector('[data-seo-state="seoSaved"]')).toBeNull()

      // 重新保存并通过 seoSaved 快捷按钮跳转至 301 与页面体检
      await click(get<HTMLButtonElement>('[data-seo-form="page-meta"] button[type="submit"]'))
      expect(get('[data-seo-state="seoSaved"]')).toBeTruthy()
      const gotoRedirects = get<HTMLButtonElement>('[data-seo-action="saved-goto-redirects"]')
      expect(gotoRedirects.className).toContain('min-h-11')
      await click(gotoRedirects)
      expect(get('[data-seo-panel="redirects"]')).toBeTruthy()

      // 回到 pages -> 打开 review -> 点击返回页面体检切到 health
      await click(get<HTMLButtonElement>('#seo-tab-pages'))
      await click(get<HTMLButtonElement>('[data-seo-action="open-review"]'))
      await click(get<HTMLButtonElement>('[data-seo-action="review-back-health"]'))
      expect(get('[data-seo-panel="health"]')).toBeTruthy()

      if (isEn) expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    })
  })
}

describe('ADM-SEO-STATE-FRAMES · 双语消息对齐与文案卫生', () => {
  it('zh-CN.json 与 en.json 键集合完全一致，英文无中文，且不含开发原型腔', () => {
    const zh = flattenStrings(JSON.parse(readFileSync(resolve(seoMsgDir, 'zh-CN.json'), 'utf8')))
    const en = flattenStrings(JSON.parse(readFileSync(resolve(seoMsgDir, 'en.json'), 'utf8')))

    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())

    const forbidden = [/原型演练/, /模拟验证/, /模拟回执/, /示例提交/, /示例草稿/, /演练/, /\bR[23]\b/]
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh-CN:${k}`).not.toBe('')
      for (const re of forbidden) {
        expect(v, `zh-CN:${k} 命中禁用原型腔 ${re}`).not.toMatch(re)
      }
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en:${k}`).not.toBe('')
      expect(v, `en:${k} 含中文残留`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en:${k} 命中原型腔`).not.toMatch(/\b(prototype drill|simulated receipt|sample submission|R2|R3)\b/i)
    }
  })
})
