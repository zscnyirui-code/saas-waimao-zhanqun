// @vitest-environment happy-dom
// Wave 4 Track-2/3 收口 ADM-MOBILE-SHEETS-ONBOARDING-WIRE 独立验收测试（J2-03）：
// 1. 手机端 /content 内容工作台入口：MoreGroupedCards（M06 经营卡）双语渲染 a[href="/content"] 且无未翻译中文，
//    MoreSheet 源码挂载 href="/content"（data-mobile-nav-content="true" + min-h-11），同时严格保留 nav.ts 14 项 DESKTOP_NAV 不变；
// 2. 剩余两套手机操作弹层挂载收口：
//    - OpsWalletWorkbench 挂载 OG08 MobileTopupActionSheet（data-mobile-topup-trigger -> data-topup-tier="30000" ->
//      data-topup-action="bank-transfer" -> 关闭弹层并呈现 /wallet/transfer?amountMinor=30000 交接入口）；
//    - MoreGroupedCards 挂载 OG09 MobileShareActionSheet（data-mobile-share-trigger -> data-share-action="copy" ->
//      调用 navigator.clipboard.writeText 并输出 role="status" 无障碍回执）；
// 3. OnboardingWizard 步骤 2..6 真库子工作台导航与按需真接口同步：
//    初始挂载与步骤切换保持 0 次 fetch，步骤 2..6 完整呈现 6 个真库子工作台入口（min-h-11），
//    点击 sync-live-facts / sync-live-releases 按需拉取 GET /api/merchant/facts 与 GET /api/releases 并呈现 role="status" / role="alert"。

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'
import { DESKTOP_NAV } from '@/components/nav'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)

  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '')
      }
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open')
        this.dispatchEvent(new Event('close'))
      }
    }
  }
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(node: ReactNode): Promise<void> {
  await act(async () => root.render(node))
}

describe('ADM-MOBILE-SHEETS-ONBOARDING-WIRE · 手机端 /content 导航、OG08/OG09 操作弹层与开通向导真库接口贯通验收', () => {
  it('1. MoreGroupedCards 与 MoreSheet 补齐 /content 内容工作台双语入口（>=44px），且严格保留 DESKTOP_NAV 14 项锁定结构', async () => {
    expect(DESKTOP_NAV).toHaveLength(14)
    expect(DESKTOP_NAV.map((item) => item.key)).toEqual([
      'home',
      'inquiries',
      'liveChat',
      'customers',
      'quotes',
      'site',
      'products',
      'facts',
      'assets',
      'marketing',
      'automation',
      'analytics',
      'wallet',
      'settings',
    ])

    await mount(h(MoreGroupedCards, { locale: 'zh-CN', current: '/more' }))
    const zhContentLink = container.querySelector<HTMLAnchorElement>('[data-m06-card="business"] a[href="/content"]')
    expect(zhContentLink).toBeTruthy()
    expect(zhContentLink?.textContent).toContain('内容工作台')
    expect(zhContentLink?.getAttribute('class') ?? '').toMatch(/min-h-(?:11|\[47px\])/)

    await mount(h(MoreGroupedCards, { locale: 'en', current: '/more' }))
    const enBusinessCard = container.querySelector<HTMLElement>('[data-m06-card="business"]')
    const enContentLink = container.querySelector<HTMLAnchorElement>('[data-m06-card="business"] a[href="/content"]')
    expect(enContentLink).toBeTruthy()
    expect(enContentLink?.textContent).toContain('Content Workbench')
    expect(enBusinessCard?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)

    const moreSheetSrc = readFileSync(resolve(ADMIN_SRC, 'components/more-sheet.tsx'), 'utf8')
    expect(moreSheetSrc).toContain('href="/content"')
    expect(moreSheetSrc).toContain('data-mobile-nav-content="true"')
    expect(moreSheetSrc).toContain('min-h-11')
  })

  it('2. OpsWalletWorkbench 挂载 OG08 MobileTopupActionSheet，选择充值档位与对公转账后生成带金额参数的转账交接链接', async () => {
    await mount(h(OpsWalletWorkbench, { locale: 'zh-CN' }))

    const topupTrigger = container.querySelector<HTMLButtonElement>('[data-mobile-topup-trigger="true"]')
    expect(topupTrigger).toBeTruthy()
    expect(topupTrigger?.getAttribute('class') ?? '').toContain('min-h-11')

    await act(async () => {
      topupTrigger?.click()
    })

    const tier300 = document.body.querySelector<HTMLButtonElement>('[data-topup-tier="30000"]')
    expect(tier300).toBeTruthy()
    await act(async () => {
      tier300?.click()
    })

    const bankTransferAction = document.body.querySelector<HTMLButtonElement>('[data-topup-action="bank-transfer"]')
    expect(bankTransferAction).toBeTruthy()
    await act(async () => {
      bankTransferAction?.click()
    })

    const handoffLink = container.querySelector<HTMLAnchorElement>('[data-selected-topup-transfer-link="true"]')
    expect(handoffLink).toBeTruthy()
    expect(handoffLink?.getAttribute('href')).toBe('/wallet/transfer?amountMinor=30000')
    expect(handoffLink?.getAttribute('class') ?? '').toContain('min-h-11')
  })

  it('3. MoreGroupedCards 挂载 OG09 MobileShareActionSheet，支持一键复制分享链接并播报 role="status" 回执', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    await mount(h(MoreGroupedCards, { locale: 'zh-CN', current: '/more' }))

    const shareTrigger = container.querySelector<HTMLButtonElement>('[data-mobile-share-trigger="true"]')
    expect(shareTrigger).toBeTruthy()
    expect(shareTrigger?.getAttribute('class') ?? '').toContain('min-h-11')

    await act(async () => {
      shareTrigger?.click()
    })

    const copyBtn = document.body.querySelector<HTMLButtonElement>('[data-share-action="copy"]')
    expect(copyBtn).toBeTruthy()
    await act(async () => {
      copyBtn?.click()
    })

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(String(writeText.mock.calls[0]?.[0] ?? '')).toMatch(/^https?:\/\//)
    const statusRegion = document.body.querySelector('[role="status"]')
    expect(statusRegion?.textContent?.trim().length ?? 0).toBeGreaterThan(0)
  })

  it('4. OnboardingWizard 步骤 2..6 串联 6 个真库子工作台（默认 0 次 fetch），点击同步按钮按需请求 /api/merchant/facts 与 /api/releases', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    await mount(h(OnboardingWizard, { locale: 'zh-CN' }))
    expect(fetchMock).not.toHaveBeenCalled()

    const clickNext = async () => {
      const nextBtn = container.querySelector<HTMLButtonElement>('[data-onboarding-action="next"]')
      expect(nextBtn).toBeTruthy()
      await act(async () => {
        nextBtn?.click()
      })
    }

    // Step 1 -> Step 2 (upload)：0 次 fetch，呈现 resume-import 真库子工作台链接
    await clickNext()
    expect(fetchMock).not.toHaveBeenCalled()
    const resumeLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/resume-import"][data-onboarding-subroute="resume-import"]')
    expect(resumeLink).toBeTruthy()
    expect(resumeLink?.getAttribute('class') ?? '').toContain('min-h-11')

    // Step 2 -> Step 3 (capture)：呈现 fact-review 链接 + 按需同步 /api/merchant/facts（含成功与非 2xx 错误回执）
    await clickNext()
    expect(fetchMock).not.toHaveBeenCalled()
    const factReviewLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/fact-review"][data-onboarding-subroute="fact-review"]')
    expect(factReviewLink).toBeTruthy()
    expect(factReviewLink?.getAttribute('class') ?? '').toContain('min-h-11')

    const syncFactsBtn = container.querySelector<HTMLButtonElement>('[data-onboarding-action="sync-live-facts"]')
    expect(syncFactsBtn).toBeTruthy()
    expect(syncFactsBtn?.getAttribute('class') ?? '').toContain('min-h-11')

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'external_unavailable' }), { status: 503 }))
    await act(async () => {
      syncFactsBtn?.click()
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).toContain('/api/merchant/facts')
    const factErr = container.querySelector('[data-onboarding-live-error]')
    expect(factErr).toBeTruthy()
    expect(factErr?.getAttribute('role')).toBe('alert')

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            { id: 'f-1', status: 'CONFIRMED' },
            { id: 'f-2', status: 'CONFIRMED' },
            { id: 'f-3', status: 'DRAFT' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await act(async () => {
      syncFactsBtn?.click()
    })
    const factsStatus = container.querySelector('[data-onboarding-live-facts-status]')
    expect(factsStatus).toBeTruthy()
    expect(factsStatus?.getAttribute('role')).toBe('status')
    expect(factsStatus?.textContent).toContain('2')
    expect(factsStatus?.textContent).toContain('1')

    // Step 3 -> Step 4 (theme)：呈现 plan-estimate 与 first-fund 两个真库子工作台链接
    const callsBeforeStep4 = fetchMock.mock.calls.length
    await clickNext()
    expect(fetchMock.mock.calls.length).toBe(callsBeforeStep4)
    const planLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/plan-estimate"][data-onboarding-subroute="plan-estimate"]')
    const fundLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/first-fund"][data-onboarding-subroute="first-fund"]')
    expect(planLink).toBeTruthy()
    expect(fundLink).toBeTruthy()
    expect(planLink?.getAttribute('class') ?? '').toContain('min-h-11')
    expect(fundLink?.getAttribute('class') ?? '').toContain('min-h-11')

    // Step 4 -> Step 5 (generate)：呈现 style-preview 链接 + 按需同步 /api/releases
    await clickNext()
    const stylePreviewLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/style-preview"][data-onboarding-subroute="style-preview"]')
    expect(stylePreviewLink).toBeTruthy()
    expect(stylePreviewLink?.getAttribute('class') ?? '').toContain('min-h-11')

    const syncReleasesBtn = container.querySelector<HTMLButtonElement>('[data-onboarding-action="sync-live-releases"]')
    expect(syncReleasesBtn).toBeTruthy()
    expect(syncReleasesBtn?.getAttribute('class') ?? '').toContain('min-h-11')

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          site: { currentReleaseId: 'rel-live-1' },
          releases: [{ id: 'rel-live-1', version: 1, status: 'LIVE', rollbackOfId: null }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await act(async () => {
      syncReleasesBtn?.click()
    })
    expect(String(fetchMock.mock.calls.at(-1)?.[0] ?? '')).toContain('/api/releases')
    const releasesStatus = container.querySelector('[data-onboarding-live-releases-status]')
    expect(releasesStatus).toBeTruthy()
    expect(releasesStatus?.getAttribute('role')).toBe('status')
    expect(releasesStatus?.textContent).toContain('1')

    // Step 5 -> Step 6 (launch)：呈现 preflight 上线前体检真库子工作台链接
    const callsBeforeStep6 = fetchMock.mock.calls.length
    await clickNext()
    expect(fetchMock.mock.calls.length).toBe(callsBeforeStep6)
    const preflightLink = container.querySelector<HTMLAnchorElement>('a[href="/onboarding/preflight"][data-onboarding-subroute="preflight"]')
    expect(preflightLink).toBeTruthy()
    expect(preflightLink?.getAttribute('class') ?? '').toContain('min-h-11')
  })
})
