import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultWebhookHostResolver } from '../src/default-webhook-host-resolver.ts'

// This whole module is replaced, including the default constructor. No real
// resolver, DNS servers, IP addresses, timers, or network services participate.
const fixture = vi.hoisted(() => ({
  constructed: [] as unknown[],
  configured: [] as number[],
  queried: [] as number[],
  configError: false,
}))

vi.mock('node:dns/promises', () => ({
  Resolver: class MemoryResolver {
    readonly id: number
    ready = false
    constructor(options?: unknown) {
      this.id = fixture.constructed.push(options)
    }
    setServers(_servers: string[]): void {
      fixture.configured.push(this.id)
      if (fixture.configError) throw new Error('fixture configuration unavailable')
      this.ready = true
    }
    async resolve4(_label: string): Promise<string[]> {
      if (!this.ready) throw new Error('unconfigured fixture')
      fixture.queried.push(this.id)
      return ['in-memory-answer']
    }
    async resolve6(_label: string): Promise<string[]> {
      if (!this.ready) throw new Error('unconfigured fixture')
      fixture.queried.push(this.id)
      return []
    }
  },
}))

beforeEach(() => {
  fixture.constructed.length = 0
  fixture.configured.length = 0
  fixture.queried.length = 0
  fixture.configError = false
})

describe('outbound CRM resolver construction and configuration (memory only)', () => {
  it('constructs lazily with the documented timeout and tries; reuses the configured instance', async () => {
    const resolve = createDefaultWebhookHostResolver({ servers: [] })
    expect(fixture.constructed).toEqual([])
    await resolve('fixture')
    await resolve('fixture')
    expect(fixture.constructed).toEqual([{ timeout: 2000, tries: 2 }])
    expect(fixture.configured).toEqual([1])
    expect(fixture.queried).toEqual([1, 1, 1, 1])
  })

  it('forwards caller-supplied timeout and tries to the constructor', async () => {
    const resolve = createDefaultWebhookHostResolver({ servers: [], timeoutMs: 550, tries: 3 })
    await resolve('fixture')
    expect(fixture.constructed).toEqual([{ timeout: 550, tries: 3 }])
    expect(fixture.configured).toEqual([1])
  })

  it('surfaces a configuration error before calling either in-memory query method', async () => {
    fixture.configError = true
    const resolve = createDefaultWebhookHostResolver({ servers: [] })
    await expect(resolve('fixture')).rejects.toThrow('fixture configuration unavailable')
    expect(fixture.configured).toEqual([1])
    expect(fixture.queried).toEqual([])
  })

  it('constructs a fresh instance on the next call after configuration failed, and caches only that success', async () => {
    fixture.configError = true
    const resolve = createDefaultWebhookHostResolver({ servers: [] })
    await expect(resolve('fixture')).rejects.toThrow('fixture configuration unavailable')
    fixture.configError = false
    await expect(resolve('fixture')).resolves.toEqual(['in-memory-answer'])
    await expect(resolve('fixture')).resolves.toEqual(['in-memory-answer'])
    expect(fixture.configured).toEqual([1, 2])
    expect(fixture.queried).toEqual([2, 2, 2, 2])
  })
})
