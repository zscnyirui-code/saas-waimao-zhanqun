// @vitest-environment happy-dom
// Retest regression test for D-50 (/settings/ai/routing-prefs) and D-48 (/wallet/cost-cap):
// Verifies both bilingual message catalogs and rendered DOM (banners, rows, dialogs, and receipts)
// say what is enforced (the total budget and the confirmation threshold on AI site editing) and what is only saved until
// its task is charged, with no "preview that is not saved" disclaimer.

import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import routingEn from '@/app/settings/ai/routing-prefs/messages.en.json'
import routingZh from '@/app/settings/ai/routing-prefs/messages.zh-CN.json'
import { buildDefaultAiRoutingSnapshot } from '@/app/settings/ai/routing-prefs/routing-prefs-model'
import { RoutingPrefsWorkbench } from '@/app/settings/ai/routing-prefs/routing-prefs-workbench'
import costCapEn from '@/app/wallet/cost-cap/messages.en.json'
import costCapZh from '@/app/wallet/cost-cap/messages.zh-CN.json'
import { WalletCostCapWorkbench } from '@/app/wallet/cost-cap/wallet-cost-cap-workbench'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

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

function setControlValue(el: HTMLInputElement | HTMLSelectElement, nextValue: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, nextValue)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

const STALE_D50_EN_RE =
  /not enforced yet|do not stop calls yet|only the total budget in your wallet is enforced|only the total budget stops spending|calls are not paused or blocked per task yet|keep running past the cap for now/i
const STALE_D50_ZH_RE = /暂未生效|暂时不会拦截|暂时不会暂停或拦截|暂时不会强制执行|只有钱包里的总预算会生效|只有总预算能停止消费|超过上限后仍会继续调用/

const STALE_D48_EN_RE =
  /preview that is not saved|this is a preview|not saved on the server|records nothing|preview result \(not saved\)|not connected to that metering/i
const STALE_D48_ZH_RE = /仅为预演|这是预演|不会保存|不会保存到服务器|不记录任何状态|预演结果（未保存）|未接入这项计量/

describe('Retest D-50 & D-48 · Budget / Cost-Cap Copy', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  async function mount(locale: 'en' | 'zh-CN', node: ReactNode) {
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
  }

  it('D-50: routing-prefs catalogs and rendered DOM (en & zh-CN, including block confirmation dialog) say per-task caps apply once the task is charged', async () => {
    for (const [k, v] of Object.entries(flattenStrings(routingEn))) {
      expect(v, `routing-prefs en.${k} still claims per-task cap is unenforced`).not.toMatch(STALE_D50_EN_RE)
    }
    for (const [k, v] of Object.entries(flattenStrings(routingZh))) {
      expect(v, `routing-prefs zh-CN.${k} still claims per-task cap is unenforced`).not.toMatch(STALE_D50_ZH_RE)
    }

    const snapshot = buildDefaultAiRoutingSnapshot({
      providerKeysConfigured: true,
      canManageRoutes: true,
      taskOverrides: {
        inquiry_reply: {
          preference: 'balanced',
          monthlyCapFen: 50000n,
          usedThisMonthFen: 55000n,
          overCapAction: 'block',
          routeState: 'blocked',
        },
        social_content: {
          preference: 'balanced',
          monthlyCapFen: 40000n,
          usedThisMonthFen: 35000n,
          overCapAction: 'downgrade',
          routeState: 'nearing_cap',
        },
      },
    })

    // English DOM + hard-block confirmation dialog
    await mount('en', h(RoutingPrefsWorkbench, { locale: 'en', initialSnapshot: snapshot, autoFetch: false }))
    const socialSelectEn = host.querySelector<HTMLSelectElement>('select[data-field="over-cap-action"][data-task="social_content"]')
    expect(socialSelectEn).not.toBeNull()
    await act(async () => {
      if (socialSelectEn) setControlValue(socialSelectEn, 'block')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')?.click()
    })
    const enText = host.textContent ?? ''
    expect(enText).not.toMatch(STALE_D50_EN_RE)
    expect(enText.toLowerCase()).toContain('per-task budget caps')
    expect(enText.toLowerCase()).toContain('total wallet budget is enforced')
    expect(enText).toContain('apply once a task is charged')
    expect(enText).not.toMatch(/are both enforced|enforced immediately/i)

    // Chinese DOM + hard-block confirmation dialog
    await mount('zh-CN', h(RoutingPrefsWorkbench, { locale: 'zh-CN', initialSnapshot: snapshot, autoFetch: false }))
    const socialSelectZh = host.querySelector<HTMLSelectElement>('select[data-field="over-cap-action"][data-task="social_content"]')
    await act(async () => {
      if (socialSelectZh) setControlValue(socialSelectZh, 'block')
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[data-action="save-routes"]')?.click()
    })
    const zhText = host.textContent ?? ''
    expect(zhText).not.toMatch(STALE_D50_ZH_RE)
    expect(zhText).toMatch(/钱包总预算已生效/)
    expect(zhText).toMatch(/待任务开始计费后执行/)
    expect(zhText).not.toMatch(/均已生效|立即启用单任务超限拦截/)
    expect(zhText).toMatch(/暂停并拦截/)
  })

  it('D-48: wallet/cost-cap catalogs and rendered DOM (en & zh-CN, including dialog and receipt) reflect saved policies and what they act on', async () => {
    for (const [k, v] of Object.entries(flattenStrings(costCapEn))) {
      expect(v, `cost-cap en.${k} still claims preview/not saved`).not.toMatch(STALE_D48_EN_RE)
    }
    for (const [k, v] of Object.entries(flattenStrings(costCapZh))) {
      expect(v, `cost-cap zh-CN.${k} still claims preview/not saved`).not.toMatch(STALE_D48_ZH_RE)
    }

    const jobs = [
      {
        id: '4e9a1c20-6b12-4d8e-9a11-77f2049e8821',
        title: 'Catalog Multilingual Batch',
        originalBudgetCents: 10000n,
        estimatedCostCents: 18000n,
        frozenHoldCents: 10000n,
      },
    ]

    for (const locale of ['en', 'zh-CN'] as const) {
      // 1) Unconnected PSP branch: renders dialog honesty notice + unconnected receipt badge
      await mount(
        locale,
        h(WalletCostCapWorkbench, {
          locale,
          billingConnected: false,
          pspConnected: false,
          policyConnected: false,
          initialBalanceCents: 100000n,
          jobs,
        }),
      )

      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[data-action="open-cap-dialog"]')?.click()
      })

      const dialogText = host.querySelector('dialog#wallet-cost-cap-confirm-dialog')?.textContent ?? ''
      if (locale === 'en') {
        expect(dialogText).not.toMatch(STALE_D48_EN_RE)
        expect(dialogText.toLowerCase()).toContain('audit log')
      } else {
        expect(dialogText).not.toMatch(STALE_D48_ZH_RE)
        expect(dialogText).toContain('审计日志')
      }

      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[data-action="cancel-cap-dialog"]')?.click()
      })
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[data-action="pause-job"]')?.click()
      })

      const unconnectedText = host.textContent ?? ''
      if (locale === 'en') {
        expect(unconnectedText).not.toMatch(STALE_D48_EN_RE)
      } else {
        expect(unconnectedText).not.toMatch(STALE_D48_ZH_RE)
      }

      // 2) Connected policy branch: renders cost-cap policy section + connected receipt badge
      await mount(
        locale,
        h(WalletCostCapWorkbench, {
          locale,
          billingConnected: true,
          pspConnected: false,
          policyConnected: true,
          initialBalanceCents: 100000n,
          jobs,
          onDecideCostCap: async () => ({
            receiptRef: 'CAP-VERIFIED-01',
            actedAt: '2026-12-28T00:00:00Z',
          }),
        }),
      )
      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[data-action="pause-job"]')?.click()
      })

      const fullText = host.textContent ?? ''
      if (locale === 'en') {
        expect(fullText).not.toMatch(STALE_D48_EN_RE)
        expect(fullText).toContain('AI site editing is metered and charged to your wallet')
        expect(fullText.toLowerCase()).toContain('saved to the server')
        expect(fullText).toContain('asks you to confirm before a model is called')
        expect(fullText).toContain('apply once those tasks are charged')
      } else {
        expect(fullText).not.toMatch(STALE_D48_ZH_RE)
        expect(fullText).toContain('AI 改站按用量计费并从钱包扣款')
        expect(fullText).toContain('保存至服务端')
        expect(fullText).toContain('会在调用模型前请你确认')
        expect(fullText).toContain('待这两项任务开始计费后执行')
      }
    }
  })
})
