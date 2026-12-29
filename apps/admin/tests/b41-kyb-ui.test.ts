// Batch 41: the form starts from what was filed, and a requested document has its own short form.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import zh from '../src/app/settings/verification/messages.zh-CN.json'
import { SupplementDocumentPanel } from '../src/app/settings/verification/supplement-document-panel'
import { VerificationSubmissionPanel } from '../src/app/settings/verification/verification-submission-panel'

describe('batch 41 supplement forms', () => {
  it('fills the company form from what was filed, without the file or the declaration', () => {
    const html = renderToStaticMarkup(
      createElement(VerificationSubmissionPanel, {
        copy: zh.submission,
        mode: 'supplement',
        filed: {
          legalName: 'Acme Lighting Sdn Bhd',
          countryRegion: 'MY',
          registrationNumber: '202601000001',
          legalRepresentative: 'Lee',
          registeredAddress: 'Street 1',
          ubos: [{ fullName: 'Owner One', nationality: 'MY', residenceCountry: 'MY', sharePct: '100', isController: true }],
          documents: [],
        },
      }),
    )
    for (const value of ['Acme Lighting Sdn Bhd', '202601000001', 'Street 1', 'Owner One']) expect(html).toContain(value)
    expect(html).not.toMatch(/type="checkbox"[^>]*id="[^"]*uboDeclaration"[^>]*checked/)
  })

  it('has one file field for each requested item, each taking several files', () => {
    const html = renderToStaticMarkup(
      createElement(SupplementDocumentPanel, {
        copy: zh.submission.documentOnly,
        itemLabels: zh.branches.kybmore.items,
        requestedItems: ['ADDRESS_UTILITY_STATEMENT', 'AUTHORIZED_SIGNATORY_LETTER'],
        onFiled: () => {},
      }),
    )
    expect(html.match(/type="file"[^>]*multiple=""/g)).toHaveLength(2)
    expect(html).toContain(zh.branches.kybmore.items.ADDRESS_UTILITY_STATEMENT)
    expect(html).toContain(zh.branches.kybmore.items.AUTHORIZED_SIGNATORY_LETTER)
    expect(html).not.toContain('<select')
  })

  it('asks what the file is when nothing was itemised', () => {
    const html = renderToStaticMarkup(
      createElement(SupplementDocumentPanel, { copy: zh.submission.documentOnly, itemLabels: {}, requestedItems: [], onFiled: () => {} }),
    )
    expect(html).toContain('<select')
  })
})
