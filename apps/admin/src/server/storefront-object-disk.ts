// 静态站点目录里的安全落盘。单独成文件：运营台的测试与类型检查经 kyb-submission 引用它，不能连带整个建站编译器。
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { StoredObjectMeta } from '@platform/adapters'
import { AppError } from '@platform/core'

export async function assertSafeDiskTarget(rootDir: string, candidatePath: string): Promise<void> {
  const resolvedRoot = path.resolve(rootDir)
  const resolvedCandidate = path.resolve(candidatePath)
  if (resolvedCandidate !== resolvedRoot && !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new AppError('invalid_input', 'refusing to access storefront artifact outside STOREFRONT_STATIC_ROOT')
  }
  try {
    const st = await lstat(resolvedRoot)
    if (st.isSymbolicLink()) {
      throw new AppError('invalid_input', 'STOREFRONT_STATIC_ROOT must not be a symlink')
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  const relParts = path.relative(resolvedRoot, resolvedCandidate).split(path.sep).filter(Boolean)
  let current = resolvedRoot
  for (const part of relParts) {
    current = path.join(current, part)
    try {
      const st = await lstat(current)
      if (st.isSymbolicLink()) {
        throw new AppError('invalid_input', 'refusing to traverse symlink inside STOREFRONT_STATIC_ROOT')
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
}

export async function writeAtomicDiskFile(rootDir: string, targetFile: string, body: Uint8Array | string): Promise<void> {
  await assertSafeDiskTarget(rootDir, targetFile)
  await mkdir(path.dirname(targetFile), { recursive: true })
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`
  await writeFile(tmpFile, body)
  await rename(tmpFile, targetFile)
}

/** 只落盘、不在进程内存里留副本的写入；路径与元数据同下面的镜像存储，读取走它的磁盘回落。 */
export async function writeStorefrontObjectToDisk(
  staticRootDir: string,
  input: { readonly tenantId: string; readonly path: string; readonly body: Uint8Array; readonly contentType: string },
): Promise<void> {
  const root = path.resolve(staticRootDir)
  const objFile = path.resolve(root, 'objects', ...input.path.split('/').filter(Boolean))
  const meta: StoredObjectMeta = {
    key: `${input.tenantId}/${input.path}`,
    tenantId: input.tenantId,
    sizeBytes: input.body.byteLength,
    sha256: createHash('sha256').update(input.body).digest('hex'),
    contentType: input.contentType,
  }
  await writeAtomicDiskFile(root, objFile, input.body)
  await writeAtomicDiskFile(root, `${objFile}.__meta__.json`, JSON.stringify(meta))
}
