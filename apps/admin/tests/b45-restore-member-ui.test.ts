// @vitest-environment happy-dom
// Batch 45: "Restore access" on a removed member, and words that point to it instead of a new invitation.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MembersWorkbench } from '@/app/settings/members/members-workbench'
import securityEn from '@/app/settings/security/messages.en.json'
import securityZh from '@/app/settings/security/messages.zh-CN.json'
import { ToastProvider } from '@/components/ui/toast-viewport'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, refresh() {}, replace() {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const member = (n: number, role: string, status: string, isCurrentUser = false) => ({
  id: id(n),
  name: `M${n}`,
  email: `m${n}@x.example`,
  role,
  status,
  isCurrentUser,
  version: 3,
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
async function mount(actorRole: string, props: Record<string, unknown>, locale: 'en' | 'zh-CN' = 'en') {
  const posted: { url: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posted.push({ url: String(url), body: JSON.parse(String(init.body)) })
      return Response.json({ restored: true })
    }
    const members = [
      member(1, 'OWNER', 'ACTIVE', actorRole === 'OWNER'),
      member(2, 'SALES', 'SUSPENDED'),
      member(3, actorRole, 'ACTIVE', actorRole !== 'OWNER'),
    ]
    return Response.json({ actorRole, seatLimit: 10, activeSeats: 2, members, invites: [] })
  })
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root?.render(h(ToastProvider, null, h(MembersWorkbench, { locale, ...props } as never))))
  await settle()
  return { host, posted }
}
const press = async (selector: string) => {
  const button = document.querySelector<HTMLElement>(selector)
  expect(button, selector).not.toBeNull()
  await act(async () => button?.click())
  await settle()
}
const type = async (element: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('restore access', () => {
  it.each(['OWNER', 'ADMIN'])('%s restores a removed member with a chosen role', async (actor) => {
    const { host, posted } = await mount(actor, {})
    expect(host.querySelectorAll('[data-action="restore-member"]')).toHaveLength(1)
    await press('[data-action="restore-member"]')
    const select = document.querySelector<HTMLSelectElement>('[data-restore-role]')
    expect(select?.value).toBe('SALES')
    await press('[data-action="confirm-restore"]')
    expect(posted).toEqual([{ url: `/api/team/members/${id(2)}/restore`, body: { role: 'sales', expectedVersion: 3 } }])
  })

  it('asks for the two-factor code of an account that has it', async () => {
    const { posted } = await mount('OWNER', { stepUpRequired: true })
    await press('[data-action="restore-member"]')
    await press('[data-action="confirm-restore"]')
    expect(posted).toEqual([])
    const code = document.querySelector<HTMLInputElement>('[data-stepup-code-input]')
    expect(code?.getAttribute('aria-invalid')).toBe('true')
    await type(code as HTMLInputElement, '123456')
    await press('[data-action="confirm-restore"]')
    expect(posted[0]?.body).toMatchObject({ stepUpCode: '123456' })
  })

  it('is what an invitation to that address points to', async () => {
    for (const [locale, words] of [
      ['en', 'Restore access'],
      ['zh-CN', '恢复访问'],
    ] as const) {
      const { posted } = await mount('OWNER', {}, locale)
      await press('[data-action="open-invite-dialog"]')
      await type(document.querySelector<HTMLInputElement>('input[type="email"]') as HTMLInputElement, 'm2@x.example')
      await press('[data-action="submit-invite"]')
      expect(document.querySelector('[data-slot="invite-email-error"]')?.textContent).toContain(words)
      expect(posted).toEqual([])
      expect((locale === 'en' ? securityEn : securityZh).memberRevocation.confirmConsequenceImmediateInvalidation).toContain(words)
      await act(async () => root?.unmount())
      root = null
      document.body.innerHTML = ''
    }
  })
})
