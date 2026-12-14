// @vitest-environment node
// E4-04: a merchant refreshes the same read-only component. SQL snapshots only,
// not a callback, an evidence writer, a quote/payment operation or a provider call.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { expect, it, vi } from 'vitest'
import { builtinEnvironments } from 'vitest/runtime'
import zh from '@/app/quotes/messages/zh-CN.json'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

// TEST background rows for the foreign keys in migration 0630, as in #203 / #384.
const tenantId = randomUUID()
const userId = randomUUID()
const connectionId = randomUUID()
const quoteId = randomUUID()
const planId = randomUUID()
const requestId = randomUUID()

async function seed(t: TestDb) {
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ('${tenantId}','evidence-refresh','Fixture','示例','MY','lighting','1.0','ACTIVE');
    INSERT INTO user_account(id,email,display_name) VALUES ('${userId}','qa@example.invalid','Fixture');
    INSERT INTO membership(tenant_id,user_id,role) VALUES ('${tenantId}','${userId}','OWNER');
    SET ROLE app_user;
    SET app.tenant_id = '${tenantId}'; SET app.user_id = '${userId}';
    INSERT INTO psp_connection(id,tenant_id,provider,adapter,connector_ref,connected_by)
      VALUES ('${connectionId}','${tenantId}','PAYPAL','HYPERSWITCH','fixture-only','${userId}');
    INSERT INTO quote(id,tenant_id,kind,currency) VALUES ('${quoteId}','${tenantId}','PROFORMA','USD');
    INSERT INTO quote_line(tenant_id,quote_id,description,quantity,unit_price_minor,price_source)
      VALUES ('${tenantId}','${quoteId}','Fixture',1,100,'MANUAL');
    UPDATE quote SET status='SENT',approved_by='${userId}',valid_until=now()+interval '7 days',
      public_token_hash=sha256(convert_to(id::text,'UTF8')) WHERE id='${quoteId}';
    INSERT INTO quote_version(tenant_id,quote_id,document) VALUES ('${tenantId}','${quoteId}','{}');
    SET CONSTRAINTS quote_issued_has_version IMMEDIATE;
    INSERT INTO payment_plan(id,tenant_id,quote_id,currency,total_minor,milestones)
      VALUES ('${planId}','${tenantId}','${quoteId}','USD',100,'[{"seq":1,"kind":"CUSTOM","label":"Fixture","amount_minor":100}]');
    SET ROLE app_platform;
    INSERT INTO psp_capability(tenant_id,psp_connection_id,capability,status)
      VALUES ('${tenantId}','${connectionId}','PAYMENTS','ACTIVE');
    INSERT INTO payment_request(id,tenant_id,plan_id,quote_id,milestone_seq,method,psp_connection_id,provider,currency,expires_at,idempotency_key)
      VALUES ('${requestId}','${tenantId}','${planId}','${quoteId}',1,'PSP','${connectionId}','PAYPAL','USD',now()+interval '1 day','fixture-refresh-only');
    UPDATE payment_request SET status='SUCCEEDED' WHERE id='${requestId}';
    RESET ROLE; RESET app.tenant_id; RESET app.user_id;
  `)
}

const origin = 'https://merchant.example.test'
const endpoint = '/api/merchant/disputes/evidence-queue'
const missing = { item: 'COMMUNICATION', status: 'MISSING' } as const
const ready = { item: 'COMMUNICATION', status: 'READY' } as const
const delivery = { item: 'DELIVERY_PROOF', status: 'MISSING' } as const
const a = { id: 'e4040000-0000-4000-8000-000000000001', status: 'OPEN', evidenceDueAt: '2032-03-01T00:00:00.000Z', checklist: [ready, delivery, missing] }
const b = { id: 'e4040000-0000-4000-8000-000000000002', status: 'OPEN', evidenceDueAt: null, checklist: [missing, delivery, missing] }
const revised = { ...b, evidenceDueAt: '2032-02-29T23:59:59.000Z', checklist: [missing, delivery, ready] }

async function snapshot(t: TestDb) {
  return t.admin.transaction(async (tx) => {
    await tx.query('SET TRANSACTION READ ONLY')
    await tx.query('SET LOCAL ROLE app_platform')
    const { rows } = await tx.query(
      `SELECT id, xmin::text AS revision, status, evidence_submitted_at, submitted_by
       FROM dispute WHERE tenant_id=$1 ORDER BY id`,
      [tenantId],
    )
    const { rows: background } = await tx.query(
      `SELECT
      (SELECT mode FROM psp_connection WHERE id=$1) AS mode,
      (SELECT xmin::text FROM payment_request WHERE id=$2) AS version,
      (SELECT count(*)::int FROM payment_event) AS events,
      (SELECT count(*)::int FROM ledger_entry) AS entries,
      (SELECT count(*)::int FROM refund) AS refunds,
      (SELECT count(*)::int FROM workflow_run) AS runs`,
      [connectionId, requestId],
    )
    expect(background).toMatchObject([{ mode: 'TEST', events: 0, entries: 0, refunds: 0, runs: 0 }])
    expect(rows).toMatchObject([a, b].map(({ id }) => ({ id, status: 'OPEN', evidence_submitted_at: null, submitted_by: null })))
    return { rows, background }
  })
}

it('一笔新增更早期限、第二条沟通记录已备：点刷新重排两案，重复材料按案和次序核对', async () => {
  const setup = builtinEnvironments['happy-dom'].setupVM
  if (!setup) throw Error('Missing offline DOM')
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    await seed(t)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const row of [b, a]) {
        await tx.query(
          `INSERT INTO dispute(id,tenant_id,payment_request_id,provider,provider_dispute_id,currency,amount_minor,
              evidence_due_at,evidence_checklist,opened_at)
              VALUES($1,$2,$3,'PAYPAL',$4,'USD',1,$5,$6::jsonb,'2032-02-25T00:00:00Z')`,
          [row.id, tenantId, requestId, 'fixture-' + row.id, row.evidenceDueAt, JSON.stringify(row.checklist)],
        )
      }
    })
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(createEntryDb(t.appDriver, 'admin'))
    const before = await snapshot(t)
    const env = await setup({ happyDOM: { url: origin } })
    try {
      const dom = env.getVmContext() as unknown as Window & typeof globalThis
      vi.stubGlobal('window', dom)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      const { GET } = await import('@/app/api/merchant/disputes/evidence-queue/route')
      const { DisputeEvidence } = await import('@/app/quotes/dispute-evidence')
      const { createRoot } = await import('react-dom/client')
      const reads: Promise<Response>[] = []
      const bridge = vi.fn<typeof fetch>((input, init) => {
        if (input !== endpoint || (init?.method ?? 'GET') !== 'GET' || init?.mode !== 'same-origin' || init.cache !== 'no-store')
          throw Error('Unexpected transport')
        const response = GET(new Request(new URL(endpoint, origin), init))
        reads.push(response)
        return response.then((r) => r.clone())
      })
      vi.stubGlobal('fetch', bridge)
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      try {
        async function check(n: number, items: (typeof a | typeof b)[]) {
          expect(bridge).toHaveBeenCalledTimes(n)
          const queue = await act(async () => {
            const response = await reads[n - 1]
            if (!response) throw Error('Missing GET')
            expect(response.status).toBe(200)
            expect(response.headers.get('cache-control')).toBe('private, no-store')
            return response.json()
          })
          expect(queue).toStrictEqual({ items, hasMore: false })
          const cards = host.querySelectorAll('article')
          expect(cards).toHaveLength(2)
          for (const [i, row] of items.entries()) {
            const card = cards[i]
            if (!card) throw Error('Missing dispute card')
            expect(card.querySelector('h3')?.textContent).toContain(row.id)
            expect(card.querySelector('time')?.getAttribute('datetime') ?? null).toBe(row.evidenceDueAt)
            if (row.evidenceDueAt === null) expect(card.textContent).toContain(zh.noDeadline)
            expect(Array.from(card.querySelectorAll('li'), (li) => li.textContent?.replace(/\s/g, ''))).toStrictEqual(
              row.checklist.map((entry) => zh.items[entry.item] + zh.states[entry.status]),
            )
          }
        }
        async function refresh() {
          const button = host.querySelector('button')
          if (!button || button.disabled || button.textContent !== zh.refresh) throw Error('Missing refresh')
          await act(async () => button.click())
        }
        const children = h(DisputeEvidence, { locale: 'zh-CN', copy: zh })
        await act(async () => root.render(h(NextIntlClientProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC', children })))
        await check(1, [a, b])
        expect(await snapshot(t)).toStrictEqual(before)
        // Simulate a new saved snapshot between reads, not a submission or an in-page edit.
        await t.admin.transaction(async (tx) => {
          await tx.query('SET LOCAL ROLE app_platform')
          const r = await tx.query(
            `UPDATE dispute SET evidence_due_at=$1,evidence_checklist=jsonb_set(evidence_checklist,'{2,status}','"READY"')
                WHERE tenant_id=$2 AND id=$3 RETURNING id`,
            [revised.evidenceDueAt, tenantId, b.id],
          )
          expect(r.rows).toStrictEqual([{ id: b.id }])
        })
        const updated = await snapshot(t)
        expect(updated.background).toStrictEqual(before.background)
        expect(updated.rows[0]).toStrictEqual(before.rows[0])
        expect(updated.rows[1]).not.toStrictEqual(before.rows[1])
        for (const n of [2, 3]) {
          await refresh()
          await check(n, [revised, a])
          expect(await snapshot(t)).toStrictEqual(updated)
        }
      } finally {
        await act(async () => root.unmount())
        host.remove()
      }
    } finally {
      vi.unstubAllGlobals()
      await env.teardown()
    }
  } finally {
    await t.close()
  }
}, 120_000)
