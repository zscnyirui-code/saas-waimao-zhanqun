// @vitest-environment happy-dom
// The buyer receipt (D1-08) leaves at once: with the server's real answer (no window, no items) the section says so and
// offers no withdrawal, in both languages.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { AutomationGrantsWorkbench } from '@/app/marketing/grants/workbench/automation-grants-workbench'

afterEach(() => vi.unstubAllGlobals())

describe('grants workbench without a first-reply window', () => {
  it.each([
    ['en', 'at once', 'cannot be withdrawn'],
    ['zh-CN', '立即发出', '无法撤回'],
  ] as const)('%s', async (locale, atOnce, noWithdraw) => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url.includes('/workflows/runs')
          ? { runs: [] }
          : {
              access: { actorRole: 'owner', canManageGrants: true, canApproveWorkflows: true },
              grants: [],
              autonomy: {},
              firstReplyWindow: { enabled: false, items: [] },
            },
      ),
    )
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () =>
      root.render(h(AutomationGrantsWorkbench, { locale, workspaceShortRef: 'ORG-1', accountShortRef: 'ACT-1', scopeKey: `k-${locale}`, autoFetch: true })),
    )
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    const section = host.querySelector('[data-section="first-reply-window"]')
    expect(section?.textContent).toContain(atOnce)
    expect(section?.textContent).toContain(noWithdraw)
    expect(section?.querySelector('[data-action="withdraw-first-reply"]')).toBeNull()
    act(() => root.unmount())
    host.remove()
  })
})
