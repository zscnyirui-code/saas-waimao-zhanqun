// A7-07: "not satisfied" with a reason on an AI result is stored for evaluation, linked to that model call.
// Real proposer (fake model only), real route handler and migrations; only the session is controlled.
import { randomUUID } from 'node:crypto'
import type { ModelGateway } from '@platform/core'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST } from '@/app/api/editor/ai-feedback/route'
import { proposeEditorAiEdit } from '@/server/ai-proposer'

const ORIGIN = 'https://admin.neutral-host.test'

describe('A7-07 AI result feedback', () => {
  let tdb: TestDb
  const endpointKey = 'feedback-endpoint'

  const rows = async (sql: string, params: unknown[] = []) => {
    let out: Record<string, unknown>[] = []
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      out = (await tx.query<Record<string, unknown>>(sql, params)).rows
    })
    return out
  }
  const member = async (role: 'OWNER' | 'SALES', tenantId: string = randomUUID()) => {
    const userId = randomUUID()
    await rows(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Co', '公司', 'VN', 'lighting', '1.0') ON CONFLICT (id) DO NOTHING`,
      [tenantId, `fb-${tenantId.slice(0, 8)}`],
    )
    await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'm')`, [userId, `${userId}@example.com`])
    await rows(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    return { tenantId, userId }
  }
  const send = (body: Record<string, unknown>) =>
    POST(
      new Request(`${ORIGIN}/api/editor/ai-feedback`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ sandbox: false, comment: '', idempotencyKey: randomUUID(), ...body }),
      }),
    )
  const aiResult = async (session: { tenantId: string; userId: string }) => {
    const gateway: ModelGateway = {
      async invoke<T>() {
        return {
          output: { ops: [], summary: 'nothing to change' } as T,
          endpointKey,
          usedFallback: false,
          usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 },
          costMicrosUsd: 1,
          promptVersion: 'site.patch@1',
          callId: randomUUID(),
        }
      },
    }
    const page = {
      root: { props: {} },
      content: [{ type: 'Hero', props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'hero-1' } }],
    } as unknown as PageData
    const result = await proposeEditorAiEdit({
      db: await browser.getDb(),
      session,
      page,
      instruction: 'change the headline to Steel valves',
      locale: 'en',
      gateway,
    })
    if (!result.ok || result.mode !== 'gateway' || !result.modelCallId) throw new Error('no recorded model call')
    return result.modelCallId
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    await rows(
      `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, restriction_class, input_price_micros_per_mtok, output_price_micros_per_mtok)
       VALUES ($1, 'alibaba_intl', 'qwen-plus', 'https://model.invalid/v1', 'VENDOR', 'SG', 'OPEN', 1, 1)`,
      [endpointKey],
    )
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('stores one reason per person per AI result, in that workspace only', async () => {
    const owner = await member('OWNER')
    const modelCallId = await aiResult(owner)
    browser.session = owner
    expect((await send({ modelCallId, reason: 'OFF_BRAND', comment: 'too pushy' })).status).toBe(200)
    expect((await send({ modelCallId, reason: 'INCOMPLETE' })).status).toBe(200)
    expect(await rows('SELECT tenant_id, user_id, task_key, model_call_id, reason, comment FROM feedback')).toEqual([
      {
        tenant_id: owner.tenantId,
        user_id: owner.userId,
        task_key: 'site.patch',
        model_call_id: modelCallId,
        reason: 'OFF_BRAND',
        comment: 'too pushy',
      },
    ])

    // another workspace cannot rate (or learn about) this result
    browser.session = await member('OWNER')
    expect((await send({ modelCallId, reason: 'INACCURATE' })).status).toBe(404)
    // a member who may not edit pages is refused
    browser.session = await member('SALES', owner.tenantId)
    expect((await send({ modelCallId, reason: 'INACCURATE' })).status).toBe(403)
    expect(await rows('SELECT 1 FROM feedback')).toHaveLength(1)
  })

  it('keeps rule-based sandbox results apart and requires a text for OTHER', async () => {
    const owner = await member('OWNER')
    browser.session = owner
    expect((await send({ modelCallId: null, sandbox: true, reason: 'OTHER' })).status).toBe(400)
    expect((await send({ modelCallId: null, sandbox: true, reason: 'OTHER', comment: 'ignored my words' })).status).toBe(200)
    expect(await rows('SELECT task_key, model_call_id FROM feedback WHERE tenant_id = $1', [owner.tenantId])).toEqual([
      { task_key: 'site.patch.sandbox', model_call_id: null },
    ])
  })
})
