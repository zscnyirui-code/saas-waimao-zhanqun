// The note a reviewer writes on an appeal is shown to the merchant with the result, so the field says so.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AppealsDecisionWorkbench } from '@/app/appeals/appeals-decision-workbench'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }))

const appeal = {
  id: 'a',
  actionRef: 'ENF-AAAAAA',
  tenantRef: 'TNT-AAAAAA',
  tenantName: 'Synthetic Co',
  kind: 'WARNING',
  policyCode: 'OTHER',
  merchantNotice: 'Remove the listing.',
  status: 'ACTIVE',
  decidedByRef: 'STF-AAAAAA',
  decidedByName: 'One',
  decidedAtIso: '2026-01-01T00:00:00.000Z',
  isSelfDecider: false,
  appealText: 'We hold the licence.',
  submittedAtIso: '2026-01-02T00:00:00.000Z',
  outcome: null,
  reviewedByRef: null,
  reviewedByName: null,
  appealDecidedAtIso: null,
  decisionNote: null,
  canCurrentStaffDecide: true,
}

describe('appeal decision note', () => {
  it('tells the reviewer that the merchant reads it', () => {
    const shown = (locale: string) =>
      renderToStaticMarkup(
        createElement(AppealsDecisionWorkbench, {
          locale,
          snapshot: { canDecide: true, currentStaffRef: 'STF-BBBBBB', currentStaffRole: 'PLATFORM_ADMIN', appeals: [appeal] } as never,
        }),
      )
    expect(shown('en')).toContain('the merchant reads it')
    expect(shown('en')).toContain('do not write internal notes')
    expect(shown('zh-CN')).toContain('商户会看到')
    expect(shown('zh-CN')).toContain('请勿写内部备注')
  })
})
