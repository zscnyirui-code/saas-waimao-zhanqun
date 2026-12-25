// G3-02/G3-05: the merchant records a post, the tracked link brings a visit and an inquiry through the public
// storefront writers, and the post shows them; platform metrics without data stay empty. Real handlers and migrations.
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { extractUtmFromSearchParams, recordPublicStorefrontPageviewInDb } from '../../../packages/db-repositories/src/tenant-webhook-dispatch.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

import { GET, POST } from '@/app/api/analytics/social-posts/route'

const id = (kind: number, n: number) => `c800000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const tenant = (n: number) => id(1, n)
const user = (n: number) => id(2, n)
const ORIGIN = 'https://admin.neutral-host.test'
let t: TestDb

const login = (tn: number, un: number) => currentSession.mockResolvedValue({ tenantId: tenant(tn), userId: user(un) })
const create = (body: unknown) =>
  POST(
    new Request(`${ORIGIN}/api/analytics/social-posts`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
const read = async () => ((await (await GET()).json()) as { posts: Record<string, unknown>[] }).posts

/** What the storefront stores when a buyer opens `url` and sends the form on that page */
async function visitAndAsk(tn: number, url: string, key: string) {
  const edge = createEntryDb(t.appDriver, 'edge')
  const { pathname, searchParams } = new URL(url)
  expect(await recordPublicStorefrontPageviewInDb(edge, { tenantId: tenant(tn), pagePath: pathname, searchParams })).toBe(true)
  await acceptPublicInquiryInDb(
    edge,
    { tenantId: tenant(tn), siteId: id(4, tn) },
    {
      idempotencyKey: key,
      message: 'Please send a price list.',
      consent: { explicit: true, source: 'storefront_form', value: 'yes' },
      buyerName: 'Buyer',
      buyerEmail: 'buyer@example.invalid',
      utm: extractUtmFromSearchParams(searchParams),
    },
  )
}

beforeAll(async () => {
  t = await createTestDb()
  getDb.mockResolvedValue(createEntryDb(t.appDriver, 'admin'))
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const n of [1, 2]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant(n), `g3-conv-${n}`],
      )
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user(n), `owner${n}@example.invalid`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenant(n), user(n)])
      await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [id(4, n), tenant(n)])
    }
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
})

describe('G3-02/G3-05 social post results', () => {
  it('counts the visit and inquiry brought by a tracked link, per post and per tenant', async () => {
    login(1, 1)
    const first = await create({ platform: 'LINKEDIN', title: 'Spring lamp', targetPath: '/products/lamp' })
    expect(first.status).toBe(201)
    expect((await create({ platform: 'FACEBOOK', title: 'Quiet post', targetPath: '/' })).status).toBe(201)
    expect((await create({ platform: 'FACEBOOK', title: 'Bad', targetPath: '//elsewhere.test' })).status).toBe(400)

    const linkId = ((await first.json()) as { id: string }).id
    const url = (await read()).find((p) => p.id === linkId)?.trackedUrl as string
    expect(url).toBe(`https://g3-conv-1.residential-agent.com/products/lamp?utm_source=linkedin&utm_medium=social&utm_content=${linkId}`)
    await visitAndAsk(1, url, 'form-tracked-0001')
    // the same parameters on another workspace's site must not count for this post
    await visitAndAsk(2, url, 'form-tracked-0002')

    const posts = await read()
    expect(posts.map((p) => [p.title, p.visits, p.inquiries, p.reach, p.engagements, p.clicks])).toEqual([
      ['Quiet post', 0, 0, null, null, null],
      ['Spring lamp', 1, 1, null, null, null],
    ])
    login(2, 2)
    expect(await read()).toEqual([])
  })

  it('shows a published post with only the metrics the platform provided', async () => {
    // the synthetic 0730 seed, taken through the real publish chain
    const tenantId = 'aaaaaaaa-0000-0000-0000-000000000001'
    const userId = 'aaaaaaaa-1111-0000-0000-000000000001'
    const postId = 'a7000000-0000-0000-0000-000000000001'
    const fixture = readFileSync(new URL('../../../packages/db/tests/sql/0730_f3_publish_gates.sql', import.meta.url), 'utf8')
    await t.admin.exec(`${fixture.slice(0, fixture.indexOf('-- ---------- 1. 闸门结果'))}\nRESET ALL;`)
    const asPlatform = (run: (tx: Parameters<Parameters<typeof t.admin.transaction>[0]>[0]) => Promise<void>) =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await run(tx)
      })
    await asPlatform(async (tx) => {
      await tx.query("UPDATE tenant SET status='ACTIVE' WHERE id=$1", [tenantId])
      await tx.query(
        `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
         SELECT tenant_id, id, content_revision, id, g, true, 'rules@1' FROM social_post
          CROSS JOIN unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g
          WHERE id = $1`,
        [postId],
      )
      await tx.query("UPDATE social_post SET status='GATE_PASSED', autopilot_grant_id='a6600000-0000-0000-0000-000000000001' WHERE id=$1", [postId])
    })
    await createEntryDb(t.appDriver, 'admin').asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query("UPDATE social_post SET status='SCHEDULED' WHERE id=$1", [postId])
    })
    await asPlatform(async (tx) => {
      await tx.query('INSERT INTO post_attempt (tenant_id, post_id, attempt_no) VALUES ($1, $2, 1)', [tenantId, postId])
      await tx.query("UPDATE post_attempt SET status='SUCCEEDED', external_post_id='fixture' WHERE post_id=$1", [postId])
      await tx.query("UPDATE social_post SET status='PUBLISHED' WHERE id=$1", [postId])
      await tx.query(
        "INSERT INTO social_post_metric (tenant_id, social_post_id, as_of_date, reach, engagements, clicks) VALUES ($1, $2, '2026-01-06', NULL, 0, NULL)",
        [tenantId, postId],
      )
    })
    currentSession.mockResolvedValue({ tenantId, userId })
    const posts = await read()
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ id: postId, source: 'PUBLISHED', hasSnapshot: true, reach: null, engagements: '0', clicks: null, visits: 0 })
  })
})
