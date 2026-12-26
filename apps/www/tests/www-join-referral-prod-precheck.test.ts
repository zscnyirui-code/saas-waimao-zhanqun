// @vitest-environment happy-dom
// ADM-SIGNUP-LOGIN-JOIN-HANDOFF · WWW:/join production referral & invite precheck regression tests:
// 1. In APP_PROFILE=production / staging / NODE_ENV=production WITHOUT Turnstile keys configured,
//    JoinFunnel.checkCode + POST /api/signup/invite/verify verifies real referral & invite codes in PostgreSQL
//    instead of failing with 403 turnstile_failed ("Verification Service Temporarily Unavailable").
// 2. When Turnstile site & secret keys ARE configured in production, missing turnstileToken returns 403 turnstile_failed,
//    and a valid turnstileToken succeeds via Cloudflare siteverify.

import { createHash } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/signup/invite/verify/route'
import { JoinFunnel } from '@/components/join-funnel'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ADMIN_ORIGIN = 'https://merchant.example.invalid'
const INVITE_CODE = 'PROD-INVITE-2026'
const holder = globalThis as unknown as { __platformWwwDb?: Promise<unknown> }

let tdb: TestDb
let referralCode = ''
let root: Root
let host: HTMLDivElement

beforeAll(async () => {
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO invite_code (code_hash, max_uses, used_count) VALUES (decode($1, 'hex'), 5, 0)", [
      createHash('sha256').update(INVITE_CODE).digest('hex'),
    ])
  })
  await db.asAuth({}, async (tx) => {
    await tx.query("SELECT * FROM a1_self_service_provision_workspace('referrer@joinprod.test', 'Join Referrer Co.', 'join-referrer', 'lighting', 'en', NULL)")
  })
  referralCode = await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ code: string }>('SELECT code FROM referral_code LIMIT 1')
    return res.rows[0]?.code ?? ''
  })
  holder.__platformWwwDb = Promise.resolve(db)
}, 180_000)

afterAll(async () => {
  holder.__platformWwwDb = undefined
  await tdb.close()
})

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/test')
  vi.stubEnv('SESSION_SECRET', 's'.repeat(36))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function fillAndSubmitJoin(props: Parameters<typeof JoinFunnel>[0], typedCode?: string) {
  await act(async () => {
    root.render(h(JoinFunnel, props))
  })
  const entries: Array<[string, string]> = [
    ['join-company', 'Apex Small Appliances Ltd.'],
    ['join-email', 'founder@apex-appliances.test'],
  ]
  if (typedCode !== undefined) {
    entries.push(['join-invite', typedCode])
  }
  for (const [id, val] of entries) {
    const el = host.querySelector<HTMLInputElement>(`#${id}`)
    if (!el) throw new Error(`Missing #${id}`)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, val)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
  })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('#join-invite-error, [data-signup-handoff-card="true"]')).not.toBeNull()
  })
}

describe('WWW:/join production referral & invite precheck', () => {
  it.each(['production', 'staging'] as const)(
    'verifies stored referral & invite codes on /join?ref=CODE under APP_PROFILE=%s without Turnstile keys',
    async (profile) => {
      vi.stubEnv('APP_PROFILE', profile)
      vi.stubEnv('NODE_ENV', 'production')
      vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '')
      vi.stubEnv('TURNSTILE_SITE_KEY', '')
      vi.stubEnv('TURNSTILE_SECRET_KEY', '')

      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => POST(new Request(new URL(url, 'https://www.example.test'), init)))

      await fillAndSubmitJoin({
        locale: 'en',
        adminUrl: ADMIN_ORIGIN,
        enableLiveSignup: true,
        initialReferralCode: referralCode,
        marketingHandoff: { industry: 'appliances', lang: 'en' },
      })

      expect(host.querySelector('#join-invite-error')).toBeNull()
      const liveSignupLink = host.querySelector<HTMLAnchorElement>('a[data-action="open-live-signup"]')
      expect(liveSignupLink).not.toBeNull()
      const signupUrl = new URL(liveSignupLink?.href ?? '')
      expect(signupUrl.pathname).toBe('/signup')
      expect(signupUrl.searchParams.get('referral')).toBe(referralCode)
      expect(signupUrl.searchParams.get('industry')).toBe('appliances')
      expect(signupUrl.searchParams.get('locale')).toBe('en')
    },
  )

  it('enforces Turnstile in production when both site and secret keys ARE configured on POST /api/signup/invite/verify', async () => {
    vi.stubEnv('APP_PROFILE', 'production')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', '0x4AAAAAAATestJoinProdSiteKey')
    vi.stubEnv('TURNSTILE_SECRET_KEY', '0x4AAAAAAATestJoinProdSecretKey')

    const missingTokenRes = await POST(
      new Request('https://www.example.test/api/signup/invite/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inviteCode: referralCode }),
      }),
    )
    expect(missingTokenRes.status).toBe(403)
    expect(await missingTokenRes.json()).toEqual({ status: 'turnstile_failed' })

    const cfFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      expect(target).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
      const params = new URLSearchParams(String(init?.body ?? ''))
      const ok = params.get('secret') === '0x4AAAAAAATestJoinProdSecretKey' && params.get('response') === 'cf_turnstile_valid_tok'
      return new Response(JSON.stringify({ success: ok }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', cfFetch)

    const validTokenRes = await POST(
      new Request('https://www.example.test/api/signup/invite/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ inviteCode: INVITE_CODE, turnstileToken: 'cf_turnstile_valid_tok' }),
      }),
    )
    expect(validTokenRes.status).toBe(200)
    const validBody = (await validTokenRes.json()) as { status: string; handoffToken: string }
    expect(validBody.status).toBe('valid')
    expect(validBody.handoffToken).toMatch(/^ho1_/)
  })
})
