import { describe, expect, expectTypeOf, it } from 'vitest'
import { createMediaStudioAndOpsPanoramaSuite } from '../src/index.ts'

describe('G3 reports preserve the distinction between missing and zero clicks', () => {
  it('preserves a missing LinkedIn measurement and explains the data gap', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const report = suite.buildCrossPlatformSocialReport({
      stats: [{ platform: 'linkedin', posts: 8, clicks: null, inquiries: 2 }],
    })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]).toMatchObject({ platform: 'linkedin', posts: 8, clicks: null, inquiries: 2 })
    expect(report.rows[0]?.apiMetricGapNote).toMatch(/click|点击/i)
  })

  it('does not treat a measured zero or positive count as missing', () => {
    const suite = createMediaStudioAndOpsPanoramaSuite()
    const report = suite.buildCrossPlatformSocialReport({
      stats: [
        { platform: 'linkedin', posts: 3, clicks: 0, inquiries: 0 },
        { platform: 'linkedin', posts: 4, clicks: 12, inquiries: 2 },
      ],
    })
    expectTypeOf<(typeof report.rows)[number]['clicks']>().toEqualTypeOf<number>()
    expect(report.rows.map(({ clicks, apiMetricGapNote }) => ({ clicks, apiMetricGapNote }))).toEqual([
      { clicks: 0, apiMetricGapNote: null },
      { clicks: 12, apiMetricGapNote: null },
    ])
  })

  it.each(['x', 'tiktok'] as const)(
    'keeps the existing attribution warning and also reports missing clicks for %s',
    (platform) => {
      const suite = createMediaStudioAndOpsPanoramaSuite()
      const known = suite.buildCrossPlatformSocialReport({
        stats: [{ platform, posts: 2, clicks: 0, inquiries: 0 }],
      }).rows[0]
      const missing = suite.buildCrossPlatformSocialReport({
        stats: [{ platform, posts: 2, clicks: null, inquiries: 0 }],
      }).rows[0]
      const attribution = known?.apiMetricGapNote
      if (!attribution) throw new Error('existing platform attribution warning is missing')
      expect(missing?.clicks).toBeNull()
      expect(missing?.apiMetricGapNote).toContain(attribution)
      expect(missing?.apiMetricGapNote).not.toBe(attribution)
    },
  )
})
