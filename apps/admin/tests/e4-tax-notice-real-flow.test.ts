// @vitest-environment happy-dom
// E4-06 税务提示：开票与报税由商户自理；对马来西亚商户提示电子发票义务的门槛。
// The threshold is RM 3,000,000 a year since 2026-09-01 (V4.4 §3.2 and §3.3). Renders the real page against the migrated database.
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const state = vi.hoisted(() => ({ session: null as unknown, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: state.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => state.session, requireSession: async () => state.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => state.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import FinanceReconciliationExportsPage from '@/app/finance/reconciliation-exports/page'

describe('E4-06 tax notice on the reconciliation reports', () => {
  let tdb: TestDb
  const my = { tenantId: '', userId: '' }
  const mySales = { tenantId: '', userId: '' }
  const vn = { tenantId: '', userId: '' }

  async function page(as: typeof my, locale: 'en' | 'zh-CN') {
    state.session = as
    state.locale = locale
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup((await FinanceReconciliationExportsPage()) as ReactElement)
    return host
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    state.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [member, slug, country, role] of [
        [my, 'tax-my', 'MY', 'OWNER'],
        [mySales, 'tax-my', 'MY', 'SALES'],
        [vn, 'tax-vn', 'VN', 'OWNER'],
      ] as const) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, 'Example Co', '示例', $2, 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug RETURNING id`,
          [slug, country],
        )
        const u = await tx.query<{ id: string }>(`INSERT INTO user_account (email, display_name, email_verified_at) VALUES ($1, $1, now()) RETURNING id`, [
          `${role}@${slug}.test`,
        ])
        member.tenantId = t.rows[0]?.id ?? ''
        member.userId = u.rows[0]?.id ?? ''
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [member.tenantId, member.userId, role])
      }
    })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it.each([
    ['en', /e-invoice/i, /RM ?3,000,000|RM ?3 million/i, /your(self| own)?\b/i],
    ['zh-CN', /电子发票/, /300 ?万|3,000,000/, /自行|自理/],
  ] as const)(
    '%s: a Malaysian merchant sees the e-invoice threshold, a Vietnamese one only that taxes are its own job',
    async (locale, eInvoice, threshold, own) => {
      const malaysian = (await page(my, locale)).querySelector('[data-tax-notice]')
      expect(malaysian, 'the page has no tax notice').not.toBeNull()
      expect(malaysian?.textContent).toMatch(own)
      expect(malaysian?.textContent).toMatch(eInvoice)
      expect(malaysian?.textContent).toMatch(threshold)

      const vietnamese = (await page(vn, locale)).querySelector('[data-tax-notice]')
      expect(vietnamese?.textContent).toMatch(own)
      expect(vietnamese?.textContent).not.toMatch(threshold)
    },
  )

  it('still opens for a role that may not export', async () => {
    expect((await page(mySales, 'en')).querySelector('h1')?.textContent).toBe('Daily & Monthly Reconciliation Exports')
  })
})
