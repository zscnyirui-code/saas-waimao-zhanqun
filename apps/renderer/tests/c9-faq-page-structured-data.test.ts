import type { PageDocument, SitePageInput } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompileInput, compileStaticSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const registry = createStaticSiteRenderer().fullBlockRegistry
const prefix = 'https://schema.org/'
type Opts = { nonFaq?: boolean; trust?: 'T0' | 'T2'; frozen?: boolean; noindexEn?: boolean; empty?: boolean }
function fixture(o: Opts = {}): CompileInput {
  const initial = buildDemoCompileInput()
  const pages = structuredClone(initial.site.pages) as SitePageInput[]
  const seed = pages.find((p) => p.type === 'TERMS')
  if (!seed) throw Error('required demo page')
  const page: SitePageInput = {
    ...seed,
    id: '00000000-0000-4000-8000-00000000fa91',
    route: '/fixture-faq',
    type: o.nonFaq ? 'ABOUT' : 'FAQ',
    document: structuredClone(seed.document),
  }
  pages.push(page)
  const doc = page.document as PageDocument
  for (const loc of ['en', 'zh-CN'] as const) {
    const data = doc.locales[loc]
    if (!data) throw Error('required demo locale')
    const cn = loc === 'zh-CN'
    const q1 = cn ? '能否提供样本？' : 'Can I request a sample?'
    const q2 = cn ? '怎样联系？' : 'How do I contact you?'
    const pair = (question: string, answer: string) => ({
      question,
      answer: { blocks: answer ? [{ type: 'p', children: [{ text: answer, bold: true }] }] : [] },
    })
    const faq = (id: string, items: ReturnType<typeof pair>[]) => ({ type: 'Faq', props: { id, _v: 1, items } })
    data.content = [
      {
        type: 'Section',
        props: {
          id: 'faq-shell',
          _v: 1,
          background: 'default',
          width: 'container',
          padding: 'normal',
          children: [faq('faq-one', o.empty ? [pair(q1, '')] : [pair(q1, cn ? '请提供型号。' : 'Please share the model.'), pair('No visible answer', '')])],
        },
      },
      faq(
        'faq-two',
        o.empty ? [pair(q2, '')] : [pair(q1, cn ? '重复回答。' : 'Duplicate visible answer.'), pair(q2, cn ? '使用表单。' : 'Use the contact form.')],
      ),
    ]
    if (o.noindexEn && !cn) data.root.props.noindex = true
  }
  return { ...initial, trustLevel: o.trust ?? 'T2', servingState: o.frozen ? 'FROZEN_ABUSE' : 'NORMAL', site: { ...initial.site, pages } }
}
const compile = (o: Opts = {}) => compileStaticSiteRelease(fixture(o), registry).files
// Small tree reader for the fixed renderer output. Ignore scripts/styles; inspect ancestry of real visible elements, not a string elsewhere on the page.
type El = { tag: string; attrs: Record<string, string>; parent?: El; parts: (El | string)[] }
function tree(html: string) {
  const doc: El = { tag: 'root', attrs: {}, parts: [] }
  const nodes: El[] = []
  let at = doc
  const body = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  for (const [part] of body.matchAll(/<[^>]*>|[^<]+/g)) {
    if (!part.startsWith('<')) {
      at.parts.push(part)
      continue
    }
    if (part.startsWith('<!')) continue
    const close = /^<\/([\w-]+)/.exec(part)
    if (close) {
      let p: El | undefined = at
      while (p && p.tag !== close[1]) p = p.parent
      if (p) at = p.parent ?? doc
      continue
    }
    const start = /^<([\w-]+)/.exec(part)
    if (!start) continue
    const attrs: Record<string, string> = {}
    for (const m of part.slice(start[0].length).matchAll(/\s+([\w:-]+)(?:="([^"]*)")?/g)) {
      if (m[1]) attrs[m[1]] = m[2] ?? ''
    }
    const n: El = { tag: start[1] ?? '', attrs, parent: at, parts: [] }
    at.parts.push(n)
    nodes.push(n)
    if (!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(n.tag) && !part.endsWith('/>')) at = n
  }
  return nodes
}
function required<T>(v: T | undefined): T {
  if (v === undefined) throw Error('expected fixture element')
  return v
}
const txt = (n: El): string =>
  n.parts
    .map((x) => (typeof x === 'string' ? x : txt(x)))
    .join('')
    .trim()
function within(n: El, scope: El): boolean {
  return n === scope || (!!n.parent && within(n.parent, scope))
}
function item(n: El, type: string) {
  return n.attrs.itemtype === prefix + type && Object.hasOwn(n.attrs, 'itemscope')
}
function hasProp(n: El, prop: string) {
  return (n.attrs.itemprop ?? '').split(/\s+/).includes(prop)
}
describe('C9-02 public FAQPage structured data', () => {
  it.each([
    [
      'fixture-faq/index.html',
      'Can I request a sample?',
      'Please share the model.',
      'How do I contact you?',
      'Use the contact form.',
      'Duplicate visible answer.',
      '能否提供样本？',
    ],
    ['zh-CN/fixture-faq/index.html', '能否提供样本？', '请提供型号。', '怎样联系？', '使用表单。', '重复回答。', 'Can I request a sample?'],
  ] as const)('exposes one localized graph on visible questions and their rich-text answers: %s', (path, q1, a1, q2, a2, duplicate, absent) => {
    const html = compile()[path]?.content ?? ''
    expect(html).not.toContain(absent)
    const nodes = tree(html)
    const scopes = nodes.filter((n) => item(n, 'FAQPage'))
    expect(scopes).toHaveLength(1)
    const questions = nodes.filter((n) => item(n, 'Question'))
    expect(questions).toHaveLength(2)
    for (const [index, question] of questions.entries()) {
      expect(within(question, required(scopes[0]))).toBe(true)
      expect(hasProp(question, 'mainEntity')).toBe(true)
      const names = nodes.filter((n) => within(n, question) && hasProp(n, 'name'))
      expect(names.map(txt)).toEqual([index === 0 ? q1 : q2])
      const name = required(names[0])
      expect(nodes.some((n) => n.tag === 'summary' && (within(name, n) || within(n, name)))).toBe(true)
      const answers = nodes.filter((n) => within(n, question) && item(n, 'Answer') && hasProp(n, 'acceptedAnswer'))
      expect(answers).toHaveLength(1)
      const texts = nodes.filter((n) => within(n, required(answers[0])) && hasProp(n, 'text'))
      expect(texts.map(txt)).toEqual([index === 0 ? a1 : a2])
      expect(nodes.some((n) => n.tag === 'strong' && (within(n, required(texts[0])) || within(required(texts[0]), n)))).toBe(true)
    }
    const details = nodes.filter((n) => n.tag === 'details')
    expect(details.map((d) => nodes.find((n) => n.tag === 'summary' && within(n, d))).map((n) => n && txt(n))).toEqual([q1, 'No visible answer', q1, q2])
    expect(txt(required(details[2]))).toContain(duplicate)
    expect(nodes.filter((n) => item(n, 'Question') && (within(n, required(details[2])) || within(required(details[2]), n)))).toHaveLength(0)
    expect(html).not.toMatch(/application\/ld\+json/i)
    const scriptTags = (markup: string) => markup.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? []
    expect(scriptTags(html)).toEqual(scriptTags(compile({ nonFaq: true })[path]?.content ?? ''))
  })
  it.each([
    ['ordinary content page', { nonFaq: true }],
    ['insufficient trust', { trust: 'T0' }],
    ['frozen site', { frozen: true }],
    ['no nonempty answer', { empty: true }],
  ] as const)('does not invent structured questions for %s', (_, opt) => {
    const html = compile(opt)['fixture-faq/index.html']?.content ?? ''
    expect(html).toContain('<details')
    expect(html).not.toContain(prefix + 'FAQPage')
    expect(html).not.toContain(prefix + 'Question')
    expect(html).not.toContain(prefix + 'Answer')
  })
  it('respects noindex independently for the affected locale', () => {
    const pages = compile({ noindexEn: true })
    expect(pages['fixture-faq/index.html']?.content).toContain('<details')
    expect(pages['fixture-faq/index.html']?.content).not.toContain(prefix + 'FAQPage')
    expect(pages['zh-CN/fixture-faq/index.html']?.content).toContain(prefix + 'FAQPage')
  })
})
