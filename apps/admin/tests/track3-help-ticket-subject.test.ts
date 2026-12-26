// @vitest-environment happy-dom
// #35 /help：列表接口只返回进度字段，重载后仍按本人工单的标题显示，不是占位标题。
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { HelpChangelogSupportWorkbench } from '@/app/help/help-workbench'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))

const TICKET = '11111111-2222-4333-8444-555555550101'

afterEach(() => vi.unstubAllGlobals())

it('shows the stored subject for a ticket the list returns without one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        String(url) === '/api/support/tickets' ? { items: [{ id: TICKET, status: 'OPEN', firstResponseDueAt: null, firstRespondedAt: null }] } : { items: [] },
      ),
    ),
  )
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      h(HelpChangelogSupportWorkbench, { locale: 'en', summaries: { [TICKET]: { subject: 'Inquiry form broken', category: 'SITE', priority: 'HIGH' } } }),
    ),
  )
  await vi.waitFor(() => expect(host.textContent).toContain('Inquiry form broken'))
  await act(async () => root.unmount())
})
