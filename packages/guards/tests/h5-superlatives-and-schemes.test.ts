// H5-05: "best", "number one" and brand comparisons are stopped as the refusal text promises; ordinary wording is not.
// H5-04: links whose scheme is not http, https, mailto or tel are found.
import { describe, expect, it } from 'vitest'
import { findUnsafeSchemeLinks, type OutputIssueCode, scanClaimsAndOutput } from '../src/index.ts'

const hits = (text: string): string[] => {
  const codes: OutputIssueCode[] = ['unsubstantiated_superlative', 'competitor_disparagement']
  return scanClaimsAndOutput({ text, today: '2026-12-26', allowedDomains: ['own.com'] })
    .issues.filter((issue) => codes.includes(issue.code))
    .map((issue) => issue.matched)
}

describe('H5-05 superlatives and brand comparisons', () => {
  it.each([
    'We are the number one LED maker in the world.',
    'We are the number one LED maker.',
    'We are number one.',
    'We are No. 1 in Asia.',
    'The number one choice for hotels.',
    'We make the best panels, better than Philips.',
    'We make the best panels.',
    'We make **the best** panels.',
    'We offer the best quality.',
    'Our panels are the best.',
    'Best LED panel manufacturer for you.',
    'The best LED panels on the market.',
    'Our lamps are brighter than Osram.',
    'Our panels outperform Philips.',
    '我们做最好的面板。',
    '我们是最好的。',
    '我们的质量最好。',
    '本公司是行业第一品牌。',
    '销量第一的LED面板。',
    '我们是最佳供应商。',
    '我们的面板比飞利浦更好。',
    '亮度比Philips更高。',
    '我们的产品胜过欧司朗。',
  ])('reports “%s”', (text) => {
    expect(hits(text)).not.toEqual([])
  })

  it.each([
    'Best regards, Anna',
    'Check the best before date on the carton.',
    'Best wishes for the new year.',
    'Use the number one 1.5 mm cable size for this driver.',
    'Our best-selling size is 600 x 600.',
    'The best way to clean the lens is a soft cloth.',
    'For best results, mount the panel on a flat ceiling.',
    'We will do our best to ship on time.',
    'What is your best price for 20,000 pcs?',
    'We will send you our best offer.',
    'Choose the size that works best for your room.',
    'Step number one: switch off the power.',
    'Visit us at No. 1 Factory Road.',
    'Why LED is better than Halogen',
    'An IP65 rating is better than IP44 outdoors.',
    'Delivery is faster than Monday if you order today.',
    'It costs less than USD 5.',
    '最好在干燥处存放。',
    '第一步：关闭电源。',
    '请在第一时间联系我们。',
    '最好的办法是先量好尺寸。',
    '此尺寸比卤素灯更省电。',
  ])('reports nothing in “%s”', (text) => {
    expect(hits(text)).toEqual([])
  })

  it.each(['better than ', 'we make the ', 'number one a ', '比', 'we are the '])('stays fast on a long run of “%s”', (part) => {
    const text = part.repeat(Math.ceil(10_000 / part.length))
    const start = performance.now()
    hits(text)
    expect(performance.now() - start).toBeLessThan(500)
  })
})

describe('H5-04 link schemes', () => {
  it.each([
    'Read [this](javascript:alert(1)) now.',
    'Read [this](data:text/html;base64,PHNjcmlwdD4=) now.',
    'Read [this](JavaScript:alert(1)).',
    'Read [this](vbscript:msgbox) or [that](file:///etc/passwd).',
    'javascript:alert(1)',
    'See <javascript:alert(1)>',
    '[a]: javascript:alert(1)',
    '请点javascript:alert(1)',
    'Open data:text/html;base64,PHNjcmlwdD4= in your browser.',
    '[x](  java\tscript:alert(1))',
  ])('finds the link in “%s”', (text) => {
    expect(findUnsafeSchemeLinks(text)).not.toEqual([])
  })

  it.each([
    '[a](https://own.com/x) [b](http://own.com) [c](mailto:a@own.com) [d](tel:+60355550142)',
    '[page](/products/led) and [part](#specs)',
    'Technical data: 1200 lm. JavaScript: not required.',
    'Note: see the datasheet.',
    '说明[1](第一章)',
  ])('finds nothing in “%s”', (text) => {
    expect(findUnsafeSchemeLinks(text)).toEqual([])
  })

  it('stays fast on hostile input', () => {
    const start = performance.now()
    findUnsafeSchemeLinks('[a]('.repeat(3000) + 'javascript'.repeat(1000) + '\t'.repeat(3000))
    expect(performance.now() - start).toBeLessThan(500)
  })
})
