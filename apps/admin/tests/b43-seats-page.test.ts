// @vitest-environment happy-dom
// Batch 43 seats: open invitations count on the owner's members page, which then says what to do.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { MembersWorkbench } from '@/app/settings/members/members-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => vi.unstubAllGlobals())

it('says the seats are full when open invitations take the rest', async () => {
  const invite = (i: number) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`,
    email: `p${i}@seats.example`,
    role: 'SALES',
    status: 'PENDING',
    createdAt: '2026-12-28T10:00:00.000Z',
    expiresAt: '2099-01-04T10:00:00.000Z',
  })
  vi.stubGlobal('fetch', async () =>
    Response.json({
      actorRole: 'OWNER',
      seatLimit: 3,
      activeSeats: 1,
      members: [{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Owner', email: 'o@seats.example', role: 'OWNER', status: 'ACTIVE' }],
      invites: [invite(1), invite(2)],
    }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const page: ReactNode = h(ToastProvider, null, h(MembersWorkbench, { locale: 'en' }))
  await act(async () => root.render(page))
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('[data-slot="seat-cap-banner"]')?.textContent).toContain('1 active members and 2 open invitations')
  })
  expect(host.querySelector('[data-slot="seat-cap-banner"]')?.textContent).toContain('ask support')
  expect(host.querySelector<HTMLButtonElement>('button[data-action="open-invite-dialog"]')?.disabled).toBe(true)
  await act(async () => root.unmount())
})
