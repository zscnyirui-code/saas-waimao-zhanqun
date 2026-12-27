// Batch 30: the minute job publishes first and retries webhooks afterwards, so a slow endpoint delays nobody's scheduled
// publish; the retries still run when publishing fails or the admin app is away, and the job still reports the failure.
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const steps: string[] = []
const publish = vi.fn()

vi.mock('node:fs', () => ({ default: { readFileSync: () => '{}' } }))
vi.mock('@platform/db', () => ({ connectFromEnv: async () => ({ close: async () => {} }) }))
vi.mock('../../../packages/db-repositories/src/tenant-webhook-dispatch.ts', () => ({
  retryDueWebhookDeliveries: async () => {
    steps.push('retry')
    return { delivered: 0, failed: 0 }
  },
}))
vi.mock('../src/server/scheduled-publish-runner.ts', () => ({ recordRunnerHeartbeat: async () => {}, runDueScheduledPublishes: publish }))
vi.mock('../src/server/scheduled-publish-token.ts', () => ({ RUNNER_TOKEN_HEADER: 'x-runner', scheduledPublishRunnerToken: () => 't' }))

const env = { ...process.env }
const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
  throw new Error(`exit ${code}`)
}) as never)
vi.spyOn(console, 'error').mockImplementation(() => {})
const run = () => import('../scripts/run-scheduled-publishes.ts')

beforeEach(() => {
  vi.resetModules()
  steps.length = 0
  process.exitCode = undefined
  publish.mockReset().mockImplementation(async () => {
    steps.push('publish')
    return { published: 0, notPublished: 0 }
  })
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }))
})
afterAll(() => {
  process.env = env
  process.exitCode = undefined
  exit.mockRestore()
  vi.unstubAllGlobals()
})

it('publishes before it retries', async () => {
  await run()
  expect(steps).toEqual(['publish', 'retry'])
  expect(process.exitCode).toBeUndefined()
})

it('still retries when the admin app cannot be reached, and fails the job', async () => {
  vi.stubGlobal('fetch', async () => {
    throw new Error('refused')
  })
  await run()
  expect(steps).toEqual(['retry'])
  expect(process.exitCode).toBe(1)
})

it('still retries when publishing throws, and fails the job', async () => {
  publish.mockRejectedValue(new Error('database away'))
  await expect(run()).rejects.toThrow('database away')
  expect(steps).toEqual(['retry'])
})
