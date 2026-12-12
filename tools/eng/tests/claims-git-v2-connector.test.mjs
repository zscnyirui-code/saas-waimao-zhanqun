import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeConnectorWriter } from '../github/claims-git-v2-connector.mjs'
import { bridgeConfig, bridgeWrite } from '../lib/claims-git-v2-bridge.mjs'

const repo = 'example/repo'
const ref = `refs/heads/eng-claim-v2/${'a'.repeat(64)}`
const marker = 'refs/heads/eng-claim-v2-active'
const legacy = 'refs/heads/eng-claims'
const anchor = '1'.repeat(40)

function fixture() {
  const refs = new Map([[marker, anchor]])
  const objects = new Map()
  const trace = []
  let seq = 2
  const save = (key, args) => {
    const id = (seq++).toString(16).padStart(40, '0')
    objects.set(id, args)
    return { [key]: { sha: id } }
  }
  let loseResponse = false
  const mocks = {
    create_blob: (arg) => save('blob', arg),
    create_tree: (arg) => save('tree', arg),
    create_commit: (arg) => save('commit', arg),
    create_branch({ branch_name, sha }) {
      const target = `refs/heads/${branch_name}`
      if (refs.has(target)) throw new Error('exists')
      refs.set(target, sha)
      if (loseResponse) throw new Error('response lost')
      return { ok: true }
    },
    update_ref({ branch_name, sha, force, expected_sha }) {
      const target = `refs/heads/${branch_name}`
      assert.equal(force, false)
      assert.equal(objects.get(sha).parent_sha, expected_sha)
      if (refs.get(target) !== expected_sha) throw new Error('not fast-forward')
      refs.set(target, sha)
      return { ok: true }
    },
  }
  const tools = Object.fromEntries(Object.entries(mocks).map(([action, func]) =>
    [`mcp__codex_apps__github_${action}`, async (arg) => {
      assert.equal(arg.repository_full_name, repo)
      trace.push([action, arg])
      return { structuredContent: func(arg) }
    }]))
  const write = makeConnectorWriter({ repository: repo, tools, readRefs: async (r, ids) => {
    assert.equal(r, repo)
    assert.deepEqual(ids, [marker, legacy, ref])
    return new Map(ids.filter(id => refs.has(id)).map(id => [id, refs.get(id)]))
  } })
  const req = (owner = 'b', parent = null, expiry = Date.now() + 60_000) => ({
    version: 1, repository: repo, ref, anchor, parent,
    lease: { schema: 1, owner: owner.repeat(64), branch: owner.repeat(64), expiry },
  })
  return { refs, trace, write, req, dropResponse: () => { loseResponse = true } }
}

test('connector initial concurrent branch creation records just one winner', async () => {
  const f = fixture()
  const [one, two] = await Promise.all([f.write(f.req('b')), f.write(f.req('c'))])
  assert.deepEqual([one.status, two.status].sort(), ['changed', 'written'])
  const winner = one.commit ?? two.commit
  assert.equal(f.refs.get(ref), winner)
  for (const [, arg] of f.trace.filter(([op]) => op === 'create_tree')) {
    assert.deepEqual(arg.tree_elements.map(x => x.path), ['lease.json'])
    assert.equal(arg.base_tree_sha, undefined)
  }
  for (const [, arg] of f.trace.filter(([op]) => op === 'create_blob')) {
    assert.deepEqual(Object.keys(JSON.parse(arg.content)).sort(), ['branch', 'expiry', 'owner', 'schema'])
  }
})

test('connector fast-forward updates, recovers a lost response, and refuses wrong or legacy authority', async () => {
  const f = fixture()
  f.dropResponse()
  const first = await f.write(f.req())
  assert.equal(first.status, 'written')
  const next = await f.write(f.req('b', first.commit, 0))
  assert.equal(next.status, 'written')
  assert.equal(f.refs.get(ref), next.commit)
  assert.equal((await f.write(f.req('b', first.commit))).status, 'changed')
  const writes = f.trace.length
  f.refs.set(legacy, '2'.repeat(40))
  await assert.rejects(f.write(f.req('b', next.commit)))
  assert.equal(f.trace.length, writes)
  await assert.rejects(f.write({ ...f.req(), repository: 'elsewhere/repo' }))
  await assert.rejects(f.write({ ...f.req(), ref: 'refs/heads/main' }))
})

test('bridge bind rejects different hosts and never passes GitHub or worker secrets to child', () => {
  const old = { ...process.env }
  try {
    process.env.ENG_CLAIMS_GITHUB_BRIDGE = '/bin/cat'
    process.env.GH_TOKEN = 'dummy'
    process.env.ENG_CLAIMS_GIT_TOKEN = 'dummy'
    assert.deepEqual(bridgeConfig('https://github.com/example/repo.git'), { executable: '/bin/cat', repository: repo })
    assert.throws(() => bridgeConfig('https://github.com.example.org/example/repo.git'))
    assert.throws(() => bridgeWrite({ root: process.cwd() }, {
      bridge: bridgeConfig('https://github.com/example/repo.git'), anchor,
      owner: 'b'.repeat(64), branch: 'c'.repeat(64),
    }, ref, undefined, 0), { code: 'claims_unreachable' })
  } finally {
    for (const key of ['ENG_CLAIMS_GITHUB_BRIDGE', 'GH_TOKEN', 'ENG_CLAIMS_GIT_TOKEN']) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
  }
})
