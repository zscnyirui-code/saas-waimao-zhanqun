// @vitest-environment happy-dom
// Batch 46: a storage refusal links to a support ticket; a role that may not see sign-in times is not told "never".
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { EvidenceUpload } from '@/app/facts/adjudicate/evidence-upload'
import copy from '@/app/facts/adjudicate/messages.en.json'
import helpEn from '@/app/help/messages.en.json'
import helpZh from '@/app/help/messages.zh-CN.json'
import paymentsEn from '@/app/quotes/payments/[requestId]/messages.en.json'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('links the refusal to a support ticket with the storage subject', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ code: 'validation_failed', reason: 'storage_full', usedBytes: '10737418240', limitBytes: '10737418240' }, { status: 422 }),
  )
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(EvidenceUpload, { locale: 'en', copy: copy as never, disabled: false, onUploaded: async () => {} })))
  const input = host.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['%PDF-1.4'], 'c.pdf', { type: 'application/pdf' })] })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(host.querySelector('[role="alert"] a')?.getAttribute('href')).toBe('/help?topic=storage-limit#help-support-tickets')
  })
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
  expect([(helpEn as { storageLimitSubject?: string }).storageLimitSubject, (helpZh as { storageLimitSubject?: string }).storageLimitSubject]).toEqual([
    'Raise the storage limit',
    '申请增加存储空间',
  ])
})

it('names both roles that may record an offline payment', () => {
  const subtitle = JSON.stringify(paymentsEn)
  expect(subtitle).not.toContain('requires the Finance Specialist role')
  expect(subtitle).toContain('offline reconciliation requires the Workspace Owner or Finance Specialist role')
})
