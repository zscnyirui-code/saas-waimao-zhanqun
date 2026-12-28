// B2-09: the Ops queue says before any click that an ended certificate cannot be marked checked.

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))

import { CertificateCheckQueue } from '../src/app/kyb/certificates/queue.tsx'
import type { OpsCertificateCheck } from '../src/server/ops-certificate-checks.ts'

const item: OpsCertificateCheck = {
  ref: '0'.repeat(32),
  version: 'v',
  merchant: 'Lapse Co',
  schemeCode: 'CE',
  number: 'CE-1',
  standard: null,
  issuer: null,
  models: [],
  holderName: 'Lapse Co',
  holderIsSelf: true,
  validFrom: null,
  validUntil: '2020-01-01',
  ended: true,
  fileName: 'ce.pdf',
  fileScanned: true,
  letterName: null,
  letterScanned: false,
  facts: [],
}
const passButton = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? ''

describe('an ended certificate in the check queue', () => {
  it.each([
    ['en', 'Mark checked', 'This certificate has already ended'],
    ['zh-CN', '核对通过', '这张证书已到期'],
  ])('says so on the row and offers no pass (%s)', (locale, label, words) => {
    const html = renderToStaticMarkup(createElement(CertificateCheckQueue, { locale, items: [item] }))
    expect(html).toContain(words)
    expect(passButton(html, label)).toContain('disabled=""')
    const live = renderToStaticMarkup(createElement(CertificateCheckQueue, { locale, items: [{ ...item, ended: false }] }))
    expect(live).not.toContain(words)
    expect(passButton(live, label)).not.toContain('disabled=""')
  })
})
