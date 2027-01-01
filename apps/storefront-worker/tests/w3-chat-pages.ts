// The pages of a shop that were published while its chat was on, from the real compiler. For the tests of the storefront.
import { type CompileInput, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'

/** What the publish step puts online: pages in two languages with the built-in chat, one with two sections that open it */
export const files: Record<string, { content: string | Uint8Array; contentType: string }> = (() => {
  const demo = buildDemoCompileInput()
  const talk = (title: string) => ({
    root: { props: { title } },
    content: [
      { type: 'ChatLauncher', props: { id: 'talk-floating', _v: 1, _variant: 'floating', title, buttonLabel: title, position: 'floating' } },
      { type: 'ChatLauncher', props: { id: 'talk-card', _v: 1, _variant: 'inline-card', title, buttonLabel: title, position: 'floating' } },
      { type: 'InquiryForm', props: { id: 'talk-form', _v: 1, title, extraFields: [], submitLabel: title, consentText: title, successMessage: title } },
    ],
  })
  const page = {
    id: '00000000-0000-4000-8000-00000000f00d',
    type: 'CUSTOM',
    route: '/talk',
    document: { schemaVersion: 1, locales: { en: talk('Talk to us'), 'zh-CN': talk('在线咨询') } },
  }
  const input = {
    ...demo,
    trustLevel: 'T1',
    enableStorefrontChat: true,
    site: { ...demo.site, pages: [...demo.site.pages, page] },
  } as unknown as CompileInput
  const release = createStaticSiteRenderer().compileStaticSiteRelease(input)
  return { ...release.files, ...release.binaryFiles } as typeof files
})()

export const published = (file: string) => String(files[file]?.content)
