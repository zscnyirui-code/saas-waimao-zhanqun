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

type RawSelfHostedContainerSpec = Omit<SelfHostedContainerSpec, 'releaseAgeDays'> & {
  readonly releaseAgeDays?: number
}

const MS_PER_DAY = 86_400_000

function resolveReleaseAgeDays(spec: RawSelfHostedContainerSpec, nowMs: number): number {
  if (typeof spec.upstreamPublishedAt === 'string' && spec.upstreamPublishedAt.trim().length > 0) {
    const publishedMs = Date.parse(spec.upstreamPublishedAt)
    if (!Number.isFinite(publishedMs)) return Number.NaN
    return Math.floor((nowMs - publishedMs) / MS_PER_DAY)
  }
  return typeof spec.releaseAgeDays === 'number' ? spec.releaseAgeDays : Number.NaN
}

function freezeSpec(spec: RawSelfHostedContainerSpec, nowMs: number): SelfHostedContainerSpec {
  return Object.freeze({
    ...spec,
    releaseAgeDays: resolveReleaseAgeDays(spec, nowMs),
    excludedProprietaryPaths: Object.freeze([...spec.excludedProprietaryPaths]),
    egressAllowlistDomains: Object.freeze([...spec.egressAllowlistDomains]),
    mountedSecretRefs: Object.freeze([...spec.mountedSecretRefs]),
  })
}

export function loadDefaultSelfHostedSpecs(): readonly SelfHostedContainerSpec[] {
  const stackPath = resolveDefaultStackPath()
  const raw = fs.readFileSync(stackPath, 'utf8')
  const parsed = JSON.parse(raw) as { services?: RawSelfHostedContainerSpec[] }
  if (!Array.isArray(parsed.services)) {
    throw new Error(`Invalid selfhosted stack manifest at ${stackPath}`)
  }
  const nowMs = Date.now()
  return Object.freeze(parsed.services.map((spec) => freezeSpec(spec, nowMs)))
}
