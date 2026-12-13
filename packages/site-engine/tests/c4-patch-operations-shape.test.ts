// C4-03/08: invalid operation lists are validation errors. All examples below target a
// normal draft heading on an isolated synthetic site; no model or publishing work.
import { createAdapterSuite } from '@platform/adapters'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createSiteEngine, type SiteEngine } from '../src/index.ts'

type PatchInput = Parameters<SiteEngine['applySafeConversationPatch']>[0]
const path = '/content/0/props/headline'
const replace = (value: string) => ({ op: 'replace' as const, path, value })
const pageId = (n: number) => 'c4030000-0000-4000-8000-' + String(n).padStart(12, '0')
function pageData(headline: string) {
  return {
    root: { props: { title: headline } },
    content: [{ type: 'Hero', props: { id: 'fixture-heading', _v: 1, headline, media: { kind: 'none' }, align: 'start' } }],
  }
}

function fixture() {
  const signingSecret = 'fixture-patch-local-only'
  const { edgeKv, storage, customDomain } = createAdapterSuite({ profile: 'local', signingSecret })
  const engine = createSiteEngine({
    edgeKv,
    storage,
    customDomain,
    blockRegistry: createRegistry(CORE_BLOCKS),
    signingSecret,
    platformSiteRootDomain: 'sites.fixture.test',
    adminControlPlaneDomain: 'admin.fixture.test',
  })
  const labels = { en: 'Contact', de: 'Kontakt' }
  const settings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'de'],
    header: { logo: null, nav: [], languageSwitcher: true, inquiryButton: { enabled: true, label: labels } },
    footer: { columns: [], legal: { privacyPageId: pageId(3), termsPageId: pageId(4) }, copyright: labels, social: [], aiNotice: false },
    contact: {},
    seo: { titleTemplate: { en: '%s', de: '%s' }, defaultDescription: labels },
    analytics: {},
  }
  const pages = [
    ['HOME', '/'],
    ['CONTACT', '/contact'],
    ['PRIVACY', '/privacy'],
    ['TERMS', '/terms'],
    ['NOT_FOUND', '/404'],
  ].map(([type, route], i) => ({
    id: pageId(i + 1),
    type,
    route,
    document: { schemaVersion: 1, locales: { en: pageData('Original'), de: pageData('Vorlage') } },
  }))
  const site = { settings, pages }
  return { apply: engine.applySafeConversationPatch, request: { site, pageId: pageId(1), locale: 'en' }, before: structuredClone(site) }
}

it.each([
  { label: 'absent list', fields: {} },
  { label: 'null list', fields: { operations: null } },
  { label: 'single object instead of list', fields: { operations: replace('First') } },
  { label: 'null final entry', fields: { operations: [replace('First'), null] } },
  { label: 'missing operation name', fields: { operations: [replace('First'), { path, value: 'Last' }] } },
  { label: 'missing path', fields: { operations: [replace('First'), { op: 'replace', value: 'Last' }] } },
  { label: 'missing replacement value', fields: { operations: [replace('First'), { op: 'replace', path }] } },
])('reports validation_failed for $label and leaves the original draft untouched', ({ fields }) => {
  const { apply, request, before } = fixture()
  const input = { ...request, ...fields } as unknown as PatchInput
  expect(() => apply(input)).toThrow(expect.objectContaining({ name: 'AppError', code: 'validation_failed' }))
  expect(request.site).toStrictEqual(before)
})

it('accepts an empty list without marking translations stale', () => {
  const { apply, request, before } = fixture()
  const result = apply({ ...request, operations: [] })
  expect(result.updatedSite).toStrictEqual(before)
  expect(result.staleLocalesForPage).toEqual([])
  expect(request.site).toStrictEqual(before)
})

it.each(['en', 'de'] as const)('applies ordinary replacements in order to the %s copy only', (locale) => {
  const { apply, request, before } = fixture()
  const result = apply({ ...request, locale, operations: [replace('First'), replace('Last')] })
  const expected = structuredClone(before)
  const heading = expected.pages[0]?.document.locales[locale].content[0]
  if (!heading) throw new Error('missing fixture heading')
  heading.props.headline = 'Last'
  expect(result.updatedSite).toStrictEqual(expected)
  expect(result.staleLocalesForPage).toEqual(locale === 'en' ? ['de'] : [])
  expect(request.site).toStrictEqual(before)
})
