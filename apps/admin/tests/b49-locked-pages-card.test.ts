// @vitest-environment happy-dom
// Batch 49: the company profile card says which page a save had to leave alone.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { CompanyProfileCard } from '@/app/settings/profile-brand/company-profile-card'
import en from '@/app/settings/profile-brand/messages.en.json'
import { createInitialCompanyProfileDraft, type ProfileBrandMessages } from '@/app/settings/profile-brand/profile-brand-model'

it('shows the page a colleague is editing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ lockedPages: [{ route: '/', holder: 'Li Wei', saveAgainHelps: true }] })),
  )
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      h(CompanyProfileCard, {
        copy: en as unknown as ProfileBrandMessages,
        draft: createInitialCompanyProfileDraft({ companyName: 'Cobalt', registeredAddress: '1 Port Road' }),
        onDraftChange: () => {},
        onForbiddenDetected: () => {},
        onAnnounce: () => {},
      }),
    ),
  )
  await act(async () => container.querySelector<HTMLButtonElement>('[data-action="save-company-profile"]')?.click())
  expect(container.textContent).toContain('The home page is being edited by Li Wei')
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
