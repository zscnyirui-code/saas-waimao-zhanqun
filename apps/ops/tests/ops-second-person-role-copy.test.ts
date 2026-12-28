// OPS: a role that cannot approve is told who can, not sent to a section or button that is not on its page.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createDefaultKybReviewSnapshot } from '../src/app/kyb/kyb-review-model'
import { KybReviewWorkbench } from '../src/app/kyb/kyb-review-workbench'
import { ReviewGate } from '../src/components/review-gate/review-gate'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => '/kyb' }))

const kyb = (locale: 'en' | 'zh-CN', role: string) => {
  const snapshot = createDefaultKybReviewSnapshot({ currentRole: role })
  return renderToStaticMarkup(
    h(KybReviewWorkbench, {
      locale,
      activeCaseParam: snapshot.cases[0]?.caseShortRef ?? '',
      currentStaffId: 'staff',
      currentStaffRole: role,
      serverMode: true,
      initialSnapshot: snapshot,
    }),
  )
}
const gate = (locale: 'en' | 'zh-CN', canDecide: boolean) =>
  renderToStaticMarkup(h(ReviewGate, { locale, tenantId: 'TNT-ABC123', currentStaffId: 'staff', persistedOnly: true, isLiveConnected: true, canDecide }))

describe('business verification for a role that cannot decide', () => {
  it('names the roles that can', () => {
    const en = kyb('en', 'OPS_READONLY')
    expect(en).toContain('A platform administrator or operations staff member opens the certificate and records the screening')
    expect(en).not.toContain('certificate check above the queue')
    expect(en).not.toContain('screening section above')
    const zh = kyb('zh-CN', 'OPS_READONLY')
    expect(zh).toContain('由平台管理员或运营角色的员工打开证明文件并记录筛查')
    expect(zh).not.toContain('队列上方')
    expect(zh).not.toContain('上方的筛查区')
  })

  it('keeps the pointer to the section for a role that has it', () => {
    expect(kyb('en', 'OPS_RISK')).toContain('certificate check above the queue')
  })
})

describe('freeze approval for a role that cannot request one', () => {
  it('names the roles that can instead of pointing at a missing button', () => {
    expect(gate('en', false)).toContain('A platform administrator, operations or reviewer staff member requests it')
    expect(gate('en', false)).not.toContain('freeze button above')
    expect(gate('zh-CN', false)).toContain('由平台管理员、运营或审核员发起')
    expect(gate('zh-CN', false)).not.toContain('上方的冻结按钮')
    expect(gate('en', true)).toContain('freeze button above')
  })
})
