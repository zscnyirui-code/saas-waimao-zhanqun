import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetDb = vi.fn()
const mockIsLocalProfile = vi.fn(() => true)
const mockCreateMerchantSessionInDb = vi.fn()
const mockCookieSet = vi.fn()

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

vi.mock('@/server/profile', () => ({
  isLocalProfile: () => mockIsLocalProfile(),
}))

vi.mock('@platform/db-repositories/merchant-auth-pg', () => ({
  createMerchantSessionInDb: (...args: unknown[]) => mockCreateMerchantSessionInDb(...args),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    set: (...args: unknown[]) => mockCookieSet(...args),
  }),
}))

import { POST as postComplete } from '@/app/api/signup/complete/route'
import { POST as postEmailCode } from '@/app/api/signup/email-code/route'

const FULL_LEGAL_ACCEPTANCE = [
  { kind: 'TERMS', version: '2026-10-01' },
  { kind: 'PRIVACY', version: '2026-10-01' },
  { kind: 'ACCEPTABLE_USE', version: '2026-10-01' },
  { kind: 'DPA', version: '2026-10-01' },
]

describe('Track 6 P0: signup email delivery & atomic effective legal_acceptance', () => {
  const originalResendKey = process.env.RESEND_API_KEY
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.RESEND_API_KEY
    mockIsLocalProfile.mockReturnValue(true)
    mockCreateMerchantSessionInDb.mockResolvedValue({ token: 'sess_tok_test' })
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            if (sql.includes('FROM legal_document_version')) {
              return {
                rows: [
                  { doc_type: 'TERMS', version: '2026-10-01' },
                  { doc_type: 'PRIVACY', version: '2026-10-01' },
                  { doc_type: 'AUP', version: '2026-10-01' },
                  { doc_type: 'DPA', version: '2026-10-01' },
                ],
              }
            }
            return { rows: [] }
          },
        }),
    })
  })

  afterEach(() => {
    if (originalResendKey === undefined) {
      delete process.env.RESEND_API_KEY
    } else {
      process.env.RESEND_API_KEY = originalResendKey
    }
    globalThis.fetch = originalFetch
  })

  it('returns 503 mail_unavailable outside local profile when no mail provider is configured', async () => {
    mockIsLocalProfile.mockReturnValue(false)
    const res = await postEmailCode(
      new Request('https://admin.residential-agent.com/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://admin.residential-agent.com' },
        body: JSON.stringify({ email: 'buyer@example.com' }),
      }),
    )
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.code).toBe('mail_unavailable')
  })

  it('dispatches via Resend outside local profile and hides devCode', async () => {
    mockIsLocalProfile.mockReturnValue(false)
    process.env.RESEND_API_KEY = 're_test_key'
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'email_123' }), { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const res = await postEmailCode(
      new Request('https://admin.residential-agent.com/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://admin.residential-agent.com' },
        body: JSON.stringify({ email: 'founder@example.com' }),
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.devCode).toBeNull()
    expect(body.deliveryChannel).toBe('email')
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://api.resend.com/emails')
  })

  it('rejects signup completion when required legal acceptances are missing', async () => {
    const codeRes = await postEmailCode(
      new Request('http://localhost:3100/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email: 'legal-missing@example.com' }),
      }),
    )
    const challenge = await codeRes.json()

    const res = await postComplete(
      new Request('http://localhost:3100/api/signup/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({
          email: 'legal-missing@example.com',
          challengeId: challenge.challengeId,
          code: challenge.devCode,
          workspaceName: 'Test Co',
          workspaceSlug: 'test-co',
          acceptedLegalVersions: [{ kind: 'TERMS', version: 'v2.0' }],
        }),
      }),
    )
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('legal_acceptance_required')
  })

  it('returns 503 legal_versions_unavailable when DB lacks effective legal_document_version rows', async () => {
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async () => ({ rows: [] }),
        }),
    })

    const codeRes = await postEmailCode(
      new Request('http://localhost:3100/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email: 'no-legal@example.com' }),
      }),
    )
    const challenge = await codeRes.json()

    const res = await postComplete(
      new Request('http://localhost:3100/api/signup/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({
          email: 'no-legal@example.com',
          challengeId: challenge.challengeId,
          code: challenge.devCode,
          workspaceName: 'No Legal Co',
          workspaceSlug: 'no-legal-co',
          acceptedLegalVersions: FULL_LEGAL_ACCEPTANCE,
        }),
      }),
    )
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.code).toBe('legal_versions_unavailable')
  })

  it('binds DB-effective legal_document_version rows atomically inside the provisioning transaction', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = []
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string, params?: unknown[]) => {
            queries.push({ sql, params })
            if (sql.includes('FROM legal_document_version')) {
              return {
                rows: [
                  { doc_type: 'TERMS', version: '2026-10-01' },
                  { doc_type: 'PRIVACY', version: '2026-10-01' },
                  { doc_type: 'AUP', version: '2026-10-01' },
                  { doc_type: 'DPA', version: '2026-10-01' },
                ],
              }
            }
            if (sql.includes('a1_self_service_provision_workspace')) {
              return {
                rows: [
                  {
                    out_tenant_id: '11111111-1111-4111-8111-111111111111',
                    out_user_id: '22222222-2222-4222-8222-222222222222',
                    out_workspace_slug: 'northlight-co',
                    out_workspace_name: 'Northlight Co',
                    out_referral_bound: false,
                    out_referral_reason: null,
                  },
                ],
              }
            }
            return { rows: [] }
          },
        }),
    })

    const codeRes = await postEmailCode(
      new Request('http://localhost:3100/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email: 'owner@northlight.test' }),
      }),
    )
    const challenge = await codeRes.json()

    const res = await postComplete(
      new Request('http://localhost:3100/api/signup/complete', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3100',
          'x-forwarded-for': '203.0.113.10',
        },
        body: JSON.stringify({
          email: 'owner@northlight.test',
          challengeId: challenge.challengeId,
          code: challenge.devCode,
          workspaceName: 'Northlight Co',
          workspaceSlug: 'northlight-co',
          acceptedLegalVersions: FULL_LEGAL_ACCEPTANCE,
        }),
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.legalAcceptedCount).toBe(4)

    const legalInserts = queries.filter((q) => q.sql.includes('INSERT INTO legal_acceptance'))
    expect(legalInserts).toHaveLength(4)
    expect(legalInserts.map((q) => q.params?.[1]).sort()).toEqual(['AUP', 'DPA', 'PRIVACY', 'TERMS'])
    expect(legalInserts.every((q) => q.params?.[2] === '2026-10-01')).toBe(true)
    expect(legalInserts[0]?.params?.[4]).toBe('203.0.113.10')
    expect(mockCookieSet).toHaveBeenCalledOnce()
  })

  it('returns 409 legal_version_changed when client submits stale versions instead of silently binding newer ones', async () => {
    const queries: string[] = []
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            queries.push(sql)
            if (sql.includes('FROM legal_document_version')) {
              return {
                rows: [
                  { doc_type: 'TERMS', version: '2026-12-01' },
                  { doc_type: 'PRIVACY', version: '2026-12-01' },
                  { doc_type: 'AUP', version: '2026-12-01' },
                  { doc_type: 'DPA', version: '2026-12-01' },
                ],
              }
            }
            return { rows: [] }
          },
        }),
    })

    const codeRes = await postEmailCode(
      new Request('http://localhost:3100/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email: 'stale-legal@example.com' }),
      }),
    )
    const challenge = await codeRes.json()

    const res = await postComplete(
      new Request('http://localhost:3100/api/signup/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({
          email: 'stale-legal@example.com',
          challengeId: challenge.challengeId,
          code: challenge.devCode,
          workspaceName: 'Stale Legal Co',
          workspaceSlug: 'stale-legal-co',
          acceptedLegalVersions: FULL_LEGAL_ACCEPTANCE,
        }),
      }),
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('legal_version_changed')
    expect(body.effectiveVersions).toHaveLength(4)
    expect(queries.some((sql) => sql.includes('a1_self_service_provision_workspace'))).toBe(false)
    expect(mockCookieSet).not.toHaveBeenCalled()
  })
})
