// @vitest-environment happy-dom
// A .woff2 upload must have a WOFF2 header that agrees with the file, not only the four magic bytes.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ reached: 0 }))

vi.mock('@/server/session', () => ({
  currentSession: async () => ({ tenantId: '11111111-1111-4111-8111-111111111111', userId: '22222222-2222-4222-8222-222222222222' }),
}))
vi.mock('@/server/db', () => ({
  getDb: async () => ({
    asTenant: async () => {
      ctx.reached += 1
      return { saved: true }
    },
  }),
}))

/** 48-byte WOFF2 header (no table data needed for the header checks). */
function header(over: { length?: number; numTables?: number; flavor?: number; size?: number } = {}): Buffer {
  const bytes = Buffer.alloc(over.size ?? 64)
  bytes.write('wOF2', 0, 'latin1')
  bytes.writeUInt32BE(over.flavor ?? 0x00010000, 4)
  bytes.writeUInt32BE(over.length ?? bytes.length, 8)
  bytes.writeUInt16BE(over.numTables ?? 10, 12)
  return bytes
}

async function post(bytes: Buffer) {
  const { POST } = await import('@/app/api/company/brand/fonts/route')
  const origin = 'https://merchant.example.test'
  const req = new Request(`${origin}/api/company/brand/fonts`, {
    method: 'POST',
    body: JSON.stringify({
      action: 'upload_woff2',
      fileName: 'brand.woff2',
      byteLength: bytes.length,
      format: 'woff2',
      selfHostedOnly: true,
      contentBase64: bytes.toString('base64'),
    }),
  })
  // happy-dom drops the Origin header from a Request it builds
  Object.defineProperty(req, 'headers', { value: new Headers({ origin, 'content-type': 'application/json' }) })
  return POST(req)
}

describe('brand font upload checks the WOFF2 header', () => {
  it.each([
    ['text after the magic bytes', Buffer.from(`wOF2${'garbage'.repeat(6)}`)],
    ['a file shorter than the header', header({ size: 16 })],
    ['a declared length that is not the file length', header({ length: 4096 })],
    ['no tables', header({ numTables: 0 })],
    ['an absurd table count', header({ numTables: 0xffff })],
    ['an unknown flavor', header({ flavor: 0x67617262 })],
  ])('refuses %s with a reason and stores nothing', async (_name, bytes) => {
    ctx.reached = 0
    const res = await post(bytes)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid_input', reason: 'invalid_woff2_file' })
    expect(ctx.reached).toBe(0)
  })

  it.each([0x00010000, 0x4f54544f, 0x74746366, 0x74727565])('accepts a consistent header with flavor %i', async (flavor) => {
    ctx.reached = 0
    expect((await post(header({ flavor }))).status).toBe(201)
    expect(ctx.reached).toBe(1)
  })

  it.each(['en', 'zh-CN'] as const)('shows why the file was refused (%s)', async (locale) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ code: 'invalid_input', reason: 'invalid_woff2_file' }, { status: 400 })),
    )
    const { buildProfileBrandWorkspaceSummary } = await import('@/app/settings/profile-brand/profile-brand-model')
    const { ProfileBrandWorkbench } = await import('@/app/settings/profile-brand/profile-brand-workbench')
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          { locale, messages: MESSAGES[locale], timeZone: 'UTC' },
          h(ProfileBrandWorkbench, {
            locale,
            workspaceSummary: buildProfileBrandWorkspaceSummary({ rawTenantId: 't', rawUserId: 'u', locale }),
            autoFetch: false,
          }),
        ),
      ),
    )
    const input = host.querySelector<HTMLInputElement>('input[name="brandFontFile"]')
    if (!input) throw new Error('no file input')
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([new Uint8Array(header())], 'brand.woff2')] })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="upload-brand-font"]')?.click())
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(host.querySelector('[data-font-upload-error="true"]')?.textContent).toContain(
      locale === 'en' ? 'not a valid .woff2 font file' : '不是有效的 .woff2 字体文件',
    )
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})
