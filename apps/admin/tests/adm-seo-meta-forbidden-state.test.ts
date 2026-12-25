// A role refused by the server must be told so, never that the site has no pages.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildMetaPersistWorkspaceSummary, resolveInventorySnapshotFromHttp } from '../src/app/seo/meta-persist/meta-persist-model'
import { MetaPersistWorkbench } from '../src/app/seo/meta-persist/meta-persist-workbench'

describe('/seo/meta-persist when the server refuses the role', () => {
  it.each(['en', 'zh-CN'] as const)('shows the no-permission state in %s', (locale) => {
    const workspaceSummary = buildMetaPersistWorkspaceSummary({
      rawTenantId: '11111111-1111-4111-8111-111111111111',
      rawUserId: '22222222-2222-4222-8222-222222222222',
    })
    const html = renderToStaticMarkup(
      h(MetaPersistWorkbench, { locale, workspaceSummary, initialSnapshot: resolveInventorySnapshotFromHttp(403, { error: 'forbidden' }) }),
    )
    expect(html).toContain('data-meta-state="forbidden"')
    expect(html).not.toContain('data-meta-state="empty"')
    expect(html).not.toContain('data-meta-state="readonly-notice"')
  })
})
