// A production server performs nothing for a signed quick link, so it must not report it as executed.
import { afterEach, expect, it, vi } from 'vitest'
import { POST } from '../src/app/api/quick-actions/consume/route'
import { issueQuickActionToken } from '../src/lib/quick-action-token'

afterEach(() => vi.unstubAllEnvs())

it('refuses a validly signed link in production instead of claiming success', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  const signingValue = 'k'.repeat(48)
  vi.stubEnv('QUICK_ACTION_HMAC_SECRET', signingValue)
  const { token } = issueQuickActionToken({ tenantId: 't1', userId: 'u1', actionKind: 'POST_CANCEL', targetId: 'p1' }, { secret: signingValue })
  const origin = 'https://www.neutral-host.test'
  const res = await POST(
    new Request(`${origin}/api/quick-actions/consume`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ token, confirm: true }),
    }),
  )
  expect(res.status).toBe(501)
  expect(await res.json()).toMatchObject({ ok: false, executed: false, code: 'not_connected' })
})
