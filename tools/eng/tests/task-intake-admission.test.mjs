import test from 'node:test'
import assert from 'node:assert/strict'
import { taskIntakeAdmissionProblems as gate } from '../github/task-intake-policy.mjs'

const repo='example/controlled', base='b'.repeat(40), head='a'.repeat(40)
const first='FRZ09-UI-MOBILE-WORKSPACE', prefix='.eng/task-intake/'
const parser={parseTaskIntakeManifest:(_path, text)=>JSON.parse(text)}
const change=(id=first)=>({path:prefix+id+'.json',status:'added',rawStatus:'A',oldMode:'000000',mode:'100644',objectType:'blob',
  source:JSON.stringify({id,deps:['FRZ-09']})})
const input=()=>({title:'[TASK-INTAKE] mobile authorization preview',baseRef:'main',baseSha:base,headSha:head,prNumber:81,
  repository:repo,baseRepository:repo,headRepository:repo,author:'YI',owners:['yi'],permission:'write',
  protections:{verified:true,repository:repo,baseRef:'main',baseSha:base,headSha:head,prNumber:81,mainProtected:true,
    enforceOnMerge:true,checks:['agents-ci','agents-policy']},
  baseFiles:['README.md','.eng/state.json'],stateTasks:{'FRZ-09':{status:'completed'}},manifestIds:[],files:[change()]})
function rejected(name,mutate){test(name,()=>{const x=input();mutate(x);assert.ok(gate(x,parser).length>0)})}
test('complete exact owner/base/protection and immutable delta accepts; no writes or input mutation',()=>{
  const x=input();const before=structuredClone(x);assert.deepEqual(gate(x,parser),[]);assert.deepEqual(x,before)
})
test('up to six distinct manifests are allowed, exact passed dependency is settled',()=>{
  const x=input();x.files=Array.from({length:6},(_,i)=>change(first+'-'+i));x.stateTasks['FRZ-09'].status='passed'
  assert.deepEqual(gate(x,parser),[])
})
rejected('fork with identical branch or trusted author is never intake',x=>{x.headRepository='other/controlled'})
rejected('wrong base repository',x=>{x.baseRepository='other/controlled'})
rejected('same repository writer who is not on the trusted owners roster',x=>{x.author='collaborator'})
rejected('owner with no current write permission',x=>{x.permission='read'})
rejected('unknown collaborator API result',x=>{x.permission=null})
rejected('not main',x=>{x.baseRef='develop'})
rejected('prefix must start at position zero',x=>{x.title='copy [TASK-INTAKE] new'})
rejected('missing trusted approval evidence',x=>{delete x.protections})
rejected('inactive main protection',x=>{x.protections.mainProtected=false})
rejected('checks not enforced',x=>{x.protections.enforceOnMerge=false})
rejected('missing required CI',x=>{x.protections.checks=['agents-policy']})
rejected('head stale after update',x=>{x.protections.headSha='1'.repeat(40)})
rejected('base changed since approval',x=>{x.baseSha='1'.repeat(40)})
rejected('attestation for another PR',x=>{x.protections.prNumber=82})
rejected('existing ID on trusted main, regardless of status',x=>{x.stateTasks[first]={status:'ready'}})
rejected('existing manifest ID with different casing',x=>{x.manifestIds.push(first.toLowerCase())})
rejected('two equal IDs in one patch',x=>{x.files.push(change())})
rejected('directory alias collides on case-insensitive systems',x=>{x.baseFiles.push('.Eng/task-intake/other.json')})
rejected('existing path, even when manifest index did not register it',x=>{x.baseFiles.push(change().path)})
rejected('baseline file in place of directory',x=>{x.baseFiles.push('.eng/task-intake')})
rejected('path traversal',x=>{x.files[0].path=prefix+'../'+first+'.json'})
rejected('suffix newline is not an exact match',x=>{x.files[0].path+='\n'})
rejected('renamed tracked original is not an addition',x=>{x.files[0].status='renamed';x.files[0].previous='other'})
rejected('normalized copy is not an admitted raw A',x=>{x.files[0].rawStatus='C100'})
rejected('deleted sibling makes the entire change ineligible',x=>{x.files.push({path:'README.md',status:'removed'})})
rejected('implementation code mixed into admission',x=>{x.files.push({...change(),path:'tools/eng/cli.mjs'})})
rejected('full canonical snapshot is never part of this lane',x=>{x.files.push({...change(),path:'.eng/state.json'})})
rejected('symlink',x=>{x.files[0].mode='120000'})
rejected('gitlink',x=>{x.files[0].mode='160000';x.files[0].objectType='commit'})
rejected('executable manifest',x=>{x.files[0].mode='100755'})
rejected('replacement advertised as added',x=>{x.files[0].oldMode='100644'})
rejected('false raw A when previous supplied',x=>{x.files[0].previous='x.json'})
rejected('no files',x=>{x.files=[]})
rejected('seven files',x=>{x.files=Array.from({length:7},(_,i)=>change(first+'-'+i))})
rejected('mismatched ID and path',x=>{x.files[0].source=JSON.stringify({id:first+'-B',deps:['FRZ-09']})})
rejected('missing dependency in main',x=>{delete x.stateTasks['FRZ-09']})
rejected('listed dependency not passed/completed',x=>{x.stateTasks['FRZ-09'].status='ready'})
rejected('one and only permitted pilot dependency',x=>{x.files[0].source=JSON.stringify({id:first,deps:['FRZ-09','OTHER']})})
rejected('invalid source JSON',x=>{x.files[0].source='{'})
rejected('oversized source rejected before parser',x=>{x.files[0].source=' '.repeat(16385)})
test('no permissive parser fallback; explicit parser failure blocks',()=>{
  assert.ok(gate(input()).length>0)
  assert.ok(gate(input(),{parseTaskIntakeManifest(){throw new Error('bad schema')}}).length>0)
})
test('rechecking against latest trusted main detects raced identifier',()=>{
  const x=input();assert.deepEqual(gate(x,parser),[]);x.manifestIds.push(first);assert.ok(gate(x,parser).length>0)
})
