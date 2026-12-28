// Batch 33 round 2: faults a walk in the running app found.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MobileCollectionView } from '@/components/mobile/mobile-list-shell'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))

describe('the empty asset library on a phone', () => {
  const view = (props: object) => renderToStaticMarkup(h(MobileCollectionView, { kind: 'assets', locale: 'en', ...props }))

  it('opens the upload page from "Upload asset"', () => {
    expect(view({})).toMatch(/href="\/assets\/direct-upload"[^>]*>Upload asset</)
  })

  it('offers no upload to a member who cannot upload', () => {
    expect(view({ canAct: false })).not.toContain('Upload asset')
  })
})
