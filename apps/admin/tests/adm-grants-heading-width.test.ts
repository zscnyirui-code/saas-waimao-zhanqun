// #49 /marketing/grants/workbench at 390px: the heading beside the sign button must keep a readable width and let the button wrap.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { resolveGrantsSnapshotFromHttp, resolveWorkflowsSnapshotFromHttp } from '@/app/marketing/grants/workbench/automation-grants-model'
import { AutomationGrantsWorkbench } from '@/app/marketing/grants/workbench/automation-grants-workbench'

describe('#49 standing grants heading', () => {
  it('gives the heading block a minimum basis so it is not squeezed beside the button', () => {
    const html = renderToStaticMarkup(
      createElement(AutomationGrantsWorkbench, {
        locale: 'en',
        workspaceShortRef: 'ORG-1',
        accountShortRef: 'ACT-1',
        scopeKey: 's',
        autoFetch: false,
        initialGrantsSnapshot: resolveGrantsSnapshotFromHttp(200, { grants: [] }),
        initialWorkflowsSnapshot: resolveWorkflowsSnapshotFromHttp(200, { runs: [], approvals: [] }),
      }),
    )
    expect(html).toMatch(/<div class="[^"]*flex-\[1_1_16rem\][^"]*"><h2 id="standing-grants-heading"/)
  })
})
