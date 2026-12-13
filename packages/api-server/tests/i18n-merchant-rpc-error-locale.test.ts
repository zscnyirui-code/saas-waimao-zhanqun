// docs/API.md §4 / J2-03: negotiate only the public merchant error message.
// Synthetic session resolver; the missing procedure does not run any business operation.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { expect, it } from 'vitest'
import { createPlatformApiServer, type SessionResolverResult } from '../src/index.ts'

const messages = {
  'zh-CN': { unauthenticated: '未登录或会话凭证已失效，请重新验证后再试。', not_found: '请求的资源或接口不存在。' },
  en: {
    unauthenticated: 'Authentication is required or your session has expired. Please sign in again.',
    not_found: 'The requested resource or procedure was not found.',
  },
}
const identity = { userId: 'fixture-user', tenantId: 'fixture-tenant' }
async function response(header: string | null, session: SessionResolverResult | null) {
  const runtime = createPlatformBackendRuntime({ now: () => new Date('2026-12-13T00:00:00Z') })
  expect(runtime.adapters.profile).toBe('local')
  const api = createPlatformApiServer({ runtime, resolveAdminSession: (key) => (key === 'fixture-session' ? session : null) })
  const headers = new Headers({ 'content-type': 'application/json' })
  if (header !== null) headers.set('accept-language', header)
  if (session) headers.set('authorization', 'Bearer fixture-session')
  const result = await api.handleAdminFetch(new Request('https://merchant.fixture.test/api/rpc/fixture.absent', { method: 'POST', headers, body: '{}' }))
  expect(result.status).toBe(session ? 404 : 401)
  expect(result.headers.get('content-type')).toMatch(/^application\/json/i)
  return result.json()
}

it.each([
  ['en-US ; Q=0, zh-CN;q=0.8', 'zh-CN'],
  ['en\t;\tq=0.000, *;q=0.5', 'zh-CN'],
  ['zh-CN ; Q=0.000, en-US;q=0.4', 'en'],
  ['en;q=0.2, zh-CN;q=0.7', 'zh-CN'],
  ['zh-CN;q=0.4, en-US;q=0.9', 'en'],
  ['zh-CN;q=0.6, en;q=0.6', 'zh-CN'],
  ['en;q=0.6, zh-CN;q=0.6', 'en'],
  ['fr-FR, *;q=0.5', 'zh-CN'],
  ['en-US', 'en'],
  ['zh-CN', 'zh-CN'],
  [null, 'zh-CN'],
] as const)('uses %s on anonymous and session-without-preference errors', async (header, locale) => {
  const expected = messages[locale]
  expect.soft(await response(header, null)).toStrictEqual({ ok: false, error: { code: 'unauthenticated', message: expected.unauthenticated } })
  expect(await response(header, identity)).toStrictEqual({ ok: false, error: { code: 'not_found', message: expected.not_found } })
})

it.each([
  ['en', 'zh-CN, en;q=0', 'en'],
  ['zh-CN', 'en-US', 'zh-CN'],
  ['vi', 'en-US', 'zh-CN'],
] as const)('honours the stored %s merchant setting before browser preference', async (locale, header, language) => {
  expect(await response(header, { ...identity, locale })).toStrictEqual({ ok: false, error: { code: 'not_found', message: messages[language].not_found } })
})
