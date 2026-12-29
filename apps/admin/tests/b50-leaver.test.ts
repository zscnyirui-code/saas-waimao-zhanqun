// After a member is removed, the handover names the quotes and approvals they left open, and their waiting request says so.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadAutomationQueue } from '@/server/automation-inbox-pg'
import { submitQuoteForApproval } from '@/server/quote-approval'
import { offboardMemberInDb } from '@/server/team-members-pg'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('what a removed member leaves open', () => {
  let tdb: TestDb
  const ids = { tenant: '', owner: '', ownerMember: '', sales: '', salesMember: '', quote: '' }
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  const as = <T>(role: 'app_platform' | 'app_user', userId: string, text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query(`SET LOCAL ROLE ${role}`)
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [ids.tenant, userId])
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await as<{ id: string }>('app_platform', ids.owner, text, params))[0]?.id)

  beforeAll(async () => {
    tdb = await createTestDb()
    ids.tenant = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('harbor', 'Harbor Lighting Co., Ltd.', '港湾照明', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    for (const [key, role] of [
      ['owner', 'OWNER'],
      ['sales', 'SALES'],
    ] as const) {
      ids[key] = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${key}@harbor.test`])
      ids[`${key}Member`] = await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [
        ids.tenant,
        ids[key],
        role,
      ])
    }
    ids.quote = String(
      (
        await as<{ id: string }>(
          'app_user',
          ids.sales,
          `INSERT INTO quote (tenant_id, kind, currency, created_by) VALUES ($1, 'QUOTE', 'USD', $2) RETURNING id`,
          [ids.tenant, ids.sales],
        )
      )[0]?.id,
    )
    await as(
      'app_user',
      ids.sales,
      `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel light', 1, 1000, 'MANUAL')`,
      [ids.tenant, ids.quote],
    )
    await as('app_user', ids.sales, `UPDATE quote SET valid_until = now() + interval '30 days' WHERE id = $1`, [ids.quote])
    await submitQuoteForApproval(db(), { tenantId: ids.tenant, userId: ids.sales }, ids.quote)
  }, 180_000)
  afterAll(async () => {
    await tdb?.close()
  }, 60_000)

  const requester = async (locale: 'en' | 'zh-CN') => {
    const queue = await loadAutomationQueue(db(), { tenantId: ids.tenant, userId: ids.owner }, locale)
    return queue.approvals.map((a) => a.requestedBy)
  }

  it('lists their open quotes and waiting approvals, and marks the request as from someone removed', async () => {
    expect(await requester('en')).toEqual(['sales@harbor.test'])
    await as('app_platform', ids.owner, "INSERT INTO inquiry_setting (tenant_id, reply_to_email) VALUES ($1, 'sales@harbor.test')", [ids.tenant])
    // a withdrawn quote: sent once, its link taken back
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE quote DISABLE TRIGGER USER')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO quote (tenant_id, kind, status, number_year, number_seq, currency, total_minor, created_by, approved_by, sent_at, valid_until)
         VALUES ($1, 'QUOTE', 'SENT', 2026, 900, 'USD', 1000, $2, $2, now(), now() + interval '30 days')`,
        [ids.tenant, ids.sales],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE quote ENABLE TRIGGER USER')
    })
    const out = await offboardMemberInDb(db(), { tenantId: ids.tenant, userId: ids.owner }, ids.salesMember, {
      assigneeMemberId: ids.ownerMember,
      expectedVersion: 1,
      verificationCode: '123456',
      preserveFirstResponseDeadline: true,
    })
    if (!out.ok) throw new Error(out.code)
    const named = [{ id: ids.quote, number: null, buyer: null, total: expect.stringContaining('10.00') }]
    expect(out.result.openQuotes).toEqual(named)
    expect(out.result.waitingApprovals).toEqual(named)
    expect(out.result.replyToAddress).toBe('sales@harbor.test')
    expect(await requester('en')).toEqual(['sales@harbor.test (removed)'])
    expect(await requester('zh-CN')).toEqual(['sales@harbor.test（已移除）'])
  }, 60_000)
})
