import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeLiveServices } from '@/server/live-status'

describe('WWW live-status honest unknown probe state', () => {
  const prevWww = process.env.WWW_HEALTH_URL
  const prevAdmin = process.env.ADMIN_HEALTH_URL
  const prevOps = process.env.OPS_HEALTH_URL
  const prevSf = process.env.STOREFRONT_HEALTH_URL

  beforeEach(() => {
    delete process.env.WWW_HEALTH_URL
    process.env.ADMIN_HEALTH_URL = 'http://127.0.0.1:1/health'
    process.env.OPS_HEALTH_URL = 'http://127.0.0.1:1/health'
    process.env.STOREFRONT_HEALTH_URL = 'http://127.0.0.1:1/health'
  })

  afterEach(() => {
    if (prevWww === undefined) delete process.env.WWW_HEALTH_URL
    else process.env.WWW_HEALTH_URL = prevWww
    if (prevAdmin === undefined) delete process.env.ADMIN_HEALTH_URL
    else process.env.ADMIN_HEALTH_URL = prevAdmin
    if (prevOps === undefined) delete process.env.OPS_HEALTH_URL
    else process.env.OPS_HEALTH_URL = prevOps
    if (prevSf === undefined) delete process.env.STOREFRONT_HEALTH_URL
    else process.env.STOREFRONT_HEALTH_URL = prevSf
  })

  it('reports unknown (never fake HTTP 200 ok) when WWW_HEALTH_URL is not configured', async () => {
    const snap = await probeLiveServices()
    expect(snap.probes.comp1.status).toBe('unknown')
    expect(snap.probes.comp1.httpStatus).toBeNull()
    expect(snap.probes.comp1.latencyMs).toBeNull()
    expect(snap.overall).not.toBe('operational')
  })
})
