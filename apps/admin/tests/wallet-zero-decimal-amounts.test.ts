// VND has no minor unit: what a merchant types on the wallet pages is what the server stores, not 100 times it.
import { describe, expect, it } from 'vitest'
import {
  autoTopupSnapshotToForm,
  budgetsSnapshotToDraftForm,
  createDefaultAutoTopupSnapshot,
  normalizeBudgetsResponse,
  validateAutoTopupForm,
  validateBudgetDraftForm,
} from '@/app/wallet/budget-overrun/wallet-budget-overrun-model'
import { parseCnyYuanToCents } from '@/app/wallet/transfer/wallet-governance-model'

const draft = {
  monthlyTotalYuan: '500000',
  socialMarketingYuan: '100000',
  inquiryHandlingYuan: '0',
  siteSupportYuan: '0',
  weeklyReportYuan: '0',
}

describe('zero-decimal wallet amounts', () => {
  it('reads and writes budgets in whole dong', () => {
    const saved = validateBudgetDraftForm(draft, 'VND')
    expect(saved.ok && saved.snapshot.monthlyTotalCents).toBe(500000n)
    expect(budgetsSnapshotToDraftForm(normalizeBudgetsResponse({ monthlyTotalCents: 500000 }), 'VND').monthlyTotalYuan).toBe('500000')
    expect(validateBudgetDraftForm({ ...draft, monthlyTotalYuan: '1.50' }, 'VND').ok).toBe(false)
  })

  it('reads and writes auto top-up amounts in whole dong', () => {
    const form = { enabled: false, triggerThresholdYuan: '100000', singleTopupYuan: '200000', monthlyCapYuan: '1000000' }
    const saved = validateAutoTopupForm(form, 'VND')
    expect(saved.ok && saved.singleTopupCents).toBe(200000n)
    expect(autoTopupSnapshotToForm({ ...createDefaultAutoTopupSnapshot(), singleTopupCents: 200000n }, 'VND').singleTopupYuan).toBe('200000')
  })

  it('reads transfer page amounts in whole dong and leaves two-decimal currencies alone', () => {
    expect(parseCnyYuanToCents('700000', 'VND')).toEqual({ ok: true, cents: 700000 })
    expect(parseCnyYuanToCents('700.50', 'USD')).toEqual({ ok: true, cents: 70050 })
    const usd = validateBudgetDraftForm({ ...draft, monthlyTotalYuan: '500.50' }, 'USD')
    expect(usd.ok && usd.snapshot.monthlyTotalCents).toBe(50050n)
  })
})
