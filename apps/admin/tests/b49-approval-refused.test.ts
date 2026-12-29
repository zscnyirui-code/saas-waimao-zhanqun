// @vitest-environment happy-dom
// Batch 49: a refused approval says why, instead of "still pending, try again".
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutomationApprovalsWorkbench } from '@/app/automation/approvals/automation-approvals-workbench'
import en from '@/app/automation/approvals/messages.en.json'
import zhCN from '@/app/automation/approvals/messages.zh-CN.json'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))
afterEach(() => vi.unstubAllGlobals())

const quote = {
  href: '/quotes/editor/q1',
  number: null,
  buyer: 'Kern',
  lines: [],
  lineCount: 1,
  total: '$1.00',
  term: null,
  validUntil: null,
  expired: false,
  replaces: null,
  freight: null,
  leadTime: null,
  notes: null,
  paymentTerms: null,
}
const waiting = { approvals: [{ id: 'a1', title: 'Quote approval', category: 'QUOTE_FOLLOW_UP', riskTier: 'MEDIUM', status: 'PENDING', quote }] }

describe('batch 49: a refused quote approval', () => {
  it.each([
    ['en', en, 409, { code: 'conflict' }, 'changed', 2],
    ['zh-CN', zhCN, 409, { code: 'conflict' }, 'changed', 2],
    ['en', en, 422, { code: 'validation_failed', reason: 'expired_validity' }, 'expiredValidity', 1],
  ] as const)('%s %s says so', async (locale, copy, status, body, key, loads) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    let listed = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') return Response.json(body, { status })
        if (url.includes('/workflows/runs')) listed += 1
        return Response.json(url.includes('/workflows/runs') ? (listed > 1 ? { approvals: [] } : waiting) : { grants: [] })
      }),
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => root.render(h(AutomationApprovalsWorkbench, { locale })))
    await act(async () => container.querySelector<HTMLButtonElement>('[data-approval-action="open-approve"]')?.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-approval-dialog-action="confirm"]')?.click())
    expect(container.textContent).toContain(copy.dialog[key])
    expect(container.textContent).not.toContain(copy.dialog.submitFailedError)
    expect(listed).toBe(loads)
    await act(async () => root.unmount())
    container.remove()
  })
})
