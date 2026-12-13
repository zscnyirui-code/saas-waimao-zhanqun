// 默认 Webhook 主机解析器（I6-06）：独立 Resolver 实例 + 指定公共 DNS 服务器，不碰进程级 DNS 设置，不走系统 lookup。

import { Resolver } from 'node:dns/promises'

interface ResolverLike {
  setServers(servers: string[]): void
  resolve4(host: string): Promise<string[]>
  resolve6(host: string): Promise<string[]>
}

export interface DefaultWebhookHostResolverOptions {
  readonly servers?: readonly string[]
  readonly resolve4?: (host: string) => Promise<string[]>
  readonly resolve6?: (host: string) => Promise<string[]>
  /** 单次查询超时（毫秒），默认 2000 */
  readonly timeoutMs?: number
  /** 每个 DNS 服务器的尝试次数，默认 2 */
  readonly tries?: number
  readonly createResolver?: (resolverOptions: { readonly timeout: number; readonly tries: number }) => ResolverLike
}

/** 同时查 A 与 AAAA 并合并；单族失败不致命，两族都失败或合并为空则拒绝。本函数不判公网，复核由投递路径完成。 */
export function createDefaultWebhookHostResolver(opts: DefaultWebhookHostResolverOptions = {}): (hostname: string) => Promise<readonly string[]> {
  const servers = [...(opts.servers ?? ['8.8.8.8'])]
  const resolverOptions = { timeout: opts.timeoutMs ?? 2000, tries: opts.tries ?? 2 }
  const create = opts.createResolver ?? ((o: { readonly timeout: number; readonly tries: number }): ResolverLike => new Resolver({ ...o }))
  let instance: ResolverLike | undefined
  // setServers 失败时不缓存实例：本次调用抛错（fail-closed），下次重新创建
  const getResolver = (): ResolverLike => {
    if (!instance) {
      const fresh = create(resolverOptions)
      fresh.setServers(servers)
      instance = fresh
    }
    return instance
  }

  return async (hostname: string): Promise<readonly string[]> => {
    const resolver = getResolver()
    const q4 = opts.resolve4 ?? ((h: string) => resolver.resolve4(h))
    const q6 = opts.resolve6 ?? ((h: string) => resolver.resolve6(h))
    const [a, aaaa] = await Promise.allSettled([q4(hostname), q6(hostname)])
    const ips = [...(a.status === 'fulfilled' ? a.value : []), ...(aaaa.status === 'fulfilled' ? aaaa.value : [])]
    if (ips.length === 0) {
      throw new Error(`DNS 解析失败或结果为空：${hostname}`)
    }
    return [...new Set(ips)]
  }
}
