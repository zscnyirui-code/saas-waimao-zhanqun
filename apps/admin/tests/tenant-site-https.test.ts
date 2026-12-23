import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadHomeDraft } from '@/server/pages'

const TENANT = '11111111-1111-4111-8111-111111111111'

afterEach(() => vi.unstubAllEnvs())

describe('tenant sites on the platform domain', () => {
  it('get a one-level address, which the *.residential-agent.com certificate covers, and cannot take a platform host', () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    const engine = getDefaultStorefrontPublishBundle()?.siteEngine
    expect(engine?.allocatePlatformSubdomain(TENANT, 'oak-lamps')).toBe('oak-lamps.residential-agent.com')
    for (const host of ['www', 'admin', 'ops', 'storefront', 'sites']) {
      expect(engine?.validatePlatformSubdomain(host)).toMatchObject({ allowed: false })
    }
  })

  it('open in the language the site has when the interface language is not enabled on it', async () => {
    const tx = {
      query: async (sql: string) => ({ rows: sql.includes('FROM site') ? [{ id: 'site-1', settings: {}, locales: ['en'], default_locale: 'en' }] : [] }),
    }
    const db = { asTenant: async (_ctx: unknown, fn: (t: typeof tx) => unknown) => fn(tx) } as unknown as Parameters<typeof loadHomeDraft>[0]
    const session = { tenantId: TENANT, userId: TENANT } as Parameters<typeof loadHomeDraft>[1]
    expect(await loadHomeDraft(db, session, 'zh-CN')).toEqual({ status: 'no_page', siteId: 'site-1', fallbackLocale: 'en' })
    expect(await loadHomeDraft(db, session, 'en')).toEqual({ status: 'no_page', siteId: 'site-1' })
  })
})
