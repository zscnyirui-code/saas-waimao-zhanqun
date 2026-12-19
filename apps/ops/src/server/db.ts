// 平台运营台（apps/ops）真库连接单例：
// 固定使用 DB_ENTRY=ops（仅开放 app_platform / app_auth，经 packages/db-repositories/src/ops-platform-wiring.ts 建立连接）。

import { connectOpsDbFromEnv } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDbInstance = Awaited<ReturnType<typeof connectOpsDbFromEnv>>

const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<OpsDbInstance> }

export function hasConfiguredOpsDatabase(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return Boolean(env.DATABASE_URL?.trim())
}

export function getOpsDb(): Promise<OpsDbInstance> {
  if (!globalForOpsDb.__platformOpsDb) {
    globalForOpsDb.__platformOpsDb = connectOpsDbFromEnv().catch((err) => {
      globalForOpsDb.__platformOpsDb = undefined
      throw err
    })
  }
  return globalForOpsDb.__platformOpsDb
}
