// @vitest-environment happy-dom
// Batch 40: the KYB page no longer points at a list it does not have, and says about certificates what the server can do.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

import { KybWorkbench } from '@/app/settings/kyb/kyb-workbench'
import en from '@/app/settings/kyb/messages.en.json'
import zh from '@/app/settings/kyb/messages.zh-CN.json'
import { certificateStatement } from '@/lib/certificate-service'

describe('b40: what a workspace with nothing submitted is told', () => {
  it('names the link that is on the page', () => {
    for (const copy of [zh, en]) {
      expect(copy.matrix.phases.NOT_SUBMITTED.summary).toContain(copy.degraded.submitLink)
      expect(copy.matrix.phases.NOT_SUBMITTED.summary).not.toMatch(/清单|checklist/)
    }
  })
})

describe('b40: certificates after approval', () => {
  it.each([false, true])('follows the certificate setting of the server (connected: %s)', async (certificateService) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.stubGlobal('fetch', async () =>
      Response.json({
        case: { status: 'APPROVED', reviewRound: 1, appealUsed: false, nextReviewAt: null },
        trustLevel: 'T1',
      }),
    )
    for (const locale of ['zh-CN', 'en'] as const) {
      const host = document.createElement('div')
      const root = createRoot(host)
      await act(async () => root.render(h(KybWorkbench, { locale, certificateService } as never)))
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(host.textContent).toContain(certificateStatement(certificateService, locale))
      if (!certificateService) expect(host.textContent).not.toMatch(/自动签发证书|provision TLS/)
      await act(async () => root.unmount())
    }
    vi.unstubAllGlobals()
  })
})
