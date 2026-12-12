import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { observeTaskIntakeGitObjects } from '../lib/task-intake-git-observations.mjs'

const taskId = 'FRZ09-UI-OFFLINE-ONLY', filename = taskId + '.json'
const no = { status: 'unresolved', authorizes: false }
function fixture(t, format = 'sha1') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-git-objects-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8',
    stdio: ['pipe','pipe','pipe'], timeout: 3000,
    env: { PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' } }).trim()
  git(['init','-q','--bare','-b','main','--object-format=' + format])
  const blob = text => git(['hash-object','-w','--stdin'], text)
  const tree = lines => git(['mktree','-z'], lines.map(([mode, oid, name]) =>
    mode + ' ' + (mode === '040000' ? 'tree' : 'blob') + ' ' + oid + '\t' + name + '\0').join(''))
  const commit = (tree, parents, msg) => git(['commit-tree', tree, ...parents.flatMap(p => ['-p',p]), '-m',msg])
  const tip = oid => git(['update-ref','refs/heads/main',oid])
  const bytes = Buffer.from(JSON.stringify({ id: taskId, title: 'Offline fixture', kind:'feature', priority:'P1',
    deps:['FRZ-09'], accept:'No remote.' }) + '\n'), manifest = blob(bytes)
  const x = blob('unrelated'), other = blob('unrelated later'), oldManifest = blob('previous fixture')
  function treeAt({ item, fileMode = '100644', extraTop = false, extraNested = false, extraLeaf = false, alias = false } = {}) {
    const tasks = [['100644',oldManifest,'FRZ09-UI-OLD.json']]
    if (item) tasks.push([fileMode,item,filename])
    if (extraLeaf) tasks.push(['100644',other,'sibling'])
    if (alias) tasks.push(['100644',other,filename.toLowerCase()])
    const eng = [['040000',tree(tasks),'task-intake'], ['100644',x,'state.json']]
    if (extraNested) eng.push(['100644',other,'sibling'])
    const entries = [['040000',tree(eng),'.eng'], ['100644',x,'README']]
    if (extraTop) entries.push(['100644',other,'later'])
    return tree(entries)
  }
  const baseTree = treeAt(), headTree = treeAt({ item: manifest })
  const base = commit(baseTree, [], 'base'), head = commit(headTree, [base], 'candidate'), merge = commit(headTree, [base], 'squash')
  function observe(patch = {}) {return observeTaskIntakeGitObjects(root, {taskId, base, head, merge, main: merge, ...patch})}
  tip(merge)
  return {root,git,blob,commit,tip,treeAt,bytes,manifest,baseTree,headTree,base,head,merge,observe}
}
for (const format of ['sha1','sha256']) test(format + ': reads actual one-add candidate, squash and every main first-parent witness; no writes', t => {
  const f = fixture(t,format)
  const t2 = f.treeAt({item:f.manifest,extraTop:true}), second = f.commit(t2,[f.merge],'next')
  const side = f.commit(f.headTree,[f.base],'other side'), third = f.commit(t2,[second,side],'later main merge')
  f.tip(third)
  const snapshot = () => [f.git(['for-each-ref','--format=%(refname) %(objectname)']), f.git(['count-objects','-v'])]
  const before = snapshot(), out = f.observe({main:third})
  assert.deepEqual(snapshot(),before); assert.equal(out.status,'git-observed-only'); assert.equal(out.authorizes,false)
  assert.deepEqual(out.intentGit.headParents,[f.base]); assert.deepEqual(out.observationGit.mergeParents,[f.base])
  assert.equal(out.intentGit.headTree,f.headTree); assert.equal(out.observationGit.mergeTree,f.headTree)
  assert.equal(out.observationGit.mainTree,t2); assert.equal(out.observationGit.mergeBlob,f.manifest)
  assert.equal(out.observationGit.mainBlob,f.manifest); assert.equal(out.intentGit.blob,f.manifest)
  assert.equal(out.intentGit.sha256,createHash('sha256').update(f.bytes).digest('hex'))
  assert.deepEqual(out.observationGit.history,[[second,f.merge,t2,'100644',f.manifest],[third,second,t2,'100644',f.manifest]])
  assert(!JSON.stringify(out).includes('Offline fixture')); assert.equal(f.git(['remote']),'')
  f.tip(f.merge); assert.deepEqual(f.observe().observationGit.history,[])
})

test('refuses mixed full-tree changes (top level, nested, sibling, alias), non-regular mode, or existing path', t => {
  const f = fixture(t)
  for (const tweak of [{extraTop:true},{extraNested:true},{extraLeaf:true},{alias:true},{fileMode:'100755'},{fileMode:'120000'}, {item:undefined}]) {
    const tree = f.treeAt({item:f.manifest,...tweak}), head = f.commit(tree,[f.base],'bad head'), merge = f.commit(tree,[f.base],'bad squash')
    f.tip(merge); assert.deepEqual(f.observe({head,merge,main:merge}),no)
  }
  const tree = f.treeAt({item:f.blob('modified')}), head = f.commit(tree,[f.head],'edit'), merge = f.commit(tree,[f.head],'edit squash')
  f.tip(merge); assert.deepEqual(f.observe({base:f.head, head,merge,main:merge}),no)
})

test('does not infer squash from endpoint tree, second-parent reachability, or a replacement ref', t => {
  const f = fixture(t)
  const alt = f.commit(f.baseTree,[f.base],'alternative'), secondParent = f.commit(f.headTree,[alt,f.merge],'tip')
  f.tip(secondParent); assert.deepEqual(f.observe({main:secondParent}),no)
  const tree = f.treeAt({item:f.manifest,extraTop:true}), mixed = f.commit(tree,[f.base],'mixed')
  f.git(['replace',mixed,f.head]); f.tip(f.merge)
  assert.deepEqual(f.observe({head:mixed}),no)
  for (const parents of [[alt],[f.base,alt]]) {
    const h = f.commit(f.headTree,parents,'bad head'); assert.deepEqual(f.observe({head:h}),no)
    const m = f.commit(f.headTree,parents,'bad squash'); f.tip(m); assert.deepEqual(f.observe({merge:m,main:m}),no)
    f.tip(f.merge)
  }
  assert.deepEqual(f.observe({head:f.manifest}),no); assert.deepEqual(f.observe({main:'refs/heads/main'}),no)
  assert.deepEqual(f.observe({main:f.head}),no)
})

test('changed, removed, or mode-swapped intermediate state followed by exact restoration is not continuity', t => {
  const f = fixture(t)
  for (const tree of [f.treeAt({item:f.blob('changed')}),f.baseTree,f.treeAt({item:f.manifest,fileMode:'100755'})]) {
    const mid = f.commit(tree,[f.merge],'changed'), restored = f.commit(f.headTree,[mid],'restored')
    f.tip(restored); assert.deepEqual(f.observe({main:restored}),no)
  }
})

test('bounded history, exact main ref and missing Git objects fail closed; unknown fields never manufacture evidence', t => {
  const f = fixture(t); let prev = f.merge
  for (let i=0;i<16;i++) prev=f.commit(f.headTree,[prev],'hop ' + i)
  f.tip(prev); assert.equal(f.observe({main:prev}).observationGit.history.length,16)
  const long = f.commit(f.headTree,[prev],'over limit')
  f.tip(long); assert.deepEqual(f.observe({main:long}),no); assert.deepEqual(f.observe({main:prev}),no)
  f.tip(f.merge); assert.deepEqual(f.observe({status:'approved'}),no)
  fs.unlinkSync(path.join(f.root,'objects',f.manifest.slice(0,2),f.manifest.slice(2)))
  assert.deepEqual(f.observe(),no)
})

test('shallow, missing intermediate and forged graft refuse; ambient Git directory does not redirect observations', t => {
  const f = fixture(t)
  const baseOfOther = f.commit(f.headTree,[f.base],'wrong real parent')
  const unrelated = f.commit(f.headTree,[baseOfOther],'not first-parent descendant')
  f.tip(unrelated)
  fs.writeFileSync(path.join(f.root,'info/grafts'), unrelated + ' ' + f.merge + '\n')
  assert.deepEqual(f.observe({main:unrelated}),no)
  f.tip(f.merge)
  const original = process.env.GIT_DIR
  try {
    process.env.GIT_DIR = path.join(f.root,'does-not-exist')
    assert.equal(f.observe().status,'git-observed-only')
  } finally {
    if (original === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = original
  }
  fs.writeFileSync(path.join(f.root,'shallow'), f.merge + '\n')
  assert.deepEqual(f.observe(),no)
  fs.unlinkSync(path.join(f.root,'shallow'))
  const mid = f.commit(f.headTree,[f.merge],'hash will be missing')
  const last = f.commit(f.headTree,[mid],'later tip')
  f.tip(last); fs.unlinkSync(path.join(f.root,'objects',mid.slice(0,2),mid.slice(2)))
  assert.deepEqual(f.observe({main:last}),no)
})

test('one invocation deadline caps remaining Git timeout and rejects expired reads', t => {
  const f = fixture(t)
  const url = new URL('../lib/task-intake-git-observations.mjs', import.meta.url).href
  // Only this fresh process gets the virtual clock and timeout spy. Every Git
  // command still executes against the real temporary bare repo. No sleeps.
  const harness = `
    import cp from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    const realSpawn = cp.spawnSync, calls = []
    let nanos = 0n
    cp.spawnSync = (exe, args, opts) => {
      if (exe !== 'git') throw Error('unexpected executable')
      const result = realSpawn(exe, args, opts)
      calls.push([opts.timeout, opts.killSignal, result.status])
      nanos += 2_250_000_000n
      return result
    }
    syncBuiltinESMExports()
    const { observeTaskIntakeGitObjects } = await import(process.argv[1])
    process.hrtime.bigint = () => nanos
    const out = observeTaskIntakeGitObjects(process.cwd(), JSON.parse(process.argv[2]))
    process.stdout.write(JSON.stringify({out,calls}))
  `
  const pins = {taskId,base:f.base,head:f.head,merge:f.merge,main:f.merge}
  const output = execFileSync(process.execPath, ['--input-type=module','-e',harness,url,JSON.stringify(pins)],
    {cwd:f.root, encoding:'utf8', timeout:5000, env:{PATH:process.env.PATH, LC_ALL:'C'}})
  const {out,calls} = JSON.parse(output)
  assert.deepEqual(out,no)
  assert.deepEqual(calls, [3500,3500,3500,1250].map(ms => [ms,'SIGKILL',0]))
})
