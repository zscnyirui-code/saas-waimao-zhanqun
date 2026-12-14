// @vitest-environment happy-dom
// LAUNCH-P0-ADMIN-CORE-WIRING（P0 商户后台五大核心操作页 UI 真实接线验收测试）：
// 验证 5 个核心操作页客户端工作台：
//   1) 首次挂载零静默自动 fetch、严格保持既有 DOM 卫生边界（主视图零泄露会话 ID、/inquiries 与 /facts 主区零原生表单控件、/quotes 主区零 <article>）；
//   2) 开通向导目标市场与站点语言显式保存（POST /api/onboarding/markets）与新会话读回（GET /api/onboarding/markets）；
//   3) 商品工作台（liveEnabled）新建/保存多语种文案/切换 ACTIVE 与事实账本（liveEnabled）新建候选事实、人工确认及 UTC 到期状态展示；
//   4) 站点发布台（SiteReleasesConsole）显式触发发布、展示质检阻断详情、展示真实上线版本回执及回滚旧版本；
//   5) 询盘工作台（liveEnabled）加载收件箱、在 D33 抽屉展示买家原文、未决价格待填项阻断发送、清空后批准排入沙盒队列并如实展示 SANDBOX_QUEUE；
//   6) 报价收款工作台（liveEnabled）在 D23 抽屉创建报价草稿、批准签发正式单号、创建收款请求并如实展示 PSP_SANDBOX 测试模式标识。
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingProgress } from '@/app/onboarding/onboarding-progress'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { SiteReleasesConsole } from '@/app/site/releases/site-releases-console'
import { FactsDesktopWorkbench } from '@/components/desktop/catalog-facts'
import { ProductsCatalogWorkbench } from '@/components/desktop/catalog-products'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { SalesQuotesDesktop } from '@/components/desktop/sales-quotes'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, nextValue: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, nextValue)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('LAUNCH-P0-ADMIN-CORE-WIRING 商户后台五大操作页 UI 交互与诚实回执验收', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('Slice 1 UI（/onboarding）：挂载零自动请求，显式保存目标市场与站点语言并在新挂载会话中读回', async () => {
    const sessionId = '2a000000-0000-4000-8000-000000000099'
    let currentStep = 'MARKETS'
    let completedSteps = ['INDUSTRY']
    let savedMarkets: string[] = []
    let savedLocales: string[] = []
    let savedDefaultLocale = 'en'

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/onboarding/session' && method === 'POST') {
        return jsonResponse({
          session: {
            id: sessionId,
            status: 'IN_PROGRESS',
            currentStep,
            completedSteps,
          },
        })
      }
      if (url === '/api/onboarding/markets' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          sessionId: string
          targetMarkets: string[]
          siteLocales: string[]
          defaultLocale: string
        }
        savedMarkets = body.targetMarkets
        savedLocales = body.siteLocales
        savedDefaultLocale = body.defaultLocale
        currentStep = 'MATERIALS'
        completedSteps = ['INDUSTRY', 'MARKETS']
        return jsonResponse({
          changed: true,
          session: {
            id: body.sessionId,
            status: 'IN_PROGRESS',
            currentStep,
            completedSteps,
            industryCode: 'launch_lighting_pack',
            businessType: 'oem',
            targetMarkets: savedMarkets,
            siteLocales: savedLocales,
            defaultLocale: savedDefaultLocale,
          },
        })
      }
      if (url === '/api/onboarding/markets' && method === 'GET') {
        return jsonResponse({
          session: {
            id: sessionId,
            status: 'IN_PROGRESS',
            currentStep,
            completedSteps,
            industryCode: 'launch_lighting_pack',
            businessType: 'oem',
            targetMarkets: savedMarkets,
            siteLocales: savedLocales,
            defaultLocale: savedDefaultLocale,
          },
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(h(OnboardingWizard, { locale: 'en', progress: h(OnboardingProgress, { locale: 'en' }) }))
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    // 显式读取服务端开通会话
    const loadSessionBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === 'Start or resume setup')
    expect(loadSessionBtn).toBeDefined()
    await act(async () => {
      loadSessionBtn?.click()
    })
    await flushUi()

    // 勾选目标市场 DE 与 US，保存至服务端
    const saveMarketsBtn = host.querySelector<HTMLButtonElement>('[data-onboarding-markets-action="save"]')
    expect(saveMarketsBtn).not.toBeNull()
    await act(async () => {
      saveMarketsBtn?.click()
    })
    await flushUi()

    expect(savedMarkets.length).toBeGreaterThanOrEqual(1)
    expect(savedLocales).toContain('en')
    expect(host.querySelector('[data-onboarding-markets-status="saved"]')).not.toBeNull()
    expect(host.innerHTML).not.toContain(sessionId)

    // 模拟新会话重新挂载并显式点击读取市场与语言配置
    await act(async () => {
      root.unmount()
    })
    root = createRoot(host)
    await act(async () => {
      root.render(h(OnboardingWizard, { locale: 'en', progress: h(OnboardingProgress, { locale: 'en' }) }))
    })

    const loadMarketsBtn = host.querySelector<HTMLButtonElement>('[data-onboarding-markets-action="load"]')
    expect(loadMarketsBtn).not.toBeNull()
    await act(async () => {
      loadMarketsBtn?.click()
    })
    await flushUi()

    expect(host.querySelector('[data-onboarding-markets-status="loaded"]')).not.toBeNull()
  })

  it('Slice 2 UI（/products + /facts）：liveEnabled 下新建上架商品、新建与确认候选事实并展示 UTC 到期标识', async () => {
    const productId = '2b000000-0000-4000-8000-000000000010'
    const draftFactId = '2b000000-0000-4000-8000-000000000020'
    const expiredFactId = '2b000000-0000-4000-8000-000000000021'

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/merchant/products' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { nameZh: string; slug: string; sku?: string; modelNo?: string }
        return jsonResponse(
          {
            product: {
              id: productId,
              categoryId: null,
              categoryNameZh: null,
              sku: body.sku ?? 'AL-100',
              modelNo: body.modelNo ?? 'M-100',
              nameZh: body.nameZh,
              slug: body.slug,
              status: 'DRAFT',
              priceDisplay: 'INQUIRY',
              confirmedFactCount: 0,
              expiredFactCount: 0,
              mainAssetId: null,
              localesWithCopy: [],
              revisionCount: 1,
              updatedAtIso: '2026-12-14T06:00:00.000Z',
            },
          },
          201,
        )
      }
      if (url === `/api/merchant/products/${productId}/copy/en` && method === 'PUT') {
        return jsonResponse({ copy: { locale: 'en', title: 'Industrial Floodlight 200W' } })
      }
      if (url === `/api/merchant/products/${productId}/basic` && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { status?: string; nameZh?: string }
        return jsonResponse({
          product: {
            id: productId,
            categoryId: null,
            categoryNameZh: null,
            sku: 'AL-100',
            modelNo: 'M-100',
            nameZh: body.nameZh ?? '工业投光灯 200W',
            slug: 'industrial-floodlight-200w',
            status: body.status ?? 'ACTIVE',
            priceDisplay: 'INQUIRY',
            confirmedFactCount: 1,
            expiredFactCount: 0,
            mainAssetId: null,
            localesWithCopy: ['en'],
            revisionCount: 2,
            updatedAtIso: '2026-12-14T06:05:00.000Z',
          },
        })
      }
      if (url === '/api/merchant/facts' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { attributeKey: string }
        return jsonResponse(
          {
            fact: {
              id: draftFactId,
              subjectType: 'COMPANY',
              subjectId: null,
              subjectLabel: null,
              attributeKey: body.attributeKey,
              valueDisplay: 'ISO 9001 Workshop',
              riskLevel: 'LOW',
              status: 'DRAFT',
              effectiveStatus: 'pending',
              effectiveExpired: false,
              validUntil: null,
              updatedAtIso: '2026-12-14T06:06:00.000Z',
            },
          },
          201,
        )
      }
      if (url === `/api/merchant/facts/${draftFactId}/confirm` && method === 'POST') {
        return jsonResponse({
          fact: {
            id: draftFactId,
            subjectType: 'COMPANY',
            subjectId: null,
            subjectLabel: null,
            attributeKey: 'workshop_summary',
            valueDisplay: 'ISO 9001 Workshop',
            riskLevel: 'LOW',
            status: 'CONFIRMED',
            effectiveStatus: 'confirmed',
            effectiveExpired: false,
            validUntil: null,
            updatedAtIso: '2026-12-14T06:07:00.000Z',
          },
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    // 1. 商品工作台（liveEnabled=true）挂载零 fetch，打开新建抽屉可真实保存并上架
    await act(async () => {
      root.render(
        h(ProductsCatalogWorkbench, {
          locale: 'en',
          liveEnabled: true,
          initialSnapshot: { products: [], categories: [], uploadedImageAssets: [] },
        }),
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const createProdBtn = host.querySelector<HTMLButtonElement>('header button:last-of-type')
    expect(createProdBtn).not.toBeNull()
    await act(async () => {
      createProdBtn?.click()
    })
    await flushUi()

    const nameInput = document.body.querySelector<HTMLInputElement>('[data-product-field="nameZh"]')
    const slugInput = document.body.querySelector<HTMLInputElement>('[data-product-field="slug"]')
    const titleEnInput = document.body.querySelector<HTMLInputElement>('[data-product-field="copyTitleEn"]')
    const statusSelect = document.body.querySelector<HTMLSelectElement>('[data-product-field="status"]')
    const saveProdBtn = document.body.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')
    expect(nameInput).not.toBeNull()
    expect(slugInput).not.toBeNull()
    expect(saveProdBtn?.disabled).toBe(false)

    await act(async () => {
      if (nameInput) setNativeInputValue(nameInput, '工业投光灯 200W')
      if (slugInput) setNativeInputValue(slugInput, 'industrial-floodlight-200w')
      if (titleEnInput) setNativeInputValue(titleEnInput, 'Industrial Floodlight 200W')
      if (statusSelect) {
        statusSelect.value = 'ACTIVE'
        statusSelect.dispatchEvent(new Event('change', { bubbles: true }))
      }
    })
    await act(async () => {
      saveProdBtn?.click()
    })
    await flushUi()

    expect(host.textContent).toContain('工业投光灯 200W')
    expect(host.textContent).toContain('ACTIVE')

    // 2. 事实账本工作台（liveEnabled=true）：主区初始零表单控件，抽屉内新建候选事实、人工确认，且到期页签展示 UTC 到期事实
    await act(async () => {
      root.unmount()
    })
    root = createRoot(host)
    fetchSpy.mockClear()

    await act(async () => {
      root.render(
        h(FactsDesktopWorkbench, {
          locale: 'en',
          incotermsTitle: 'Incoterms',
          liveEnabled: true,
          initialSnapshot: {
            utcToday: '2026-12-14',
            counts: { pending: 0, confirmed: 0, expired: 1, rejected: 0 },
            items: [
              {
                id: expiredFactId,
                subjectType: 'COMPANY',
                subjectId: null,
                subjectLabel: null,
                attributeKey: 'seasonal_tariff_clause',
                valueDisplay: 'Valid until 2026-12-14 UTC',
                riskLevel: 'LOW',
                status: 'CONFIRMED',
                effectiveStatus: 'expired',
                effectiveExpired: true,
                validUntil: '2026-12-14',
                updatedAtIso: '2026-12-01T00:00:00.000Z',
              },
            ],
          },
        }),
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(host.querySelector('form,input,textarea,select,[contenteditable=true]')).toBeNull()

    const openCreateFactBtn = host.querySelector<HTMLButtonElement>('[data-fact-live-action="open-create"]')
    expect(openCreateFactBtn).not.toBeNull()
    await act(async () => {
      openCreateFactBtn?.click()
    })
    await flushUi()

    const attrInput = document.body.querySelector<HTMLInputElement>('[data-fact-field="attributeKey"]')
    const valInput = document.body.querySelector<HTMLInputElement>('[data-fact-field="textValue"]')
    const submitFactBtn = document.body.querySelector<HTMLButtonElement>('[data-fact-live-action="submit-draft"]')
    expect(attrInput).not.toBeNull()
    expect(valInput).not.toBeNull()

    await act(async () => {
      if (attrInput) setNativeInputValue(attrInput, 'workshop_summary')
      if (valInput) setNativeInputValue(valInput, 'ISO 9001 Workshop')
    })
    await act(async () => {
      submitFactBtn?.click()
    })
    await flushUi()

    const confirmFactBtn = host.querySelector<HTMLButtonElement>(`[data-fact-live-action="confirm"][data-fact-id="${draftFactId}"]`)
    expect(confirmFactBtn).not.toBeNull()
    await act(async () => {
      confirmFactBtn?.click()
    })
    await flushUi()

    // 切到 expired 页签核对 UTC 到期标识
    const expiredTabBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"],button')).find((b) => /expired/i.test(b.textContent ?? ''))
    expect(expiredTabBtn).toBeDefined()
    await act(async () => {
      expiredTabBtn?.click()
    })
    await flushUi()

    expect(host.querySelector('[data-fact-effective-status="expired"]')).not.toBeNull()
    expect(host.textContent).toContain('seasonal_tariff_clause')
  })

  it('Slice 3 UI（/site/releases）：显式发布质检阻断展示、通过后真实上线版本回执展示及回滚历史版本', async () => {
    const relV1 = '2c000000-0000-4000-8000-000000000001'
    const relV2 = '2c000000-0000-4000-8000-000000000002'
    const relV3 = '2c000000-0000-4000-8000-000000000003'
    let publishAttempt = 0

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/releases' && method === 'POST') {
        publishAttempt += 1
        if (publishAttempt === 1) {
          return jsonResponse(
            {
              ok: false,
              code: 'validation_failed',
              releaseId: '2c000000-0000-4000-8000-000000000099',
              qaReportId: '2c000000-0000-4000-8000-000000000098',
              findings: [
                {
                  id: 'f-1',
                  severity: 'BLOCKER',
                  code: 'unconfirmed_fact',
                  message: 'Referenced fact is still in DRAFT status',
                  fixUrl: '/facts',
                },
              ],
            },
            422,
          )
        }
        return jsonResponse({
          ok: true,
          release: {
            id: relV2,
            version: 2,
            status: 'LIVE',
            qaStatus: 'PASSED',
            blockingCount: 0,
            warningCount: 0,
            rollbackOfId: null,
            rollbackOfVersion: null,
            publishedAt: '2026-12-14T06:10:00.000Z',
            createdAt: '2026-12-14T06:10:00.000Z',
          },
        })
      }
      if (url === `/api/releases/${relV1}/rollback` && method === 'POST') {
        return jsonResponse({
          ok: true,
          release: {
            id: relV3,
            version: 3,
            status: 'LIVE',
            qaStatus: 'PASSED',
            blockingCount: 0,
            warningCount: 0,
            rollbackOfId: relV1,
            rollbackOfVersion: 1,
            publishedAt: '2026-12-14T06:15:00.000Z',
            createdAt: '2026-12-14T06:15:00.000Z',
          },
        })
      }
      if (url === '/api/releases' && method === 'GET') {
        return jsonResponse({
          site: {
            id: '2c000000-0000-4000-8000-000000000010',
            defaultLocale: 'en',
            locales: ['en', 'zh-CN'],
            currentReleaseId: publishAttempt >= 2 ? relV2 : relV1,
            draftPageCount: 2,
          },
          releases: [
            {
              id: relV2,
              version: 2,
              status: 'LIVE',
              qaStatus: 'PASSED',
              blockingCount: 0,
              warningCount: 0,
              rollbackOfId: null,
              rollbackOfVersion: null,
              publishedAt: '2026-12-14T06:10:00.000Z',
              createdAt: '2026-12-14T06:10:00.000Z',
            },
            {
              id: relV1,
              version: 1,
              status: 'SUPERSEDED',
              qaStatus: 'PASSED',
              blockingCount: 0,
              warningCount: 0,
              rollbackOfId: null,
              rollbackOfVersion: null,
              publishedAt: '2026-12-14T06:00:00.000Z',
              createdAt: '2026-12-14T06:00:00.000Z',
            },
          ],
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(
        h(SiteReleasesConsole, {
          locale: 'en',
          initialSnapshot: {
            site: {
              id: '2c000000-0000-4000-8000-000000000010',
              defaultLocale: 'en',
              locales: ['en', 'zh-CN'],
              currentReleaseId: relV1,
              draftPageCount: 2,
            },
            releases: [
              {
                id: relV1,
                version: 1,
                status: 'LIVE',
                qaStatus: 'PASSED',
                blockingCount: 0,
                warningCount: 0,
                rollbackOfId: null,
                rollbackOfVersion: null,
                publishedAt: '2026-12-14T06:00:00.000Z',
                createdAt: '2026-12-14T06:00:00.000Z',
              },
            ],
          },
        }),
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const publishBtn = host.querySelector<HTMLButtonElement>('[data-release-action="publish"]')
    expect(publishBtn).not.toBeNull()

    // 第一次点击发布：触发质检阻断并原样显示阻断原因
    await act(async () => {
      publishBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-release-qa-blocker]')).not.toBeNull()
    expect(host.textContent).toContain('unconfirmed_fact')

    // 第二次点击发布：质检通过推进到 v2 LIVE
    await act(async () => {
      publishBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v2')

    // 点击 v1 上的回滚按钮：推进到 v3 LIVE（回滚自 v1）
    const rollbackBtn = host.querySelector<HTMLButtonElement>(`[data-release-action="rollback"][data-release-id="${relV1}"]`)
    expect(rollbackBtn).not.toBeNull()
    await act(async () => {
      rollbackBtn?.click()
    })
    await flushUi()
    expect(host.querySelector('[data-release-current-version]')?.textContent).toContain('v3')
  })

  it('Slice 4 UI（/inquiries）：主区零表单控件与挂载零请求，加载收件箱后在 D33 抽屉查看原文、解除待填项并排入沙盒代发队列', async () => {
    const inquiryId = '2d000000-0000-4000-8000-000000000001'
    const draftId = '2d000000-0000-4000-8000-000000000002'

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/merchant/inquiries' && method === 'GET') {
        return jsonResponse({
          items: [
            {
              id: inquiryId,
              buyerName: 'Elena Fischer',
              buyerCompany: 'Nordlicht Projektbau GmbH',
              buyerCountry: 'DE',
              buyerEmail: 'elena.fischer@nordlicht.example',
              buyerPhone: '+49-40-5550199',
              channel: 'WEB_FORM',
              status: 'IN_PROGRESS',
              assigneeId: 'owner-1',
              isMine: true,
              messagePreview: 'We need 1,200 IP65 linear tri-proof luminaires for Hamburg retrofit.',
              receivedAtIso: '2026-12-14T05:30:00.000Z',
              piiRedacted: false,
            },
          ],
        })
      }
      if (url === `/api/merchant/inquiries/${inquiryId}` && method === 'GET') {
        return jsonResponse({
          inquiry: {
            id: inquiryId,
            buyerName: 'Elena Fischer',
            buyerCompany: 'Nordlicht Projektbau GmbH',
            buyerCountry: 'DE',
            buyerEmail: 'elena.fischer@nordlicht.example',
            buyerPhone: '+49-40-5550199',
            channel: 'WEB_FORM',
            status: 'OPEN',
            assigneeId: 'owner-1',
            message: 'We need 1,200 IP65 linear tri-proof luminaires for Hamburg cold-storage retrofit. Advise MOQ and lead time.',
            receivedAtIso: '2026-12-14T05:30:00.000Z',
            piiRedacted: false,
          },
          draft: {
            id: draftId,
            status: 'DRAFT',
            tone: 'DETAILED',
            language: 'en',
            subject: 'Re: IP65 Luminaires',
            body: 'Dear Elena, FOB unit price: [TBD].',
            translation: '尊敬的 Elena，FOB 单价：[待确认]。',
            translationLocale: 'zh-CN',
            pendingFields: [{ key: 'fob_price', kind: 'PRICE', label: 'FOB Unit Price' }],
            sentVia: null,
            sentAtIso: null,
          },
          outboundMessages: [],
        })
      }
      if (url === `/api/merchant/inquiries/${inquiryId}/reply-draft` && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          subject: string
          body: string
          translation: string
          pendingFields: Array<{ key: string; kind: string; label: string }>
        }
        return jsonResponse({
          draft: {
            id: draftId,
            status: 'DRAFT',
            tone: 'DETAILED',
            language: 'en',
            subject: body.subject,
            body: body.body,
            translation: body.translation,
            translationLocale: 'zh-CN',
            pendingFields: body.pendingFields,
            sentVia: null,
            sentAtIso: null,
          },
        })
      }
      if (url === `/api/merchant/inquiries/${inquiryId}/reply-send` && method === 'POST') {
        return jsonResponse({
          outboundMessage: {
            id: '2d000000-0000-4000-8000-000000000099',
            status: 'QUEUED',
            deliveryEnvironment: 'SANDBOX_QUEUE',
            toEmail: 'elena.fischer@nordlicht.example',
          },
          draft: {
            id: draftId,
            status: 'SENT',
            sentVia: 'PLATFORM',
          },
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(
        h(SalesInquiriesDesktop, {
          locale: 'en',
          escalationHref: '/inquiries/escalation',
          escalationLabel: 'Escalations',
          liveEnabled: true,
        }),
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(host.querySelector('form,input,select,textarea,[contenteditable=true]')).toBeNull()

    const loadInboxBtn = host.querySelector<HTMLButtonElement>('[data-action="load-inquiry-inbox"]')
    expect(loadInboxBtn).not.toBeNull()
    await act(async () => {
      loadInboxBtn?.click()
    })
    await flushUi()
    expect(host.textContent).toContain('Elena Fischer')

    const openStudioBtn = host.querySelector<HTMLButtonElement>('[data-action="open-inquiry-studio"]')
    await act(async () => {
      openStudioBtn?.click()
    })
    await flushUi()

    expect(document.body.textContent).toContain('Hamburg cold-storage retrofit')
    const approveSendBtn = document.body.querySelector<HTMLButtonElement>('[data-inquiry-studio-action="approve-send"]')
    expect(approveSendBtn?.disabled).toBe(true)

    // 勾选确认已人工填清价格待填项，保存草稿后再点击批准排入平台沙盒代发队列
    const resolvePendingBtn = document.body.querySelector<HTMLButtonElement>('[data-inquiry-studio-action="clear-pending-fields"]')
    const saveDraftBtn = document.body.querySelector<HTMLButtonElement>('[data-inquiry-studio-action="save-draft"]')
    expect(resolvePendingBtn).not.toBeNull()
    await act(async () => {
      resolvePendingBtn?.click()
    })
    await act(async () => {
      saveDraftBtn?.click()
    })
    await flushUi()

    expect(approveSendBtn?.disabled).toBe(false)
    await act(async () => {
      approveSendBtn?.click()
    })
    await flushUi()

    expect(document.body.querySelector('[data-inquiry-delivery-receipt="SANDBOX_QUEUE"]')).not.toBeNull()
  })

  it('Slice 5 UI（/quotes）：挂载零请求且主区零 <article>，在 D23 抽屉新建报价草稿、批准签发并创建带 PSP_SANDBOX 标识的收款请求', async () => {
    const quoteId = '2e000000-0000-4000-8000-000000000001'
    const pspConnId = '2e000000-0000-4000-8000-000000000010'

    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname + input.search : new URL(input.url).pathname
      const method = (init?.method ?? 'GET').toUpperCase()

      if (url === '/api/merchant/quotes' && method === 'POST') {
        return jsonResponse(
          {
            quote: {
              id: quoteId,
              kind: 'QUOTE',
              status: 'DRAFT',
              number: null,
              currency: 'USD',
              totalMinor: '2220000',
              incoterm: 'FOB',
              incotermPlace: 'Shenzhen',
              paymentTerms: '30% deposit, 70% before shipment',
              leadTime: '21 days',
              validUntilIso: '2026-12-28T00:00:00.000Z',
              lineCount: 1,
              hasIssuedVersion: false,
            },
          },
          201,
        )
      }
      if (url === `/api/merchant/quotes/${quoteId}/send` && method === 'POST') {
        return jsonResponse({
          quote: {
            id: quoteId,
            kind: 'QUOTE',
            status: 'SENT',
            number: 'QT-2026-0001',
            currency: 'USD',
            totalMinor: '2220000',
            incoterm: 'FOB',
            incotermPlace: 'Shenzhen',
            paymentTerms: '30% deposit, 70% before shipment',
            leadTime: '21 days',
            validUntilIso: '2026-12-28T00:00:00.000Z',
            lineCount: 1,
            hasIssuedVersion: true,
          },
        })
      }
      if (url === '/api/payment-requests' && method === 'POST') {
        return jsonResponse(
          {
            paymentRequest: {
              id: '2e000000-0000-4000-8000-000000000099',
              quoteId,
              quoteNumber: 'QT-2026-0001',
              milestoneSeq: 1,
              milestoneKind: 'DEPOSIT',
              label: '100% Invoice Settlement',
              method: 'PSP',
              provider: 'PAYPAL',
              status: 'PENDING',
              currency: 'USD',
              amountMinor: '2220000',
              livemode: false,
              settlementEnvironment: 'PSP_SANDBOX',
              expiresAtIso: '2026-12-21T00:00:00.000Z',
            },
          },
          201,
        )
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    await act(async () => {
      root.render(
        h(SalesQuotesDesktop, {
          locale: 'en',
          showBreadcrumb: false,
          liveEnabled: true,
          initialSnapshot: {
            quotes: [],
            paymentRequests: [],
            channels: {
              pspConnections: [{ id: pspConnId, provider: 'PAYPAL', mode: 'TEST', credentialLast4: '9876' }],
              payoutAccounts: [],
              paymentLinks: [],
              enabledLinkDomains: ['buy.stripe.com'],
            },
          },
        }),
      )
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(host.querySelector('article')).toBeNull()

    const openQuoteBtn = host.querySelector<HTMLButtonElement>('[data-action="open-quote-editor"]')
    expect(openQuoteBtn).not.toBeNull()
    await act(async () => {
      openQuoteBtn?.click()
    })
    await flushUi()

    const descInput = document.body.querySelector<HTMLInputElement>('[data-quote-line-field="description"]')
    const qtyInput = document.body.querySelector<HTMLInputElement>('[data-quote-line-field="quantity"]')
    const priceInput = document.body.querySelector<HTMLInputElement>('[data-quote-line-field="unitPriceMinor"]')
    const saveQuoteBtn = document.body.querySelector<HTMLButtonElement>('[data-quote-live-action="save-draft"]')
    expect(descInput).not.toBeNull()
    expect(saveQuoteBtn?.disabled).toBe(false)

    await act(async () => {
      if (descInput) setNativeInputValue(descInput, 'IP65 Linear Tri-Proof Luminaire 1200mm')
      if (qtyInput) setNativeInputValue(qtyInput, '1200')
      if (priceInput) setNativeInputValue(priceInput, '1850')
    })
    await act(async () => {
      saveQuoteBtn?.click()
    })
    await flushUi()

    const sendQuoteBtn = document.body.querySelector<HTMLButtonElement>('[data-quote-live-action="approve-send"]')
    expect(sendQuoteBtn?.disabled).toBe(false)
    await act(async () => {
      sendQuoteBtn?.click()
    })
    await flushUi()
    expect(document.body.textContent).toContain('QT-2026-0001')

    const createPrBtn = document.body.querySelector<HTMLButtonElement>('[data-quote-live-action="create-payment-request"]')
    expect(createPrBtn).not.toBeNull()
    await act(async () => {
      createPrBtn?.click()
    })
    await flushUi()

    expect(document.body.querySelector('[data-payment-settlement-env="PSP_SANDBOX"]')).not.toBeNull()
    expect(host.querySelector('article')).toBeNull()
  })
})
