// Page items #93 /settings/ai/routing-prefs and #24 /dashboard-summary, plus the notification drawer's read state:
// real rows, the real `admin` database entry and the route handlers the pages call.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as homeSummary } from '@/app/api/merchant/home/summary/route'
import { GET as listNotifications } from '@/app/api/notifications/route'
import { GET as walletBudgets } from '@/app/api/wallet/budgets/route'
import { HOME_TODO_DESCRIPTORS, resolveFallbackTodoFromHttp, resolveSummaryFromHttp } from '@/app/dashboard-summary/home-summary-model'
import { AI_ROUTING_TASK_KEYS, mergeRemoteRoutingAndBudgets } from '@/app/settings/ai/routing-prefs/routing-prefs-model'
import { classifyMarkReadResponse, parseNotificationsPayload } from '@/components/ui/notification-drawer-model'

const ORIGIN = 'https://admin.neutral-host.test'
type Json = Record<string, unknown>
type Method = 'GET' | 'PUT' | 'POST'
interface RouteItem {
  taskKey: string
  routingSupported: boolean
  budgetSupported: boolean
  pinnableModels: { id: string; label: string }[]
}

describe('AI preferences, social post counts and notification read state', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const who = (key: string) => {
    const p = people[key]
    if (!p) throw new Error(key)
    return p
  }

  /** Loaded on demand so that one missing route fails its own cases only. */
  const call = async (person: string, method: Method, path: string, body?: unknown) => {
    ctx.session = people[person] ?? null
    const file = `../src/app${path.split('?')[0]}/route`
    const route = (await import(file)) as Partial<Record<Method, (req: Request) => Promise<Response>>>
    const handler = route[method]
    if (!handler) throw new Error(`${method} ${path} is not exported`)
    const res = await handler(
      new Request(`${ORIGIN}${path}`, {
        method,
        ...(body === undefined ? {} : { headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
    )
    return { status: res.status, body: (await res.json()) as Json }
  }
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  const saveRoutes = (person: string, routes: unknown) => call(person, 'PUT', '/api/merchant/ai/routes', { routes })
  /** What the page shows after a reload. */
  const prefs = async (person: string, budgetsStatus = 200) => {
    const routes = await call(person, 'GET', '/api/merchant/ai/routes')
    const budgets = await call(person, 'GET', '/api/merchant/ai/budgets')
    expect([routes.status, budgets.status]).toEqual([200, budgetsStatus])
    const shown = mergeRemoteRoutingAndBudgets(routes.body, budgets.body)
    const task = (key: string) => {
      const row = shown.tasks.find((t) => t.taskKey === key)
      const item = (routes.body.routes as RouteItem[]).find((t) => t.taskKey === key)
      if (!row || !item) throw new Error(key)
      return { ...row, ...item, preference: row.preference, pinnedModelId: row.pinnedModelId, monthlyCapFen: row.monthlyCapFen }
    }
    return { routes: routes.body, budgets: budgets.body, shown, task }
  }
  const choices = (tenantId: string) =>
    asPlatform<{ task_category: string; primary: string; fallback: string | null }>(
      `SELECT c.task_category, p.key AS primary, f.key AS fallback FROM model_choice c
         JOIN model_endpoint p ON p.id = c.primary_endpoint_id LEFT JOIN model_endpoint f ON f.id = c.fallback_endpoint_id
        WHERE c.tenant_id = $1 ORDER BY 1`,
      [tenantId],
    )
  const limits = (tenantId: string) =>
    asPlatform<{ scope: string; period: string; micros: string }>(
      'SELECT scope, period, limit_micros::text AS micros FROM budget WHERE tenant_id = $1 ORDER BY 1, 2',
      [tenantId],
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    // The platform can call these models; anything else registered is not offered
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('AI_GATEWAY_API_KEY', fakeValue)
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://model.test')
    vi.stubEnv('AI_GATEWAY_MODEL', 'sg-std,sg-best,sg-pick,cn-pick')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''

      for (const slug of ['acme', 'other', 'fresh']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'SALES']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
      const acme = who('acme:OWNER')
      const other = who('other:OWNER')

      // Models offered by the platform and its two presets
      const endpoint: Record<string, string> = {}
      for (const [key, provider, region] of [
        ['sg-std', 'dashscope_intl', 'SG'],
        ['sg-best', 'mistral', 'SG'],
        ['sg-pick', 'mistral', 'SG'],
        ['cn-pick', 'deepseek', 'CN'],
      ] as const) {
        endpoint[key] = await one(
          `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
           VALUES ($1, $2, $1, 'https://model.test', 'VENDOR', $3, false)`,
          [key, provider, region],
        )
      }
      await one(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
         VALUES ('elsewhere', 'mistral', 'elsewhere', 'https://other.test', 'VENDOR', 'SG', false)`,
        [],
      )
      for (const category of ['REPLY_DRAFT', 'SITE_WRITING', 'SITE_CHAT']) {
        await tx.query(
          "INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES ('STANDARD', $1, $2, NULL), ('HIGH_QUALITY', $1, $3, $2)",
          [category, endpoint['sg-std'], endpoint['sg-best']],
        )
      }
      // Chosen earlier on /settings/model/routing, with a backup model
      await tx.query("INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES ($1, 'SITE_CHAT', $2, $3)", [
        acme.tenantId,
        endpoint['sg-pick'],
        endpoint['sg-std'],
      ])

      // Wallets: acme and other opened theirs, fresh did not. One paid social charge of USD 1.30 in acme.
      const staff = await one("INSERT INTO user_account (email, display_name) VALUES ('staff@platform.test', 'Staff')", [])
      await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [staff])
      for (const owner of [acme, other]) {
        await tx.query("INSERT INTO wallet (tenant_id, currency, created_by) VALUES ($1, 'USD', $2)", [owner.tenantId, owner.userId])
        await tx.query(
          "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 10000000, 'Service credit', $2, 'grant-' || $1::text)",
          [owner.tenantId, staff],
        )
      }
      await tx.query("INSERT INTO budget (tenant_id, currency, scope, period, limit_micros) VALUES ($1, 'USD', 'TOTAL', 'MONTHLY', 90000000)", [acme.tenantId])
      const list = await one('INSERT INTO price_list (version, effective_from) VALUES (99, now())', [])
      const price = await one(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
         VALUES ($1, 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 1000000, 1300000)`,
        [list],
      )
      await tx.query("UPDATE price_list SET status = 'PUBLISHED', published_by = $2 WHERE id = $1", [list, staff])
      await tx.query(
        `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, budget_scope, price_list_id, price_item_id,
                                   quantity, cost_micros, markup_bps, price_micros, amount_micros)
         VALUES ($1, 'USD', 'charge-1', 'THIRD_PARTY', 'social.publish', 'SOCIAL', $2, $3, 1, 1000000, 3000, 1300000, 1300000)`,
        [acme.tenantId, list, price],
      )

      // Posts: acme has two waiting for a person, one still generating and one cancelled; other has one waiting.
      const posts = async (tenantId: string, kinds: readonly ('waiting' | 'generated' | 'cancelled')[]) => {
        const connection = await one("INSERT INTO social_connection (tenant_id, provider) VALUES ($1, 'DIRECT')", [tenantId])
        const account = await one(
          "INSERT INTO social_account (tenant_id, connection_id, provider, platform, external_account_id) VALUES ($1::uuid, $2, 'DIRECT', 'FACEBOOK', 'page-' || $1::text)",
          [tenantId, connection],
        )
        const plan = await one("INSERT INTO content_plan (tenant_id, week_start) VALUES ($1, '2026-12-21')", [tenantId])
        for (const kind of kinds) {
          const post = await one(
            `INSERT INTO social_post (tenant_id, content_plan_id, social_account_id, platform, media_type, language, publish_at, confirmation_required)
             VALUES ($1, $2, $3, 'FACEBOOK', 'TEXT_ONLY', 'en', now() + interval '2 days', true)`,
            [tenantId, plan, account],
          )
          await tx.query(
            "UPDATE social_post SET status = 'GENERATED', caption = 'Caption', generation_model = 'm', prompt_version = 'social.caption@1' WHERE id = $1",
            [post],
          )
          if (kind === 'cancelled') await tx.query("UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE id = $1", [post])
          if (kind !== 'waiting') continue
          await tx.query(
            `INSERT INTO gate_result (tenant_id, post_id, post_revision, run_id, gate, passed, rule_version)
             SELECT p.tenant_id, p.id, p.content_revision, p.id, g, true, 'rules@1' FROM social_post p,
                    unnest(ARRAY['FACT','PLATFORM_RULE','UNIQUENESS','MEDIA','QUOTA','CALENDAR','AUTHORIZATION']) AS g WHERE p.id = $1`,
            [post],
          )
          await tx.query("UPDATE social_post SET status = 'GATE_PASSED' WHERE id = $1", [post])
        }
      }
      await posts(acme.tenantId, ['waiting', 'waiting', 'generated', 'cancelled'])
      await posts(other.tenantId, ['waiting'])

      for (const [person, n] of [
        ['acme:OWNER', 3],
        ['acme:SALES', 1],
        ['other:OWNER', 1],
        ['fresh:OWNER', 60],
      ] as const) {
        const p = who(person)
        await tx.query(
          `INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type, status)
           SELECT $1, $2, 'inquiry', '{}', 'n' || g, 'inquiry.received', 'DELIVERED' FROM generate_series(1, $3::int) AS g`,
          [p.tenantId, p.userId, n],
        )
      }
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe('#93 /settings/ai/routing-prefs', () => {
    it('a workspace that never saved anything sees every task without invented limits or usage', async () => {
      const page = await prefs('fresh:OWNER')
      expect((page.routes.routes as RouteItem[]).map((r) => r.taskKey).sort()).toEqual([...AI_ROUTING_TASK_KEYS].sort())
      for (const row of page.shown.tasks) {
        expect(row, row.taskKey).toMatchObject({ preference: 'balanced', monthlyCapFen: 0n, usedThisMonthFen: 0n })
      }
      expect(page.shown).toMatchObject({ canManageRoutes: true, actorRole: 'owner', billingCycle: new Date().toISOString().slice(0, 7) })
      expect(page.budgets).toMatchObject({ walletOpened: false, currency: null })
    })

    it('says which tasks have a model choice or a budget behind them, and lists only models that exist', async () => {
      const { task } = await prefs('acme:OWNER')
      const support = Object.fromEntries(AI_ROUTING_TASK_KEYS.map((k) => [k, [task(k).routingSupported, task(k).budgetSupported]]))
      expect(support).toEqual({
        inquiry_reply: [true, true],
        multilingual_translation: [false, false],
        site_generation: [true, false],
        social_content: [false, true],
        doc_parsing: [false, false],
        live_chat_cs: [true, true],
        weekly_report: [false, true],
      })
      const offered = task('inquiry_reply').pinnableModels.map((m) => m.id)
      expect(offered).toEqual(expect.arrayContaining(['sg-std', 'sg-best', 'sg-pick']))
      expect(offered).not.toContain('mistral-large-eu')
      expect(offered).not.toContain('elsewhere')
      expect(await saveRoutes('acme:OWNER', [{ taskKey: 'site_generation', preference: 'pinned_model', pinnedModelId: 'elsewhere' }])).toMatchObject({
        status: 409,
        body: { reason: 'endpoint_unavailable' },
      })
    })

    it('budgets persist after a reload, in the wallet currency and in the same budget the wallet page shows', async () => {
      const saved = await saveRoutes('acme:OWNER', [
        { taskKey: 'inquiry_reply', monthlyCapFen: '12345', overCapAction: 'block' },
        { taskKey: 'social_content', monthlyCapFen: '6800', overCapAction: 'downgrade' },
      ])
      expect(saved.status).toBe(200)
      // The page redraws from this response without another read
      expect(mergeRemoteRoutingAndBudgets(saved.body, saved.body).tasks.find((t) => t.taskKey === 'inquiry_reply')).toMatchObject({
        monthlyCapFen: 12345n,
        overCapAction: 'block',
      })

      const page = await prefs('acme:OWNER')
      expect(page.budgets).toMatchObject({ walletOpened: true, currency: 'USD' })
      const row = (key: string) => page.shown.tasks.find((t) => t.taskKey === key)
      expect(row('inquiry_reply')).toMatchObject({ monthlyCapFen: 12345n, usedThisMonthFen: 0n, overCapAction: 'block' })
      expect(row('social_content')).toMatchObject({ monthlyCapFen: 6800n, usedThisMonthFen: 130n, overCapAction: 'downgrade' })

      ctx.session = who('acme:OWNER')
      const wallet = await (await walletBudgets(new Request(`${ORIGIN}/api/wallet/budgets`))).json()
      expect(wallet).toMatchObject({ monthlyTotalCents: 9000, categories: { inquiryHandlingCents: 12345, socialMarketingCents: 6800 } })
    })

    it('a pinned model, the quality preset and going back to balanced persist in the shared per-task choice', async () => {
      const { tenantId } = who('acme:OWNER')
      expect((await saveRoutes('acme:OWNER', [{ taskKey: 'inquiry_reply', preference: 'pinned_model', pinnedModelId: 'sg-pick' }])).status).toBe(200)
      expect((await prefs('acme:OWNER')).task('inquiry_reply')).toMatchObject({ preference: 'pinned_model', pinnedModelId: 'sg-pick' })
      expect(await choices(tenantId)).toContainEqual(expect.objectContaining({ task_category: 'REPLY_DRAFT', primary: 'sg-pick' }))

      expect((await saveRoutes('acme:ADMIN', [{ taskKey: 'site_generation', preference: 'quality', pinnedModelId: null }])).status).toBe(200)
      expect((await prefs('acme:OWNER')).task('site_generation')).toMatchObject({ preference: 'quality' })
      expect(await choices(tenantId)).toContainEqual({ task_category: 'SITE_WRITING', primary: 'sg-best', fallback: 'sg-std' })

      expect((await saveRoutes('acme:OWNER', [{ taskKey: 'inquiry_reply', preference: 'balanced', pinnedModelId: null }])).status).toBe(200)
      expect((await prefs('acme:OWNER')).task('inquiry_reply').preference).toBe('balanced')
      expect((await choices(tenantId)).map((c) => c.task_category)).not.toContain('REPLY_DRAFT')
    })

    it('shows a choice made on the routing page and keeps its backup model when it is saved again unchanged', async () => {
      expect((await prefs('acme:OWNER')).task('live_chat_cs')).toMatchObject({ preference: 'pinned_model', pinnedModelId: 'sg-pick' })
      const again = [{ taskKey: 'live_chat_cs', preference: 'pinned_model', pinnedModelId: 'sg-pick', monthlyCapFen: '2500', overCapAction: 'block' }]
      expect((await saveRoutes('acme:OWNER', again)).status).toBe(200)
      expect((await saveRoutes('acme:OWNER', again)).status).toBe(200)
      expect((await choices(who('acme:OWNER').tenantId)).filter((c) => c.task_category === 'SITE_CHAT')).toEqual([
        { task_category: 'SITE_CHAT', primary: 'sg-pick', fallback: 'sg-std' },
      ])
      expect((await limits(who('acme:OWNER').tenantId)).filter((b) => b.scope === 'SITE_CHAT')).toEqual([
        { scope: 'SITE_CHAT', period: 'MONTHLY', micros: '25000000' },
      ])
    })

    it('refuses what cannot be stored or used, names the reason and writes nothing of that save', async () => {
      const { tenantId } = who('acme:OWNER')
      const before = [await choices(tenantId), await limits(tenantId)]
      const valid = { taskKey: 'weekly_report', monthlyCapFen: '4321', overCapAction: 'block' }
      for (const [item, reason] of [
        [{ taskKey: 'multilingual_translation', preference: 'quality', pinnedModelId: null }, 'task_not_routable'],
        [{ taskKey: 'doc_parsing', monthlyCapFen: '100', overCapAction: 'block' }, 'task_has_no_budget'],
        [{ taskKey: 'site_generation', preference: 'cost_saver', pinnedModelId: null }, 'preset_unavailable'],
        [{ taskKey: 'site_generation', preference: 'pinned_model', pinnedModelId: 'mistral-large-eu' }, 'endpoint_unavailable'],
        [{ taskKey: 'inquiry_reply', preference: 'pinned_model', pinnedModelId: 'cn-pick' }, 'consent_required'],
      ] as const) {
        expect(await saveRoutes('acme:OWNER', [valid, item]), reason).toMatchObject({ status: 409, body: { reason } })
      }
      expect([await choices(tenantId), await limits(tenantId)]).toEqual(before)
    })

    it('without a wallet a budget is refused, while a model choice still saves', async () => {
      const refused = await saveRoutes('fresh:OWNER', [{ taskKey: 'inquiry_reply', monthlyCapFen: '5000', overCapAction: 'block' }])
      expect(refused).toMatchObject({ status: 409, body: { reason: 'wallet_not_opened' } })
      expect((await saveRoutes('fresh:OWNER', [{ taskKey: 'inquiry_reply', preference: 'quality', pinnedModelId: null }])).status).toBe(200)
      expect((await prefs('fresh:OWNER')).task('inquiry_reply')).toMatchObject({ preference: 'quality', monthlyCapFen: 0n })
    })

    it('says why when the platform can call nothing, and when a stored pin can no longer be called', async () => {
      expect((await saveRoutes('other:OWNER', [{ taskKey: 'inquiry_reply', preference: 'pinned_model', pinnedModelId: 'sg-pick' }])).status).toBe(200)
      vi.stubEnv('AI_GATEWAY_MODEL', 'sg-std')
      expect((await prefs('other:OWNER')).task('inquiry_reply')).toMatchObject({ modelNotice: 'pinned_not_callable', pinnedModelId: 'sg-pick' })
      vi.stubEnv('AI_GATEWAY_API_KEY', '')
      expect((await prefs('fresh:OWNER')).task('site_generation')).toMatchObject({ modelNotice: 'none_callable', pinnableModels: [] })
      vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
      vi.stubEnv('AI_GATEWAY_MODEL', 'sg-std,sg-best,sg-pick,cn-pick')
      await saveRoutes('other:OWNER', [{ taskKey: 'inquiry_reply', preference: 'balanced', pinnedModelId: null }])
    })

    it('rejects malformed input', async () => {
      const { tenantId } = who('acme:OWNER')
      const before = [await choices(tenantId), await limits(tenantId)]
      for (const routes of [
        [],
        'all',
        [{ taskKey: 'made_up', preference: 'balanced' }],
        [{ taskKey: 'inquiry_reply', preference: 'fastest' }],
        [{ taskKey: 'inquiry_reply', preference: 'pinned_model', pinnedModelId: null }],
        [{ taskKey: 'inquiry_reply', monthlyCapFen: '-5' }],
        [{ taskKey: 'inquiry_reply', monthlyCapFen: '12.5' }],
        // Same ceiling as /api/wallet/budgets
        [{ taskKey: 'inquiry_reply', monthlyCapFen: '1000000001' }],
        [{ taskKey: 'inquiry_reply', monthlyCapFen: '100', overCapAction: 'ignore' }],
      ]) {
        expect(await saveRoutes('acme:OWNER', routes), JSON.stringify(routes)).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
      }
      expect([await choices(tenantId), await limits(tenantId)]).toEqual(before)
    })

    it('a salesperson sees the real settings read-only; signed-out visitors see nothing', async () => {
      const { tenantId } = who('acme:SALES')
      // Budgets are wallet figures, which sales does not see (spec 00)
      const page = await prefs('acme:SALES', 403)
      expect(page.budgets).not.toHaveProperty('budgets')
      expect(page.shown).toMatchObject({ canManageRoutes: false, actorRole: 'sales' })
      expect(page.task('live_chat_cs')).toMatchObject({ preference: 'pinned_model', pinnedModelId: 'sg-pick' })

      const before = [await choices(tenantId), await limits(tenantId)]
      const change = [{ taskKey: 'inquiry_reply', preference: 'quality', pinnedModelId: null, monthlyCapFen: '1', overCapAction: 'block' }]
      for (const person of ['acme:SALES', 'acme:EDITOR']) {
        expect(await saveRoutes(person, change), person).toMatchObject({ status: 403, body: { code: 'forbidden' } })
      }
      expect((await saveRoutes('nobody', change)).status).toBe(401)
      expect((await call('nobody', 'GET', '/api/merchant/ai/routes')).status).toBe(401)
      expect((await call('nobody', 'GET', '/api/merchant/ai/budgets')).status).toBe(401)
      expect([await choices(tenantId), await limits(tenantId)]).toEqual(before)
    })

    it('a second workspace sees none of it, and its own save changes only itself', async () => {
      const acme = who('acme:OWNER').tenantId
      expect((await saveRoutes('acme:OWNER', [{ taskKey: 'weekly_report', monthlyCapFen: '777', overCapAction: 'block' }])).status).toBe(200)
      const before = [await choices(acme), await limits(acme)]
      const theirs = await prefs('other:OWNER')
      for (const row of theirs.shown.tasks) {
        expect(row, row.taskKey).toMatchObject({ preference: 'balanced', monthlyCapFen: 0n, usedThisMonthFen: 0n })
      }
      const saved = await saveRoutes('other:OWNER', [
        { taskKey: 'live_chat_cs', preference: 'quality', pinnedModelId: null, monthlyCapFen: '900', overCapAction: 'block' },
      ])
      expect(saved.status).toBe(200)
      expect((await prefs('other:OWNER')).task('live_chat_cs')).toMatchObject({ preference: 'quality', monthlyCapFen: 900n })
      expect([await choices(acme), await limits(acme)]).toEqual(before)
    })
  })

  describe('#24 /dashboard-summary social posts to confirm', () => {
    const descriptor = HOME_TODO_DESCRIPTORS.find((d) => d.key === 'postsToConfirm')
    if (!descriptor) throw new Error('postsToConfirm')
    const summaryCell = async (person: string) => {
      ctx.session = who(person)
      const res = await homeSummary(new Request(`${ORIGIN}/api/merchant/home/summary`))
      return resolveSummaryFromHttp(res.status, await res.json()).todos.postsToConfirm
    }

    it('the summary card counts this workspace’s posts that wait for a person', async () => {
      expect(await summaryCell('acme:OWNER')).toMatchObject({ status: 'ready', count: 2 })
      expect(await summaryCell('acme:EDITOR')).toMatchObject({ status: 'ready', count: 2 })
      expect(await summaryCell('other:OWNER')).toMatchObject({ status: 'ready', count: 1 })
      expect(await summaryCell('fresh:OWNER')).toMatchObject({ status: 'ready', count: 0 })
    })

    it('a role that may not see the content plan gets no number', async () => {
      expect(await summaryCell('acme:SALES')).toMatchObject({ status: 'unconnected', count: null })
    })

    it('the social posts route gives the same counts, and follows a post that is cancelled', async () => {
      const count = async (person: string) => {
        const res = await call(person, 'GET', descriptor.fallbackEndpoint)
        return resolveFallbackTodoFromHttp(descriptor, res.status, res.body)
      }
      expect(await count('acme:OWNER')).toMatchObject({ status: 'ready', count: 2 })
      expect(await count('other:OWNER')).toMatchObject({ status: 'ready', count: 1 })
      expect(await count('fresh:OWNER')).toMatchObject({ status: 'ready', count: 0 })

      await asPlatform("UPDATE social_post SET status = 'CANCELLED', cancel_reason = 'MERCHANT' WHERE tenant_id = $1 AND status = 'GATE_PASSED'", [
        who('other:OWNER').tenantId,
      ])
      expect(await count('other:OWNER')).toMatchObject({ status: 'ready', count: 0 })
      expect(await count('acme:OWNER')).toMatchObject({ status: 'ready', count: 2 })
    })

    it('the social posts route refuses other roles, signed-out visitors and an unknown status', async () => {
      expect(await call('acme:SALES', 'GET', '/api/merchant/social-posts?status=pending')).toMatchObject({ status: 403, body: { code: 'forbidden' } })
      expect((await call('nobody', 'GET', '/api/merchant/social-posts?status=pending')).status).toBe(401)
      expect(await call('acme:OWNER', 'GET', '/api/merchant/social-posts?status=made-up')).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
    })
  })

  describe('notification drawer read state', () => {
    const inbox = async (person: string) => {
      ctx.session = who(person)
      const parsed = parseNotificationsPayload(await (await listNotifications()).json())
      if (!parsed) throw new Error('unreadable inbox')
      return parsed.items
    }
    const markRead = (person: string, body: unknown) => call(person, 'POST', '/api/notifications/read', body)
    const unread = async (person: string) => {
      const p = who(person)
      const rows = await asPlatform<{ n: number }>('SELECT count(*)::int AS n FROM notification WHERE tenant_id = $1 AND user_id = $2 AND read_at IS NULL', [
        p.tenantId,
        p.userId,
      ])
      return rows[0]?.n
    }

    it('marking one as read persists for that person only, and doing it again keeps the first read time', async () => {
      const [first] = await inbox('acme:OWNER')
      if (!first) throw new Error('empty inbox')
      const res = await markRead('acme:OWNER', { ids: [first.id] })
      expect(res.status).toBe(200)
      expect(classifyMarkReadResponse(res.status, [], res.body, '')).toMatchObject({ status: 'confirmed', ids: [first.id] })

      const after = await inbox('acme:OWNER')
      const readAt = after.find((n) => n.id === first.id)?.readAt
      expect(readAt).toBeTruthy()
      expect(after.filter((n) => n.readAt === null)).toHaveLength(2)
      expect(await unread('acme:SALES')).toBe(1)

      expect((await markRead('acme:OWNER', { ids: [first.id] })).status).toBe(200)
      expect((await inbox('acme:OWNER')).find((n) => n.id === first.id)?.readAt).toBe(readAt)
    })

    it('a colleague or another workspace cannot mark it for them', async () => {
      const target = (await inbox('acme:OWNER')).find((n) => n.readAt === null)
      if (!target) throw new Error('nothing unread')
      for (const person of ['acme:SALES', 'other:OWNER']) {
        const res = await markRead(person, { ids: [target.id] })
        expect(res.body.ids ?? [], person).not.toContain(target.id)
      }
      expect((await inbox('acme:OWNER')).find((n) => n.id === target.id)?.readAt).toBeNull()
      expect([await unread('acme:SALES'), await unread('other:OWNER')]).toEqual([1, 1])
    })

    it('"mark all read" clears the whole inbox of that person, beyond the 50 listed', async () => {
      const listed = (await inbox('fresh:OWNER')).map((n) => n.id)
      expect(listed).toHaveLength(50)
      expect((await markRead('fresh:OWNER', { all: true, ids: listed })).status).toBe(200)
      expect(await unread('fresh:OWNER')).toBe(0)
      expect((await inbox('fresh:OWNER')).every((n) => n.readAt !== null)).toBe(true)
      expect([await unread('acme:SALES'), await unread('other:OWNER')]).toEqual([1, 1])
    })

    it('rejects malformed input and signed-out visitors without changing anything', async () => {
      const before = await unread('acme:OWNER')
      for (const body of [{}, { ids: [] }, { ids: ['not-an-id'] }, { ids: 'all' }]) {
        expect(await markRead('acme:OWNER', body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
      }
      expect((await markRead('nobody', { all: true, ids: [] })).status).toBe(401)
      expect(await unread('acme:OWNER')).toBe(before)
    })
  })
})
