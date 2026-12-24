import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { act, createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/compliance-registry/route'
import {
  LiveComplianceRegistryReadback,
  LiveComplianceRegistryWorkbench,
  parseLiveComplianceRegistryPayload,
} from '../src/app/compliance-registry/compliance-registry-live-workbench'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock } = vi.hoisted(() => ({ jar: new Map<string, string>(), dbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))
const staff = 'ac700000-0000-4000-8000-000000000001'
const email = 'registry-fixture@example.test'
const origin = 'https://ops.example.test'
const code = 'track3_registry_readback'
let fx: TestDb
let retentionId: string
beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true)")
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,$2,'Registry QA',now())", [staff, email])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staff])
    const rp = await tx.query<{ id: string }>('SELECT id FROM retention_policy WHERE country IS NULL ORDER BY created_at LIMIT 1')
    const persistedRetention =
      rp.rows[0]?.id ??
      (
        await tx.query<{ id: string }>(`INSERT INTO retention_policy (data_category, retention, anchor, is_minimum, merchant_adjustable)
           VALUES ('INQUIRY_AND_CONTACT', interval '12 months', 'LAST_ACTIVITY', false, 'NO') RETURNING id`)
      ).rows[0]?.id
    if (!persistedRetention) throw new Error('fixture retention policy not persisted')
    retentionId = persistedRetention
  })
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' })
  if (!secret) throw new Error('fixture session secret missing')
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: staff, email, role: 'OPERATIONS', staffRole: 'OPERATIONS', mfaVerified: true, iat: now, exp: now + 3600 }, secret),
  )
}, 180000)
afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
  jar.clear()
})
function append(version: number) {
  return POST(
    new Request(origin + '/api/ops/compliance-registry', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        code,
        name: 'Registry fixture ' + version,
        purpose: 'Persisted purpose ' + version,
        legalBasis: 'CONSENT',
        dataCategories: ['PERSONAL', 'RESTRICTED'],
        dataSubjects: ['BUYER', 'MERCHANT_MEMBER'],
        retentionPolicyId: retentionId,
        subprocessorCodes: [],
        locations: ['SG', 'MY', 'DE'],
        effectiveFromIso: '2026-12-0' + version + 'T00:00:00.000Z',
        reason: 'Controlled registry contract regression',
        idempotencyKey: 'track3-registry-fixture-' + version,
      }),
    }),
  )
}
describe('Track3 #7 real compliance registry response to workbench', () => {
  it('round trips two persisted versions through actual POST, GET, parser and rendered data; no fabricated fields', async () => {
    expect((await append(1)).status).toBe(201)
    expect((await append(2)).status).toBe(201)
    const request = new Request(origin + '/api/ops/compliance-registry?code=' + code + '&locationCountry=SG')
    const response = await GET(request)
    expect(response.status).toBe(200)
    const payload = await response.json()
    const parsed = parseLiveComplianceRegistryPayload(payload)
    expect(
      parsed?.activities
        .filter((x) => x.code === code)
        .map((x) => x.version)
        .sort(),
    ).toEqual([1, 2])
    const row = parsed?.dataMap.find((x) => x.code === code)
    expect(row).toMatchObject({
      version: 2,
      name: 'Registry fixture 2',
      purpose: 'Persisted purpose 2',
      legalBasis: 'CONSENT',
      locations: ['SG', 'MY', 'DE'],
      subprocessorCodes: [],
      dataCategories: ['PERSONAL', 'RESTRICTED'],
    })
    const html = renderToStaticMarkup(
      h(LiveComplianceRegistryReadback, {
        snapshot:
          parsed ??
          (() => {
            throw new Error('invalid fixture DTO')
          })(),
        locale: 'en',
      }),
    )
    expect(html).toContain('Registry fixture 2')
    expect(html).toContain('Persisted purpose 2')
    expect(html).toContain('SG, MY, DE')
    expect(html).toContain('CONSENT')
    expect(row?.retentionPeriodText).toBeTruthy()
    expect(html).toContain(row?.retentionPeriodText ?? 'invalid-retention')
    expect(parsed?.activities.find((x) => x.version === 2 && x.code === code)?.retentionPolicyId).toBe(retentionId)
    expect(html).toContain('Registry fixture 1')
    expect(html).not.toContain('compliance.lead@platform.local')
    expect(html).toContain('Not connected')
    expect(html).not.toMatch(/ac700000-0000-4000-8000-000000000001/i)
    const count = await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: staff, reason: 'Verify persisted processing activity versions' }, (tx) =>
      tx.query<{ count: number }>('SELECT count(*)::int AS count FROM processing_activity WHERE code=$1', [code]),
    )
    expect(count.rows[0]?.count).toBe(2)
  }, 60000)
  it('rejects malformed DTO, preserves genuine empty and never treats unavailable sections as successful empty data', () => {
    expect(parseLiveComplianceRegistryPayload({ canWrite: true, activities: [], dataMap: null })).toBeNull()
    expect(parseLiveComplianceRegistryPayload({ canWrite: true, activities: [], dataMap: [{ name: 'not a valid activity' }] })).toBeNull()
    const parsed = parseLiveComplianceRegistryPayload({ canWrite: false, activities: [], dataMap: [] })
    expect(parsed).not.toBeNull()
    const html = renderToStaticMarkup(
      h(LiveComplianceRegistryReadback, {
        snapshot:
          parsed ??
          (() => {
            throw new Error('invalid fixture DTO')
          })(),
        locale: 'en',
      }),
    )
    expect(html).toContain('No persisted processing activities')
    expect(html).toContain('Not connected')
  })
  it('mounted workbench fetches real GET, appends via real POST and only announces successful persisted readback', async () => {
    // Use Vitest's installed DOM peer without replacing Node's actual HTTP Request/Response.
    const domUrl = pathToFileURL(createRequire(import.meta.resolve('vitest')).resolve('happy-dom')).href
    const { Window } = await import(domUrl)
    const window = new Window({ url: origin })
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', window.document)
    vi.stubGlobal('HTMLElement', window.HTMLElement)
    vi.stubGlobal('HTMLInputElement', window.HTMLInputElement)
    vi.stubGlobal('Event', window.Event)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const { createRoot } = await import('react-dom/client')
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const requests: string[] = []
    const pending: Promise<Response>[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init?: RequestInit) => {
        const url = new URL(path, origin)
        const request = new Request(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), origin } })
        requests.push(request.method)
        const result = request.method === 'POST' ? POST(request) : GET(request)
        pending.push(result)
        return result
      }),
    )
    const flush = async () => {
      await act(async () => {
        for (let i = 0; i < 5; i++) {
          await Promise.all(pending.splice(0))
          await new Promise((r) => setTimeout(r, 20))
        }
      })
    }
    const setInput = (name: string, value: string) => {
      const element = host.querySelector<HTMLInputElement>('input[name="' + name + '"]')
      if (!element) throw new Error('form input missing ' + name)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value)
      element.dispatchEvent(new Event('input', { bubbles: true }))
      element.dispatchEvent(new Event('change', { bubbles: true }))
    }
    try {
      await act(async () => root.render(h(LiveComplianceRegistryWorkbench, { locale: 'en' })))
      await flush()
      expect(host.textContent).toContain('Registry fixture 2')
      const select = host.querySelector<HTMLSelectElement>('select[name="sourceVersion"]')
      if (!select) throw new Error('real append form absent')
      await act(async () => {
        select.value = code + ':2'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () => {
        setInput('name', 'Registry fixture 3')
        setInput('reason', 'Verified real UI version readback')
      })
      const form = host.querySelector('form')
      if (!form) throw new Error('real append form absent')
      await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
      await flush()
      expect(requests).toEqual(['GET', 'POST', 'GET'])
      expect(host.textContent).toContain('Persisted version read back successfully.')
      expect(host.textContent).toContain('Registry fixture 3')
      const response = await GET(new Request(origin + '/api/ops/compliance-registry?code=' + code))
      expect((await response.json()).activities).toEqual(expect.arrayContaining([expect.objectContaining({ code, version: 3, name: 'Registry fixture 3' })]))
    } finally {
      await act(async () => root.unmount())
      host.remove()
      await window.happyDOM.close()
      vi.unstubAllGlobals()
    }
  }, 60000)
  it('anonymous read and write stay unauthorized', async () => {
    const token = jar.get(OPS_SESSION_COOKIE)
    if (!token) throw new Error('fixture session missing')
    jar.clear()
    try {
      expect((await GET(new Request(origin + '/api/ops/compliance-registry'))).status).toBe(401)
      expect((await append(3)).status).toBe(401)
    } finally {
      jar.set(OPS_SESSION_COOKIE, token)
    }
  })
})
