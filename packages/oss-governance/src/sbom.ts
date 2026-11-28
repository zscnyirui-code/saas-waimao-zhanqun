import { OSS_COMPONENT_CATALOG, type OssComponentEntry } from '@platform/adapters'
import { classifyLicensePolicy } from './license-policy.ts'
import { loadDefaultSelfHostedSpecs } from './specs.ts'
import type { CycloneDxSbomDocument, R1SelfHostedServiceKey, SelfHostedContainerSpec } from './types.ts'

function catalogCodeToServiceKey(code: string): R1SelfHostedServiceKey | string {
  return code === 'triggerdev' ? 'trigger_dev' : code
}

function buildContainerPurl(spec: SelfHostedContainerSpec): string {
  const [imageRepo, digest] = spec.imageWithDigest.split('@')
  const digestPart = digest ? `@${digest}` : ''
  const repoParam = imageRepo ? `?repository_url=${encodeURIComponent(imageRepo)}` : ''
  return `pkg:oci/${spec.key}${digestPart}${repoParam}`
}

export function generateCycloneDxSbom(input: {
  readonly generatedAtIso: string
  readonly adapterCatalog?: readonly OssComponentEntry[]
  readonly containerSpecs?: readonly SelfHostedContainerSpec[]
}): CycloneDxSbomDocument {
  const catalog = input.adapterCatalog ?? OSS_COMPONENT_CATALOG
  const specs = input.containerSpecs ?? loadDefaultSelfHostedSpecs()

  const specByKey = new Map<string, SelfHostedContainerSpec>()
  for (const spec of specs) specByKey.set(spec.key, spec)

  const catalogByServiceKey = new Map<string, OssComponentEntry>()
  for (const entry of catalog) catalogByServiceKey.set(catalogCodeToServiceKey(entry.code), entry)

  const adapterComponents = catalog.map((entry) => {
    const matchedSpec = specByKey.get(catalogCodeToServiceKey(entry.code))
    const version = matchedSpec?.upstreamVersion ?? 'pinned'
    return {
      type: 'application' as const,
      name: `platform-adapter/${entry.code}`,
      version,
      licenses: [{ license: { id: entry.license } }],
      purl: `pkg:generic/platform-${entry.code}@${version}`,
      properties: [
        { name: 'exitStrategy', value: entry.exitStrategy },
        { name: 'localFallback', value: entry.localFallback },
        { name: 'maxDataLevel', value: entry.maxDataLevel },
        { name: 'stateful', value: String(entry.stateful) },
        { name: 'roleInPlatform', value: entry.roleInPlatform },
      ],
    }
  })

  const containerComponents = specs.map((spec) => {
    const matchedCatalog = catalogByServiceKey.get(spec.key)
    return {
      type: 'container' as const,
      name: `selfhosted/${spec.key}`,
      version: spec.upstreamVersion,
      licenses: [{ license: { id: spec.licenseSpdx } }],
      purl: buildContainerPurl(spec),
      properties: [
        { name: 'fallbackBuiltinModule', value: spec.fallbackBuiltinModule },
        { name: 'exitStrategy', value: matchedCatalog?.exitStrategy ?? spec.fallbackBuiltinModule },
        { name: 'imageWithDigest', value: spec.imageWithDigest },
        { name: 'includedInUnifiedBackup', value: String(spec.includedInUnifiedBackup) },
        { name: 'licensePolicy', value: classifyLicensePolicy(spec.licenseSpdx) },
      ],
    }
  })

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      timestamp: input.generatedAtIso,
      component: {
        name: 'trade-platform',
        version: '0.1.0',
        type: 'application',
      },
    },
    components: [...adapterComponents, ...containerComponents],
  }
}
