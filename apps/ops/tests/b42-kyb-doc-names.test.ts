// Batch 42: every kind of verification document has its own name on the case, in both languages.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KybManualScreening } from '../src/app/kyb/[caseId]/manual-screening'

const KINDS = ['REGISTRATION_CERT', 'LEGAL_REP_ID', 'OWNER_ID', 'ADDRESS_PROOF', 'OWNERSHIP_PROOF', 'OTHER']

describe('b42 document kinds', () => {
  it.each(['en', 'zh-CN'])('names each kind (%s)', (locale) => {
    const documents = KINDS.map((docType, i) => ({ id: `d${i}`, docType, createdAtIso: '2026-12-01T00:00:00.000Z' }))
    const html = renderToStaticMarkup(
      h(KybManualScreening, {
        locale,
        view: {
          access: { state: 'granted', canApprove: false },
          documents,
          caseId: 'c',
          status: 'IN_REVIEW',
          riskLevel: null,
          subjects: [],
          hasOwner: true,
        } as never,
        version: 1,
        lists: {},
        required: [],
        awaitingSecond: false,
      }),
    )
    const names = [...html.matchAll(/(?:Download|下载)(?:<!-- -->)*: (?:<!-- -->)*(.*?)(?:<!-- -->)* · /g)].map((m) => m[1])
    expect(names).toHaveLength(KINDS.length)
    expect(new Set(names).size).toBe(KINDS.length)
  })
})
