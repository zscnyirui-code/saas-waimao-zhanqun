// D4-01 (R-121): merge a duplicate customer. Real handler, migrations and `admin` database entry; only the session is supplied.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'

const browser = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST as mergeRoute } from '@/app/api/crm/contacts/[contactId]/merge/route'
import { GET as readContact } from '@/app/api/crm/contacts/[contactId]/route'

const ORIGIN = 'https://admin.neutral-host.test'

describe('D4-01 customer merge', () => {
  let tdb: TestDb
  type Member = { tenantId: string; userId: string }
  let owner: Member
  let other: Member
  let viewer: Member
  let finance: Member
  let editor: Member
  let limited: Member
  let keep: string
  let gone: string
  let foreign: string
  let third: string
  let sentQuote: string

  const merge = async (who: Member, survivor: string, merged: string, extra: Record<string, unknown> = { confirmIrreversible: true }) => {
    browser.session = who
    const response = await mergeRoute(
      new Request(`${ORIGIN}/api/crm/contacts/${survivor}/merge`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ mergeContactId: merged, ...extra }),
      }),
      { params: Promise.resolve({ contactId: survivor }) },
    )
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
  const asPlatform = <T>(fn: (query: (sql: string, p?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return fn(async (sql, p = []) => (await tx.query<Record<string, unknown>>(sql, p)).rows)
    })
  /** Everything a sent quote says, except which customer record it hangs on. */
  const sentContent = () =>
    asPlatform(async (q) => ({
      quote: await q("SELECT to_jsonb(x) - ARRAY['contact_id','updated_at'] AS row FROM quote x WHERE id = $1", [sentQuote]),
      lines: await q('SELECT to_jsonb(x) AS row FROM quote_line x WHERE quote_id = $1', [sentQuote]),
      versions: await q('SELECT to_jsonb(x) AS row FROM quote_version x WHERE quote_id = $1', [sentQuote]),
    }))
  const owned = (contactId: string) =>
    asPlatform(async (q) => {
      const out: Record<string, number> = {}
      for (const table of ['inquiry', 'conversation', 'deal', 'task', 'activity', 'quote']) {
        out[table] = Number((await q(`SELECT count(*) AS n FROM ${table} WHERE contact_id = $1`, [contactId]))[0]?.n)
      }
      return out
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const id = async (sql: string, p: unknown[]) => ((await tx.query<{ id: string }>(sql, p)).rows[0] as { id: string }).id
      const tenant = (slug: string) =>
        id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
      const member = async (tenantId: string, name: string, role: string) => {
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${name}@merge.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
        return { tenantId, userId }
      }
      const t = await tenant('merge-one')
      owner = await member(t, 'owner', 'OWNER')
      viewer = await member(t, 'viewer', 'VIEWER')
      finance = await member(t, 'finance', 'FINANCE')
      editor = await member(t, 'editor', 'EDITOR')
      limited = await member(t, 'sales', 'SALES')
      other = await member(await tenant('merge-two'), 'other', 'OWNER')

      const contact = (tenantId: string, name: string | null, email: string | null, extra: { tags?: string[]; phone?: string } = {}) =>
        id('INSERT INTO contact (tenant_id, name, email, tags, phone) VALUES ($1, $2, $3, $4::text[], $5) RETURNING id', [
          tenantId,
          name,
          email,
          extra.tags ?? [],
          extra.phone ?? null,
        ])
      keep = await contact(t, 'Ann Lee', null, { tags: ['category:LED', 'level:A', 'fair'] })
      gone = await contact(t, 'Ann', 'ann@roy.test', { tags: ['level:B', 'fair', 'vip'], phone: '+4915112345678' })
      third = await contact(t, 'Bo', 'bo@beta.test')
      foreign = await contact(other.tenantId, 'Zed', 'zed@else.test')

      await tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [t, owner.userId])
      for (const [i, c] of [keep, gone].entries()) {
        const inquiry = await id(
          `INSERT INTO inquiry (tenant_id, contact_id, channel, buyer_name, buyer_email, message, idempotency_key)
           VALUES ($1, $2, 'EMAIL', 'Ann', 'ann@roy.test', 'Panels', $3) RETURNING id`,
          [t, c, `idem-merge-inquiry-${i}`],
        )
        await tx.query("INSERT INTO activity (tenant_id, kind, contact_id, note, actor_type, actor_id) VALUES ($1, 'NOTE', $2, 'Called', 'USER', $3)", [
          t,
          c,
          owner.userId,
        ])
        await tx.query("INSERT INTO activity (tenant_id, kind, contact_id, inquiry_id, actor_type) VALUES ($1, 'INQUIRY', $2, $3, 'SYSTEM')", [t, c, inquiry])
        await tx.query("INSERT INTO deal (tenant_id, title, contact_id) VALUES ($1, 'Panels', $2)", [t, c])
        await tx.query("INSERT INTO task (tenant_id, title, contact_id) VALUES ($1, 'Ring back', $2)", [t, c])
        await tx.query("INSERT INTO conversation (tenant_id, channel, contact_id) VALUES ($1, 'WEB_FORM', $2)", [t, c])
      }
      // one draft and one sent quote on the record that goes away
      await tx.query("INSERT INTO quote (tenant_id, kind, currency, contact_id) VALUES ($1, 'PROFORMA', 'USD', $2)", [t, gone])
      sentQuote = await id("INSERT INTO quote (tenant_id, kind, currency, contact_id) VALUES ($1, 'PROFORMA', 'USD', $2) RETURNING id", [t, gone])
      await tx.query(
        "INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'Panel', 1, 120000, 'MANUAL')",
        [t, sentQuote],
      )
      await tx.query('SET LOCAL ROLE app_user')
      await tx.query(
        `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '30 days',
           public_token_hash = sha256(convert_to(id::text, 'UTF8')) WHERE id = $1`,
        [sentQuote, owner.userId],
      )
      await tx.query(`INSERT INTO quote_version (tenant_id, quote_id, document) VALUES ($1, $2, '{"seller":"Fixture"}')`, [t, sentQuote])
      await tx.query('SET CONSTRAINTS quote_issued_has_version IMMEDIATE')
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('refuses another workspace, roles without the right, an unconfirmed request and an open privacy request', async () => {
    const before = await owned(gone)
    expect((await merge(other, keep, gone)).status).toBe(404)
    expect((await merge(owner, keep, foreign)).status).toBe(404)
    expect((await merge(other, foreign, gone)).status).toBe(404)
    for (const who of [viewer, finance, editor]) expect((await merge(who, keep, gone)).status).toBe(403)
    expect((await merge(owner, keep, gone, {})).status).toBe(400)
    expect((await merge(owner, keep, keep)).status).toBe(400)
    await asPlatform((q) => q('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [owner.tenantId]))
    expect((await merge(limited, keep, gone)).status).toBe(404)
    const ticket = await asPlatform((q) =>
      q(
        `INSERT INTO ticket (tenant_id, category, subject, source, opened_by, context)
         VALUES ($1, 'DATA_SUBJECT_REQUEST', 'Erase', 'ADMIN', $2, jsonb_build_object('privacyContactId', $3::text, 'action', 'erase')) RETURNING id`,
        [owner.tenantId, owner.userId, gone],
      ),
    )
    expect(await merge(owner, keep, gone)).toMatchObject({ status: 409, body: { reason: 'privacy_pending' } })
    await asPlatform((q) => q("UPDATE ticket SET status = 'RESOLVED', resolved_at = now() WHERE id = $1", [ticket[0]?.id]))
    expect(await owned(gone)).toEqual(before)
  })

  it('keeps the guards for everyone but the platform role, and only for the two owner columns', async () => {
    const member = createEntryDb(tdb.appDriver, 'admin')
    const asMember = (sql: string, p: unknown[]) => member.asTenant({ ...owner, actor: 'MEMBER' }, (tx) => tx.query(sql, p))
    await expect(asMember('UPDATE activity SET contact_id = $1 WHERE contact_id = $2', [keep, gone])).rejects.toThrow()
    await expect(asMember('UPDATE quote SET contact_id = $1 WHERE id = $2', [keep, sentQuote])).rejects.toThrow()
    await expect(asPlatform((q) => q("UPDATE activity SET note = 'x' WHERE contact_id = $1 AND kind = 'NOTE'", [gone]))).rejects.toThrow()
    await expect(asPlatform((q) => q('UPDATE activity SET contact_id = NULL, company_id = NULL WHERE contact_id = $1', [gone]))).rejects.toThrow()
    await expect(asPlatform((q) => q('UPDATE quote SET total_minor = 1, terms = $2 WHERE id = $1', [sentQuote, 'changed']))).rejects.toThrow()
  })

  it('moves every record to the surviving customer, leaves the sent quote as it was, and repeating it changes nothing', async () => {
    const content = await sentContent()
    const done = await merge(owner, keep, gone)
    expect(done).toEqual({ status: 200, body: { outcome: 'merged', inquiries: 1, quotes: 2, activities: 2 } })
    expect(await owned(keep)).toEqual({ inquiry: 2, conversation: 2, deal: 2, task: 2, activity: 5, quote: 2 })
    expect(await sentContent()).toEqual(content)
    const state = () =>
      asPlatform(async (q) => ({
        contacts: await q('SELECT id, name, email, phone, tags FROM contact WHERE tenant_id = $1 ORDER BY id', [owner.tenantId]),
        audits: await q("SELECT actor_id, target_id, metadata FROM audit_log WHERE tenant_id = $1 AND action = 'contact.merge'", [owner.tenantId]),
      }))
    const after = await state()
    expect(after.contacts.map((c) => c.id).sort()).toEqual([keep, third].sort())
    expect(after.contacts.find((c) => c.id === keep)).toMatchObject({
      name: 'Ann Lee',
      email: 'ann@roy.test',
      phone: '+4915112345678',
      tags: ['category:LED', 'level:A', 'fair', 'B', 'vip'],
    })
    expect(after.audits).toEqual([
      { actor_id: owner.userId, target_id: keep, metadata: expect.objectContaining({ mergedContactId: gone, quotes: 2, activities: 2 }) },
    ])

    expect(await merge(owner, keep, gone)).toEqual({ status: 200, body: { outcome: 'already_merged' } })
    expect(await state()).toEqual(after)
    expect((await merge(owner, third, gone)).status).toBe(404)
  })

  it('keeps the removed details, holds a refusal for both addresses, and gives a new inquiry its own record', async () => {
    const t = owner.tenantId
    const add = async (name: string, email: string, country: string) =>
      (await asPlatform((q) => q('INSERT INTO contact (tenant_id, name, email, country) VALUES ($1, $2, $3, $4) RETURNING id', [t, name, email, country])))[0]
        ?.id as string
    const refused = (email: string) =>
      asPlatform((q) => q("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, $2, 'UNSUBSCRIBE')", [t, email]))
    const kept = await add('Kim Park', 'kim@work.test', 'KR')
    const removed = await add('K. Park', 'kim@home.test', 'JP')
    await refused('kim@home.test') // only the record that goes away refused
    const kept2 = await add('Lu', 'lu@work.test', 'CN')
    const removed2 = await add('Lu', 'lu@home.test', 'CN')
    await refused('lu@work.test') // only the record that stays refused
    await asPlatform((q) => q("INSERT INTO suppression_list (tenant_id, email, reason) VALUES ($1, 'bo@old.test', 'HARD_BOUNCE')", [t]))
    const bounced = await add('Bo Two', 'bo@old.test', 'CN')

    expect((await merge(owner, kept, removed)).status).toBe(200)
    expect((await merge(owner, kept2, removed2)).status).toBe(200)
    expect((await merge(owner, third, bounced)).status).toBe(200)
    const blocked = await asPlatform((q) => q('SELECT email, reason FROM suppression_list WHERE tenant_id = $1 ORDER BY email', [t]))
    expect(blocked).toEqual(
      ['bo@old.test', 'kim@home.test', 'kim@work.test', 'lu@home.test', 'lu@work.test'].map((email) => ({
        email,
        // a hard bounce is about that address only, so bo@beta.test is not added
        reason: email === 'bo@old.test' ? 'HARD_BOUNCE' : 'UNSUBSCRIBE',
      })),
    )

    const notes = async (who: Member) => {
      browser.session = who
      const response = await readContact(new Request(`${ORIGIN}/api/crm/contacts/${kept}`), { params: Promise.resolve({ contactId: kept }) })
      return ((await response.json()) as { notes: { summary: string }[] }).notes.map((n) => n.summary)
    }
    const heading = `Merged customer record / 已合并客户记录 ${removed.slice(0, 8)}`
    expect(await notes(owner)).toEqual([`${heading}\nName / 姓名: K. Park\nEmail / 邮箱: kim@home.test\nCountry / 国家: JP`])
    expect(await notes(viewer)).toEqual([heading])

    const edge = createEntryDb(tdb.appDriver, 'edge')
    for (const [key, buyerEmail] of [
      ['merge-new-inquiry-removed-1', 'kim@home.test'],
      ['merge-new-inquiry-kept-0001', 'kim@work.test'],
    ] as const) {
      await acceptPublicInquiryInDb(edge, { tenantId: t }, { idempotencyKey: key, message: 'Again', consent: { accepted: true }, buyerEmail })
    }
    const linked = await asPlatform((q) =>
      q(
        `SELECT i.buyer_email, c.id AS contact, c.email FROM inquiry i JOIN contact c ON c.id = i.contact_id
          WHERE i.idempotency_key LIKE 'merge-new-inquiry-%' ORDER BY i.buyer_email`,
      ),
    )
    expect(linked).toEqual([
      { buyer_email: 'kim@home.test', contact: expect.not.stringMatching(`${kept}|${removed}`), email: 'kim@home.test' },
      { buyer_email: 'kim@work.test', contact: kept, email: 'kim@work.test' },
    ])
  })

  it('waits for an open buyer request about either address, whatever the letter case', async () => {
    const t = owner.tenantId
    const add = async (email: string) =>
      (await asPlatform((q) => q("INSERT INTO contact (tenant_id, name, email) VALUES ($1, 'Jo', $2) RETURNING id", [t, email])))[0]?.id as string
    const kept = await add('jo@work.test')
    const removed = await add('jo@home.test')
    for (const email of ['Jo@Home.test', 'JO@work.test']) {
      const [request] = await asPlatform((q) =>
        q("INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, requester_email) VALUES ($1, 'ERASURE', 'BUYER', $2) RETURNING id", [
          t,
          email,
        ]),
      )
      expect((await merge(owner, kept, removed)).status).toBe(409)
      await asPlatform((q) =>
        q("UPDATE data_subject_request SET status = 'REJECTED', due_at = now() + interval '30 days', outcome_note = 'closed', handled_by = $2 WHERE id = $1", [
          request?.id,
          owner.userId,
        ]),
      )
    }
    expect((await merge(owner, kept, removed)).status).toBe(200)
  })

  // What a merge does with each column of contact. A new column fails this test until the merge handles it.
  const FILLED_OR_NOTED = ['company_id', 'country', 'data_source', 'email', 'job_title', 'language', 'name', 'phone', 'time_zone']
  const COMBINED = ['pii_purge_after', 'tags']
  const NOTED_ONLY = ['source'] // never empty on the record that stays
  const NOT_KEPT = {
    id: 'the removed record is gone; the audit entry and the note name it',
    tenant_id: 'both records are in the same workspace',
    created_by: 'the record that stays keeps who owns it',
    created_at: 'the record that stays keeps its own age',
    updated_at: 'stamped by the database on the merge',
  }

  it('fills or notes every column of the removed record', async () => {
    const columns = await asPlatform((q) => q("SELECT column_name FROM information_schema.columns WHERE table_name = 'contact'"))
    expect(columns.map((c) => c.column_name).sort()).toEqual([...FILLED_OR_NOTED, ...COMBINED, ...NOTED_ONLY, ...Object.keys(NOT_KEPT)].sort())

    const t = owner.tenantId
    const company = async (name: string) =>
      (await asPlatform((q) => q('INSERT INTO company (tenant_id, name) VALUES ($1, $2) RETURNING id', [t, name])))[0]?.id as string
    const add = async (values: Record<string, string>) => {
      const names = ['tenant_id', ...Object.keys(values)]
      const marks = names.map((_, i) => `$${i + 1}`).join(', ')
      return (await asPlatform((q) => q(`INSERT INTO contact (${names.join(', ')}) VALUES (${marks}) RETURNING id`, [t, ...Object.values(values)])))[0]
        ?.id as string
    }
    const full = async (tag: string, country: string, language: string, zone: string, phone: string) => ({
      name: `Name ${tag}`,
      email: `${tag}@cols.test`,
      phone,
      country,
      language,
      time_zone: zone,
      job_title: `Job ${tag}`,
      data_source: `List ${tag}`,
      company_id: await company(`Company ${tag}`),
    })
    const read = async (id: string) => (await asPlatform((q) => q(`SELECT ${[...FILLED_OR_NOTED, 'source'].join(', ')} FROM contact WHERE id = $1`, [id])))[0]
    const note = async (id: string) =>
      (await asPlatform((q) => q("SELECT note FROM activity WHERE contact_id = $1 AND kind = 'NOTE'", [id]))).map((r) => String(r.note))

    // both records hold everything: the one that stays is unchanged and every other value is written down
    const kept = await add(await full('a', 'DE', 'de', 'Europe/Berlin', '+4930111111'))
    const removed = await add({ ...(await full('b', 'FR', 'fr', 'Europe/Paris', '+3310222222')), source: 'INQUIRY' })
    const before = await read(kept)
    expect((await merge(owner, kept, removed)).status).toBe(200)
    expect(await read(kept)).toEqual(before)
    expect((await note(kept))[0]?.split('\n').slice(1)).toEqual([
      'Name / 姓名: Name b',
      'Email / 邮箱: b@cols.test',
      'Phone / 电话: +3310222222',
      'Country / 国家: FR',
      'Company / 公司: Company b',
      'Job title / 职位: Job b',
      'Language / 语言: fr',
      'Time zone / 时区: Europe/Paris',
      'Data source / 数据来源: List b',
      'Source / 录入方式: INQUIRY',
    ])

    // empty fields are all filled, and nothing is left to note
    const bare = await add({ name: 'Name c' })
    const donor = await add({ ...(await full('c', 'IT', 'it', 'Europe/Rome', '+3906333333')), name: 'Name c' })
    const given = await read(donor)
    expect((await merge(owner, bare, donor)).status).toBe(200)
    expect(await read(bare)).toEqual(given)
    expect(await note(bare)).toEqual([])
  })

  it('handles every table that points at a customer', async () => {
    const rows = await asPlatform((q) =>
      q("SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid = 'contact'::regclass ORDER BY 1"),
    )
    expect(rows.map((r) => r.t)).toEqual(['activity', 'conversation', 'deal', 'inquiry', 'quote', 'task'])
  })
})
