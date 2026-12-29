// Batch 48: the wallet page shows the low-balance line by the balance; only the roles that may change it get the
// link that opens its form.
import { createElement as h, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => env.session,
  requireSession: async () => env.session,
}))
vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))
vi.mock('next-intl/server', async (original) => ({ ...(await original<object>()), getLocale: async () => 'en' }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))

import WalletBudgetInvoicePage from '@/app/wallet/budget-invoice/page'
import { WalletBudgetInvoiceWorkbench } from '@/app/wallet/budget-invoice/wallet-budget-invoice-workbench'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { loadWalletOverview } from '@/server/wallet-overview'

function find(node: ReactNode, type: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) return node.map((child) => find(child, type)).find(Boolean) ?? null
  if (!isValidElement<{ children?: ReactNode }>(node)) return null
  return node.type === type ? (node.props as Record<string, unknown>) : find(node.props.children, type)
}

describe('batch 48: the low-balance line on the wallet page', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['lined', 'unset', 'nowallet']) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      for (const role of ['OWNER', 'ADMIN']) {
        const [u] = await asPlatform<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@${slug}.test`])
        await asPlatform('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [t?.id, u?.id, role, 'ACTIVE'])
        who[`${slug}:${role}`] = { tenantId: String(t?.id), userId: String(u?.id) }
      }
      if (slug !== 'nowallet') await asPlatform("INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'MYR')", [t?.id])
    }
    await asPlatform('UPDATE wallet SET low_balance_threshold_micros = 25000000 WHERE tenant_id = $1', [who['lined:OWNER']?.tenantId])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const page = async (name: string, locale: 'en' | 'zh-CN' = 'en') => {
    env.session = who[name] ?? null
    const overview = await loadWalletOverview(env.session as never)
    return renderToStaticMarkup(h(OpsWalletWorkbench, { locale, overview }))
  }
  const LINK = 'href="/wallet/budget-invoice?open=budget"'

  it('shows the value, with the link for the owner only', async () => {
    expect(await page('lined:OWNER')).toContain('Low-balance reminder at MYR 25.00')
    expect(await page('lined:OWNER')).toContain(LINK)
    expect(await page('lined:ADMIN', 'zh-CN')).toContain('低余额提醒线：MYR 25.00')
    expect(await page('lined:ADMIN')).not.toContain(LINK)
  })

  it('says zero balance only, with no line and with no wallet, and never another workspace value', async () => {
    for (const name of ['unset:OWNER', 'nowallet:OWNER']) {
      expect(await page(name)).toContain('Reminder only at zero balance')
      expect(await page(name, 'zh-CN')).toContain('仅在余额为零时提醒')
      expect(await page(name)).not.toContain('25.00')
    }
  })

  it('opens the form from the link only for a member who may change it', async () => {
    const mode = async (name: string, open?: string) => {
      env.session = who[name] ?? null
      const tree = await WalletBudgetInvoicePage({ searchParams: Promise.resolve(open ? { open } : {}) })
      return find(tree, WalletBudgetInvoiceWorkbench)?.defaultDialogMode
    }
    expect(await mode('lined:OWNER', 'budget')).toBe('budget')
    expect(await mode('lined:OWNER')).toBeNull()
    expect(await mode('lined:ADMIN', 'budget')).toBeNull()
  })
})
