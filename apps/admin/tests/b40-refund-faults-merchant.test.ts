// @vitest-environment node
// The merchant reads the decided amounts, is mailed about a failed transfer in true words, and the request page promises
// no automatic refund (real migrations; only the mail provider is stubbed).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { readWalletOwnRequestsInTx } from '../src/app/api/wallet/_requests'
import { sweepNotifications } from '../src/server/notification-sweep.ts'

describe('merchant side of refund faults', () => {
  let tdb: TestDb
  let tenant = ''
  let owner = ''
  let staff = ''
  const mails: string[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      if (staff) await tx.query("SELECT set_config('app.staff_id', $1, true)", [staff])
      return (await tx.query<R>(text, values)).rows
    })
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    tenant = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('b40', 'b40', 'b40', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [],
    )
    owner = await one("INSERT INTO user_account (email, display_name) VALUES ('o@x.test', 'o')", [])
    const finance = await one("INSERT INTO user_account (email, display_name) VALUES ('f@x.test', 'f')", [])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'FINANCE_OPS')", [finance])
    staff = finance
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenant, owner])
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')", [tenant])
    await sql("INSERT INTO topup (tenant_id, currency, method, amount_minor) VALUES ($1::uuid, 'USD', 'MANUAL', 10000)", [tenant])
    await sql("UPDATE topup SET status = 'CREDITED', bank_reference = 'IN-1', credited_by = $1::uuid", [staff])
    await sql("INSERT INTO refund_request (tenant_id, currency, requested_micros) VALUES ($1::uuid, 'USD', 50000000)", [tenant])
    await sql(
      `UPDATE refund_request SET status = 'APPROVED', approved_micros = 30000000, fee_minor = 100, payout_minor = 2900,
              route = 'ORIGINAL_BANK_ACCOUNT', decided_by = $1::uuid`,
      [staff],
    )
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const mail = JSON.parse(init.body) as { subject: string; text: string }
      mails.push(`${mail.subject}\n${mail.text}`)
      return Response.json({ id: `m${mails.length}` })
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('shows what was taken, kept and sent, not what was asked', async () => {
    const rows = await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: tenant, userId: owner, actor: 'MEMBER', readOnly: true }, (tx) =>
      readWalletOwnRequestsInTx(tx, tenant),
    )
    expect(rows[0]).toMatchObject({ amountDisplay: 'USD 30.00', decided: { fee: 'USD 1.00', transfer: 'USD 29.00' } })
  })

  it('mails a failed transfer as a failed transfer', async () => {
    await sql(`SELECT a6_emit($1::uuid, 'refund_request.decided', 'b40-failed', '{"result":"FAILED"}'::jsonb, ARRAY['wallet.manage'])`, [tenant])
    await sweepNotifications(createEntryDb(tdb.appDriver, 'worker'))
    expect(mails.join('\n')).toMatch(/The amount is back in your wallet and you can send a new refund request\.|金额已退回钱包，您可以重新提交退款申请。/)
  })

  it('promises no automatic refund and no locked amount on the request page', () => {
    const dir = join(import.meta.dirname, '../src/app/wallet/refund-invoice-sample')
    const en = readFileSync(join(dir, 'messages.en.json'), 'utf8')
    const zh = readFileSync(join(dir, 'messages.zh-CN.json'), 'utf8')
    expect(en).not.toMatch(/Original Payment Method|Server-Certified|before locking|return route|via original funding|Original route policy/i)
    expect(zh).not.toMatch(/原路|已锁定|将锁定|权威实退|按原充值付款路径/)
  })
})
