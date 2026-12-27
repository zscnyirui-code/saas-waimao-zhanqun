// Shared rows for the site-ai-edit tests: real migrations, two workspaces with a site and credits, a published model
// price, and a stubbed model provider that answers with the queued proposals. No real model is called.
import { demoHomePage } from '@/app/editor/demo-page'
import { createSitePage } from '@/server/editor-lifecycle'
import { createHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb } from '../../../packages/db/src/testing'

export type Person = { tenantId: string; userId: string }
export type Answer = { ops: unknown[]; summary: string }

export const MODEL_ENV = {
  DATABASE_URL: 'postgres://configured',
  AI_GATEWAY_API_KEY: 'x'.repeat(8),
  AI_GATEWAY_BASE_URL: 'https://models.neutral-host.test/v1',
  AI_GATEWAY_MODEL: 'neutral-text',
  AI_GATEWAY_DATA_REGION: 'SG',
}

export async function openAiEditDb() {
  const tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const id = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''

  const staffId = await id("INSERT INTO user_account (email, display_name) VALUES ('staff@x.test', 'staff')", [])
  await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
  const list = await id("INSERT INTO price_list (version, status, markup_bps, effective_from, change_note) VALUES (1, 'DRAFT', 3000, now(), 't')", [])
  const endpoint = await id(
    `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
     VALUES ('neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', false, true)`,
    [],
  )
  await sql(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
       input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
       input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
     VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
       1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
    [list, endpoint],
  )
  await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])

  /** An owner with a site, a saved home page and a second page made with "New page", plus 10 USD of credits */
  const workspace = async (slug: string): Promise<Person & { pageId: string }> => {
    const tenantId = await id(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD') ON CONFLICT DO NOTHING", [tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 10000000, 'launch credit', $2::uuid, $3)",
      [tenantId, staffId, `grant-${slug}`],
    )
    const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en','zh-CN'])", [tenantId])
    const person = { tenantId, userId }
    await createHomeDraft(db, person, siteId, 'en', demoHomePage('en'), 'en')
    const { pageId } = await createSitePage(db, person, { route: '/about-us', pageType: 'CUSTOM', locale: 'en', title: 'About us' })
    return { ...person, pageId }
  }
  let keys = 0
  /** One fact of this workspace, confirmed by its owner unless another status is given. The unit is a column and a value field, as the ledger stores it */
  const addFact = async (p: Person, value: Record<string, unknown>, unit: string | null = null, status: 'CONFIRMED' | 'DRAFT' = 'CONFIRMED'): Promise<void> => {
    const confirmed = status === 'CONFIRMED'
    await db.asTenant({ ...p, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, unit, origin, status, confirmed_by, confirmed_at)
         VALUES ($1::uuid, 'COMPANY', $2, $3::jsonb, $4, 'OWNER_INPUT', $5, $6::uuid, $7::timestamptz)`,
        [
          p.tenantId,
          `case_${++keys}`,
          JSON.stringify(unit === null ? value : { ...value, unit }),
          unit,
          status,
          confirmed ? p.userId : null,
          confirmed ? new Date().toISOString() : null,
        ],
      ),
    )
  }
  /** Ends every confirmed fact of this workspace, so that a case sees only the facts it adds */
  const endFacts = (p: Person, status: 'SUPERSEDED' | 'EXPIRED' = 'SUPERSEDED') =>
    sql("UPDATE fact SET status = $2 WHERE tenant_id = $1::uuid AND status = 'CONFIRMED'", [p.tenantId, status])
  const addProduct = (p: Person, modelNo: string, name: string) =>
    sql("INSERT INTO product (tenant_id, model_no, name_zh, slug, status) VALUES ($1::uuid, $2, $3, $4, 'ACTIVE')", [p.tenantId, modelNo, name, `p-${++keys}`])
  return { tdb, db, sql, workspace, addFact, endFacts, addProduct }
}

/** Queues model answers; counts the requests the provider received */
export function modelStub() {
  const state = { calls: 0, answers: [] as Answer[] }
  const fetchStub = async (): Promise<Response> => {
    const answer = state.answers[Math.min(state.calls, state.answers.length - 1)]
    state.calls++
    return Response.json({
      choices: [{ message: { content: JSON.stringify(answer) } }],
      usage: { prompt_tokens: 1000, completion_tokens: 500 },
    })
  }
  const answerWith = (...answers: Answer[]): void => {
    state.calls = 0
    state.answers = answers
  }
  return { state, fetchStub, answerWith }
}
