// @vitest-environment happy-dom
// /facts with a loaded ledger: the upload block leads to the page that really stores and reads files, and nothing says "not connected".
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FactsDesktopWorkbench, type MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'

const UPLOAD_PAGE = '/onboarding/resume-import'
const NOT_CONNECTED = /未接入|待接入|暂未连接|尚未接入|not (?:yet )?connected|pending connection|once document extraction connects/i
const SNAPSHOT: MerchantFactsSnapshotView = {
  utcToday: '2031-01-10',
  counts: { pending: 1, confirmed: 0, expired: 0, rejected: 0 },
  items: [
    {
      id: '9b000000-0000-4000-8000-000000000001',
      subjectType: 'COMPANY',
      subjectId: null,
      subjectLabel: null,
      attributeKey: 'employee_count',
      valueDisplay: '40',
      riskLevel: 'LOW',
      status: 'DRAFT',
      effectiveStatus: 'pending',
      effectiveExpired: false,
      validUntil: null,
      updatedAtIso: '2031-01-09T00:00:00.000Z',
    },
  ],
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const mount = (locale: 'zh-CN' | 'en', initialSnapshot: MerchantFactsSnapshotView) =>
  act(async () =>
    root.render(
      h(FactsDesktopWorkbench, {
        locale,
        incotermsTitle: 'Incoterms',
        liveEnabled: true,
        initialSnapshot,
        reviewDetails: { sources: {}, expiringCertificates: 0 },
      }),
    ),
  )
const buttons = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll('button')).filter((b) => b.textContent?.trim() === label)

for (const locale of ['zh-CN', 'en'] as const) {
  const en = locale === 'en'

  it.each([
    ['with facts', SNAPSHOT],
    ['before the first upload', { ...SNAPSHOT, counts: { ...SNAPSHOT.counts, pending: 0 }, items: [] }],
  ])(`${locale}: the intake card opens the real upload page (%s)`, async (_name, snapshot) => {
    await mount(locale, snapshot)
    const card = Array.from(host.querySelectorAll('section')).find((s) => s.querySelector('h2')?.textContent === (en ? 'Document intake' : '资料进件'))
    if (!card) throw new Error('Missing intake card')
    const link = card.querySelector<HTMLAnchorElement>(`a[href="${UPLOAD_PAGE}"]`)
    expect(link, 'link to the upload page in the intake card').not.toBeNull()
    expect(link?.textContent?.trim()).toMatch(en ? /upload|import/i : /上传|导入/)
    expect(card.textContent).not.toMatch(NOT_CONNECTED)
    expect(host.textContent).not.toMatch(NOT_CONNECTED)
  })

  it(`${locale}: the page header does not offer a second upload that only counts local files`, async () => {
    await mount(locale, SNAPSHOT)
    const label = en ? 'Upload / Import files' : '上传 / 导入资料'
    expect(buttons(host, label)).toHaveLength(0)
    expect(
      Array.from(host.querySelectorAll<HTMLAnchorElement>('header a'))
        .find((a) => a.textContent?.trim() === label)
        ?.getAttribute('href'),
    ).toBe(UPLOAD_PAGE)
  })

  it(`${locale}: batch review lists the stored candidate and does not call the feed unconnected`, async () => {
    await mount(locale, SNAPSHOT)
    await act(async () => buttons(host, en ? 'Open batch review' : '查看批量复核')[0]?.click())
    const sheet = document.querySelector('[data-slot="sheet-content"][role="dialog"]')
    expect(sheet?.textContent).toContain('employee_count')
    expect(sheet?.textContent).not.toMatch(NOT_CONNECTED)
  })
}
