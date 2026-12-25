import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { FORM_START_BEACON_LINES } from '../src/buyer-form-start.ts'

describe('G1-01 form start beacon', () => {
  it('reports the first typing in an inquiry form once, and nothing for other forms', () => {
    const sent: string[][] = []
    let onInput: (event: unknown) => void = () => {}
    runInNewContext(FORM_START_BEACON_LINES.join('\n'), {
      document: {
        addEventListener: (_type: string, listener: typeof onInput) => {
          onInput = listener
        },
      },
      navigator: { sendBeacon: (url: string, body: string) => sent.push([url, body]) > 0 },
      location: { pathname: '/contact/' },
    })
    const typing = (inquiry: boolean) => onInput({ target: { form: { hasAttribute: () => inquiry } } })
    typing(false)
    expect(sent).toEqual([])
    typing(true)
    typing(true)
    expect(sent).toEqual([['/_api/form-start', '/contact/']])
  })
})
