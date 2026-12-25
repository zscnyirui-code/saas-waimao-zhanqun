// The status page has no incident source: the entries are examples and must say so wherever they appear.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WwwStatusPage } from '../src/components/www-status-page'
import { getStatusIncidentsSectionCopy, listStatusIncidents } from '../src/lib/status-incidents'

describe.each([
  ['en', 'Example of how we report an incident', 'No real incident has been recorded', /Example/, 'not a real incident'],
  ['zh-CN', '事件通报示例', '尚未记录过任何真实事件', /示例/, '并非真实事件'],
] as const)('example incidents (%s)', (locale, heading, none, example, notReal) => {
  it('says above the list that no real incident has been recorded', () => {
    const html = renderToStaticMarkup(
      createElement(WwwStatusPage, { locale, adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null }),
    )
    expect(html).toContain(heading)
    expect(html.indexOf(none)).toBeGreaterThan(-1)
    expect(html.indexOf(none)).toBeLessThan(html.indexOf('href="/status/incidents/'))
  })

  it('labels every card and detail page as an example, with no archived wording', () => {
    for (const incident of listStatusIncidents(locale)) {
      expect(incident.title).toMatch(example)
      expect(incident.categoryLabel).toMatch(example)
      expect(incident.statusLabel).toContain(notReal)
      expect(incident.scopeNotice).toContain(notReal)
      expect(incident.summary).toContain(notReal)
      expect(incident.followUpNote).toContain(notReal)
    }
    expect(JSON.stringify([listStatusIncidents(locale), getStatusIncidentsSectionCopy(locale)])).not.toMatch(/Archived|archived audit|归档时间|已归档/)
  })
})
