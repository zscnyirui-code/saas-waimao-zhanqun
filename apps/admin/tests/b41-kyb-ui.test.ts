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

  it('preselects the kind of document the reviewers asked for', () => {
    const html = renderToStaticMarkup(
      createElement(SupplementDocumentPanel, {
        copy: zh.submission.documentOnly,
        requestedItems: ['ADDRESS_UTILITY_STATEMENT'],
        onFiled: () => {},
      }),
    )
    expect(html).toContain('<option value="ADDRESS_PROOF" selected="">')
  })
})
