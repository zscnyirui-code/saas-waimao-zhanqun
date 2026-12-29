import { describe, expect, it } from 'vitest'
import { addChatwootWidget, CHATWOOT_BOOTSTRAP_PATH, CHATWOOT_BOOTSTRAP_SCRIPT, chatwootOrigin, lookupChatwootWebsiteToken } from '../src/chatwoot-widget.ts'
import { cspWithChatwoot, SECURITY_HEADERS } from '../src/http.ts'

const BASE = 'https://chat.example.test'
const TOKEN = 'website-token-for-test'
const PAGE = '<html><body><div data-buyer-chat-widget="true"></div></body></html>'

describe('Chatwoot widget injection', () => {
  it('injects the same-origin bootstrap with data attributes and hides the builtin widget', () => {
    const out = addChatwootWidget(PAGE, BASE, TOKEN)
    expect(out).toContain(`src="${CHATWOOT_BOOTSTRAP_PATH}"`)
    expect(out).toContain(`data-chatwoot-base="${BASE}"`)
    expect(out).toContain(`data-chatwoot-token="${TOKEN}"`)
    expect(out).toContain('[data-buyer-chat-widget]{display:none!important}')
    expect(out.indexOf(CHATWOOT_BOOTSTRAP_PATH)).toBeLessThan(out.indexOf('</body>'))
  })

  it('does not inject twice, without a token, or with a bad base URL', () => {
    const once = addChatwootWidget(PAGE, BASE, TOKEN)
    expect(addChatwootWidget(once, BASE, TOKEN)).toBe(once)
    expect(addChatwootWidget(PAGE, BASE, '  ')).toBe(PAGE)
    expect(addChatwootWidget(PAGE, 'javascript:alert(1)', TOKEN)).toBe(PAGE)
    expect(addChatwootWidget(PAGE, 'https://user:pass@chat.example.test', TOKEN)).toBe(PAGE)
  })

  it('escapes attribute values', () => {
    const out = addChatwootWidget(PAGE, BASE, 'a"><script>alert(1)</script>')
    expect(out).not.toContain('"><script>')
    expect(out).toContain('&quot;')
  })

  it('bootstrap loads the SDK from the base URL and runs it with the token', () => {
    expect(CHATWOOT_BOOTSTRAP_SCRIPT).toContain('/packs/js/sdk.js')
    expect(CHATWOOT_BOOTSTRAP_SCRIPT).toContain('chatwootSDK.run')
    expect(CHATWOOT_BOOTSTRAP_SCRIPT).toContain('data-chatwoot-token')
  })

  it('chatwootOrigin accepts only clean http(s) origins', () => {
    expect(chatwootOrigin('https://chat.example.test/')).toBe(BASE)
    expect(chatwootOrigin('')).toBeNull()
    expect(chatwootOrigin(undefined)).toBeNull()
    expect(chatwootOrigin('ftp://chat.example.test')).toBeNull()
  })
})

describe('Chatwoot CSP', () => {
  it('adds the chat origin to script/frame/connect and wss to connect, keeping existing policy', () => {
    const csp = cspWithChatwoot(SECURITY_HEADERS['content-security-policy'] ?? '', BASE)
    expect(csp).toMatch(/script-src[^;]*'self'[^;]*https:\/\/chat\.example\.test/)
    expect(csp).toMatch(/frame-src[^;]*https:\/\/challenges\.cloudflare\.com[^;]*https:\/\/chat\.example\.test/)
    expect(csp).toMatch(/connect-src[^;]*https:\/\/chat\.example\.test[^;]*wss:\/\/chat\.example\.test/)
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('leaves the CSP unchanged when unconfigured or invalid, and does not duplicate sources', () => {
    const base = SECURITY_HEADERS['content-security-policy'] ?? ''
    expect(cspWithChatwoot(base, undefined)).toBe(base)
    expect(cspWithChatwoot(base, 'not a url')).toBe(base)
    const once = cspWithChatwoot(base, BASE)
    expect(cspWithChatwoot(once, BASE)).toBe(once)
  })
})

describe('Chatwoot token lookup', () => {
  const dbReturning = (rows: { chatwoot_website_token: string | null }[]) => ({
    asPublic: async (_ctx: { tenantId: string }, fn: (tx: never) => Promise<unknown>) => fn({ query: async () => ({ rows }) } as never),
  })

  it('returns the token for a provisioned, enabled tenant', async () => {
    await expect(lookupChatwootWebsiteToken(dbReturning([{ chatwoot_website_token: TOKEN }]) as never, 't1')).resolves.toBe(TOKEN)
  })

  it('returns null when the tenant has no provisioned row', async () => {
    await expect(lookupChatwootWebsiteToken(dbReturning([]) as never, 't1')).resolves.toBeNull()
    await expect(lookupChatwootWebsiteToken(dbReturning([{ chatwoot_website_token: null }]) as never, 't1')).resolves.toBeNull()
  })

  it('returns null instead of throwing on a database problem', async () => {
    const broken = {
      asPublic: async () => {
        throw new Error('no such column')
      },
    }
    await expect(lookupChatwootWebsiteToken(broken as never, 't1')).resolves.toBeNull()
  })
})
