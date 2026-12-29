// LAUNCH-P0-TESTSERVER-STOREFRONT：测试服/单机买家站静态发布产物原子落盘器与命令行入口。
// 将已编译的买家站版本按与后台 STOREFRONT_STATIC_ROOT 同构的目录布局（objects/ + routes/ + releases/*.manifest.json）
// 原子写入静态根目录（先写全部对象与版本清单，最后原子切换域名路由指针），并严格拦截路径穿越与符号链接。

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AppError, type FactRecord, type TrustLevel } from '@platform/core'
import { type CompileInput, compileStaticSiteRelease } from './compiler.ts'
import { FULL_BLOCK_REGISTRY } from './extended-blocks.ts'
import type { CompiledReleaseArtifact, RenderAssetMeta, SiteSpec } from './types.ts'

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

export type StorefrontDiskServingState = NonNullable<CompileInput['servingState']>

export interface StaticReleaseDiskManifest {
  readonly schemaVersion: 1
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname: string
  readonly storagePrefix: string
  readonly trustLevel: TrustLevel
  readonly servingState: StorefrontDiskServingState
  readonly redirectMap: Readonly<Record<string, string>>
  readonly filePaths: readonly string[]
  readonly writtenAtIso: string
}

export interface WriteCompiledReleaseInput {
  readonly staticRootDir: string
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname: string
  readonly artifact?: CompiledReleaseArtifact
  readonly compileInput?: CompileInput
  readonly trustLevel?: TrustLevel
  readonly servingState?: StorefrontDiskServingState
  readonly redirectMap?: Readonly<Record<string, string>>
  readonly now?: () => Date
}

export interface WrittenStaticReleaseResult {
  readonly staticRootDir: string
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname: string
  readonly storagePrefix: string
  readonly routeFilePath: string
  readonly manifestFilePath: string
  readonly filePaths: readonly string[]
}

function normalizeSafeId(raw: string, field: string): string {
  const trimmed = raw.trim()
  if (!SAFE_ID_RE.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new AppError('invalid_input', `Invalid ${field} for static release writer`)
  }
  return trimmed
}

export function normalizeReleaseHostname(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, '')
  if (!trimmed || trimmed.length > 253 || !SAFE_HOSTNAME_RE.test(trimmed)) {
    throw new AppError('invalid_input', 'Invalid storefront hostname for static release writer')
  }
  return trimmed
}

export async function assertSafeStaticRootPath(rootDir: string, candidatePath: string): Promise<void> {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedCandidate = path.resolve(candidatePath)
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new AppError('invalid_input', 'Refusing to access path outside STOREFRONT_STATIC_ROOT')
  }
  try {
    const rootStat = await lstat(resolvedRoot)
    if (rootStat.isSymbolicLink()) {
      throw new AppError('precondition_failed', 'STOREFRONT_STATIC_ROOT must not be a symbolic link')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  const rel = path.relative(resolvedRoot, resolvedCandidate)
  if (!rel) return
  const parts = rel.split(path.sep).filter(Boolean)
  let cur = resolvedRoot
  for (const part of parts) {
    if (part === '.' || part === '..') {
      throw new AppError('invalid_input', 'Relative traversal segment is not allowed in STOREFRONT_STATIC_ROOT')
    }
    cur = path.join(cur, part)
    try {
      const st = await lstat(cur)
      if (st.isSymbolicLink()) {
        throw new AppError('precondition_failed', 'Refusing to traverse symbolic link inside STOREFRONT_STATIC_ROOT')
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
}

async function writeAtomicFile(rootDir: string, targetFile: string, content: Uint8Array | string): Promise<void> {
  await assertSafeStaticRootPath(rootDir, targetFile)
  await mkdir(path.dirname(targetFile), { recursive: true })
  await assertSafeStaticRootPath(rootDir, path.dirname(targetFile))
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`
  await assertSafeStaticRootPath(rootDir, tmpFile)
  await writeFile(tmpFile, content)
  await rename(tmpFile, targetFile)
}

function normalizeArtifactRelPath(rawPath: string): string {
  const cleaned = rawPath.replace(/^\/+/, '').trim()
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('\\')) {
    throw new AppError('invalid_input', `Invalid compiled artifact file path: ${rawPath}`)
  }
  const segments = cleaned.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new AppError('invalid_input', `Unsafe compiled artifact file path: ${rawPath}`)
  }
  return segments.join('/')
}

export async function writeCompiledReleaseToStaticRoot(input: WriteCompiledReleaseInput): Promise<WrittenStaticReleaseResult> {
  if (!input.staticRootDir?.trim()) {
    throw new AppError('invalid_input', 'staticRootDir must be a non-empty directory path')
  }
  const root = path.resolve(input.staticRootDir)
  await assertSafeStaticRootPath(root, root)

  const tenantId = normalizeSafeId(input.tenantId, 'tenantId')
  const releaseId = normalizeSafeId(input.releaseId, 'releaseId')
  const hostname = normalizeReleaseHostname(input.hostname)

  const artifact =
    input.artifact ??
    (input.compileInput
      ? compileStaticSiteRelease(input.compileInput, FULL_BLOCK_REGISTRY)
      : (() => {
          throw new AppError('invalid_input', 'Either artifact or compileInput must be provided')
        })())

  const trustLevel: TrustLevel = input.trustLevel ?? input.compileInput?.trustLevel ?? 'T0'
  const servingState: StorefrontDiskServingState = input.servingState ?? input.compileInput?.servingState ?? 'NORMAL'
  const redirectMap: Readonly<Record<string, string>> = input.redirectMap ? { ...input.redirectMap } : {}
  const nowIso = (input.now ?? (() => new Date()))().toISOString()

  const storagePrefix = `releases/${tenantId}/${releaseId}`
  const sortedEntries = Object.entries<{ readonly content: string | Uint8Array; readonly contentType: string }>({ ...artifact.files, ...artifact.binaryFiles })
    .map(([rawRel, file]) => [normalizeArtifactRelPath(rawRel), file] as const)
    .sort(([a], [b]) => a.localeCompare(b))

  if (sortedEntries.length === 0 || !sortedEntries.some(([rel]) => rel === 'index.html' || rel.endsWith('/index.html'))) {
    throw new AppError('invalid_input', 'Compiled release must contain at least one index.html entry')
  }

  for (const [relPath, file] of sortedEntries) {
    const objectKey = `${storagePrefix}/${relPath}`
    const objectFile = path.resolve(root, 'objects', ...objectKey.split('/'))
    const metaFile = `${objectFile}.__meta__.json`
    const bytes = typeof file.content === 'string' ? Buffer.from(file.content, 'utf8') : Buffer.from(file.content)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const meta = {
      path: objectKey,
      tenantId,
      contentType: file.contentType,
      sizeBytes: bytes.byteLength,
      sha256,
    }
    await writeAtomicFile(root, objectFile, bytes)
    await writeAtomicFile(root, metaFile, JSON.stringify(meta))
  }

  const filePaths = sortedEntries.map(([rel]) => rel)
  const manifest: StaticReleaseDiskManifest = {
    schemaVersion: 1,
    tenantId,
    releaseId,
    hostname,
    storagePrefix,
    trustLevel,
    servingState,
    redirectMap,
    filePaths,
    writtenAtIso: nowIso,
  }
  const manifestFilePath = path.resolve(root, 'releases', tenantId, `${releaseId}.manifest.json`)
  await writeAtomicFile(root, manifestFilePath, JSON.stringify(manifest))

  const routePointer = {
    hostname,
    tenantId,
    releaseId,
    storagePrefix,
  }
  const routeFilePath = path.resolve(root, 'routes', `${encodeURIComponent(hostname)}.json`)
  await writeAtomicFile(root, routeFilePath, JSON.stringify(routePointer))

  return {
    staticRootDir: root,
    tenantId,
    releaseId,
    hostname,
    storagePrefix,
    routeFilePath,
    manifestFilePath,
    filePaths,
  }
}

interface CliCompileBundleJson {
  readonly tenantId: string
  readonly releaseId: string
  readonly hostname: string
  readonly baseUrl?: string
  readonly trustLevel?: TrustLevel
  readonly servingState?: StorefrontDiskServingState
  readonly today: string
  readonly site: SiteSpec
  readonly theme: CompileInput['theme']
  readonly confirmedFacts?: ReadonlyArray<FactRecord>
  readonly assets?: ReadonlyArray<RenderAssetMeta>
  readonly redirectMap?: Readonly<Record<string, string>>
  readonly turnstileSiteKey?: string
}

function parseCliFlag(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  if (idx < 0) return undefined
  return args[idx + 1]
}

export async function renderCompileBundleFileToStaticRoot(params: {
  readonly bundleJsonPath: string
  readonly staticRootDir: string
  readonly hostnameOverride?: string
}): Promise<WrittenStaticReleaseResult> {
  const raw = JSON.parse(await readFile(path.resolve(params.bundleJsonPath), 'utf8')) as CliCompileBundleJson
  const hostname = normalizeReleaseHostname(params.hostnameOverride ?? raw.hostname)
  const confirmedFacts = new Map<string, FactRecord>((raw.confirmedFacts ?? []).map((f) => [f.id, f]))
  const assets = new Map<string, RenderAssetMeta>((raw.assets ?? []).map((a) => [a.id, a]))
  const turnstileSiteKey =
    raw.turnstileSiteKey?.trim() || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || process.env.TURNSTILE_SITE_KEY?.trim() || undefined
  const compileInput: CompileInput = {
    tenantId: raw.tenantId,
    releaseId: raw.releaseId,
    baseUrl: raw.baseUrl ?? `https://${hostname}`,
    trustLevel: raw.trustLevel ?? 'T0',
    servingState: raw.servingState ?? 'NORMAL',
    today: raw.today,
    site: raw.site,
    theme: raw.theme,
    confirmedFacts,
    assets,
    ...(turnstileSiteKey ? { turnstileSiteKey } : {}),
  }
  return writeCompiledReleaseToStaticRoot({
    staticRootDir: params.staticRootDir,
    tenantId: raw.tenantId,
    releaseId: raw.releaseId,
    hostname,
    compileInput,
    trustLevel: compileInput.trustLevel,
    servingState: compileInput.servingState,
    redirectMap: raw.redirectMap,
  })
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  const args = process.argv.slice(2)
  const bundleJsonPath = parseCliFlag(args, '--bundle')
  const staticRootDir = parseCliFlag(args, '--static-root') ?? process.env.STOREFRONT_STATIC_ROOT ?? ''
  const hostnameOverride = parseCliFlag(args, '--hostname')
  if (!bundleJsonPath || !staticRootDir) {
    console.error('用法：node apps/renderer/src/release-writer.ts --bundle <compile-bundle.json> --static-root <STOREFRONT_STATIC_ROOT> [--hostname <domain>]')
    process.exit(1)
  }
  const written = await renderCompileBundleFileToStaticRoot({
    bundleJsonPath,
    staticRootDir,
    hostnameOverride,
  })
  console.log(
    JSON.stringify({
      ok: true,
      hostname: written.hostname,
      tenantId: written.tenantId,
      releaseId: written.releaseId,
      storagePrefix: written.storagePrefix,
      filesCount: written.filePaths.length,
    }),
  )
}
