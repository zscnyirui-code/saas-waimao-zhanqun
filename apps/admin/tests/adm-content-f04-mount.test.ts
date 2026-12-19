// @vitest-environment happy-dom
// ADM-CONTENT-F04-MOUNT 独立验收测试（J2-03 TDD 先行）：
// 1. /inquiries（SalesInquiriesDesktop）按需挂载 F04 询盘通知失败与同号恢复 8 态面板：
//    - 默认折叠原生 <details>，零额外按钮/表单/请求/button[aria-expanded]，<summary> 内不含标题元素；
//    - 展开后可切换全部 8 态并触发动作流转（email_failed -> in_app_queued、recovery_temp_rejected -> recovery_waiting、返回折叠）；
//    - 优先绑定当前选中真实询盘数据，无选中时诚实占位，零虚构样例与零英文中文混排；
// 2. /products & /products/catalog（ProductsCatalogWorkbench）按需挂载 CT 商户内容工作台 6 态面板：
//    - 默认折叠原生 <details>，零额外按钮/表单/请求/time，<summary> 内不含标题元素；
//    - 展开后可切换全部 6 态并触发动作流转（packaging_fields -> packaging_saved、price_private -> version_compare、返回折叠）；
//    - 优先绑定真实产品快照 SKU，零虚构样例、零硬编码色值与零英文中文混排。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MerchantProductsSnapshotView, ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { getInquiryNotificationCopy, INQUIRY_NOTIFICATION_STATES } from '@/components/desktop/inquiries-notification-messages'
import { getProductContentStateCopy, PRODUCT_CONTENT_STATE_KINDS } from '@/components/desktop/products-content-messages'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import type { DesktopInquiryRow } from '@/components/desktop/sales-view-state'

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = resolve(HERE, '../src/components/desktop')

const SAMPLE_INQUIRY: DesktopInquiryRow = {
  id: 'inq-real-881',
  buyerName: 'Nadia Tan',
  company: 'Selangor Trade Sdn Bhd',
  country: 'MY',
  summary: 'Requesting IEC test report and carton load details.',
  status: 'new',
  mine: true,
  receivedLabel: '2026-12-15 10:00',
  channel: 'web',
  email: 'nadia@selangor-trade.example',
  phone: '+60-3-5550-0199',
  source: 'website',
  history: 'Direct intake',
  owner: 'Assigned to you',
}

const SAMPLE_SNAPSHOT: MerchantProductsSnapshotView = {
  products: [
    {
      id: 'prod-real-502',
      categoryId: null,
      categoryNameZh: '工业照明',
      sku: 'HB-200W-PRO',
      modelNo: 'HB-200W',
      nameZh: '工业高棚灯 200W',
      slug: 'highbay-200w-pro',
      status: 'DRAFT',
      priceDisplay: 'INQUIRY',
      confirmedFactCount: 3,
      expiredFactCount: 1,
      mainAssetId: null,
      localesWithCopy: ['en'],
      revisionCount: 2,
      updatedAtIso: '2026-12-15T04:00:00.000Z',
    },
  ],
  categories: [],
  uploadedImageAssets: [],
}

function toggleDetails(details: HTMLDetailsElement, open: boolean): void {
  details.open = open
  details.dispatchEvent(new Event('toggle', { bubbles: false }))
}

function findButtonByText(scope: ParentNode, label: string): HTMLButtonElement {
  const btn = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === label)
  if (!btn) throw new Error(`Expected button "${label}"`)
  return btn
}

describe('ADM-CONTENT-F04-MOUNT · 询盘通知恢复与产品内容工作台按需挂载验收', () => {
  let host: HTMLDivElement
  let root: Root
  const network = vi.fn<typeof fetch>()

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
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · SalesInquiriesDesktop 默认折叠 F04 面板（零额外表单/按钮/请求），展开后覆盖全部 8 态且绑定真实询盘并可流转',
    async (locale) => {
      const notifCopy = getInquiryNotificationCopy(locale)

      await act(async () =>
        root.render(
          h(SalesInquiriesDesktop, {
            locale,
            initialState: 'empty',
            escalationHref: '/inquiries/escalation',
            escalationLabel: locale === 'en' ? 'Escalation' : '超时升级',
            items: [SAMPLE_INQUIRY],
          }),
        ),
      )

      // 1. 默认折叠：兼容既有锁测（无 button[aria-expanded]、无原生表单、无提前挂载面板）
      const details = host.querySelector<HTMLDetailsElement>('details[data-f04-notification-disclosure]')
      expect(details).not.toBeNull()
      expect(details?.open).toBe(false)
      expect(details?.querySelector('summary h1, summary h2, summary h3, summary h4')).toBeNull()
      expect(host.querySelector('[data-f04-notification-body]')).toBeNull()
      expect(host.querySelector('[data-inquiry-notification-state]')).toBeNull()
      expect(host.querySelector('form,input,select,textarea,button[aria-expanded]')).toBeNull()

      // 2. 展开后呈现全部 8 态切换与真实询盘字段
      await act(async () => {
        if (details) toggleDetails(details, true)
      })
      const body = host.querySelector<HTMLElement>('[data-f04-notification-body]')
      expect(body).not.toBeNull()
      expect(host.querySelector('form,input,select,textarea,button[aria-expanded]')).toBeNull()

      for (const state of INQUIRY_NOTIFICATION_STATES) {
        const optionBtn = body?.querySelector<HTMLButtonElement>(`button[data-f04-state-option="${state}"]`)
        expect(optionBtn, `缺少通知恢复状态按钮 ${state}`).not.toBeNull()
        await act(async () => optionBtn?.click())
        expect(optionBtn?.getAttribute('aria-pressed')).toBe('true')
        const panel = body?.querySelector<HTMLElement>(`[data-inquiry-notification-state="${state}"]`)
        expect(panel, `未渲染状态面板 ${state}`).not.toBeNull()
        expect(panel?.textContent).toContain(SAMPLE_INQUIRY.id)
        expect(panel?.textContent).toContain(SAMPLE_INQUIRY.buyerName)
        expect(panel?.textContent).not.toMatch(/INQ-2026-0246|Acme Lighting|LumenPro|DL-12/i)
        if (locale === 'en') {
          expect(body?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }
      }

      // 3. 验证动作流转：email_failed -> in_app_queued；recovery_temp_rejected -> recovery_waiting（禁重复提交）
      await act(async () => body?.querySelector<HTMLButtonElement>('button[data-f04-state-option="email_failed"]')?.click())
      await act(async () => findButtonByText(body as HTMLElement, notifCopy.actions.useInApp).click())
      expect(body?.querySelector('[data-inquiry-notification-state="in_app_queued"]')).not.toBeNull()
      expect(body?.querySelector('[data-f04-feedback]')?.getAttribute('role')).toBe('status')

      await act(async () => body?.querySelector<HTMLButtonElement>('button[data-f04-state-option="recovery_temp_rejected"]')?.click())
      await act(async () => findButtonByText(body as HTMLElement, notifCopy.actions.retryEmail).click())
      const waitingPanel = body?.querySelector<HTMLElement>('[data-inquiry-notification-state="recovery_waiting"]')
      expect(waitingPanel?.getAttribute('aria-busy')).toBe('true')

      // 4. 返回询盘列表动作收起面板
      await act(async () => body?.querySelector<HTMLButtonElement>('button[data-f04-state-option="email_failed"]')?.click())
      await act(async () => findButtonByText(body as HTMLElement, notifCopy.actions.backToList).click())
      expect(details?.open).toBe(false)
      expect(host.querySelector('[data-f04-notification-body]')).toBeNull()
    },
  )

  it.each(['zh-CN', 'en'] as const)(
    '%s · ProductsCatalogWorkbench 默认折叠内容工作台（零额外按钮/time/请求），展开后覆盖全部 6 态且绑定真实 SKU 并可流转',
    async (locale) => {
      const contentCopy = getProductContentStateCopy(locale)

      await act(async () =>
        root.render(
          h(ProductsCatalogWorkbench, {
            locale,
            initialState: 'empty',
            liveEnabled: true,
            initialSnapshot: SAMPLE_SNAPSHOT,
          }),
        ),
      )

      // 1. 默认折叠：零提前挂载按钮与 <time>
      const details = host.querySelector<HTMLDetailsElement>('details[data-ct-content-states-disclosure]')
      expect(details).not.toBeNull()
      expect(details?.open).toBe(false)
      expect(details?.querySelector('summary h1, summary h2, summary h3, summary h4')).toBeNull()
      expect(host.querySelector('[data-ct-content-states-body]')).toBeNull()
      expect(host.querySelector('[data-product-content-state]')).toBeNull()

      // 2. 展开后覆盖全部 6 态并绑定真实 SKU
      await act(async () => {
        if (details) toggleDetails(details, true)
      })
      const body = host.querySelector<HTMLElement>('[data-ct-content-states-body]')
      expect(body).not.toBeNull()

      for (const kind of PRODUCT_CONTENT_STATE_KINDS) {
        const optionBtn = body?.querySelector<HTMLButtonElement>(`button[data-ct-state-option="${kind}"]`)
        expect(optionBtn, `缺少内容工作台状态按钮 ${kind}`).not.toBeNull()
        await act(async () => optionBtn?.click())
        expect(optionBtn?.getAttribute('aria-pressed')).toBe('true')
        const panel = body?.querySelector<HTMLElement>(`[data-product-content-state="${kind}"]`)
        expect(panel, `未渲染内容状态面板 ${kind}`).not.toBeNull()
        expect(panel?.textContent).toContain('HB-200W-PRO')
        expect(panel?.textContent).not.toMatch(/DL-12|LumenPro|Acme Lighting|PL-66/i)
        if (locale === 'en') {
          expect(body?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
        }
      }

      // 3. 验证动作流转：packaging_fields -> packaging_saved；price_private -> version_compare；返回产品收起
      await act(async () => body?.querySelector<HTMLButtonElement>('button[data-ct-state-option="packaging_fields"]')?.click())
      await act(async () => findButtonByText(body as HTMLElement, contentCopy.states.packaging_fields.primaryAction).click())
      expect(body?.querySelector('[data-product-content-state="packaging_saved"]')).not.toBeNull()
      expect(body?.querySelector('[data-ct-feedback]')?.getAttribute('role')).toBe('status')

      await act(async () => body?.querySelector<HTMLButtonElement>('button[data-ct-state-option="price_private"]')?.click())
      await act(async () => findButtonByText(body as HTMLElement, contentCopy.states.price_private.secondaryAction).click())
      expect(body?.querySelector('[data-product-content-state="version_compare"]')).not.toBeNull()

      await act(async () => findButtonByText(body as HTMLElement, contentCopy.states.version_compare.tertiaryAction).click())
      expect(details?.open).toBe(false)
      expect(host.querySelector('[data-ct-content-states-body]')).toBeNull()
    },
  )

  it('挂载文件严守 Tokens v2（零硬编码色值/非标字号）且不包含原型演示字样', () => {
    for (const rel of ['sales-inquiries.tsx', 'catalog-products.tsx']) {
      const src = readFileSync(resolve(DESKTOP_DIR, rel), 'utf8')
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${rel} 禁止任意非标字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${rel} 禁止原型演示字样`).not.toMatch(/设计演练|演示草稿|仅模拟|本地预览模拟|DL-12|INQ-2026-0246/)
    }
  })
})
