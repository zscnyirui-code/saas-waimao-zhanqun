import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SelfHostedContainerSpec } from './types.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function resolveDefaultStackPath(): string {
  const fromSrc = path.resolve(HERE, '../../../infra/selfhosted/selfhosted-stack.json')
  if (fs.existsSync(fromSrc)) return fromSrc
  return path.resolve(process.cwd(), 'infra/selfhosted/selfhosted-stack.json')
}

function freezeSpec(spec: SelfHostedContainerSpec): SelfHostedContainerSpec {
  return Object.freeze({
    ...spec,
    excludedProprietaryPaths: Object.freeze([...spec.excludedProprietaryPaths]),
    egressAllowlistDomains: Object.freeze([...spec.egressAllowlistDomains]),
    mountedSecretRefs: Object.freeze([...spec.mountedSecretRefs]),
  })
}

export function loadDefaultSelfHostedSpecs(): readonly SelfHostedContainerSpec[] {
  const stackPath = resolveDefaultStackPath()
  const raw = fs.readFileSync(stackPath, 'utf8')
  const parsed = JSON.parse(raw) as { services?: SelfHostedContainerSpec[] }
  if (!Array.isArray(parsed.services)) {
    throw new Error(`Invalid selfhosted stack manifest at ${stackPath}`)
  }
  return Object.freeze(parsed.services.map(freezeSpec))
}
