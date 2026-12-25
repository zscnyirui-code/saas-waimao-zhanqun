// @vitest-environment happy-dom
// Approve & Send with no reply written must not mail the buyer's own message back to them.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { InquiryStudioWorkbench } from '@/app/inquiries/studio/inquiry-studio-workbench'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

it('opens the editor and sends nothing while the reply body is empty', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const id = '11111111-1111-4111-8111-111111111111'
  await act(async () =>
    root.render(
      h(InquiryStudioWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialSnapshot: {
          actorRole: 'owner',
          initialSelectedInquiryId: id,
          inquiries: [{ id, buyerName: 'Bob', channel: 'WEB_FORM', status: 'NEW', message: 'Need 500 lamps', receivedAtIso: '2026-12-01T00:00:00Z' }],
        },
      }),
    ),
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button[data-studio-action="approve-send"]')?.click())
  expect(fetchMock).not.toHaveBeenCalled()
  expect(host.querySelector('textarea[data-draft-body="true"]')?.getAttribute('aria-invalid')).toBe('true')

  // Quote drafts need the inquiry to be the member's own: an unassigned one asks the member to claim it.
  fetchMock.mockResolvedValue(new Response('{"code":"forbidden"}', { status: 403 }))
  await act(async () => host.querySelector<HTMLButtonElement>('button[data-studio-action="create-quote"]')?.click())
  expect(host.textContent).toContain('Claim this inquiry first: only its assignee can create the quote.')
  await act(async () => root.unmount())
})
