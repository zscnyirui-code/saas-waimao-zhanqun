import { describe, expect, it } from 'vitest'
import { redactPiiText } from '../src/pii.ts'

describe('figures that only look like contact data', () => {
  it.each(['Phone: 5000 / 10000 pcs casing', 'Cell: 21700 / 5000 mAh', 'Drawing 0123456789 rev 2', 'DWG no. 0123456789 revision B'])(
    'keeps %s readable',
    (text) => {
      expect(redactPiiText(text).text).toBe(text)
    },
  )

  // the same shapes without what tells them apart are still contact data
  it.each([
    ['Phone: 5000 / 10000', '10000'],
    ['Phone: 6234 5678 / 6765 4321 pcs', '6765'],
    ['Phone: 2100 / 4300 call us', '4300'],
    ['Cell: 21700 / 5000', '21700'],
    ['Phone: 21700 / 5000 mAh', '21700'],
    ['Cell: 91234 56789 mAh', '56789'],
    ['Drawing 0123456789 please call', '0123456789'],
    ['Call 0123456789 rev 2', '0123456789'],
    ['Send the drawing to 0123456789', '0123456789'],
    ['sales @ port.klang', 'port.klang'],
  ])('still hides the contact in %s', (text, secret) => {
    expect(redactPiiText(text).text).not.toContain(secret)
  })
})
