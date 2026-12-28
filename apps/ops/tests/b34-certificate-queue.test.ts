// @vitest-environment happy-dom
// Batch 34: what a staff member sees in the certificate queue, and what survives a refresh of the list.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { CertificateCheckQueue } from '@/app/kyb/certificates/queue'
import type { OpsCertificateCheck } from '@/server/ops-certificate-checks'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

const item: OpsCertificateCheck = {
  ref: 'a'.repeat(32),
  version: '1',
  merchant: 'Own Works',
  schemeCode: 'CE',
  number: 'CE-1',
  standard: null,
  issuer: null,
  models: [],
  holderName: 'Holder Group',
  holderIsSelf: false,
  validFrom: null,
  validUntil: null,
  ended: false,
  fileName: 'a.pdf',
  fileScanned: true,
  letterName: 'letter.pdf',
  letterScanned: false,
  facts: [{ name: 'CE', value: 'yes', product: 'High bay · HB-9' }],
}

describe('the certificate queue', () => {
  it('shows a photographed certificate beside the details on request, and offers a PDF in its own tab', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(h(CertificateCheckQueue, { locale: 'en', items: [{ ...item, fileName: 'scan.JPG', letterName: null }] })))
    // nothing is opened, and so audited, until the staff member asks
    expect(host.querySelector('img')).toBeNull()
    const show = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show the file here')
    await act(async () => show?.click())
    expect(host.querySelector('img')?.getAttribute('src')).toBe(`/api/ops/certificate-checks/${item.ref}/file?which=certificate&view=1`)
    expect(host.querySelector('a[download]')).toBeTruthy()
    await act(async () => root.render(h(CertificateCheckQueue, { locale: 'en', items: [{ ...item, ref: 'b'.repeat(32), letterName: null }] })))
    expect(host.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(`/api/ops/certificate-checks/${'b'.repeat(32)}/file?which=certificate&view=1`)
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  it('shows the linked facts, holds a pass for an unscanned letter and keeps the typed reason when the record changes', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const show = (items: OpsCertificateCheck[]) => act(async () => root.render(h(CertificateCheckQueue, { locale: 'en', items })))
    await show([item])
    expect(host.querySelector('[data-certificate-facts]')?.textContent).toContain('CE: yes (High bay · HB-9)')
    const pass = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Mark checked')
    expect(pass?.disabled).toBe(true)
    expect(host.textContent).toContain('The authorization letter has not passed the virus scan')

    const reason = host.querySelector('textarea') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'The number differs')
      reason.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await show([{ ...item, version: '2' }])
    expect(host.querySelector('textarea')?.value).toBe('The number differs')
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
})
