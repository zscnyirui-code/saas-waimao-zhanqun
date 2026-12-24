// Item #80: the buyer link returned by Send must open. A locale prefix is only added when the live release has that locale.
import { createAdapterSuite } from '@platform/adapters'
import { describe, expect, it } from 'vitest'
import { hasPublishedQuoteLocale, type StorefrontPublishTarget } from '@/server/merchant-site-compile'

const tenantId = '11111111-1111-4111-8111-111111111111'
const host = 'aurora.sites.neutral-host.test'

describe('hasPublishedQuoteLocale', () => {
  it('is true only for a locale the live release really contains', async () => {
    const { storage, edgeKv } = createAdapterSuite({ profile: 'local' })
    const storagePrefix = `releases/${tenantId}/r1/`
    await storage.putObject({ tenantId, path: `${storagePrefix}zh-CN/quote/index.html`, body: '<html></html>', contentType: 'text/html' })
    await edgeKv.putRoute({ hostname: host, tenantId, releaseId: 'r1', storagePrefix })
    // the site engine is not consulted by this check
    const target: StorefrontPublishTarget = { siteEngine: {} as StorefrontPublishTarget['siteEngine'], storage, edgeKv }
    const has = (locale: string, hostnames = ['quotes.aurora.example', host], id = tenantId) =>
      hasPublishedQuoteLocale({ tenantId: id, hostnames, locale, target })

    expect(await has('zh-CN')).toBe(true)
    expect(await has('es')).toBe(false)
    expect(await has('zh-CN', ['other.sites.neutral-host.test'])).toBe(false)
    expect(await has('zh-CN', [host], '22222222-2222-4222-8222-222222222222')).toBe(false)
  })
})
