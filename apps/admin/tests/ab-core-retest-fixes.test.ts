// @vitest-environment node
// Retest fixes A1/A3/A6/B1/B4: the pure derivations behind the route and UI changes.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { validateSite } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { deriveWizardProgress } from '@/app/onboarding/wizard-saved'
import { budgetCategoriesExceedTotal } from '@/app/wallet/budget-overrun/wallet-budget-overrun-model'
import { sanitizeSiteSpecForPreview } from '@/server/preview-spec-sanitize'
import { quoteSendSanityProblems } from '@/server/quote-send-sanity'
import { refusedStepUp } from '@/server/step-up-if-enrolled'

const noTwoFactorDb = {
  asAuth: async (_opts: unknown, fn: (tx: { query: () => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => fn({ query: async () => ({ rows: [] }) }),
} as never
const session = { tenantId: 't', userId: 'u' } as never

describe('A1 step-up without 2FA', () => {
  it('refuses a code handed in for an account with no two-factor', async () => {
    const refusal = await refusedStepUp(noTwoFactorDb, session, { stepUpCode: '000000' })
    expect(refusal?.status).toBe(401)
  })
  it('lets a request with no code through', async () => {
    expect(await refusedStepUp(noTwoFactorDb, session, {})).toBeNull()
    expect(await refusedStepUp(noTwoFactorDb, session, { stepUpCode: '  ' })).toBeNull()
  })
})

describe('A3 quote pre-send sanity', () => {
  const line = (over: Record<string, unknown> = {}) => ({
    position: 0,
    kind: 'ITEM',
    quantity: '2',
    unitPriceMinor: '500',
    amountMinor: '1000',
    ...over,
  })
  const base = { currency: 'USD', totalMinor: '1000', validUntil: new Date(Date.now() + 86_400_000), lines: [line()] }

  it('accepts a consistent quote', () => {
    expect(quoteSendSanityProblems(base)).toEqual([])
  })
  it('lists every problem of a zero quote', () => {
    const problems = quoteSendSanityProblems({ ...base, totalMinor: '0', lines: [line({ unitPriceMinor: '0', amountMinor: '0' })] })
    expect(problems).toContain('line_1_unit_price_zero')
    expect(problems).toContain('total_not_positive')
  })
  it('allows a free shipping line beside priced goods', () => {
    const problems = quoteSendSanityProblems({
      ...base,
      lines: [line(), line({ position: 1, kind: 'SHIPPING', quantity: '1', unitPriceMinor: '0', amountMinor: '0' })],
    })
    expect(problems).toEqual([])
  })
  it('flags quantity, currency, validity, unpriced and inconsistent amounts', () => {
    expect(quoteSendSanityProblems({ ...base, currency: '' })).toContain('missing_currency')
    expect(quoteSendSanityProblems({ ...base, validUntil: new Date(Date.now() - 1000) })).toContain('validity_in_past')
    expect(quoteSendSanityProblems({ ...base, lines: [line({ quantity: '0', amountMinor: '0' })], totalMinor: '0' })).toContain('line_1_quantity_not_positive')
    expect(quoteSendSanityProblems({ ...base, lines: [line({ unitPriceMinor: null, amountMinor: null })] })).toContain('line_1_unpriced')
    expect(quoteSendSanityProblems({ ...base, lines: [line({ amountMinor: '999' })], totalMinor: '999' })).toContain('line_1_amount_mismatch')
    expect(quoteSendSanityProblems({ ...base, totalMinor: '1001' })).toContain('total_mismatch')
    expect(quoteSendSanityProblems({ ...base, lines: [] })).toContain('no_lines')
  })
})

describe('A6 budget categories over total', () => {
  const form = {
    monthlyTotalYuan: '5000',
    socialMarketingYuan: '4000',
    inquiryHandlingYuan: '3000',
    siteSupportYuan: '2000',
    weeklyReportYuan: '1000',
  }
  it('warns when the categories add up past the total', () => {
    expect(budgetCategoriesExceedTotal(form)).toBe(true)
    expect(budgetCategoriesExceedTotal({ ...form, monthlyTotalYuan: '10000' })).toBe(false)
    expect(budgetCategoriesExceedTotal({ ...form, monthlyTotalYuan: 'abc' })).toBe(false)
  })
})

describe('B4 wizard progress derivation', () => {
  it('resumes at the first open step instead of jumping to launch when published', () => {
    // DB: IN_PROGRESS, current MARKETS, completed {INDUSTRY}; site already published
    const progress = deriveWizardProgress({
      completedSteps: ['INDUSTRY'],
      sessionStatus: 'IN_PROGRESS',
      industrySavedWithMarkets: false,
      hasSources: true,
      confirmedFacts: 3,
      themeChosen: true,
      generated: false,
      published: true,
    })
    expect(progress.doneCount).toBe(4)
    expect(progress.percent).toBe(67)
    expect(progress.resumeStepIndex).toBe(0)
  })
  it('a completed session is all done', () => {
    const progress = deriveWizardProgress({
      completedSteps: [],
      sessionStatus: 'COMPLETED',
      industrySavedWithMarkets: false,
      hasSources: false,
      confirmedFacts: 0,
      themeChosen: false,
      generated: false,
      published: false,
    })
    expect(progress.percent).toBe(100)
    expect(progress.resumeStepIndex).toBe(5)
  })
})

describe('B1 preview sanitize', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
  const ids = { home: uuid(0x101), contact: uuid(0x102), privacy: uuid(0x103), terms: uuid(0x104), notFound: uuid(0x105), custom: uuid(0x106) }
  const deletedPageId = uuid(0x999)
  const doc = (content: unknown[]) => ({ root: { props: { title: 'Page' } }, content })
  const page = (id: string, type: string, route: string, content: unknown[] = []) => ({
    id,
    type,
    route,
    document: { schemaVersion: 1, locales: { en: doc(content) } },
  })
  const settings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en'],
    header: {
      logo: null,
      nav: [
        { label: { en: 'Home' }, link: { kind: 'page', pageId: ids.home } },
        { label: { en: 'Gone' }, link: { kind: 'page', pageId: deletedPageId } },
      ],
      languageSwitcher: false,
      inquiryButton: { enabled: true, label: { en: 'Get a quote' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: ids.privacy, termsPageId: ids.terms, morePageIds: [deletedPageId] },
      copyright: { en: 'Example Co.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@example.com' },
    seo: { titleTemplate: { en: '%s | Example' }, defaultDescription: { en: 'Maker.' } },
    analytics: {},
  }

  it('repairs dangling links and invalid blocks so the preview compiles', () => {
    const spec = {
      settings,
      pages: [
        page(ids.home, 'HOME', '/', [{ type: 'NoSuchBlock', props: { id: 'bad-1', _v: 1 } }]),
        page(ids.contact, 'CONTACT', '/contact'),
        page(ids.privacy, 'PRIVACY', '/privacy'),
        page(ids.terms, 'TERMS', '/terms'),
        page(ids.notFound, 'NOT_FOUND', '/404'),
        page(ids.custom, 'CUSTOM', '/custom', [{ type: 'AlsoNotReal', props: { id: 'bad-2', _v: 1 } }]),
      ],
    }
    expect(validateSite(spec, FULL_BLOCK_REGISTRY).ok).toBe(false)
    const repaired = sanitizeSiteSpecForPreview(spec as never)
    const check = validateSite(repaired, FULL_BLOCK_REGISTRY)
    expect(check.issues.filter((i) => i.level === 'error')).toEqual([])
    expect(check.ok).toBe(true)
  })
})
