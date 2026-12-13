// B2-03 / B2-14: only an absent confirmation time may default to the server clock.
// The built-in admin procedure, merchant ledger and audit chain share a private local runtime.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformApiServer } from '../src/index.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const now = '2026-12-13T09:00:00.345Z'
const precise = '2028-02-29T00:01:02.000123+13:00'

async function fixture() {
  vi.stubEnv('APP_PROFILE', 'local')
  const runtime = createPlatformBackendRuntime({ now: () => new Date(now) })
  expect(runtime.adapters.profile).toBe('local')
  const userId = 'fixture-owner',
    ip = '192.0.2.12'
  const otp = await runtime.tenancy.requestLoginOtp({ email: 'fact-time@example.test', ip })
  const { tenant } = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId,
    ip,
    tenantName: 'Sample',
    tenantSlug: 'fact-clock-fixture',
    idempotencyKey: 'fixture-registration',
  })
  const tenantId = tenant.id
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === 'fixture-session' ? { tenantId, userId } : null) })
  const propose = (text: string) =>
    runtime.catalogFacts.createCandidateFact({
      tenantId,
      actor: { type: 'USER', id: userId },
      sourceKind: 'MERCHANT_INPUT',
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text },
    })
  const confirm = async (factId: string, fields: Record<string, unknown>) => {
    const response = await api.handleAdminFetch(
      new Request('https://merchant.fixture.test/api/rpc/facts.confirm', {
        method: 'POST',
        headers: { authorization: 'Bearer fixture-session', 'content-type': 'application/json' },
        body: JSON.stringify({ factId, ...fields }),
      }),
    )
    return { status: response.status, body: await response.json() }
  }
  const old = await propose('Sample A')
  expect(await confirm(old.id, { confirmedAtIso: '2026-01-01T00:00:00Z' })).toMatchObject({
    status: 200,
    body: { ok: true, data: { confirmed: { id: old.id, status: 'CONFIRMED' } } },
  })
  const draft = await propose('Sample B')
  const reader = runtime.catalogFacts.readerForTenant(tenantId)
  const rows = () => reader.getMany([old.id, draft.id])
  const events = () => runtime.growthOps.auditLedger.queryForTenant(tenantId)
  return { old, draft, userId, rows, events, reader, confirm, ledger: () => runtime.catalogFacts.exportFactsCsv(tenantId) }
}

it.each([
  ['blank', ' \t\n '],
  ['empty', ''],
  ['null', null],
  ['number', 123],
  ['boolean', false],
  ['array', []],
  ['object', {}],
  ['impossible calendar day', '2100-02-29T12:00:00Z'],
] as const)('rejects explicit %s without confirming, superseding or recording an audit', async (_, confirmedAtIso) => {
  const { old, draft, rows, events, reader, confirm, ledger } = await fixture()
  const before = await rows(),
    prior = events(),
    snapshot = ledger()
  expect(before.get(old.id)?.status).toBe('CONFIRMED')
  expect(before.get(draft.id)?.status).toBe('DRAFT')
  expect(await confirm(draft.id, { confirmedAtIso })).toMatchObject({ status: 400, body: { ok: false, error: { code: 'invalid_input' } } })
  expect(await rows()).toStrictEqual(before)
  expect(events()).toStrictEqual(prior)
  expect(ledger()).toBe(snapshot)
  expect((await reader.confirmedFor('COMPANY', null)).map((f) => f.id)).toStrictEqual([old.id])
})

it.each([
  ['omitted', {}, now],
  ['explicit offset and fractional seconds', { confirmedAtIso: precise }, precise],
] as const)('uses the correct time for %s and records exactly one authorized replacement', async (_, fields, stamp) => {
  const { old, draft, userId, rows, events, confirm, ledger } = await fixture()
  const start = events().length
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  const confirmed = { id: draft.id, status: 'CONFIRMED', confirmedAtIso: stamp, confirmedByUserId: userId }
  expect(await confirm(draft.id, fields)).toMatchObject({ status: 200, body: { ok: true, data: { confirmed, supersededFactId: old.id } } })
  const saved = await rows()
  expect(saved.get(draft.id)?.status).toBe('CONFIRMED')
  expect(saved.get(old.id)?.status).toBe('SUPERSEDED')
  expect(ledger()).toContain(stamp)
  expect(events().slice(start)).toMatchObject([{ action: 'fact.confirm', targetId: draft.id, actorKind: 'USER', actorId: userId }])
})
