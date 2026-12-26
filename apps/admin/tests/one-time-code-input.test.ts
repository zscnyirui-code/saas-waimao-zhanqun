// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OneTimeCodeInput } from '../src/components/ui/one-time-code-input'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function paste(input: HTMLInputElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } })
  await act(async () => {
    input.dispatchEvent(event)
  })
}

function Field() {
  const [code, setCode] = useState('')
  return h(OneTimeCodeInput, { name: 'totpCode', value: code, onChange: setCode })
}

describe('OneTimeCodeInput', () => {
  it('pasting "123 456" fills all six digits; focusing a full box selects the whole code', async () => {
    await act(async () => root.render(h(Field)))
    const input = container.querySelector<HTMLInputElement>('input[name="totpCode"]') as HTMLInputElement
    expect(input.autocomplete).toBe('one-time-code')

    await paste(input, '123 456')
    expect(input.value).toBe('123456')

    await act(async () => input.focus())
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6])
  })

  it('a field that also takes recovery codes keeps a pasted one whole and draws all its cells', async () => {
    await act(async () => root.render(h(OneTimeCodeInput, { name: 'stepUpCode', recovery: true })))
    const input = container.querySelector<HTMLInputElement>('input[name="stepUpCode"]') as HTMLInputElement
    expect(input.inputMode).toBe('text')
    expect(container.querySelectorAll('[data-slot="one-time-code-cell"]')).toHaveLength(6)

    await paste(input, ' A7F2-9K3M\n')
    expect(input.value).toBe('A7F2-9K3M')
    expect(container.querySelectorAll('[data-slot="one-time-code-cell"]')).toHaveLength(9)
  })

  it('an uncontrolled field is cleared when its form is reset', async () => {
    await act(async () => root.render(h('form', null, h(OneTimeCodeInput, { name: 'code' }))))
    const input = container.querySelector<HTMLInputElement>('input[name="code"]') as HTMLInputElement
    await paste(input, '123456')
    expect(input.value).toBe('123456')
    await act(async () => input.form?.reset())
    expect(input.value).toBe('')
  })
})

// Every one-time code field in both consoles goes through the shared input-otp component.
it('no page hand-makes a one-time code <input>', () => {
  const handMade = ['admin', 'ops'].flatMap((app) => {
    const src = join(__dirname, '../..', app, 'src')
    return (
      readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.tsx'))
        // comments describe the field too, so they are dropped before looking
        .filter((file) =>
          /<input\s(?:(?!\/>|<)[\s\S])*?autoComplete="one-time-code"/.test(readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')),
        )
        .map((file) => `${app}/${file}`)
    )
  })
  expect(handMade).toEqual([])
})
