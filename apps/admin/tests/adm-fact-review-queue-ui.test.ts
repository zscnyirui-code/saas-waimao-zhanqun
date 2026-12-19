// @vitest-environment happy-dom
// ADM-FACT-REVIEW-QUEUE-UI 独立验收测试（J2-03 TDD 先行 · UI-DX-09 D36 事实复核队列）：
// 1. 队列按风险等级（HIGH > MEDIUM > LOW）与到期日升序排序，基于真实数据驱动，绝不伪造假记录；
// 2. 高风险无证据事实禁用确认按钮并显示 errorHighRisk，不发 POST；
// 3. 合格待复核事实点击确认先弹出原生 <dialog> 二次确认（Esc 关窗回焦、未点确认不发请求），确认后调用真实 POST /api/merchant/facts/[id]/confirm 并展示真实回执（绝无「模拟/演示」字样）；
// 4. 驳回弹窗需先选枚举原因方可提交，未选时禁用；提交后诚实标注 reject 接口待接入，不伪造已驳回；
// 5. 覆盖出处摘录、第三方持证范围守卫（B2-09 / s104）、临期到期当天撤徽章/停贴影响（B2-10 / s089）与复核记录（B2-14）；
// 6. 与既有 FactsDesktopWorkbench 锁测 100% 兼容（初始零 form/input/select/textarea、零 alert、零自动 fetch、Tokens v2 零硬编码色值、中英双语零混排）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactsDesktopWorkbench, type MerchantFactRowView, type MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = resolve(HERE, '../src')
const DESKTOP_DIR = resolve(ADMIN_SRC, 'components/desktop')

interface FactReviewQueueMod {
  sortFactsForReviewQueue: (items: readonly MerchantFactRowView[]) => MerchantFactRowView[]
  isHighRiskEvidenceBlocked: (item: MerchantFactRowView & { hasVerifiedEvidence?: boolean; evidenceCount?: number }) => boolean
}

async function loadQueueModule(): Promise<FactReviewQueueMod> {
  return (await import(/* @vite-ignore */ resolve(DESKTOP_DIR, 'fact-review-queue.tsx'))) as FactReviewQueueMod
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

const FACT_HIGH_NO_EVIDENCE: MerchantFactRowView & {
  hasVerifiedEvidence?: boolean
  evidenceCount?: number
  certificateHolder?: string | null
  companyName?: string | null
} = {
  id: '3c000000-0000-4000-8000-000000000104',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'UL 认证证书',
  attributeKey: 'cert_ul_8750',
  valueDisplay: 'UL 8750 Driver Certificate #E49011',
  riskLevel: 'HIGH',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: '2026-12-20',
  updatedAtIso: '2026-12-15T01:00:00.000Z',
  hasVerifiedEvidence: false,
  evidenceCount: 0,
  certificateHolder: 'Partner OEM Factory Co.',
  companyName: 'Current Merchant Ltd.',
}

const FACT_MEDIUM_EXPIRING: MerchantFactRowView & {
  hasVerifiedEvidence?: boolean
  sourceFileName?: string | null
  sourcePage?: number | null
  sourceExcerpt?: string | null
  impactedPageCount?: number | null
} = {
  id: '3c000000-0000-4000-8000-000000000089',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: 'CE LVD 报告',
  attributeKey: 'cert_ce_lvd',
  valueDisplay: 'CE LVD EN 60598 Compliance',
  riskLevel: 'MEDIUM',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: '2026-12-18',
  updatedAtIso: '2026-12-15T02:00:00.000Z',
  hasVerifiedEvidence: true,
  sourceFileName: 'ce-lvd-2026.pdf',
  sourcePage: 4,
  sourceExcerpt: 'Test report covers 100W-200W luminaire series.',
  impactedPageCount: 3,
}

const FACT_LOW_READY: MerchantFactRowView & {
  hasVerifiedEvidence?: boolean
  sourceFileName?: string | null
  sourcePage?: number | null
  sourceExcerpt?: string | null
} = {
  id: '3c000000-0000-4000-8000-000000000208',
  subjectType: 'COMPANY',
  subjectId: null,
  subjectLabel: '装配产线',
  attributeKey: 'assembly_lines',
  valueDisplay: '6 automated SMT lines',
  riskLevel: 'LOW',
  status: 'DRAFT',
  effectiveStatus: 'pending',
  effectiveExpired: false,
  validUntil: null,
  updatedAtIso: '2026-12-15T03:00:00.000Z',
  hasVerifiedEvidence: true,
  sourceFileName: 'factory-profile-2026.pdf',
  sourcePage: 2,
  sourceExcerpt: 'Workshop B operates six SMT lines.',
}

const REVIEW_SNAPSHOT: MerchantFactsSnapshotView = {
  utcToday: '2026-12-15',
  counts: { pending: 3, confirmed: 0, expired: 0, rejected: 0 },
  items: [FACT_LOW_READY, FACT_MEDIUM_EXPIRING, FACT_HIGH_NO_EVIDENCE],
}

describe('ADM-FACT-REVIEW-QUEUE-UI · D36 事实复核队列、二次确认、驳回、证书范围与临期影响', () => {
  let host: HTMLDivElement
  let root: Root
  const fetchSpy = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', fetchSpy.mockReset().mockRejectedValue(new Error('Unexpected request')))
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  it('存在 fact-review-queue.tsx 及成对双语文案 JSON，零硬编码色值、零英文中文混排与零模拟/演示字样', () => {
    const compPath = resolve(DESKTOP_DIR, 'fact-review-queue.tsx')
    const zhPath = resolve(DESKTOP_DIR, 'fact-review-queue-messages.zh-CN.json')
    const enPath = resolve(DESKTOP_DIR, 'fact-review-queue-messages.en.json')

    expect(existsSync(compPath), '缺少 fact-review-queue.tsx').toBe(true)
    expect(existsSync(zhPath), '缺少 fact-review-queue-messages.zh-CN.json').toBe(true)
    expect(existsSync(enPath), '缺少 fact-review-queue-messages.en.json').toBe(true)

    const compSrc = readFileSync(compPath, 'utf8')
    expect(compSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(compSrc).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(compSrc).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)

    const zhFlat = flattenStrings(JSON.parse(readFileSync(zhPath, 'utf8')))
    const enFlat = flattenStrings(JSON.parse(readFileSync(enPath, 'utf8')))
    expect(Object.keys(zhFlat).sort()).toEqual(Object.keys(enFlat).sort())

    for (const [k, v] of Object.entries(enFlat)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of Object.entries({ ...zhFlat, ...enFlat })) {
      expect(v, `文案不得出现模拟/演示或内部编号：${k}`).not.toMatch(/模拟|演示|\b(?:simulated|demo|UI-DX-09|D36|R3)\b/i)
    }
  })

  it('sortFactsForReviewQueue 按风险等级（HIGH > MEDIUM > LOW）与到期日升序排序，isHighRiskEvidenceBlocked 精准拦截高风险无证', async () => {
    const mod = await loadQueueModule()
    const sorted = mod.sortFactsForReviewQueue(REVIEW_SNAPSHOT.items)
    expect(sorted.map((x) => x.id)).toEqual([FACT_HIGH_NO_EVIDENCE.id, FACT_MEDIUM_EXPIRING.id, FACT_LOW_READY.id])

    expect(mod.isHighRiskEvidenceBlocked(FACT_HIGH_NO_EVIDENCE)).toBe(true)
    expect(mod.isHighRiskEvidenceBlocked(FACT_MEDIUM_EXPIRING)).toBe(false)
    expect(mod.isHighRiskEvidenceBlocked(FACT_LOW_READY)).toBe(false)
  })

  it.each(['zh-CN', 'en'] as const)(
    '%s · 高风险无证禁用确认并提示 errorHighRisk；合格事实经原生 <dialog> 二次确认后调用真实 confirm API 并展示真实回执；驳回须选原因',
    async (locale) => {
      fetchSpy.mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname
        const method = (init?.method ?? 'GET').toUpperCase()
        if (url === `/api/merchant/facts/${FACT_LOW_READY.id}/confirm` && method === 'POST') {
          return Response.json({
            fact: {
              ...FACT_LOW_READY,
              status: 'CONFIRMED',
              effectiveStatus: 'confirmed',
              updatedAtIso: '2026-12-15T05:30:00.000Z',
            },
          })
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      })

      await act(async () =>
        root.render(
          h(FactsDesktopWorkbench, {
            locale,
            incotermsTitle: locale === 'en' ? 'Trade terms' : '常用贸易术语',
            liveEnabled: true,
            initialSnapshot: REVIEW_SNAPSHOT,
          }),
        ),
      )

      // 初始 main 内零表单元素、零自动 fetch
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(host.querySelector('form,input,textarea,select')).toBeNull()

      const queueRoot = host.querySelector<HTMLElement>('[data-fact-review-queue]')
      expect(queueRoot).not.toBeNull()

      // 1. 队列排序：首条必须是高风险无证（s104）
      const queueItems = Array.from(queueRoot?.querySelectorAll<HTMLButtonElement>('button[data-fact-queue-item]') ?? [])
      expect(queueItems.map((b) => b.getAttribute('data-fact-queue-item'))).toEqual([FACT_HIGH_NO_EVIDENCE.id, FACT_MEDIUM_EXPIRING.id, FACT_LOW_READY.id])

      // 2. 高风险无证：确认按钮禁用且展示高风险证据阻断提示（不发请求）
      const confirmTrigger = queueRoot?.querySelector<HTMLButtonElement>('button[data-fact-queue-action="open-confirm"]')
      expect(confirmTrigger?.disabled).toBe(true)
      expect(queueRoot?.querySelector('[data-fact-high-risk-blocked]')).not.toBeNull()

      // 切换证书范围页签：展示第三方持证范围守卫（B2-09）
      const certTab = queueRoot?.querySelector<HTMLButtonElement>('button[role="tab"][data-fact-tab="certificate"]')
      await act(async () => certTab?.click())
      expect(queueRoot?.querySelector('[data-fact-cert-mismatch]')).not.toBeNull()

      // 3. 选中临期条目（s089），切到临期影响页签：展示到期当天影响与受影响页面数
      await act(async () => queueItems[1]?.click())
      const expiryTab = queueRoot?.querySelector<HTMLButtonElement>('button[role="tab"][data-fact-tab="expiry"]')
      await act(async () => expiryTab?.click())
      const expiryPanel = queueRoot?.querySelector<HTMLElement>('[data-fact-panel="expiry"]')
      expect(expiryPanel?.textContent).toContain('3')

      // 4. 选中合格低风险条目（s208），点确认只开原生 <dialog> 不发请求；点确认提交后发 POST 并展示真实回执
      await act(async () => queueItems[2]?.click())
      const enabledConfirmTrigger = queueRoot?.querySelector<HTMLButtonElement>('button[data-fact-queue-action="open-confirm"]')
      expect(enabledConfirmTrigger?.disabled).toBe(false)

      await act(async () => {
        enabledConfirmTrigger?.focus()
        enabledConfirmTrigger?.click()
      })
      expect(fetchSpy).not.toHaveBeenCalled()

      const confirmDialog = queueRoot?.querySelector<HTMLDialogElement>('dialog[data-fact-dialog="confirm"][open]')
      expect(confirmDialog).not.toBeNull()

      // 先测试 Esc 关闭不发请求并回焦
      await act(async () => {
        confirmDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(confirmDialog?.hasAttribute('open')).toBe(false)
      expect(document.activeElement).toBe(enabledConfirmTrigger)

      // 再次打开并提交真实确认
      await act(async () => enabledConfirmTrigger?.click())
      const confirmSubmit = queueRoot?.querySelector<HTMLButtonElement>('button[data-fact-dialog-action="confirm-submit"]')
      await act(async () => confirmSubmit?.click())
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(queueRoot?.querySelector('[data-fact-confirm-receipt]')?.getAttribute('role')).toBe('status')
      expect(queueRoot?.querySelector('[data-fact-confirm-receipt]')?.textContent ?? '').not.toMatch(/模拟|演示|simulated|demo/i)

      // 5. 驳回弹窗：未选原因时提交禁用；选原因后诚实提示接口待接入
      await act(async () => queueItems[1]?.click())
      const rejectTrigger = queueRoot?.querySelector<HTMLButtonElement>('button[data-fact-queue-action="open-reject"]')
      await act(async () => {
        rejectTrigger?.focus()
        rejectTrigger?.click()
      })
      const rejectDialog = queueRoot?.querySelector<HTMLDialogElement>('dialog[data-fact-dialog="reject"][open]')
      expect(rejectDialog).not.toBeNull()
      const rejectSubmit = rejectDialog?.querySelector<HTMLButtonElement>('button[data-fact-dialog-action="reject-submit"]')
      expect(rejectSubmit?.disabled).toBe(true)

      const firstReason = rejectDialog?.querySelector<HTMLButtonElement>('button[role="radio"][data-fact-reject-reason]')
      await act(async () => firstReason?.click())
      expect(firstReason?.getAttribute('aria-checked')).toBe('true')
      expect(rejectSubmit?.disabled).toBe(false)

      await act(async () => rejectSubmit?.click())
      expect(rejectDialog?.querySelector('[data-fact-reject-pending]')?.getAttribute('role')).toBe('status')

      // Esc 关闭驳回弹窗并回焦
      await act(async () => {
        rejectDialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(rejectDialog?.hasAttribute('open')).toBe(false)
      expect(document.activeElement).toBe(rejectTrigger)

      if (locale === 'en') {
        expect(queueRoot?.textContent ?? '').not.toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )
})
