// E1-08, E2-05, E2-08: a proforma invoice carries the bank account that was locked on the quote when it was sent, and no
// other one. When that account can no longer be paid into, the PDF names no account and tells the buyer to ask the seller.
// Real route, migrations and admin database entry on PGlite. All bank details are synthetic.
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { encryptPayoutDetails, payoutFingerprint } from '../../../packages/db-repositories/src/payout-details.ts'

type Session = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { GET as pdfRoute } from '@/app/api/merchant/quotes/[quoteId]/pdf/route'
import { approveAndSendMerchantQuote, createMerchantQuoteDraft } from '@/server/merchant-quotes-payments'

const KEY = Buffer.alloc(32, 7)
const ASK_SELLER = {
  en: 'Bank details are not shown on this document. Confirm the payment account with the seller before you pay.',
  zh: '本单据未显示收款账户，付款前请与卖方确认收款账户。',
}

/** The text a reader of the PDF sees, with line breaks as spaces (F1 is Latin, F2 is UTF-16BE hex) */
function pdfText(bytes: Uint8Array): string {
  const lines = [
    ...Buffer.from(bytes)
      .toString('latin1')
      .matchAll(/^BT .* ET$/gm),
  ].map(([line]) =>
    [...line.matchAll(/\(((?:\\.|[^\\)])*)\) Tj|<([0-9A-F]*)> Tj/g)]
      .map(([, latin, hex]) =>
        latin !== undefined ? latin.replace(/\\(.)/g, '$1') : (hex ?? '').replace(/.{4}/g, (unit) => String.fromCharCode(Number.parseInt(unit, 16))),
      )
      .join(''),
  )
  return lines.join(' ').replace(/\s+/g, ' ')
}
/** Account numbers may be printed in groups, so they are compared without separators */
const compact = (text: string) => text.replace(/[\s-]/g, '')

describe('bank account on the proforma invoice', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let logged: string[] = []
  let serial = 0

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const member = async (tenantId: string, role: string): Promise<Session> => {
    const userId = randomUUID()
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Member')`, [userId, `${userId}@example.test`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  const workspace = async (): Promise<Session> => {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Proforma Co', 'P', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `pi-${tenantId.slice(0, 8)}`],
    )
    return member(tenantId, 'OWNER')
  }

  type Account = { id: string; number: string; holder: string; bank: string; swift: string; address: string }
  /** The guard trigger stamps "now", so it is off for this one insert; later status changes run with it on */
  const account = async (owner: Session, over: { currency?: string; status?: 'ACTIVE' | 'PENDING'; replaces?: string; sealedFor?: string } = {}) => {
    serial += 1
    const n = String(serial).padStart(4, '0')
    const made: Account = {
      id: randomUUID(),
      number: `SYNTH00007788${n}`,
      holder: `宁波合成照明 Holder ${n}`,
      bank: `Synthetic Bank ${n}`,
      swift: `SYNTCN${n.slice(-2)}`,
      address: `${n} Example Road`,
    }
    const { currency = 'USD', status = 'ACTIVE' } = over
    const sealed = encryptPayoutDetails({ accountNumber: made.number, bankAddress: made.address }, KEY, over.sealedFor ?? owner.tenantId)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('ALTER TABLE payout_account DISABLE TRIGGER payout_account_guard')
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO payout_account (id, tenant_id, holder_name, bank_name, bank_country, swift_bic, currency, account_last4, details_enc, fingerprint,
                                     created_by, created_mfa_at, created_at, cooling_off_until, status, activated_at, replaces_id)
         VALUES ($1, $2, $3, $4, 'CN', $5, $6, $7, $8, $9, $10, now(), now() - interval '48 hours', now() - interval '24 hours', $11,
                 CASE WHEN $11 = 'ACTIVE' THEN now() END, $12::uuid)`,
        [
          made.id,
          owner.tenantId,
          made.holder,
          made.bank,
          made.swift,
          currency,
          n,
          sealed,
          payoutFingerprint(made.number, made.swift, currency, KEY),
          owner.userId,
          status,
          over.replaces ?? null,
        ],
      )
      await tx.query('RESET ROLE')
      await tx.query('ALTER TABLE payout_account ENABLE TRIGGER payout_account_guard')
    })
    return made
  }
  const setStatus = (id: string, status: 'ACTIVE' | 'RETIRED') => sql('UPDATE payout_account SET status = $2 WHERE id = $1', [id, status])

  const draft = async (owner: Session, over: { locale?: string; kind?: 'QUOTE' | 'PROFORMA'; currency?: string } = {}) =>
    (
      await createMerchantQuoteDraft(db, owner, {
        currency: 'USD',
        ...over,
        lines: [{ description: 'LED panel', quantity: '10', unit: 'pcs', unitPriceMinor: '2400' }],
      })
    ).id
  const sent = async (owner: Session, over: Parameters<typeof draft>[1] = {}) => {
    const id = await draft(owner, over)
    await approveAndSendMerchantQuote(db, owner, id, {})
    return id
  }
  const frozen = async (quoteId: string) =>
    (await sql<{ id: string | null }>('SELECT payout_account_id::text AS id FROM quote WHERE id = $1', [quoteId]))[0]?.id ?? null

  const download = async (who: Session | null, quoteId: string, kind: 'pi' | 'quote' = 'pi') => {
    ctx.session = who
    const res = await pdfRoute(new Request(`https://admin.neutral-host.test/api/merchant/quotes/${quoteId}/pdf?kind=${kind}&download=1`), {
      params: Promise.resolve({ quoteId }),
    })
    const bytes = new Uint8Array(await res.arrayBuffer())
    return { status: res.status, type: res.headers.get('content-type') ?? '', bytes, raw: Buffer.from(bytes).toString('latin1') }
  }
  const document = async (who: Session, quoteId: string, kind: 'pi' | 'quote' = 'pi') => {
    const got = await download(who, quoteId, kind)
    expect([got.status, got.type]).toEqual([200, 'application/pdf'])
    return pdfText(got.bytes)
  }
  const expectShown = (text: string, a: Account) => {
    for (const value of [a.holder, a.bank, a.swift, a.address]) expect(text).toContain(value)
    expect(compact(text)).toContain(a.number)
    for (const sentence of Object.values(ASK_SELLER)) expect(compact(text)).not.toContain(compact(sentence))
  }
  const expectAbsent = (text: string, a: Account) => {
    for (const value of [a.holder, a.bank, a.swift, a.address]) expect(text).not.toContain(value)
    expect(compact(text)).not.toContain(a.number)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
  }, 180_000)
  beforeEach(() => {
    vi.stubEnv('FIELD_ENCRYPTION_KEY', KEY.toString('base64'))
    logged = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : (JSON.stringify(arg) ?? String(arg)))).join(' '))
      })
    }
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    ctx.getDb.mockResolvedValue(db)
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(['en', 'zh-CN'])('shows the account locked at sending (%s)', async (locale) => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await sent(owner, { locale })
    expect(await frozen(id)).toBe(a.id)
    const text = await document(owner, id)
    expect(text).toContain(locale === 'en' ? 'Proforma Invoice' : '形式发票')
    expectShown(text, a)
  })

  it('shows it on a document issued as a proforma invoice', async () => {
    const owner = await workspace()
    const a = await account(owner)
    expectShown(await document(owner, await sent(owner, { kind: 'PROFORMA' })), a)
  })

  it('keeps the locked account when others exist: a newer one, another currency, another workspace', async () => {
    const owner = await workspace()
    const outsider = await workspace()
    const locked = await account(owner)
    const euro = await account(owner, { currency: 'EUR' })
    const foreign = await account(outsider)
    const id = await sent(owner)
    const newer = await account(owner)
    const waiting = await account(owner, { status: 'PENDING', replaces: locked.id })
    const text = await document(owner, id)
    expectShown(text, locked)
    for (const other of [euro, foreign, newer, waiting]) expectAbsent(text, other)
  })

  it('never falls back to another account when none was locked', async () => {
    const owner = await workspace()
    const euro = await account(owner, { currency: 'EUR' })
    const id = await sent(owner)
    expect(await frozen(id)).toBeNull()
    const later = await account(owner)
    const text = await document(owner, id)
    for (const other of [euro, later]) expectAbsent(text, other)
  })

  it('puts no account on the proforma of a draft, which is not valid for payment', async () => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await draft(owner)
    await sql('UPDATE quote SET payout_account_id = $2 WHERE id = $1', [id, a.id])
    const text = await document(owner, id)
    expect(text).toContain('DRAFT - not issued, not valid for payment')
    expectAbsent(text, a)
  })

  it.each([
    ['en', ASK_SELLER.en],
    ['zh-CN', ASK_SELLER.zh],
  ])('names no account and asks to confirm with the seller once the locked one is retired (%s)', async (locale, sentence) => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await sent(owner, { locale })
    await setStatus(a.id, 'RETIRED')
    const text = await document(owner, id)
    expectAbsent(text, a)
    expect(compact(text)).toContain(compact(sentence))
  })

  it('shows neither the old nor the new account after a replacement', async () => {
    const owner = await workspace()
    const old = await account(owner)
    const id = await sent(owner)
    const next = await account(owner, { status: 'PENDING', replaces: old.id })
    await setStatus(next.id, 'ACTIVE')
    expect(await sql('SELECT status FROM payout_account WHERE id = $1', [old.id])).toEqual([{ status: 'RETIRED' }])
    const text = await document(owner, id)
    for (const a of [old, next]) expectAbsent(text, a)
    expect(text).toContain(ASK_SELLER.en)
    // A quote sent after the change carries the new one
    expectShown(await document(owner, await sent(owner)), next)
  })

  it.each(['no key', 'another key', 'sealed for another workspace'])('still opens, without an account, when the number cannot be read: %s', async (why) => {
    const owner = await workspace()
    const a = await account(owner, why === 'sealed for another workspace' ? { sealedFor: randomUUID() } : {})
    const id = await sent(owner)
    if (why === 'no key') vi.stubEnv('FIELD_ENCRYPTION_KEY', '')
    if (why === 'another key') vi.stubEnv('FIELD_ENCRYPTION_KEY', Buffer.alloc(32, 8).toString('base64'))
    const text = await document(owner, id)
    expectAbsent(text, a)
    expect(text).toContain(ASK_SELLER.en)
    expect(logged.join('\n')).not.toContain(a.number)
  })

  it('leaves the ordinary quotation without bank details or the sentence', async () => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await sent(owner)
    for (const retired of [false, true]) {
      if (retired) await setStatus(a.id, 'RETIRED')
      const text = await document(owner, id, 'quote')
      expect(text).toContain('Quotation')
      expectAbsent(text, a)
      expect(text).not.toContain(ASK_SELLER.en)
    }
  })

  it('gives the same invoice to every role that may read quotes, and nothing to the others', async () => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await sent(owner)
    for (const role of ['ADMIN', 'SALES', 'FINANCE']) expectShown(await document(await member(owner.tenantId, role), id), a)
    const refused: [Session | null, number, string][] = [
      [null, 401, 'unauthenticated'],
      [await member(owner.tenantId, 'EDITOR'), 403, 'forbidden'],
      [await member(owner.tenantId, 'VIEWER'), 403, 'forbidden'],
      [await workspace(), 404, 'not_found'],
    ]
    for (const [who, status, code] of refused) {
      const got = await download(who, id)
      expect([got.status, JSON.parse(got.raw).code]).toEqual([status, code])
      expect(got.raw).not.toContain(a.number)
      expect(got.raw).not.toContain(a.bank)
    }
  })

  it('keeps the ciphertext closed to the member role, and the full number out of logs, audit entries and errors', async () => {
    const owner = await workspace()
    const a = await account(owner)
    const id = await sent(owner)
    expectShown(await document(owner, id), a)
    await expect(db.asTenant({ ...owner, actor: 'MEMBER' }, (tx) => tx.query('SELECT details_enc FROM payout_account'))).rejects.toThrow(/permission denied/)

    ctx.getDb.mockRejectedValue(new Error(`lost connection while reading ${a.number}`))
    const failed = await download(owner, id)
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(failed.raw).not.toContain(a.number)

    const kept = await sql<{ whole: string }>(
      `SELECT to_jsonb(l)::text AS whole FROM audit_log l WHERE tenant_id = $1
       UNION ALL SELECT to_jsonb(v)::text FROM quote_version v WHERE tenant_id = $1
       UNION ALL SELECT to_jsonb(n)::text FROM notification n WHERE tenant_id = $1`,
      [owner.tenantId],
    )
    expect(kept.length).toBeGreaterThan(0)
    for (const text of [...kept.map((row) => row.whole), ...logged]) expect(text).not.toContain(a.number)
  })
})
