// @vitest-environment happy-dom
// Batch 44: removal within reach on the members page, removed members read so, the free-limit request opens a ticket,
// the company card says where the contact is edited, and the brand page does not promise a review.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import brandEn from '@/app/content/brand/messages/brand.en.json'
import brandZh from '@/app/content/brand/messages/brand.zh-CN.json'
import { HelpChangelogSupportWorkbench } from '@/app/help/help-workbench'
import { MembersWorkbench } from '@/app/settings/members/members-workbench'
import { MemberSessionRevocationPanel } from '@/app/settings/security/member-revocation-panel'
import securityEn from '@/app/settings/security/messages.en.json'
import { toShortOffboardRef } from '@/app/team/member-offboard/member-offboard-model'
import { MemberOffboardWorkbench } from '@/app/team/member-offboard/member-offboard-workbench'
import { OpsSettingsWorkbench } from '@/components/desktop/ops-settings-workbench'
import { ToastProvider } from '@/components/ui/toast-viewport'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, refresh() {}, replace() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

let root: Root
let host: HTMLDivElement
async function mount(element: ReactNode) {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(h(ToastProvider, null, element)))
}
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  vi.unstubAllGlobals()
})

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const member = (n: number, role: string, status: string, isCurrentUser = false) => ({
  id: id(n),
  name: `M${n}`,
  email: `m${n}@x.example`,
  role,
  status,
  isCurrentUser,
})

describe('b44 members and limits', () => {
  it('offers removal on the members page and calls removed members removed', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        actorRole: 'OWNER',
        seatLimit: 2,
        activeSeats: 2,
        members: [member(1, 'OWNER', 'ACTIVE', true), member(2, 'SALES', 'ACTIVE'), member(3, 'SALES', 'SUSPENDED')],
        invites: [],
      }),
    )
    await mount(h(MembersWorkbench, { locale: 'en' }))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelectorAll('[data-slot="member-row"]')).toHaveLength(3)
    })
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[data-action="remove-member-link"]')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`/team/member-offboard?member=${toShortOffboardRef(id(2), 'MBR')}`])
    expect(host.innerHTML).not.toContain(id(2))
    expect(host.textContent).toContain('Removed')
    expect(host.textContent).not.toContain('Suspended')
    expect(host.querySelector('[data-slot="seat-cap-banner"] a')?.getAttribute('href')).toBe('/help?topic=member-limit#help-support-tickets')
  })

  it('sends an admin to the removal they are allowed to use, with that person selected', async () => {
    const members = [member(1, 'OWNER', 'ACTIVE'), member(2, 'SALES', 'ACTIVE'), member(4, 'ADMIN', 'ACTIVE', true)]
    vi.stubGlobal('fetch', async () => Response.json({ actorRole: 'ADMIN', seatLimit: 5, activeSeats: 3, members, invites: [] }))
    await mount(h(MembersWorkbench, { locale: 'en' }))
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(host.querySelectorAll('[data-slot="member-row"]')).toHaveLength(3)
    })
    const links = [...host.querySelectorAll<HTMLAnchorElement>('a[data-action="remove-member-link"]')]
    // never the owner, never oneself
    expect(links.map((a) => a.getAttribute('href'))).toEqual([`/settings/security?member=${toShortOffboardRef(id(2), 'MBR')}`])
    expect(host.innerHTML).not.toContain(id(2))
  })

  it('selects that person in the removal panel', async () => {
    history.replaceState(null, '', `/settings/security?member=${toShortOffboardRef(id(2), 'MBR')}`)
    const row = (n: number) => ({
      code: `MBR-00000${n}`,
      targetId: id(n),
      name: `M${n}`,
      email: `m${n}@x.example`,
      role: 'SALES' as const,
      status: 'ACTIVE' as const,
      lastLoginAt: null,
      isCurrentUser: false,
    })
    await mount(
      h(MemberSessionRevocationPanel, {
        locale: 'en',
        copy: securityEn as never,
        backendConnected: true,
        permissionDenied: false,
        actorRole: 'ADMIN',
        members: [row(5), row(2)],
        loading: false,
        loadError: false,
        removedReceipt: null,
        onDismissReceipt: () => {},
        onRetry: () => {},
        onRemoveMember: async () => {},
      }),
    )
    expect(document.activeElement?.textContent).toBe(`${securityEn.memberRevocation.removeMemberButton} M2`)
    expect(host.querySelector('[data-selected="true"]')?.getAttribute('data-member-code')).toBe('MBR-000002')
    history.replaceState(null, '', '/')
  })

  it('offers no removal for a member already removed', async () => {
    const row = (n: number, status: 'ACTIVE' | 'SUSPENDED') => ({
      code: `MBR-00000${n}`,
      targetId: id(n),
      name: `M${n}`,
      email: `m${n}@x.example`,
      role: 'SALES' as const,
      status,
      lastLoginAt: null,
      isCurrentUser: false,
    })
    await mount(
      h(MemberSessionRevocationPanel, {
        locale: 'en',
        copy: securityEn as never,
        backendConnected: true,
        permissionDenied: false,
        actorRole: 'OWNER',
        members: [row(2, 'ACTIVE'), row(3, 'SUSPENDED')],
        loading: false,
        loadError: false,
        removedReceipt: null,
        onDismissReceipt: () => {},
        onRetry: () => {},
        onRemoveMember: async () => {},
      }),
    )
    const rows = [...host.querySelectorAll('[data-slot="removable-member-row"]')]
    expect(rows.map((r) => r.querySelector('button[data-action="remove-member"]') !== null)).toEqual([true, false])
    expect(rows[1]?.textContent).toContain('Removed')
    expect(host.textContent).not.toContain('Suspended')
    expect(host.textContent).toContain(`${securityEn.memberRevocation.activeCountBadge}: 1`)
  })

  it('opens the removal flow on the member picked on the members page', async () => {
    const asked: string[] = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      asked.push(String(input))
      return Response.json({ items: [] })
    })
    await mount(
      h(MemberOffboardWorkbench, {
        locale: 'en',
        autoFetch: false,
        initialMemberId: toShortOffboardRef(id(2), 'MBR'),
        initialSnapshot: {
          actorRole: 'OWNER',
          actorMemberId: id(1),
          workspaceId: id(9),
          members: [1, 2].map((n) => ({
            id: id(n),
            displayName: `M${n}`,
            email: `m${n}@x.example`,
            role: n === 1 ? 'owner' : 'sales',
            status: 'active',
            version: 1,
            workspaceId: id(9),
            openInquiryCount: 0,
            isCurrentUser: n === 1,
          })),
        },
      }),
    )
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(asked.some((url) => url.includes(id(2)) && url.includes('open-work'))).toBe(true)
    })
  })

  it('says on the company card where contact and phone are edited', async () => {
    await mount(
      h(OpsSettingsWorkbench, {
        locale: 'en',
        title: 'Settings',
        changelogSlot: null,
        logoPreflightSlot: null,
        verificationScope: 'x',
        overview: { company: { markets: [], products: [] }, members: null } as never,
      }),
    )
    expect(host.querySelector('a[data-action="edit-public-contact"]')?.getAttribute('href')).toBe('/content/brand')
  })

  it('fills in the topic of the limit request', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }))
    await mount(h(HelpChangelogSupportWorkbench, { locale: 'en', initialTicketSubject: 'Raise the member limit' }))
    expect([...host.querySelectorAll('input')].map((i) => i.value)).toContain('Raise the member limit')
  })

  it('does not promise a review of brand changes', () => {
    expect(`${brandEn.formSection.submitAction} ${brandEn.review.heading} ${brandEn.review.idleTitle} ${brandEn.review.idleBody}`).not.toMatch(
      /\breview|submi/i,
    )
    expect(`${brandZh.formSection.submitAction}${brandZh.review.heading}${brandZh.review.idleTitle}${brandZh.review.idleBody}`).not.toMatch(/复核|提交/)
  })
})
