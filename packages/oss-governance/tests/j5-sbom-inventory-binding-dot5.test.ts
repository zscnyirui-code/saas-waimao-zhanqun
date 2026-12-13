// J5-01/05: static inventory bindings only. No registry, image, or scanner is involved.
import { OSS_COMPONENT_CATALOG, type OssComponentEntry } from '@platform/adapters'
import { expect, it } from 'vitest'
import { type CycloneDxSbomDocument, createOssGovernanceEngine, type SelfHostedContainerSpec } from '../src/index.ts'

const generatedAtIso = '2026-12-13T00:00:00.000Z'
type Component = CycloneDxSbomDocument['components'][number]

function byName(components: readonly Component[], name: string) {
  const matches = components.filter((item) => item.name === name)
  expect(matches, name).toHaveLength(1)
  const item = matches[0]
  if (!item) throw new Error('Missing component: ' + name)
  return item
}

function property(item: Component, name: string, value: string) {
  expect(
    item.properties.filter((p) => p.name === name),
    item.name + ':' + name,
  ).toEqual([{ name, value }])
}

function checkBindings(sbom: CycloneDxSbomDocument, specs: readonly SelfHostedContainerSpec[], catalog: readonly OssComponentEntry[]) {
  const containers = sbom.components.filter((c) => c.type === 'container')
  const adapters = sbom.components.filter((c) => c.type === 'application')
  expect(new Set(specs.map((spec) => spec.key)).size).toBe(9)
  expect(containers).toHaveLength(9)
  expect(new Set(containers.map((c) => c.purl)).size).toBe(9)

  for (const spec of specs) {
    const container = byName(containers, 'selfhosted/' + spec.key)
    const [repository, digest] = spec.imageWithDigest.split('@')
    expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/)
    const [identity, params] = container.purl.split('?')
    expect(identity).toBe('pkg:oci/' + spec.key + '@' + digest)
    expect(new URLSearchParams(params).getAll('repository_url')).toEqual([repository])
    expect(container.version).toBe(spec.upstreamVersion)
    expect(container.licenses.map((l) => l.license.id)).toEqual([spec.licenseSpdx])
    property(container, 'imageWithDigest', spec.imageWithDigest)
    property(container, 'fallbackBuiltinModule', spec.fallbackBuiltinModule)

    const code = spec.key === 'trigger_dev' ? 'triggerdev' : spec.key
    const entry = catalog.find((item) => item.code === code)
    if (!entry) throw new Error('Missing catalog entry: ' + code)
    const adapter = byName(adapters, 'platform-adapter/' + code)
    expect(adapter.version).toBe(spec.upstreamVersion)
    expect(adapter.licenses.map((l) => l.license.id)).toEqual([entry.license])
    property(adapter, 'exitStrategy', entry.exitStrategy)
    property(container, 'exitStrategy', entry.exitStrategy)
    property(adapter, 'maxDataLevel', entry.maxDataLevel)
    property(adapter, 'stateful', String(entry.stateful))
    property(adapter, 'roleInPlatform', entry.roleInPlatform)
  }
}

it('binds each default OCI repository and digest to its own container and adapter metadata', () => {
  const engine = createOssGovernanceEngine()
  checkBindings(engine.generateCycloneDxSbom({ generatedAtIso }), engine.loadDefaultSelfHostedSpecs(), OSS_COMPONENT_CATALOG)
})

it('joins by service identity, including trigger_dev, when the two lists use different orders', () => {
  const engine = createOssGovernanceEngine()
  // Distinct local labels also detect a generator silently falling back to its default inputs.
  const specs = engine.loadDefaultSelfHostedSpecs().map((spec) => ({ ...spec, fallbackBuiltinModule: 'fixture/' + spec.key }))
  const catalog = OSS_COMPONENT_CATALOG.map((entry) => ({ ...entry, exitStrategy: 'fixture/' + entry.code + '/exit' }))
  for (const input of [
    { containerSpecs: specs.toReversed(), adapterCatalog: catalog },
    { containerSpecs: specs, adapterCatalog: catalog.toReversed() },
  ]) {
    checkBindings(engine.generateCycloneDxSbom({ generatedAtIso, ...input }), specs, catalog)
  }
})
