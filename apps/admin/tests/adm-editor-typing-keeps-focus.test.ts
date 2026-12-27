// @vitest-environment happy-dom
// D-68: typing in the editor's right panel must not swap the input under the cursor after every letter.
// Puck mounts a new field component whenever `overrides` or a field's `render` changes identity, and React mounts a new
// list row whenever its key changes. Both used to happen on every keystroke.
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import type { Data } from '@puckeditor/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type FC, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EditorClient } from '@/app/editor/editor-client'
import { makeArrayField, makeRichTextField, type PlatformField } from '@/editor/fields'

type PuckProps = { config: object; overrides: object; data: Data; onChange: (next: Data) => void }
const seen = vi.hoisted(() => ({ props: [] as unknown[] }))
vi.mock('@puckeditor/core', () => ({
  Puck: (props: unknown) => {
    seen.props.push(props)
    return null
  },
}))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  seen.props.length = 0
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const cta = (label: string, extra: PageData['content'] = []): PageData =>
  ({
    root: { props: { title: 'Home' } },
    content: [{ type: 'CTA', props: { id: 'cta', title: 'Talk to us', button: { label, link: { kind: 'inquiry' } } } }, ...extra],
  }) as unknown as PageData

const lastPuck = () => seen.props.at(-1) as PuckProps

it('keeps the field components while a letter is typed, and rebuilds them when a block is added', async () => {
  await act(async () =>
    root.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(EditorClient, { initialPage: cta('A'), locale: 'en', requiredBlockIds: [] }),
      ),
    ),
  )
  const before = lastPuck()
  await act(async () => before.onChange(cta('AB') as unknown as Data))
  const after = lastPuck()
  expect((after.data.content[0]?.props as { button: { label: string } }).button.label).toBe('AB')
  expect(after.overrides).toBe(before.overrides)
  expect(after.config).toBe(before.config)

  await act(async () => after.onChange(cta('AB', [{ type: 'Divider', props: { id: 'line' } }] as never) as unknown as Data))
  expect(lastPuck().overrides).not.toBe(before.overrides)
})

it('offers the uploaded photos once they are read, and still opens when they cannot be', async () => {
  const photo = { assetId: '11111111-2222-4333-8444-555555555555', label: 'lamp.png', origin: 'UPLOADED' as const, publicReady: true }
  const hero = { ...cta('A'), content: [{ type: 'Hero', props: { id: 'hero', headline: 'Lamps', media: { kind: 'image', image: { assetId: '', alt: '' } } } }] }
  const open = (loadPhotos: () => Promise<(typeof photo)[] | null>) =>
    act(async () =>
      root.render(
        h(
          NextIntlClientProvider,
          { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
          h(EditorClient, { initialPage: hero as unknown as PageData, locale: 'en', requiredBlockIds: [], loadPhotos }),
        ),
      ),
    )
  await open(async () => null)
  expect(seen.props.length).toBeGreaterThan(0)
  await open(async () => [photo])
  const media = (lastPuck().config as { components: { Hero: { fields: { media: PlatformField } } } }).components.Hero.fields.media
  const chosen = vi.fn()
  const Field = media.render as unknown as FC<Record<string, unknown>>
  await act(async () => root.render(h(Field, { value: hero.content[0]?.props.media, onChange: chosen, name: 'media', id: 'media', field: media })))
  const option = host.querySelector<HTMLButtonElement>(`[data-asset-option="${photo.assetId}"]`)
  expect(option?.textContent).toContain('lamp.png')
  await act(async () => option?.click())
  expect(chosen).toHaveBeenCalledWith({ kind: 'image', image: { assetId: photo.assetId, alt: '' } })
})

function Harness({ field, initial }: { field: PlatformField; initial: unknown }) {
  const [value, setValue] = useState(initial)
  const Field = field.render as unknown as FC<Record<string, unknown>>
  return h(Field, { value, onChange: setValue, name: 'items', id: 'items', field })
}

async function typeLetters(control: HTMLInputElement | HTMLTextAreaElement, text: string) {
  const proto = control instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  for (const letter of text) {
    // the letter goes to whatever holds the focus, as it does for a person typing
    const focused = document.activeElement
    if (focused !== control) throw new Error(`focus lost before "${letter}"`)
    await act(async () => {
      set?.call(control, control.value + letter)
      control.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
}

it('takes a whole question and answer in the FAQ list without losing the focus', async () => {
  const field = makeArrayField('en', {
    itemProperties: { question: { type: 'string' }, answer: { properties: { blocks: {} } } },
  })
  const initial = [
    { question: '', answer: { blocks: [{ type: 'p', children: [{ text: '' }] }] } },
    { question: '', answer: { blocks: [{ type: 'p', children: [{ text: '' }] }] } },
  ]
  await act(async () => root.render(h(Harness, { field, initial })))
  const question = host.querySelector('input') as HTMLInputElement
  question.focus()
  await typeLetters(question, 'What is the MOQ?')
  expect(host.querySelector('input')).toBe(question)
  expect(question.value).toBe('What is the MOQ?')

  const answer = host.querySelector('textarea') as HTMLTextAreaElement
  answer.focus()
  await typeLetters(answer, 'Fifty pieces')
  expect(answer.value).toBe('Fifty pieces')
})

it('takes a whole sentence in a rich text paragraph', async () => {
  await act(async () => root.render(h(Harness, { field: makeRichTextField('en'), initial: { blocks: [{ type: 'p', children: [{ text: 'A' }] }] } })))
  const paragraph = host.querySelector('textarea') as HTMLTextAreaElement
  paragraph.focus()
  await typeLetters(paragraph, 'bcdef')
  expect(paragraph.value).toBe('Abcdef')
})
