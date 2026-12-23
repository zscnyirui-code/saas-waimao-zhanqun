import { describe, expect, it } from 'vitest'
import { resolveApprovedLegalEdition } from '../src/server/legal-edition'

describe('resolveApprovedLegalEdition', () => {
  it('returns default null version when no version query parameter is provided', () => {
    expect(resolveApprovedLegalEdition('terms', undefined, undefined)).toEqual({ status: 'default', version: null })
    expect(resolveApprovedLegalEdition('privacy', '   ', undefined)).toEqual({ status: 'default', version: null })
  })

  it('rejects malformed versions with not_found', () => {
    expect(resolveApprovedLegalEdition('terms', '../evil', '{"terms":["v1.0"]}')).toEqual({ status: 'not_found' })
    expect(resolveApprovedLegalEdition('terms', '<script>alert(1)</script>', '{"terms":["v1.0"]}')).toEqual({ status: 'not_found' })
  })

  it('rejects invented regex-valid versions with not_found even when allowlist is absent or populated', () => {
    expect(resolveApprovedLegalEdition('terms', 'v999.999', undefined)).toEqual({ status: 'not_found' })
    expect(resolveApprovedLegalEdition('terms', 'v999.999', '{"terms":["2026-12-01"]}')).toEqual({ status: 'not_found' })
    expect(resolveApprovedLegalEdition('privacy', '2026-12-01', '{"terms":["2026-12-01"]}')).toEqual({ status: 'not_found' })
  })

  it('returns exact matched version only when explicitly approved for that slug', () => {
    expect(resolveApprovedLegalEdition('terms', '2026-12-01', '{"terms":["2026-12-01","2026-11-01"]}')).toEqual({
      status: 'matched',
      version: '2026-12-01',
    })
  })
})
