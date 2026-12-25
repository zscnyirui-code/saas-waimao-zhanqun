// A campaign ?ref= on /signup is not a referral code: no warning, and it never hides a real code.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { parseSignupHandoffParams } from '../src/app/signup/signup-model'
import { SignupWorkbench } from '../src/app/signup/signup-workbench'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

const page = (params: Record<string, string>) =>
  renderToStaticMarkup(h(SignupWorkbench, { locale: 'en', mailTransportMode: 'local_dev', handoff: parseSignupHandoffParams(params) }))

describe('/signup referral parameters', () => {
  it('shows no referral warning for a campaign ref', () => {
    expect(page({ ref: 'newsletter' })).not.toContain('data-referral-notice')
  })

  it('still warns about a code with the wrong length', () => {
    expect(page({ ref: '9F3AC21' })).toContain('data-referral-notice="invalid"')
  })

  it('keeps the real code when a campaign ref sits next to it', () => {
    expect(parseSignupHandoffParams({ ref: 'newsletter', referral: '9f3a-c21b' })).toMatchObject({
      referralCode: '9F3AC21B',
      referralInvalid: false,
    })
  })
})
