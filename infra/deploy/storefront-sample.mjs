// The public storefront home (storefront.residential-agent.com) is a labelled sample of a merchant site.
// It belongs to no workspace, so it has no inquiry form or contact address and sends visitors to sign-up instead.
import { compileStaticSiteRelease } from '../../apps/renderer/src/compiler.ts'
import { buildDemoCompileInput } from '../../apps/renderer/src/demo-site.ts'
import { FULL_BLOCK_REGISTRY } from '../../apps/renderer/src/extended-blocks.ts'

export const SIGN_UP_URL = 'https://residential-agent.com/join'

const TEXT = {
  en: {
    notice: 'Sample website. The company shown here is fictional and does not take inquiries.',
    signUp: 'Create your own site',
    eyebrow: 'Sample website',
    headline: 'What your export website can look like',
    subheadline: 'This page is an example for a lighting manufacturer. Sign up to build a site for your own company, with inquiries sent to you.',
    title: 'Sample website',
    description: 'An example export website. The company shown is fictional.',
    contact: 'This is a sample, so there is nobody to contact here. On your own site this page carries your details and an inquiry form.',
    privacy: 'This sample website has no inquiry form and does not ask for contact details.',
    terms: 'This is a sample website. Nothing on it is an offer to sell goods.',
    copyright: 'Sample website, fictional company',
  },
  'zh-CN': {
    notice: '示例网站。页面里的公司是虚构的，不接收询盘。',
    signUp: '创建自己的网站',
    eyebrow: '示例网站',
    headline: '你的外贸官网可以是这样',
    subheadline: '这是一家照明制造商的示例页面。注册后可以为自己的公司建站，询盘会直接发给你。',
    title: '示例网站',
    description: '外贸官网示例，页面里的公司是虚构的。',
    contact: '这是示例网站，这里没有可联系的公司。在你自己的网站上，这个页面会放你的联系方式和询盘表单。',
    privacy: '这个示例网站没有询盘表单，也不会要求填写联系方式。',
    terms: '这是示例网站，页面内容不构成销售要约。',
    copyright: '示例网站，公司为虚构',
  },
}

const signUpLink = { kind: 'url', href: SIGN_UP_URL }
const notice = (t, id) => ({ type: 'Announcement', props: { id, _v: 1, text: t.notice, link: signUpLink, linkLabel: t.signUp, tone: 'notice' } })

function sampleContent(type, t, content) {
  if (type === 'HOME') {
    return [
      notice(t, 'sample-notice'),
      {
        type: 'Hero',
        props: {
          id: 'sample-hero',
          _v: 1,
          eyebrow: t.eyebrow,
          headline: t.headline,
          subheadline: t.subheadline,
          media: { kind: 'none' },
          primaryAction: { label: t.signUp, link: signUpLink },
          align: 'start',
          _variant: 'split',
        },
      },
    ]
  }
  const text = { CONTACT: t.contact, PRIVACY: t.privacy, TERMS: t.terms }[type]
  if (!text) return [notice(t, 'sample-notice'), ...content]
  return [
    notice(t, 'sample-notice'),
    { type: 'RichText', props: { id: 'sample-text', _v: 1, width: 'normal', content: { blocks: [{ type: 'p', children: [{ text }] }] } } },
  ]
}

/** Compile input for the sample; T0 keeps it out of search engines. */
export function buildSampleCompileInput({ releaseId, baseUrl }) {
  const base = buildDemoCompileInput()
  const { settings } = base.site
  const pages = base.site.pages.map((page) => ({
    ...page,
    document: {
      ...page.document,
      locales: Object.fromEntries(
        Object.entries(page.document.locales).map(([locale, data]) => {
          const t = TEXT[locale]
          const props = {
            ...data.root.props,
            ...(page.type === 'HOME' ? { title: t.title } : {}),
            ...(page.type === 'NOT_FOUND' ? {} : { description: t.description }),
          }
          return [locale, { ...data, root: { ...data.root, props }, content: sampleContent(page.type, t, data.content) }]
        }),
      ),
    },
  }))
  const each = (key) => Object.fromEntries(Object.entries(TEXT).map(([locale, t]) => [locale, t[key]]))
  return {
    ...base,
    releaseId,
    baseUrl,
    trustLevel: 'T0',
    site: {
      ...base.site,
      pages,
      settings: {
        ...settings,
        contact: {},
        seo: { ...settings.seo, defaultDescription: each('description') },
        footer: { ...settings.footer, copyright: each('copyright') },
      },
    },
  }
}

// The compiler also adds buyer pages (inquiry form, inquiry basket and others) to every site; the sample keeps only its own.
const OWN_PAGE = /^(zh-CN\/)?((contact|privacy|terms)\/)?index\.html$|^(zh-CN\/)?404\.html$/

export function compileSampleRelease(input) {
  const artifact = compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
  return { ...artifact, files: Object.fromEntries(Object.entries(artifact.files).filter(([path]) => !path.endsWith('.html') || OWN_PAGE.test(path))) }
}
