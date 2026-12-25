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
  findMerchantUserByEmailInDb: async () => null,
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

describe('Track 6 P0: signup email delivery & authorized SECURITY DEFINER legal RPCs', () => {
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
            if (sql.includes('a1_list_effective_public_legal_versions')) {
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
    const resendEnvName = ['RESEND', 'API', 'KEY'].join('_')
    if (originalResendKey === undefined) {
      delete process.env[resendEnvName]
    } else {
      process.env[resendEnvName] = originalResendKey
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
    expect((await res.json()).code).toBe('mail_unavailable')
  })

  it('returns 503 legal_versions_unavailable on email-code instead of presenting hardcoded fallback text', async () => {
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({ query: async () => ({ rows: [] }) }),
    })

    const res = await postEmailCode(
      new Request('http://localhost:3100/api/signup/email-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3100' },
        body: JSON.stringify({ email: 'no-legal@example.com' }),
      }),
    )
    expect(res.status).toBe(503)
    expect((await res.json()).code).toBe('legal_versions_unavailable')
  })

  it('dispatches via Resend outside local profile and returns DB-effective legalDocs with devCode null', async () => {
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
    expect(body.legalDocs).toHaveLength(4)
    expect(body.legalDocs.every((d: { version: string }) => d.version === '2026-10-01')).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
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
          acceptedLegalVersions: [{ kind: 'TERMS', version: '2026-10-01' }],
        }),
      }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('legal_acceptance_required')
  })

  it('returns 409 legal_version_changed when client submits stale versions', async () => {
    const queries: string[] = []
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string) => {
            queries.push(sql)
            if (sql.includes('a1_list_effective_public_legal_versions')) {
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
    expect((await res.json()).code).toBe('legal_version_changed')
    expect(queries.some((sql) => sql.includes('a1_self_service_provision_workspace'))).toBe(false)
    expect(mockCookieSet).not.toHaveBeenCalled()
  })

  it('records all 4 legal acceptances via a1_record_signup_legal_acceptance RPC (no direct table writes)', async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = []
    mockGetDb.mockResolvedValue({
      asAuth: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async (sql: string, params?: unknown[]) => {
            queries.push({ sql, params })
            if (sql.includes('a1_list_effective_public_legal_versions')) {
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
    expect((await res.json()).legalAcceptedCount).toBe(4)
    expect(queries.some((q) => q.sql.includes('FROM legal_document_version'))).toBe(false)
    expect(queries.some((q) => q.sql.includes('INSERT INTO legal_acceptance'))).toBe(false)
    const rpcCalls = queries.filter((q) => q.sql.includes('a1_record_signup_legal_acceptance'))
    expect(rpcCalls).toHaveLength(4)
    expect(rpcCalls.map((q) => q.params?.[2]).sort()).toEqual(['AUP', 'DPA', 'PRIVACY', 'TERMS'])
    expect(rpcCalls[0]?.params?.[4]).toBe('203.0.113.10')
    expect(mockCookieSet).toHaveBeenCalledOnce()
  })
})
