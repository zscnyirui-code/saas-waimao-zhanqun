import http from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { probeLiveServices } from '@/server/live-status'

function startStubServer(statusCode: number): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(statusCode, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: statusCode >= 200 && statusCode < 300, db: statusCode >= 200 && statusCode < 300 ? 'ok' : 'error' }))
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/api/health`,
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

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

  it('reports overall unknown (not degraded) when WWW_HEALTH_URL is unset and other services are ok', async () => {
    const okStub = await startStubServer(200)
    try {
      process.env.ADMIN_HEALTH_URL = okStub.url
      process.env.OPS_HEALTH_URL = okStub.url
      process.env.STOREFRONT_HEALTH_URL = okStub.url
      const snap = await probeLiveServices()
      expect(snap.probes.comp1.status).toBe('unknown')
      expect(snap.probes.comp1.httpStatus).toBeNull()
      expect(snap.probes.comp1.latencyMs).toBeNull()
      expect(snap.probes.comp2.status).toBe('ok')
      expect(snap.overall).toBe('unknown')
    } finally {
      await okStub.close()
    }
  })

  it('reports overall degraded when a measured probe returns HTTP 503', async () => {
    const okStub = await startStubServer(200)
    const errStub = await startStubServer(503)
    try {
      process.env.ADMIN_HEALTH_URL = okStub.url
      process.env.OPS_HEALTH_URL = errStub.url
      process.env.STOREFRONT_HEALTH_URL = okStub.url
      const snap = await probeLiveServices()
      expect(snap.probes.comp1.status).toBe('unknown')
      expect(snap.probes.comp3.status).toBe('degraded')
      expect(snap.overall).toBe('degraded')
    } finally {
      await Promise.all([okStub.close(), errStub.close()])
    }
  })
})
