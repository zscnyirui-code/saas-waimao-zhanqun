import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { readGitClaimPolicy } from '../github/claims-git-v2-policy.mjs'

const hash = (s) => createHash('sha256').update(s).digest('hex')
const marker = '/git/ref/heads/eng-claim-v2-active'
const legacy = '/git/ref/heads/eng-claims'
const path = (id) => `/git/ref/heads/eng-claim-v2/${hash(id)}`
const commit = 'a'.repeat(40)
const branch = 'agent/alpha'
const encoded = (data) => ({ encoding: 'base64', content: Buffer.from(JSON.stringify(data)).toString('base64') })

test('policy reads the marker and exact task only, using confirmed commit', async () => {
  const hits = []
  const result = await readGitClaimPolicy(['ABC-1'], branch, async (p) => {
    hits.push(p)
    if (p === legacy) return null
    if ([marker, path('ABC-1')].includes(p)) return { object: { sha: commit, type: 'commit' } }
    return encoded({ schema: 1, owner: hash('owner'), branch: hash(`eng-claim-branch-v2:${branch}`), expiry: 101 })
  }, 100)
  assert.deepEqual(hits, [marker, legacy, path('ABC-1'), `/contents/lease.json?ref=${commit}`])
  assert.equal(result.claims['ABC-1'].branch, branch)
  assert.equal(result.problems.length, 0)
})

test('policy cannot accept conflicting writers, expired or other-branch locks, or unverifiable XR', async () => {
  const get = async (p) => {
    if (p === legacy) return null
    if (p.startsWith('/git/ref/')) return { object: { sha: commit, type: 'commit' } }
    return encoded({ schema: 1, owner: hash('owner'), branch: hash('eng-claim-branch-v2:agent/other'), expiry: 100 })
  }
  assert.equal((await readGitClaimPolicy([], branch, async () => null, 100)).mode, 'legacy')
  assert.equal((await readGitClaimPolicy(['ABC-1'], branch, get, 100)).claims['ABC-1'], undefined)
  assert.equal((await readGitClaimPolicy(['XR-ABC-1'], branch, get, 100)).problems.length, 1)
  assert.equal((await readGitClaimPolicy(['ABC-1'], branch, async () => ({ object: { sha: commit, type: 'commit' } }), 100)).claims, null)
  assert.equal((await readGitClaimPolicy(['ABC-1'], branch, async () => { throw Error('synthetic outage') }, 100)).claims, null)
})
