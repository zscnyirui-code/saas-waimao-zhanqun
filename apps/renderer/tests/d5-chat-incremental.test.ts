// D5-CHAT-INCREMENTAL 独立验收测试（J2-03 TDD 先行锁定）：
// 按客服开关（enableStorefrontChat）刷新增量页面与资源：
// 1. 显式开启（undefined/false -> true）、显式关闭（true -> false）、撤回开关（true -> undefined）时，
//    增量编译产出的按钮数量、浮窗 HTML 与 buyer-chat-widget CSS/JS 资源同全量编译逐字节一致，零缺件引用残留；
// 2. 既有页面上的 ChatLauncher 区块保持独立语义（全局开关关闭/撤回后仍保留该页启动区、浮窗及共享资源，未变区块页可复用）；
// 3. 开关有效态未变（undefined <-> false、false -> false、true -> true）或单页局部修改时保持增量复用。

import { describe, expect, it } from 'vitest'
import { buildDemoCompileInput } from '../src/demo-site.ts'
import { type CompiledReleaseArtifact, type CompileInput, compileIncrementalSiteRelease, createStaticSiteRenderer } from '../src/index.ts'

const renderer = createStaticSiteRenderer()

function demoInput(overrides: Partial<CompileInput> = {}): CompileInput {
  return { ...buildDemoCompileInput(), trustLevel: 'T1', ...overrides }
}

function findChatAsset(files: Readonly<Record<string, { readonly content: string; readonly contentType: string }>>, ext: '.css' | '.js'): string | null {
  const key = Object.keys(files).find((k) => k.startsWith('assets/buyer-chat-widget.') && k.endsWith(ext))
  return key ?? null
}

function countChatButtons(artifact: CompiledReleaseArtifact): number {
  let total = 0
  for (const [path, file] of Object.entries(artifact.files)) {
    if (!path.endsWith('.html')) continue
    const matches = file.content.match(/data-chat-open="true"/g)
    total += matches ? matches.length : 0
  }
  return total
}

function assertNoDanglingAssetReferences(artifact: CompiledReleaseArtifact): void {
  const assetRefPattern = /(?:href|src)="\/(assets\/[^"]+)"/g
  for (const [path, file] of Object.entries(artifact.files)) {
    if (!path.endsWith('.html')) continue
    for (const match of file.content.matchAll(assetRefPattern)) {
      const assetPath = match[1]
      expect(assetPath && artifact.files[assetPath], `${path} references missing asset ${assetPath}`).toBeDefined()
    }
  }
}

function withHomeChatLauncherBlock(base: CompileInput): CompileInput {
  const homePage = base.site.pages[0]
  if (!homePage) throw new Error('missing demo home page')
  const doc = homePage.document as {
    locales: Record<string, { root: { props: Record<string, unknown> }; content: unknown[] }>
  }
  const nextLocales = Object.fromEntries(
    Object.entries(doc.locales).map(([loc, pageData]) => [
      loc,
      {
        ...pageData,
        content: [
          ...pageData.content,
          {
            type: 'ChatLauncher',
            props: {
              id: 'home-chat-launcher',
              title: 'Ask Factory Engineer',
              intro: 'Instant specification answers from confirmed factory records.',
              buttonLabel: 'Open Technical Chat',
              publishedFactsSummary: ['ISO 9001 certified plant', 'MOQ 500 pcs'],
              position: 'floating',
            },
          },
        ],
      },
    ]),
  )
  return {
    ...base,
    site: {
      ...base.site,
      pages: [{ ...homePage, document: { ...doc, locales: nextLocales } }, ...base.site.pages.slice(1)],
    },
  }
}

describe('D5-CHAT-INCREMENTAL 按客服开关刷新增量页面和资源', () => {
  it('显式开启（undefined -> true 与 false -> true）时，增量编译补齐全部页面按钮及 CSS/JS，与全量编译逐字节一致', () => {
    for (const prevFlag of [undefined, false] as const) {
      const prevInput = prevFlag === undefined ? demoInput() : demoInput({ enableStorefrontChat: false })
      const prevArtifact = renderer.compileStaticSiteRelease(prevInput)
      expect(countChatButtons(prevArtifact)).toBe(0)
      expect(findChatAsset(prevArtifact.files, '.css')).toBeNull()
      expect(findChatAsset(prevArtifact.files, '.js')).toBeNull()

      const nextInput = demoInput({ enableStorefrontChat: true })
      const expectedFull = renderer.compileStaticSiteRelease(nextInput)
      const incremental = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)

      expect(countChatButtons(incremental.artifact)).toBeGreaterThan(0)
      expect(countChatButtons(incremental.artifact)).toBe(countChatButtons(expectedFull))
      expect(findChatAsset(incremental.artifact.files, '.css')).not.toBeNull()
      expect(findChatAsset(incremental.artifact.files, '.js')).not.toBeNull()
      assertNoDanglingAssetReferences(incremental.artifact)
      expect(incremental.artifact).toEqual(expectedFull)
    }
  })

  it('显式关闭（true -> false）与撤回开关（true -> undefined）时，增量编译移除按钮与 CSS/JS，零缺件引用残留且与全量一致', () => {
    const prevInput = demoInput({ enableStorefrontChat: true })
    const prevArtifact = renderer.compileStaticSiteRelease(prevInput)
    expect(countChatButtons(prevArtifact)).toBeGreaterThan(0)
    expect(findChatAsset(prevArtifact.files, '.css')).not.toBeNull()
    expect(findChatAsset(prevArtifact.files, '.js')).not.toBeNull()

    for (const nextInput of [demoInput({ enableStorefrontChat: false }), demoInput()]) {
      const expectedFull = renderer.compileStaticSiteRelease(nextInput)
      const incremental = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)

      expect(countChatButtons(incremental.artifact)).toBe(0)
      expect(findChatAsset(incremental.artifact.files, '.css')).toBeNull()
      expect(findChatAsset(incremental.artifact.files, '.js')).toBeNull()
      for (const [path, file] of Object.entries(incremental.artifact.files)) {
        if (!path.endsWith('.html')) continue
        expect(file.content, path).not.toContain('buyer-chat-widget')
        expect(file.content, path).not.toContain('data-buyer-chat-widget')
        expect(file.content, path).not.toContain('data-chat-open="true"')
      }
      assertNoDanglingAssetReferences(incremental.artifact)
      expect(incremental.artifact).toEqual(expectedFull)
    }
  })

  it('既有页面包含 ChatLauncher 区块时保持独立语义：关闭或撤回全局开关仅移除其他页浮窗，保留区块页浮窗、资源与增量复用', () => {
    const baseWithHomeLauncher = withHomeChatLauncherBlock(demoInput())
    const homeId = baseWithHomeLauncher.site.pages[0]?.id ?? ''
    const otherIds = baseWithHomeLauncher.site.pages.slice(1).map((p) => p.id)

    const prevOnInput: CompileInput = { ...baseWithHomeLauncher, enableStorefrontChat: true }
    const prevOnArtifact = renderer.compileStaticSiteRelease(prevOnInput)

    for (const nextOffInput of [{ ...baseWithHomeLauncher, enableStorefrontChat: false }, baseWithHomeLauncher]) {
      const expectedFull = renderer.compileStaticSiteRelease(nextOffInput)
      const incremental = compileIncrementalSiteRelease(prevOnArtifact, prevOnInput, nextOffInput, renderer.fullBlockRegistry)

      expect(incremental.reusedPageIds).toContain(homeId)
      expect([...incremental.recompiledPageIds].sort()).toEqual([...otherIds].sort())
      expect(findChatAsset(incremental.artifact.files, '.css')).not.toBeNull()
      expect(findChatAsset(incremental.artifact.files, '.js')).not.toBeNull()
      expect(incremental.artifact.files['index.html']?.content).toContain('class="block-chat-launcher')
      expect(incremental.artifact.files['index.html']?.content).toContain('data-buyer-chat-widget="true"')
      expect(incremental.artifact.files['privacy/index.html']?.content).toBeDefined()
      expect(incremental.artifact.files['privacy/index.html']?.content).not.toContain('data-buyer-chat-widget="true"')
      assertNoDanglingAssetReferences(incremental.artifact)
      expect(incremental.artifact).toEqual(expectedFull)
    }

    // 全局开关未开启时，单页新增/移除 ChatLauncher 仅重编该页并同步产出/清理共享资源
    const plainOff = demoInput({ enableStorefrontChat: false })
    const plainOffArtifact = renderer.compileStaticSiteRelease(plainOff)
    const addBlockInput: CompileInput = { ...baseWithHomeLauncher, enableStorefrontChat: false }
    const addedInc = compileIncrementalSiteRelease(plainOffArtifact, plainOff, addBlockInput, renderer.fullBlockRegistry)
    expect(addedInc.mode).toBe('INCREMENTAL')
    expect(addedInc.recompiledPageIds).toEqual([homeId])
    expect([...addedInc.reusedPageIds].sort()).toEqual([...otherIds].sort())
    expect(findChatAsset(addedInc.artifact.files, '.js')).not.toBeNull()
    assertNoDanglingAssetReferences(addedInc.artifact)
    expect(addedInc.artifact).toEqual(renderer.compileStaticSiteRelease(addBlockInput))

    const removedInc = compileIncrementalSiteRelease(addedInc.artifact, addBlockInput, plainOff, renderer.fullBlockRegistry)
    expect(removedInc.mode).toBe('INCREMENTAL')
    expect(removedInc.recompiledPageIds).toEqual([homeId])
    expect([...removedInc.reusedPageIds].sort()).toEqual([...otherIds].sort())
    expect(findChatAsset(removedInc.artifact.files, '.js')).toBeNull()
    assertNoDanglingAssetReferences(removedInc.artifact)
    expect(removedInc.artifact).toEqual(plainOffArtifact)
  })

  it('未变输入（含 undefined <-> false 与 true -> true）及开关开启下的单页修改保持增量复用', () => {
    const allPageIds = demoInput().site.pages.map((p) => p.id)

    for (const [prevFlag, nextFlag] of [
      [undefined, undefined],
      [false, false],
      [undefined, false],
      [false, undefined],
      [true, true],
    ] as const) {
      const prevInput = prevFlag === undefined ? demoInput() : demoInput({ enableStorefrontChat: prevFlag })
      const nextInput = nextFlag === undefined ? demoInput() : demoInput({ enableStorefrontChat: nextFlag })
      const prevArtifact = renderer.compileStaticSiteRelease(prevInput)

      const inc = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)
      expect(inc.mode).toBe('INCREMENTAL')
      expect(inc.recompiledPageIds).toEqual([])
      expect([...inc.reusedPageIds].sort()).toEqual([...allPageIds].sort())
      assertNoDanglingAssetReferences(inc.artifact)
      expect(inc.artifact).toEqual(renderer.compileStaticSiteRelease(nextInput))
    }

    // enableStorefrontChat: true 下仅修改单页正文时，其余未变页面仍保持增量复用
    const prevChatOn = demoInput({ enableStorefrontChat: true })
    const prevChatOnArtifact = renderer.compileStaticSiteRelease(prevChatOn)
    const termsPage = prevChatOn.site.pages.find((p) => p.type === 'TERMS')
    if (!termsPage) throw new Error('missing demo terms page')
    const editedTermsInput: CompileInput = {
      ...prevChatOn,
      site: {
        ...prevChatOn.site,
        pages: prevChatOn.site.pages.map((p) =>
          p.id === termsPage.id ? { ...p, document: JSON.parse(JSON.stringify(p.document).replace('quotations', 'formal quotations')) } : p,
        ),
      },
    }
    const partialInc = compileIncrementalSiteRelease(prevChatOnArtifact, prevChatOn, editedTermsInput, renderer.fullBlockRegistry)
    expect(partialInc.mode).toBe('INCREMENTAL')
    expect(partialInc.recompiledPageIds).toEqual([termsPage.id])
    expect(partialInc.reusedPageIds.length).toBe(allPageIds.length - 1)
    assertNoDanglingAssetReferences(partialInc.artifact)
    expect(partialInc.artifact).toEqual(renderer.compileStaticSiteRelease(editedTermsInput))

    // enableStorefrontChat: true 下可用事实摘要更新时，增量编译同步刷新浮窗事实摘要且与全量一致
    const firstFactEntry = [...prevChatOn.confirmedFacts.entries()][0]
    if (firstFactEntry) {
      const [factKey, factVal] = firstFactEntry
      const updatedFacts = new Map(prevChatOn.confirmedFacts)
      updatedFacts.set(factKey, {
        ...factVal,
        value: { t: 'text', text: 'Updated UL & CE Certified Luminaire Line 2027' },
      })
      const updatedFactInput: CompileInput = { ...prevChatOn, confirmedFacts: updatedFacts }
      const factInc = compileIncrementalSiteRelease(prevChatOnArtifact, prevChatOn, updatedFactInput, renderer.fullBlockRegistry)
      assertNoDanglingAssetReferences(factInc.artifact)
      expect(factInc.artifact).toEqual(renderer.compileStaticSiteRelease(updatedFactInput))
    }
  })
})
