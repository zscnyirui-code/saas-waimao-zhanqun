// @vitest-environment happy-dom
// OPS: daily pages that have no menu entry are linked from the menu page they belong to.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OpsShell } from '../src/components/ops-shell'

vi.mock('@/app/login/actions', () => ({ signOutOpsStaffAction: async () => {} }))
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: () => {} }) }))

const main = (current: string, locale: string, staffStatusLabel?: string) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(
    h(OpsShell, { current, locale, title: 'T', skipToContentLabel: 'Skip', languageSwitcher: null, ...(staffStatusLabel ? { staffStatusLabel } : {}) }),
  )
  return [...(host.querySelectorAll('#main a') ?? [])].map((a) => [a.getAttribute('href'), a.textContent])
}

describe('related daily pages on menu pages', () => {
  it.each([
    ['/metering', [['/wallet-metering', 'Wallets and metering']]],
    ['/tenants', [['/tickets', 'All support tickets']]],
    [
      '/trust-safety',
      [
        ['/enforcement', 'Reports and enforcement'],
        ['/appeals', 'Appeals'],
      ],
    ],
  ])('%s links to %j for signed-in staff', (current, expected) => {
    expect(main(current, 'en', 'a@example.test')).toEqual(expected)
  })

  it('uses the chosen language and shows nothing without a staff session', () => {
    expect(main('/trust-safety', 'zh-CN', 'a@example.test')).toEqual([
      ['/enforcement', '举报与处置'],
      ['/appeals', '商户申诉'],
    ])
    expect(main('/trust-safety', 'en')).toEqual([])
    expect(main('/audit', 'en', 'a@example.test')).toEqual([])
  })
})
