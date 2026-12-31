// @platform/renderer 入口：导出完整 40+ 区块注册表、行业主题库、确定性静态站点编译器与性能预算审计器。

import { BUILTIN_THEMES, getThemesForIndustry } from './builtin-themes.ts'
import { compileStaticSiteRelease } from './compiler.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import { auditCompiledReleasePerformance } from './perf-audit.ts'
import type { StaticSiteRenderer } from './types.ts'

export * from './builtin-site-templates.ts'
export * from './buyer-inquiry-flow.ts'
export * from './buyer-pages-templates.ts'
export * from './buyer-quote-ac-after.ts'
export * from './buyer-quote-ac-checkout.ts'
export * from './buyer-quote-ac-outcome.ts'
export * from './buyer-quote-ac-states.ts'
export * from './buyer-quote-live-entry.ts'
export * from './buyer-site-pages.ts'
export * from './buyer-site-themes.ts'
export { type CompileInput, compileStaticSiteRelease, type FactEnumLabels, publicSpecLabel, renderSiteShellDocument } from './compiler.ts'
export * from './incremental.ts'
export { MOTION_PRESETS, type MotionPresetId, type MotionPresetSpec } from './motion-layer.ts'
export { MAX_COMPRESSED_SCRIPT_BYTES, MAX_DEFERRED_MOTION_BYTES } from './perf-audit.ts'
export * from './release-writer.ts'
export * from './types.ts'

export function createStaticSiteRenderer(): StaticSiteRenderer {
  return {
    fullBlockRegistry: FULL_BLOCK_REGISTRY,
    builtinThemes: BUILTIN_THEMES,
    getThemesForIndustry,
    compileStaticSiteRelease(input) {
      return compileStaticSiteRelease(input, FULL_BLOCK_REGISTRY)
    },
    auditCompiledReleasePerformance,
  }
}
export * from './inquiry-field-limits.ts'
export { SPEC_LABEL_TRANSLATIONS, SPEC_OPTION_TRANSLATIONS } from './spec-label-translations.ts'
