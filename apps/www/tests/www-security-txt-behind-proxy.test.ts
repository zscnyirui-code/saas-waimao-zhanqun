// security.txt names the public address: behind the proxy the request URL is the address the server listens on.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from '../src/app/.well-known/security.txt/route'

beforeEach(() => vi.stubEnv('WWW_PUBLIC_URL', ''))
afterEach(() => vi.unstubAllEnvs())

const read = async (url: string, headers: Record<string, string> = {}) => (await GET(new Request(url, { headers }))).text()

it.each(['https://127.0.0.1:3200', 'http://127.0.0.1:3200', 'https://localhost:3200'])('behind the proxy (%s) every address is the public one', async (own) => {
  const body = await read(`${own}/.well-known/security.txt`, { host: 'www.example.test', 'x-forwarded-proto': 'https' })
  expect(body).toContain('Contact: https://www.example.test/status#security')
  expect(body).toContain('Canonical: https://www.example.test/.well-known/security.txt')
  expect(body).toContain('Policy: https://www.example.test/legal/aup')
  expect(body).not.toContain('127.0.0.1')
})

it('never names the address the server listens on', async () => {
  for (const headers of [
    {} as Record<string, string>,
    { host: '127.0.0.1:3200', 'x-forwarded-proto': 'https' },
    { host: 'localhost:3200', 'x-forwarded-proto': 'https' },
  ])
    expect(await read('https://127.0.0.1:3200/.well-known/security.txt', headers)).not.toMatch(/127\.0\.0\.1|localhost/)
})

it('the configured public address comes first', async () => {
  vi.stubEnv('WWW_PUBLIC_URL', 'https://configured.example.test')
  const body = await read('https://127.0.0.1:3200/.well-known/security.txt', { host: 'www.example.test', 'x-forwarded-proto': 'https' })
  expect(body).toContain('Contact: https://configured.example.test/status#security')
})

it('a host sent by the visitor changes nothing', async () => {
  const headers = { host: 'www.example.test', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'other.example.test' }
  const body = await read('https://127.0.0.1:3200/.well-known/security.txt', headers)
  expect(body).toContain('Contact: https://www.example.test/status#security')
  expect(body).not.toContain('other.example.test')
})
