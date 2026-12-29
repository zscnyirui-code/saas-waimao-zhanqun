// @vitest-environment happy-dom
// A font the server finds too large is said to be too large, with the limit: another try cannot work.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { buildProfileBrandWorkspaceSummary } from '@/app/settings/profile-brand/profile-brand-model'
import { ProfileBrandWorkbench } from '@/app/settings/profile-brand/profile-brand-workbench'

it.each(['en', 'zh-CN'] as const)('names the limit on a 413 (%s)', async (locale) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // a 413 from a proxy in front of the app has no JSON body
  vi.stubGlobal('fetch', async () => new Response('<html>413</html>', { status: 413 }))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const workbench = h(ProfileBrandWorkbench, {
    locale,
    workspaceSummary: buildProfileBrandWorkspaceSummary({ rawTenantId: 't', rawUserId: 'u', locale }),
    autoFetch: false,
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never, workbench)))
  const input = host.querySelector<HTMLInputElement>('input[name="brandFontFile"]')
  if (!input) throw new Error('no file input')
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([new Uint8Array(64)], 'brand.woff2')] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="upload-brand-font"]')?.click())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
  const shown = host.querySelector('[data-font-upload-error="true"]')?.textContent ?? ''
  expect(shown).toContain('5 MB')
  // not the general "did not complete, ready for retry" message: the same file cannot succeed
  expect(shown).not.toMatch(/ready for retry|请稍后重试/)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
