// A1-03: one device may create at most 3 workspaces within 24 hours
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), jar: { current: new Map<string, string>() } }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.jar.current.has(name) ? { name, value: mocks.jar.current.get(name) } : undefined),
    set: (name: string, value: string) => mocks.jar.current.set(name, value),
  }),
}))

import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import { normalizeSignupCompleteResponse } from '@/app/signup/signup-model'

const ORIGIN = 'https://admin.neutral-host.test'
interface Device {
  readonly cookies: Map<string, string>
  readonly ip: string
  readonly browser: string
}
const device = (ip: string, browser: string): Device => ({ cookies: new Map(), ip, browser })

let tdb: TestDb
beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
      SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`)
  })
}, 120_000)
afterAll(async () => tdb.close())
afterEach(() => {
  vi.useRealTimers()
})

/** Sends a request the way that device's browser would, and keeps the cookies it gets back. */
async function send(from: Device, handler: (r: Request) => Promise<Response>, body: unknown) {
  mocks.jar.current = from.cookies
  const res = await handler(
    new Request(`${ORIGIN}/api/signup`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/json',
        'x-forwarded-for': from.ip,
        'user-agent': from.browser,
        cookie: [...from.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      },
      body: JSON.stringify(body),
    }),
  )
  for (const line of res.headers.getSetCookie()) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? []
    if (name) from.cookies.set(name, value ?? '')
  }
  return res
}

async function signUp(from: Device, slug: string) {
  const email = `owner@${slug}.test`
  const code = await send(from, emailCode, { email })
  if (code.status !== 200) return code
  const challenge = await code.json()
  return send(from, complete, {
    email,
    challengeId: challenge.challengeId,
    code: challenge.devCode,
    workspaceName: slug,
    workspaceSlug: slug,
    acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
  })
}

const created = (slug: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query('SELECT 1 FROM tenant WHERE slug = $1', [slug])).rows.length
  })

it('creates three workspaces from one device and refuses the fourth, without touching other devices', async () => {
  const first = device('203.0.113.7', 'Browser A')
  expect((await signUp(first, 'device-one')).status).toBe(200)
  expect((await signUp(first, 'device-one-b')).status).toBe(200)
  // A refused attempt creates nothing, so it does not use up the allowance
  const taken = await send(first, emailCode, { email: 'late@device-taken.test' }).then(async (res) => {
    const challenge = await res.json()
    return send(first, complete, {
      email: 'late@device-taken.test',
      challengeId: challenge.challengeId,
      code: challenge.devCode,
      workspaceName: 'Taken',
      workspaceSlug: 'device-one',
      acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
    })
  })
  expect(await taken.json()).toEqual({ code: 'slug_conflict' })
  expect((await signUp(first, 'device-one-c')).status).toBe(200)

  const session = first.cookies.get('admin_session')
  const fourth = await signUp(first, 'device-one-d')
  expect(fourth.status).toBe(429)
  const refusal = await fourth.json()
  expect(refusal).toMatchObject({ code: 'device_limit_exceeded' })
  // The sign-up page turns this answer into "try again in N hours"
  const outcome = normalizeSignupCompleteResponse(429, refusal, { workspaceName: '', workspaceSlug: '', email: '' })
  expect(outcome).toMatchObject({ kind: 'device_limited' })
  expect((outcome as { retryAfterHours: number }).retryAfterHours).toBeLessThanOrEqual(24)
  expect(await created('device-one-d')).toBe(0)
  expect(first.cookies.get('admin_session')).toBe(session)

  const second = device('198.51.100.9', 'Browser B')
  expect((await signUp(second, 'device-two')).status).toBe(200)
  expect(await created('device-two')).toBe(1)
  expect((await signUp(first, 'device-one-e')).status).toBe(429)
})

/** The cookies that tell devices apart, whatever they are called. */
const deviceCookies = (from: Device) => [...from.cookies].filter(([name]) => name !== 'admin_session')
async function useUpAllowance(from: Device, prefix: string) {
  for (const n of [1, 2, 3]) expect((await signUp(from, `${prefix}-${n}`)).status, `${prefix}-${n}`).toBe(200)
  expect((await signUp(from, `${prefix}-4`)).status, `${prefix}-4`).toBe(429)
}

const flip = (value: string, at: number) => value.slice(0, at) + (value[at] === 'A' ? 'B' : 'A') + value.slice(at + 1)
it.each([
  ['changed content', (value: string) => flip(value, 0)],
  ['changed signature', (value: string) => flip(value, value.length - 5)],
  ['missing signature', (value: string) => value.slice(0, -10)],
  ['made-up value', () => `${Date.now()}.${Date.now()}.${Date.now()}`],
])('a forged device cookie neither blocks sign-up nor counts: %s', async (label, forge) => {
  const slug = label.replace(/\W/g, '-')
  const real = device('203.0.113.20', `Browser ${label}`)
  await useUpAllowance(real, `real-${slug}`)
  expect(deviceCookies(real).length).toBeGreaterThan(0)

  const forged = device('198.51.100.20', `Other ${label}`)
  for (const [name, value] of deviceCookies(real)) forged.cookies.set(name, forge(value))
  await useUpAllowance(forged, `forged-${slug}`)
})

it('workspaces created more than 24 hours ago neither block sign-up nor count', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const start = Date.now()
  const hour = 3_600_000
  const from = device('203.0.113.30', 'Browser old')
  await useUpAllowance(from, 'day-one')
  vi.setSystemTime(start + 23 * hour)
  expect((await signUp(from, 'day-one-late')).status).toBe(429)
  vi.setSystemTime(start + 25 * hour)
  await useUpAllowance(from, 'day-two')
})
