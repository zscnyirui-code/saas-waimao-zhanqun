// The space a block keeps free above and below itself, in steps: on the block's root element, in the theme's own measure.
import { blockStyleSchema } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { applyBlockStyle, blockStyleVars } from '../src/block-style.ts'

describe('space above and below a block', () => {
  it('is a step, not a number', () => {
    for (const space of ['none', 'small', 'medium', 'large']) expect(blockStyleSchema.safeParse({ space }).success).toBe(true)
    for (const space of ['huge', '40px', 40, '']) expect(blockStyleSchema.safeParse({ space }).success).toBe(false)
  })
  it('follows the theme from medium up, and grows from step to step', () => {
    const of = (space: string) => blockStyleVars({ space }, 16)['padding-block']
    expect([of('none'), of('small'), of('medium'), of('large')]).toEqual(['0', '1rem', 'var(--section-pad)', 'calc(var(--section-pad) * 1.6)'])
  })
  it('goes on the root element beside the text style, and changes nothing where none is set', () => {
    expect(applyBlockStyle('<section class="block-faq">x</section>', { space: 'none', color: '#0a5c36' }, 16)).toBe(
      '<section class="block-faq" style="color:#0a5c36;--color-text-muted:#0a5c36;padding-block:0">x</section>',
    )
    expect(applyBlockStyle('<div class="block-columns" style="--columns:1fr 1fr">x</div>', { space: 'large' }, 16)).toBe(
      '<div class="block-columns" style="padding-block:calc(var(--section-pad) * 1.6);--columns:1fr 1fr">x</div>',
    )
    expect(applyBlockStyle('<section>x</section>', {}, 16)).toBe('<section>x</section>')
  })
})
