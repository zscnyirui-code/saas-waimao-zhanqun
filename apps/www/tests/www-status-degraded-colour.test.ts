// A7-05: a component that is not healthy must stand out on /status. The page's classes are run through the site's own
// Tailwind build input, so a class without a matching colour token is caught.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { compile } from 'tailwindcss'
import { describe, expect, it } from 'vitest'
import { WwwStatusPage } from '@/components/www-status-page'
import type { LiveComponentStatus, LiveStatusSnapshot } from '@/server/live-status'

const APP_DIR = resolve(import.meta.dirname, '../src/app')
const require = createRequire(import.meta.url)

async function siteCss(classes: string[]): Promise<string> {
  const files: Record<string, string> = {
    tailwindcss: require.resolve('tailwindcss/index.css'),
    '@platform/design-tokens/tokens.css': require.resolve('@platform/design-tokens/tokens.css'),
  }
  const built = await compile(readFileSync(resolve(APP_DIR, 'globals.css'), 'utf8'), {
    base: APP_DIR,
    loadStylesheet: async (id, base) => {
      const path = files[id] ?? resolve(base, id)
      return { path, base: dirname(path), content: readFileSync(path, 'utf8') }
    },
  })
  return built.build(classes)
}

function render(status: LiveComponentStatus, overall: LiveStatusSnapshot['overall']): string {
  const checkedAt = '2026-12-24T00:00:00.000Z'
  const probe = <K extends 'comp1' | 'comp2' | 'comp3' | 'comp4', S extends 'www' | 'admin' | 'ops' | 'storefront'>(
    key: K,
    service: S,
    s: LiveComponentStatus,
  ) => ({
    key,
    service,
    status: s,
    httpStatus: s === 'ok' ? 200 : s === 'degraded' ? 503 : null,
    latencyMs: null,
    checkedAt,
    dbOk: null,
  })
  const liveStatus: LiveStatusSnapshot = {
    source: 'live-health-probe',
    checkedAt,
    overall,
    probes: {
      comp1: probe('comp1', 'www', 'ok'),
      comp2: probe('comp2', 'admin', status),
      comp3: probe('comp3', 'ops', 'ok'),
      comp4: probe('comp4', 'storefront', 'ok'),
    },
  }
  return renderToStaticMarkup(
    h(WwwStatusPage, { locale: 'en', adminUrl: 'https://admin.example.invalid', skipToContentLabel: 'Skip', languageSwitcher: null, liveStatus }),
  )
}

/** Colour classes of the pill whose text starts with the given label */
function pillColours(html: string, label: string): string[] {
  const pill = [...html.matchAll(/<span class="([^"]*radius-pill[^"]*)">([^<]*)<\/span>/g)].find((m) => m[2]?.startsWith(label))
  expect(pill, `no status pill "${label}"`).toBeDefined()
  return (pill?.[1] ?? '').split(/\s+/).filter((c) => /^(?:bg|text)-(?!xs$|sm$)[a-z]/.test(c))
}

describe('/status pill colours', () => {
  it.each([
    ['ok', 'operational', 'Operational', 'All systems operational'],
    ['degraded', 'degraded', 'Degraded', 'Partial degradation'],
    ['unknown', 'unknown', 'Probe Unconfigured', 'Probe unconfigured'],
    ['unreachable', 'degraded', 'Unreachable', 'Partial degradation'],
  ] as const)('%s: the component pill and the page banner have a background and a text colour', async (status, overall, badge, banner) => {
    const html = render(status, overall)
    for (const label of [badge, `Live health probe · ${banner}`]) {
      const colours = pillColours(html, label)
      const css = await siteCss(colours)
      const styled = colours.filter((c) => css.includes(`.${c} {`))
      expect(
        styled.filter((c) => c.startsWith('bg-')),
        `"${label}" has no background: ${colours.join(' ')}`,
      ).toHaveLength(1)
      expect(
        styled.filter((c) => c.startsWith('text-')),
        `"${label}" has no text colour: ${colours.join(' ')}`,
      ).toHaveLength(1)
    }
  })
})
