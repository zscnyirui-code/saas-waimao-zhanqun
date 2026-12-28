// @vitest-environment happy-dom
// OPS Staff & Access: roles are offered by name, in both languages; the value sent stays the role code.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StaffAdminPanel } from '../src/components/staff/staff-admin-panel'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))

it.each([
  ['en', ['Platform administrator', 'Operations', 'Support', 'Finance', 'Reviewer']],
  ['zh-CN', ['平台管理员', '运营', '客服', '财务', '审核员']],
] as const)('names the roles in %s', async (locale, names) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  await act(async () => root.render(h(StaffAdminPanel, { locale, selfId: 'me', directory: [] })))
  const options = [...host.querySelectorAll<HTMLOptionElement>('select[name="role"] option')]
  expect(options.map((o) => o.textContent)).toEqual(names)
  expect(options.map((o) => o.value)).toEqual(['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT', 'FINANCE_OPS', 'REVIEWER'])
  await act(async () => root.unmount())
})
