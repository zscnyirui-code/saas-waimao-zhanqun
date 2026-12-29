// @vitest-environment happy-dom
// Batch 47: the phone (simple mode) picker says a picture is not approved for the website yet, with the way to approve it
// for a role that may.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SimpleMode } from '@/app/editor/simple-mode'

const assetId = '11111111-2222-4333-8444-555555555555'
const page = {
  root: { props: { title: 't', description: 'd' } },
  content: [{ type: 'Hero', props: { id: 'home-hero', _v: 1, headline: 'x', media: { kind: 'image', image: { assetId, alt: '' } }, align: 'start' } }],
}

async function picker(canApprove: boolean, publicReady = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => {
    // biome-ignore-start lint/correctness/noChildrenProp: createElement's types require the provider's children prop
    root.render(
      h(NextIntlClientProvider, {
        locale: 'en',
        messages: MESSAGES.en,
        timeZone: 'UTC',
        children: h(SimpleMode, {
          page: page as never,
          locale: 'en',
          requiredBlockIds: [],
          onChange: () => {},
          mediaAssets: [{ assetId, label: 'lamp.png', origin: 'UPLOADED', publicReady, canApprove }],
        }),
      }),
    )
    // biome-ignore-end lint/correctness/noChildrenProp: createElement's types require the provider's children prop
  })
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-controls="edit-home-hero"]')?.click())
  const seen = { text: host.textContent ?? '', link: host.querySelector('a[href^="/assets/photo/"]')?.getAttribute('href') ?? null }
  act(() => root.unmount())
  host.remove()
  return seen
}

it('says so in the list and under it, and links to the picture page only for a role that may approve', async () => {
  const may = await picker(true)
  expect(may.text).toContain('Not approved for the website yet')
  expect(may.link).toBe(`/assets/photo/${assetId.replaceAll('-', '')}`)
  const mayNot = await picker(false)
  expect(mayNot.text).toContain('Ask someone who manages products')
  expect(mayNot.link).toBeNull()
  const approved = await picker(true, true)
  expect(approved.text).not.toContain('Not approved')
  expect(approved.text).toContain('Allowed')
})
