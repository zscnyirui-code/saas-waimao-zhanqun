// @vitest-environment happy-dom
// WWW-JOIN: a code typed on /join is checked against stored records before the next step appears.
import { createHash } from 'node:crypto'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/signup/invite/verify/route'
import { buildAdminSignupHandoffUrl } from '@/app/join/invite-wire/invite-wire-model'
import { JoinFunnel } from '@/components/join-funnel'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ADMIN = 'https://merchant.example.invalid'
const holder = globalThis as unknown as { __platformWwwDb?: Promise<unknown> }
let tdb: TestDb
let root: Root
let host: HTMLDivElement

beforeAll(async () => {
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [code, used] of [
      ['VALID-INVITE-1', 0],
      ['USEDUP-INVITE-1', 1],
    ] as const) {
      await tx.query("INSERT INTO invite_code (code_hash, max_uses, used_count) VALUES (decode($1, 'hex'), 1, $2)", [
        createHash('sha256').update(code).digest('hex'),
        used,
      ])
    }
  })
  holder.__platformWwwDb = Promise.resolve(db)
}, 120_000)
afterAll(async () => {
  holder.__platformWwwDb = undefined
  await tdb.close()
})

beforeEach(() => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/test')
  vi.stubEnv('SESSION_SECRET', 'x'.repeat(32))
  vi.stubEnv('TURNSTILE_SITE_KEY', '')
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => POST(new Request(new URL(url, 'http://localhost:3200'), init)))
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

async function submitWith(inviteCode: string, attributionParams: Record<string, string> = {}, typed = false) {
  await act(async () =>
    root.render(
      h(JoinFunnel, { locale: 'en', adminUrl: ADMIN, enableLiveSignup: true, initialReferralCode: typed ? undefined : inviteCode, attributionParams }),
    ),
  )
  for (const [id, value] of [
    ['join-company', 'Sample Lighting Co.'],
    ['join-email', 'owner@example.invalid'],
    ...(typed ? [['join-invite', inviteCode]] : []),
  ]) {
    const el = host.querySelector(`#${id}`) as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  await act(async () => (host.querySelector('button[type=submit]') as HTMLButtonElement).click())
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('#join-invite-error, [data-signup-handoff-card]')).not.toBeNull()
  })
  return host.querySelector<HTMLAnchorElement>('a[data-action="open-live-signup"]')?.href
}

describe('/join code check', () => {
  it.each([
    ['NOPE-INVITE-9', 'invalid or not found'],
    ['DEADBEEF', 'invalid or not found'],
    ['USEDUP-INVITE-1', 'already been used'],
  ])('refuses %s with clear text and no next step', async (code, text) => {
    expect(await submitWith(code)).toBeUndefined()
    expect(host.querySelector('#join-invite-error')?.textContent).toContain(text)
    expect(host.querySelector('[data-signup-handoff-card]')).toBeNull()
  })

  it('refuses a typed referral code that does not exist', async () => {
    expect(await submitWith('DEADBEEF', {}, true)).toBeUndefined()
    expect(host.querySelector('#join-invite-error')?.textContent).toContain('invalid or not found')
  })

  it('a stored invitation reaches sign-up with the code kept', async () => {
    const href = new URL((await submitWith('VALID-INVITE-1')) ?? '')
    expect(href.pathname).toBe('/signup')
    expect(href.searchParams.get('invite')).toBe('VALID-INVITE-1')
  })

  it('a campaign ref does not overwrite the referral code', async () => {
    const href = new URL((await submitWith('VALID-INVITE-1', { ref: '9F3AC21B', utm_source: 'mail' })) ?? '')
    expect(href.searchParams.get('ref')).toBeNull()
    const url = buildAdminSignupHandoffUrl(ADMIN, {
      handoffToken: ['ho1', 'example'].join('_'),
      referralCode: '9F3AC21B',
      searchParams: { ref: 'newsletter', utm_source: 'mail' },
    })
    expect(new URL(url ?? '').searchParams.get('ref')).toBeNull()
  })
})
