// Track 1 上线回归：生产环境复现过的故障（未知详情页 500、邀请页本地开发文案、失效短链显示猜测的动作、状态页标签错位）。
import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ActionConfirmClient } from '@/app/action/[token]/confirm-client'
import { buildAdminSignupHandoffUrl } from '@/app/join/invite-wire/invite-wire-model'
import { InviteWireWorkbench } from '@/app/join/invite-wire/invite-wire-workbench'
import { WwwStatusPage } from '@/components/www-status-page'
import { proxy } from '@/proxy'
import type { LiveStatusSnapshot } from '@/server/live-status'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { parseSignupHandoffParams } from '../../admin/src/app/signup/signup-model'
import config from '../next.config'

const mocks = vi.hoisted(() => ({ getWwwDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getWwwDb: mocks.getWwwDb, hasConfiguredWwwDatabase: () => true }))

import { POST } from '@/app/api/signup/invite/verify/route'

let tdb: TestDb
const CODE = 'LAUNCH-2026-TEST'

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getWwwDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO invite_code (code_hash, max_uses) VALUES (decode($1, 'hex'), 1)`, [createHash('sha256').update(CODE).digest('hex')])
  })
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb.close()
})

describe('unknown detail slugs behind nginx', () => {
  it('rewrites to the same origin as the request, so next start does not call itself over https', () => {
    expect(config.skipProxyUrlNormalize).toBe(true)
    // next build inlines this flag from skipProxyUrlNormalize; here it is set by hand
    vi.stubEnv('__NEXT_NO_MIDDLEWARE_URL_NORMALIZE', '1')
    for (const path of ['/templates/x', '/help/x', '/status/incidents/x']) {
      const res = proxy(new NextRequest(`https://127.0.0.1:3200${path}`))
      expect(res.headers.get('x-middleware-rewrite')).toBe('https://127.0.0.1:3200/__www_status_incident_not_found__')
    }
  })
})

describe('invite code check without Turnstile keys (deployed profile)', () => {
  it('verifies a real code and hands off to a signup URL that admin accepts', async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('TURNSTILE_SITE_KEY', '')
    const res = await POST(
      new Request('http://127.0.0.1:3200/api/signup/invite/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inviteCode: CODE, turnstileToken: '' }),
      }),
    )
    const body = (await res.json()) as { status: string; handoffToken: string }
    expect(body.status).toBe('valid')
    const url = buildAdminSignupHandoffUrl('https://admin.example.invalid', { handoffToken: body.handoffToken })
    const parsed = parseSignupHandoffParams(Object.fromEntries(new URL(url ?? '').searchParams))
    expect(parsed.handoffToken).toBe(body.handoffToken)
    expect(parsed.hadUnsafeParam).toBe(false)
  })

  it("accepts a merchant's referral code and carries it to signup", async () => {
    const db = await mocks.getWwwDb()
    await db.asAuth({}, (tx: { query: (q: string) => Promise<unknown> }) =>
      tx.query("SELECT * FROM a1_self_service_provision_workspace('ref@maple.test', 'Referrer', 'referrer', 'lighting', 'en', NULL)"),
    )
    const code = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ code: string }>('SELECT code FROM referral_code LIMIT 1')).rows[0]?.code as string
    })
    const verify = (inviteCode: string) =>
      POST(new Request('http://127.0.0.1:3200/api/signup/invite/verify', { method: 'POST', body: JSON.stringify({ inviteCode }) })).then((r) => r.json())
    const body = await verify(code.toLowerCase())
    expect(body).toMatchObject({ status: 'valid', referralCode: code })
    const url = buildAdminSignupHandoffUrl('https://admin.example.invalid', body)
    expect(parseSignupHandoffParams(Object.fromEntries(new URL(url ?? '').searchParams)).referralCode).toBe(code)
    expect((await verify(code === '00000001' ? '00000002' : '00000001')).status).toBe('invalid')
  })

  it('shows no bot check and no development wording', () => {
    for (const locale of ['en', 'zh-CN']) {
      const html = renderToStaticMarkup(
        h(InviteWireWorkbench, {
          locale,
          adminUrl: 'https://admin.example.invalid',
          turnstileConfigured: false,
          isProduction: false,
          humanCheckRequired: false,
        }),
      )
      expect(html).not.toContain('data-turnstile-state')
      expect(html).not.toMatch(/Local development|本地开发|human verification|人机/)
    }
  })
})

describe('invalid action link and status page', () => {
  it('names no action for a link that fails verification', () => {
    const html = renderToStaticMarkup(
      h(ActionConfirmClient, { locale: 'en', token: 'abc', adminUrl: 'https://admin.example.invalid', initialState: 'expired' }),
    )
    expect(html).toMatch(/<div hidden=""[^>]*>[\s\S]*Cancel unpublished/)
  })

  it('labels each live probe with the service it calls and drops the not-connected wording', () => {
    const probe = (service: 'www' | 'admin' | 'ops' | 'storefront', key: 'comp1' | 'comp2' | 'comp3' | 'comp4') =>
      ({ key, service, status: 'ok', httpStatus: 200, latencyMs: 1, checkedAt: '2026-12-24T00:00:00.000Z', dbOk: true }) as const
    const liveStatus: LiveStatusSnapshot = {
      source: 'live-health-probe',
      checkedAt: '2026-12-24T00:00:00.000Z',
      overall: 'operational',
      probes: { comp1: probe('www', 'comp1'), comp2: probe('admin', 'comp2'), comp3: probe('ops', 'comp3'), comp4: probe('storefront', 'comp4') },
    }
    const html = renderToStaticMarkup(
      h(WwwStatusPage, { locale: 'en', adminUrl: 'https://admin.example.invalid', skipToContentLabel: 'Skip', languageSwitcher: null, liveStatus }),
    )
    const rows = [...html.matchAll(/<li[^>]*><div class="min-w-0"><p[^>]*>([^<]+)<\/p><p[^>]*>[^<]*health check for (\w+)/g)].map((m) => [m[1], m[2]])
    expect(rows).toEqual([
      ['Public website', 'www'],
      ['Merchant Admin', 'admin'],
      ['Operations console', 'ops'],
      ['Buyer storefronts', 'storefront'],
    ])
    expect(html).not.toMatch(/not yet connected|pending integration/i)
  })
})
