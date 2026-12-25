// 没有权限的成员：/site/** 不显示服务端会拒绝的表单和按钮，换成一句“谁能做”。真实迁移与 app_member_can。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (factory: unknown) => factory,
}))

import { roleGate } from '@/components/role-gate'
import { memberMay } from '@/server/member-may'

const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'] as const

describe('role gated website pages', () => {
  let tdb: TestDb
  const who = {} as Record<(typeof ROLES)[number], { tenantId: string; userId: string }>
  const one = async (text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return String((await tx.query<{ id: string }>(text, params)).rows[0]?.id)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.driver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('gate', 'gate', 'gate', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    for (const role of ROLES) {
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role.toLowerCase()}@gate.test`])
      await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [tenantId, userId, role])
      who[role] = { tenantId, userId }
    }
  }, 180_000)
  afterAll(async () => tdb?.close())

  const blocked = async (key: Parameters<typeof roleGate>[1]) => {
    const out: string[] = []
    for (const role of ROLES) {
      const page = await roleGate(who[role], key, '/site')
      if (page) {
        expect(JSON.stringify(page)).toContain(`"data-role-gate":"${key}"`)
        out.push(role)
      }
    }
    return out
  }

  it('hides the website from sales and finance, and domains from everyone but owner and admin', async () => {
    expect(await blocked('website')).toEqual(['SALES', 'FINANCE'])
    expect(await blocked('domains')).toEqual(['EDITOR', 'SALES', 'FINANCE', 'VIEWER'])
  })

  it('shows publishing controls only to members the database lets publish', async () => {
    const may = []
    for (const role of ROLES) if (await memberMay(who[role], 'site.publish')) may.push(role)
    expect(may).toEqual(['OWNER', 'ADMIN'])
  })

  it('renders the notice instead of the bind form on /site/domains', async () => {
    const { default: Page } = await import('@/app/site/domains/page')
    mocks.session.mockResolvedValue(who.SALES)
    const sales = JSON.stringify(await Page())
    expect(sales).toContain('Only a workspace owner or admin can manage custom domains.')
    mocks.session.mockResolvedValue(who.ADMIN)
    expect(JSON.stringify(await Page())).not.toContain('data-role-gate')
  })
})
