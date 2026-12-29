// Batch 47: Next keeps a header set by next.config.ts over the one a route answers with, so what the preview route
// needs has to be in the config too. A test that calls the route alone cannot see this.
import { expect, it } from 'vitest'
import config from '../next.config'
import { PREVIEW_SANDBOX } from '../src/lib/preview-sandbox'

it('sends the preview sandbox from the config, and shadows none of the other headers of the route', async () => {
  const rules = (await config.headers?.()) ?? []
  const sent = new Map<string, string>()
  // later entries override the same header
  for (const rule of rules) if (rule.source === '/:path*' || rule.source === '/api/preview/:path*') for (const h of rule.headers) sent.set(h.key, h.value)
  expect(sent.get('Content-Security-Policy')?.startsWith(`${PREVIEW_SANDBOX}; `)).toBe(true)
  expect(PREVIEW_SANDBOX).toBe('sandbox allow-scripts allow-downloads')
  expect(sent.get('Content-Security-Policy')).not.toContain('allow-same-origin')
  for (const own of ['Cache-Control', 'Content-Type', 'Content-Disposition', 'X-Robots-Tag', 'Access-Control-Allow-Origin'])
    expect(sent.has(own), own).toBe(false)
})
