import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { expectError, gitIn, makeProject } from './helpers.mjs'

test('Git v2 CLI: an unregistered ID is refused before contacting a remote writer', t => {
  const p = makeProject()
  t.after(p.cleanup)
  const id = 'FRZ09-UI-NOT-REGISTERED'
  const origin = p.scratch('origin.git')
  const log = p.scratch('receive-attempts')
  const receiver = p.scratch('deny-receive')
  const prs = p.scratch('open-prs.json')
  fs.writeFileSync(prs, '[]')
  fs.writeFileSync(log, '')
  fs.writeFileSync(receiver, '#!/bin/sh\nprintf "attempt\\n" >> "$ENG_TEST_RECEIVE_LOG"\nexit 1\n', { mode: 0o700 })
  const env = {
    GIT_ALLOW_PROTOCOL: 'file', ENG_TEST_RECEIVE_LOG: log, ENG_OPEN_PRS_FILE: prs,
    ENG_CLAIMS_MODE: 'git-v2', ENG_CLAIMS_GIT_TOKEN: randomBytes(32).toString('base64url'),
    GH_TOKEN: undefined, GITHUB_TOKEN: undefined,
  }
  // The mock host contains only a fixture commit and an active cutover marker.
  gitIn(p.base, ['clone', '--bare', '-q', p.root, origin], { env })
  gitIn(origin, ['update-ref', 'refs/heads/eng-claim-v2-active', 'refs/heads/main'])
  p.git(['remote', 'add', 'origin', origin])
  p.git(['switch', '-qc', 'agent/intake-contract'])
  p.git(['config', 'remote.origin.receivepack', receiver])
  // Positive control: an actual Git push attempt reaches the spy even when
  // rejected without modifying a ref (a final-ref-only check would miss it).
  const probe = p.git(['push', '--dry-run', 'origin', 'HEAD:refs/heads/test-probe'], { env, check: false })
  assert.notEqual(probe.code, 0)
  assert.equal(fs.readFileSync(log, 'utf8'), 'attempt\n')
  fs.writeFileSync(log, '')
  const refs = () => gitIn(origin, ['show-ref', '--heads']).stdout
  const before = { refs: refs(), state: p.read('.eng/state.json'), events: p.read('.eng/events.jsonl') }
  assert.equal(Object.hasOwn(JSON.parse(before.state).tasks, id), false)
  expectError(p.run(['task', 'claim', id, '--agent', 'station'], { env }), 1, 'not_found')
  assert.equal(fs.readFileSync(log, 'utf8'), '')
  assert.equal(refs(), before.refs)
  assert.equal(p.read('.eng/state.json'), before.state)
  assert.equal(p.read('.eng/events.jsonl'), before.events)
  assert.equal(p.exists('.eng/locks/task-' + id + '.lock'), false)
})
