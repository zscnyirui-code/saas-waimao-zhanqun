// @vitest-environment happy-dom
// ADM-MOBILE-QUOTE-SEND（UI-MB-04）独立锁定验收测试（J2-03 测试先行）：
// 1. 直连 GET /api/merchant/quotes 与 GET /api/merchant/quotes/[quoteId] 渲染真实待审/草稿报价列表与明细（加载/空态/错误重试三态，零假报价数据）；
// 2. OS02 发送确认弹层（原生 <dialog>）：先核对收件人、发送语种、有效期、贸易术语、总金额与结构化报价单摘要预览，未确认绝不发起 POST .../send，确认后防连点幂等提交，unitPriceMinor === null 严格阻断发送；
// 3. 驳回/修订草稿闭环（RM10/RM12）：填写退回/修订说明并调用 PATCH /api/merchant/quotes/[quoteId] 保存修订草稿备注，保留原报价信息可核对并展示双语修订回执（不伪造 /revisions 接口）；
// 4. 角色无权发送说明（RM11）与变体/价格过期风险提示（RM23）：403 或 canSendQuote=false 时禁用发送并展示无权原因；含过期有效期或待确认/过期变体价格标记时显示醒目风险提示；
// 5. 390×844 移动视口防横向溢出（min-w-0 + [overflow-wrap:anywhere]）、全量交互控件 min-h-11（>=44px）、Tokens v2 零硬编码 hex、双语键对称且英文零中文残留。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileQuotesView } from '@/app/mobile/quotes/mobile-quotes-view'

const here = dirname(fileURLToPath(import.meta.url))
const quotesDir = resolve(here, '../src/app/mobile/quotes')

const QUOTE_DRAFT_READY = {
  id: '11111111-1111-4111-8111-111111111101',
  kind: 'PROFORMA',
  status: 'DRAFT',
  number: null,
  currency: 'USD',
  totalMinor: '128000',
  incoterm: 'FOB',
  incotermPlace: 'Shenzhen',
  paymentTerms: '30% T/T deposit, 70% balance before shipment',
  leadTime: '15 working days',
  validUntilIso: '2026-12-30T23:59:59.000Z',
  lineCount: 2,
  hasIssuedVersion: false,
  locale: 'en',
  recipientEmail: 'procurement@nordic-industrial-lighting-longdomain.example',
  buyerCompany: 'Nordic Industrial Lighting AB',
}

const QUOTE_DRAFT_UNPRICED = {
  id: '22222222-2222-4222-8222-222222222202',
  kind: 'QUOTE',
  status: 'DRAFT',
  number: null,
  currency: 'EUR',
  totalMinor: '0',
  incoterm: 'CIF',
  incotermPlace: 'Hamburg',
  paymentTerms: '100% T/T before dispatch',
  leadTime: '20 days',
  validUntilIso: '2026-12-28T23:59:59.000Z',
  lineCount: 1,
  hasIssuedVersion: false,
}

const QUOTE_DRAFT_EXPIRED_STALE = {
  id: '33333333-3333-4333-8333-333333333303',
  kind: 'QUOTE',
  status: 'DRAFT',
  number: null,
  currency: 'USD',
  totalMinor: '64000',
  incoterm: 'EXW',
  incotermPlace: 'Ningbo',
  paymentTerms: '50% T/T deposit',
  leadTime: '10 days',
  validUntilIso: '2026-12-01T00:00:00.000Z',
  lineCount: 1,
  hasIssuedVersion: false,
  hasStaleVariantPrice: true,
}

const CHANNELS_FIXTURE = {
  pspConnections: [],
  payoutAccounts: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      label: 'Primary USD Beneficiary',
      bankName: 'HSBC Hong Kong',
      currency: 'USD',
      accountLast4: '8821',
    },
  ],
  paymentLinks: [],
  enabledLinkDomains: [],
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (!setter) throw new Error('Missing native value setter')
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function collectFiles(dir: string, ext: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(abs, ext))
    else if (entry.isFile() && entry.name.endsWith(ext)) out.push(abs)
  }
  return out
}

function flattenJson(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenJson(v as Record<string, unknown>, key))
    }
  }
  return out
}

describe('ADM-MOBILE-QUOTE-SEND · UI-MB-04 手机报价审批、发送确认弹层、无权原因与修订草稿闭环', () => {
  const fetchMock = vi.fn<typeof fetch>()
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const view = window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
    view.happyDOM.setViewport({ width: 390, height: 844 })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchMock.mockReset())
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  async function mount(node: ReactNode) {
    await act(async () => {
      root.render(node)
    })
  }

  function get<T extends HTMLElement>(selector: string): T {
    const el = host.querySelector<T>(selector)
    if (!el) throw new Error(`Missing element: ${selector}`)
    return el
  }

  it('① 直连 GET /api/merchant/quotes 与 /api/merchant/quotes/[quoteId]：覆盖加载/空态/错误重试三态与真实报价明细，零假数据', async () => {
    let resolveList!: (res: Response) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveList = resolve
        }),
    )

    await mount(h(MobileQuotesView, { locale: 'zh-CN', autoLoad: true }))
    // 加载态语义化 progress
    expect(get('[data-view-state="loading"] progress')).toBeTruthy()

    // 首次失败进入错误态，点击 retry 重新拉取
    await act(async () => {
      resolveList(jsonResponse({ error: 'upstream_timeout' }, 502))
    })
    expect(get('[data-view-state="error"] [role="alert"]')).toBeTruthy()

    // 第二次返回空队列：诚实空态、零假报价单号、批准与退回按钮保持禁用
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        quotes: [],
        paymentRequests: [],
        channels: CHANNELS_FIXTURE,
      }),
    )
    await act(async () => {
      get<HTMLButtonElement>('button[data-action="retry"]').click()
    })
    expect(get('[data-quotes-queue="empty"]')).toBeTruthy()
    expect(host.textContent).not.toContain('PI-2026-0043')
    expect(host.textContent).not.toContain('28,400')
    expect(get<HTMLButtonElement>('[data-quotes-action="approve"]').disabled).toBe(true)
    expect(get<HTMLButtonElement>('[data-quotes-action="reject"]').disabled).toBe(true)

    // 第三次手动同步返回真实草稿并继续加载该单明细
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/merchant/quotes') {
        return jsonResponse({
          quotes: [QUOTE_DRAFT_READY],
          paymentRequests: [],
          channels: CHANNELS_FIXTURE,
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}`) {
        return jsonResponse({
          quote: QUOTE_DRAFT_READY,
          lines: [
            {
              id: 'line-1',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'IP66 Industrial High Bay 150W 5000K',
              quantity: '10',
              unit: 'pcs',
              unitPriceMinor: '11500',
              amountMinor: '115000',
            },
            {
              id: 'line-2',
              position: 1,
              kind: 'SHIPPING',
              productId: null,
              description: 'Sea Freight Consolidation',
              quantity: '1',
              unit: 'lot',
              unitPriceMinor: '13000',
              amountMinor: '13000',
            },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    await act(async () => {
      get<HTMLButtonElement>('button[data-quotes-action="load"]').click()
    })

    const detail = get(`[data-quotes-detail="${QUOTE_DRAFT_READY.id}"]`)
    expect(detail.textContent).toContain('USD 1,280.00')
    expect(detail.textContent).toContain('FOB Shenzhen')
    expect(detail.textContent).toContain('30% T/T deposit')
    expect(detail.textContent).toContain('8821')
    expect(detail.textContent).toContain('IP66 Industrial High Bay 150W 5000K')
    expect(detail.querySelectorAll('[data-quote-line]').length).toBe(2)
    expect(get<HTMLButtonElement>('[data-quotes-action="approve"]').disabled).toBe(false)
    expect(get<HTMLButtonElement>('[data-quotes-action="reject"]').disabled).toBe(false)
  })

  it('② 发送确认弹层（原生 <dialog>）：先核对完整摘要，未确认绝不调用 POST .../send，确认后防连点幂等签发；空单价（unitPriceMinor === null）严格阻断发送', async () => {
    let resolveSend!: (res: Response) => void
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/merchant/quotes' && method === 'GET') {
        return jsonResponse({
          quotes: [QUOTE_DRAFT_READY, QUOTE_DRAFT_UNPRICED],
          paymentRequests: [],
          channels: CHANNELS_FIXTURE,
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}` && method === 'GET') {
        return jsonResponse({
          quote: QUOTE_DRAFT_READY,
          lines: [
            {
              id: 'line-ready-1',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'CNC Aluminum Enclosure Rev.C',
              quantity: '20',
              unit: 'pcs',
              unitPriceMinor: '6400',
              amountMinor: '128000',
            },
          ],
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_UNPRICED.id}` && method === 'GET') {
        return jsonResponse({
          quote: QUOTE_DRAFT_UNPRICED,
          lines: [
            {
              id: 'line-null-1',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'Custom Molded Bracket (Pending Costing)',
              quantity: '50',
              unit: 'pcs',
              unitPriceMinor: null,
              amountMinor: null,
            },
          ],
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}/send` && method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveSend = resolve
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    await mount(h(MobileQuotesView, { locale: 'zh-CN', autoLoad: true }))

    // 切换到含空单价（unitPriceMinor === null）的草稿：严格阻断发送并显示缺价守卫
    await act(async () => {
      get<HTMLButtonElement>(`button[data-quote-select="${QUOTE_DRAFT_UNPRICED.id}"]`).click()
    })
    expect(get('[data-quotes-guard="missing-price"]')).toBeTruthy()
    const blockedApproveBtn = get<HTMLButtonElement>('[data-quotes-action="approve"]')
    expect(blockedApproveBtn.disabled).toBe(true)
    await act(async () => {
      blockedApproveBtn.click()
    })
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/send')).length).toBe(0)

    // 切回已完整定价草稿，点击“批准并发送买家”先打开原生 <dialog> 确认弹层
    await act(async () => {
      get<HTMLButtonElement>(`button[data-quote-select="${QUOTE_DRAFT_READY.id}"]`).click()
    })
    const approveBtn = get<HTMLButtonElement>('[data-quotes-action="approve"]')
    expect(approveBtn.disabled).toBe(false)

    await act(async () => {
      approveBtn.click()
    })

    const sendDialog = get<HTMLDialogElement>('dialog[data-quotes-send-dialog]')
    expect(sendDialog.open).toBe(true)
    // 遵循 MWG dialog 规范：原生 modal <dialog> 不写冗余 role="dialog" / aria-modal
    expect(sendDialog.getAttribute('role')).toBeNull()
    expect(sendDialog.getAttribute('aria-modal')).toBeNull()

    // 清晰核对收件人、发送语种、有效期、贸易术语、总金额与结构化报价单摘要预览
    expect(get('[data-send-summary="recipient"]').textContent).toContain('procurement@nordic-industrial-lighting-longdomain.example')
    expect(get('[data-send-summary="language"]').textContent).toMatch(/en|English|英语/i)
    expect(get('[data-send-summary="valid-until"]').textContent).toContain('2026-12-30')
    expect(get('[data-send-summary="incoterm"]').textContent).toContain('FOB Shenzhen')
    expect(get('[data-send-summary="total"]').textContent).toContain('USD 1,280.00')
    expect(get('[data-send-summary="lines"]').textContent).toContain('CNC Aluminum Enclosure Rev.C')

    // 未确认前绝不发起 POST .../send 请求；点击取消关闭弹层仍为 0 次发送请求
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/send')).length).toBe(0)
    await act(async () => {
      get<HTMLButtonElement>('button[data-quotes-send-action="cancel"]').click()
    })
    expect(sendDialog.open).toBe(false)
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/send')).length).toBe(0)

    // 再次打开弹层并快速连点确认两次：防连点幂等仅发出 1 次 POST .../send
    await act(async () => {
      approveBtn.click()
    })
    expect(sendDialog.open).toBe(true)

    const confirmBtn = get<HTMLButtonElement>('button[data-quotes-send-action="confirm"]')
    await act(async () => {
      confirmBtn.click()
      confirmBtn.click()
    })
    const sendCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/send'))
    expect(sendCalls.length).toBe(1)
    expect(JSON.parse(String(sendCalls[0]?.[1]?.body ?? '{}'))).toEqual({})

    await act(async () => {
      resolveSend(
        jsonResponse({
          quote: {
            ...QUOTE_DRAFT_READY,
            status: 'SENT',
            number: 'PI-2026-0108',
            hasIssuedVersion: true,
          },
        }),
      )
    })

    expect(sendDialog.open).toBe(false)
    const sentReceipt = get('[data-quotes-status="sent"]')
    expect(sentReceipt.getAttribute('role')).toBe('status')
    expect(sentReceipt.textContent).toContain('PI-2026-0108')
  })

  it('③ 驳回/修订草稿闭环（中英双语）：校验退回说明、调用 PATCH /api/merchant/quotes/[quoteId] 保存备注，保留原报价信息可核对且零 /revisions 伪造请求', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      fetchMock.mockReset()
      const patchBodies: unknown[] = []
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (url.includes('/revisions')) {
          throw new Error('Forbidden non-existent /revisions endpoint')
        }
        if (url === '/api/merchant/quotes' && method === 'GET') {
          return jsonResponse({
            quotes: [QUOTE_DRAFT_READY],
            paymentRequests: [],
            channels: CHANNELS_FIXTURE,
          })
        }
        if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}` && method === 'GET') {
          return jsonResponse({
            quote: QUOTE_DRAFT_READY,
            lines: [
              {
                id: 'line-rev-1',
                position: 0,
                kind: 'ITEM',
                productId: null,
                description: 'Solar Floodlight 200W IP65',
                quantity: '30',
                unit: 'pcs',
                unitPriceMinor: '4000',
                amountMinor: '120000',
              },
            ],
          })
        }
        if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}` && method === 'PATCH') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { notes?: string }
          patchBodies.push(parsed)
          return jsonResponse({
            quote: {
              ...QUOTE_DRAFT_READY,
              notes: parsed.notes ?? null,
            },
          })
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      })

      await mount(h(MobileQuotesView, { locale, autoLoad: true }))

      await act(async () => {
        get<HTMLButtonElement>('[data-quotes-action="reject"]').click()
      })

      const revDialog = get<HTMLDialogElement>('dialog[data-quotes-revision-dialog]')
      expect(revDialog.open).toBe(true)
      // 弹层内可对照原报价金额与条款
      expect(get('[data-revision-original]').textContent).toContain('USD 1,280.00')
      expect(get('[data-revision-original]').textContent).toContain('FOB Shenzhen')

      // 空说明提交触发校验拦截，不发 PATCH
      await act(async () => {
        get<HTMLButtonElement>('button[data-quotes-revision-action="save"]').click()
      })
      expect(get('[data-quotes-error="revision-notes"]').getAttribute('role')).toBe('alert')
      expect(patchBodies.length).toBe(0)

      // 填写修订说明并提交 PATCH /api/merchant/quotes/[quoteId]
      const noteInput = get<HTMLTextAreaElement>('textarea[data-quotes-field="revision-notes"]')
      const noteText = locale === 'en' ? 'Recalculate ocean surcharge and update deposit ratio to 40%.' : '请重新核算海运附加费并将定金比例调整为 40%。'
      await act(async () => {
        setFieldValue(noteInput, noteText)
      })
      await act(async () => {
        const saveBtn = get<HTMLButtonElement>('button[data-quotes-revision-action="save"]')
        saveBtn.click()
        saveBtn.click()
      })

      expect(patchBodies.length).toBe(1)
      expect(patchBodies[0]).toEqual({ notes: expect.stringContaining(noteText) })
      expect(revDialog.open).toBe(false)

      // 原报价明细完整保留可核对，修订备注与双语回执明确可见
      const detail = get(`[data-quotes-detail="${QUOTE_DRAFT_READY.id}"]`)
      expect(detail.textContent).toContain('USD 1,280.00')
      expect(detail.textContent).toContain('Solar Floodlight 200W IP65')
      expect(get('[data-quotes-saved-note]').textContent).toContain(noteText)
      const receipt = get('[data-quotes-status="revision-saved"]')
      expect(receipt.getAttribute('role')).toBe('status')
      if (locale === 'en') {
        expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('④ 角色无权发送说明（canSendQuote=false 与 403 拦截）及变体/价格过期风险提示', async () => {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/merchant/quotes' && method === 'GET') {
        return jsonResponse({
          quotes: [QUOTE_DRAFT_EXPIRED_STALE],
          paymentRequests: [],
          channels: CHANNELS_FIXTURE,
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_EXPIRED_STALE.id}` && method === 'GET') {
        return jsonResponse({
          quote: QUOTE_DRAFT_EXPIRED_STALE,
          lines: [
            {
              id: 'line-stale-1',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'Explosion-Proof Linear Fixture 60W (Variant V2)',
              quantity: '8',
              unit: 'pcs',
              unitPriceMinor: '8000',
              amountMinor: '64000',
              priceStatus: 'EXPIRED',
              variantStale: true,
            },
          ],
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_EXPIRED_STALE.id}/send` && method === 'POST') {
        return jsonResponse({ error: { code: 'forbidden', message: 'insufficient permission to approve and send quote' } }, 403)
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    })

    // 场景 A：传入只读/无发送权标志 canSendQuote=false 时立即禁用发送并展示明确无权原因，同时显示变体/价格过期风险提示
    await mount(h(MobileQuotesView, { locale: 'zh-CN', autoLoad: true, canSendQuote: false, roleLabel: '跟单专员（只读）' }))
    expect(get('[data-quotes-guard="permission-denied"]').textContent).toContain('跟单专员（只读）')
    expect(get('[data-quotes-risk="price-expiry"]')).toBeTruthy()
    expect(get<HTMLButtonElement>('[data-quotes-action="approve"]').disabled).toBe(true)

    // 场景 B：前端初始允许尝试，但后端 POST .../send 返回 403 时，自动切换无权禁用态并保留草稿与风险提示
    await mount(h(MobileQuotesView, { locale: 'en', autoLoad: true, canSendQuote: true }))
    expect(get('[data-quotes-risk="price-expiry"]')).toBeTruthy()
    expect(get<HTMLButtonElement>('[data-quotes-action="approve"]').disabled).toBe(false)

    await act(async () => {
      get<HTMLButtonElement>('[data-quotes-action="approve"]').click()
    })
    const sendDialog = get<HTMLDialogElement>('dialog[data-quotes-send-dialog]')
    expect(sendDialog.open).toBe(true)
    // 确认弹层内同样醒目透出价格/有效期过期风险提示
    expect(sendDialog.querySelector('[data-quotes-risk="price-expiry"]')).toBeTruthy()

    await act(async () => {
      get<HTMLButtonElement>('button[data-quotes-send-action="confirm"]').click()
    })
    expect(get('[data-quotes-guard="permission-denied"]')).toBeTruthy()
    expect(get<HTMLButtonElement>('[data-quotes-action="approve"]').disabled).toBe(true)
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  })

  it('⑤ 390×844 视口防溢出、全量交互控件 min-h-11（>=44px）、Tokens v2 零硬编码 hex 与双语字典卫生守卫', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/merchant/quotes') {
        return jsonResponse({
          quotes: [QUOTE_DRAFT_READY],
          paymentRequests: [],
          channels: CHANNELS_FIXTURE,
        })
      }
      if (url === `/api/merchant/quotes/${QUOTE_DRAFT_READY.id}`) {
        return jsonResponse({
          quote: QUOTE_DRAFT_READY,
          lines: [
            {
              id: 'line-overflow-1',
              position: 0,
              kind: 'ITEM',
              productId: null,
              description: 'SUPERLONG_SKU_CODE_WITHOUT_SPACES_2026_INDUSTRIAL_HIGHBAY_FIXTURE_SERIES_X9000',
              quantity: '5',
              unit: 'pcs',
              unitPriceMinor: '25600',
              amountMinor: '128000',
            },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    await mount(h(MobileQuotesView, { locale: 'en', autoLoad: true }))
    await act(async () => {
      get<HTMLButtonElement>('[data-quotes-action="approve"]').click()
    })

    // 全量可见交互控件（button / a / input / textarea / select）均包含 min-h-11（>=44px）
    const controls = Array.from(host.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select'))
    expect(controls.length).toBeGreaterThan(8)
    for (const ctrl of controls) {
      expect(ctrl.className, `控件缺少 min-h-11: ${ctrl.tagName} ${ctrl.textContent ?? ''}`).toContain('min-h-11')
    }

    // 英文渲染态零中文残留
    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)

    // 路由骨架与错误边界就位，全部源码零硬编码 hex，且包含 min-w-0 与 [overflow-wrap:anywhere]
    expect(existsSync(join(quotesDir, 'page.tsx'))).toBe(true)
    expect(existsSync(join(quotesDir, 'loading.tsx'))).toBe(true)
    expect(existsSync(join(quotesDir, 'error.tsx'))).toBe(true)

    const codeFiles = [...collectFiles(quotesDir, '.tsx'), ...collectFiles(quotesDir, '.ts')]
    expect(codeFiles.length).toBeGreaterThanOrEqual(4)
    const combinedSrc = codeFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
    expect(combinedSrc).toContain('min-w-0')
    expect(combinedSrc).toContain('[overflow-wrap:anywhere]')
    for (const file of codeFiles) {
      const src = readFileSync(file, 'utf8')
      expect(src, `${file} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    // 双语 JSON 键严格对称、英文零中文、零内部代号泄露
    const zh = flattenJson(JSON.parse(readFileSync(join(quotesDir, 'messages/zh-CN.json'), 'utf8')) as Record<string, unknown>)
    const en = flattenJson(JSON.parse(readFileSync(join(quotesDir, 'messages/en.json'), 'utf8')) as Record<string, unknown>)
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const forbiddenInternalCodes = /\b(?:UI-MB-04|OS02|RM10|RM11|RM12|RM23|A3-\d+|B2-\d+|C9-\d+|L09|L12)\b/
    for (const [k, v] of Object.entries(zh)) {
      expect(v.trim(), `zh-CN#${k}`).not.toBe('')
      expect(v, `zh-CN#${k} 泄露内部编号`).not.toMatch(forbiddenInternalCodes)
    }
    for (const [k, v] of Object.entries(en)) {
      expect(v.trim(), `en#${k}`).not.toBe('')
      expect(v, `en#${k} 不应含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `en#${k} 泄露内部编号`).not.toMatch(forbiddenInternalCodes)
    }
  })
})
