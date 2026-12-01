import { auditSelfHostedSpecs } from './audit.ts'
import { renderSelfHostedComposeYaml } from './compose.ts'
import { classifyLicensePolicy } from './license-policy.ts'
import { generateCycloneDxSbom } from './sbom.ts'
import { loadDefaultSelfHostedSpecs } from './specs.ts'
import type { OssGovernanceEngine } from './types.ts'

export { auditSelfHostedSpecs } from './audit.ts'
export { renderSelfHostedComposeYaml } from './compose.ts'
export * from './db-governance.ts'
export { classifyLicensePolicy } from './license-policy.ts'
export { generateCycloneDxSbom } from './sbom.ts'
export { loadDefaultSelfHostedSpecs } from './specs.ts'
export * from './types.ts'

export function createOssGovernanceEngine(): OssGovernanceEngine {
  return {
    loadDefaultSelfHostedSpecs,
    auditSelfHostedSpecs,
    classifyLicensePolicy,
    generateCycloneDxSbom,
    renderSelfHostedComposeYaml,
  }
}
