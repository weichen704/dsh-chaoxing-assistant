import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {Store} from '../lib/paths.mjs'
import {Engine} from '../lib/engine.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
import {quizAnswerKey} from '../lib/quiz.mjs'
import {guardedQuizSubmit,quizHeld,quizConfirmed} from '../lib/quiz-attempts.mjs'
const course={courseid:'10',clazzid:'20',cpi:'30'}
const account='local'
const key=quizAnswerKey(course,'15',0,account)
const fingerprint='mock-fingerprint'
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rc13-quiz-'))
  const file=path.join(dir,'state.json')
  const stores=[]
  t.after(()=>{
    for(const store of stores)store.dispose()
    for(const name of fs.readdirSync(dir))fs.unlinkSync(path.join(dir,name))
    fs.rmdirSync(dir)
  })
  function open(){const s=new Store(file,{exclusive:true});stores.push(s);return s}
  const store=open()
  store.set('accounts',{local:{name:account,port:9422,profileDir:'mock'}})
  assert.ok(store.flush())
  return {file,open,store}
}
test('rc13 crash during a send holds the whole card across processes; neither engine nor tool opens the form',t=>{
  const {file,store,open}=fixture(t)
  store.dispose()
  const script=`
    import {Store} from '${new URL('../lib/paths.mjs',import.meta.url).href}'
    import {guardedQuizSubmit} from '${new URL('../lib/quiz-attempts.mjs',import.meta.url).href}'
    const store=new Store(process.argv[1],{exclusive:true})
    await guardedQuizSubmit({store,key:process.argv[2],fingerprint:'mock-fingerprint',send:()=>process.exit(17)})
  `
  const child=spawnSync(process.execPath,['--input-type=module','-e',script,file,key+'#f2'],{windowsHide:true,timeout:6000})
  assert.equal(child.status,17,child.stderr.toString())
  const again=open()
  assert.ok(again.canRun(true))
  assert.ok(quizHeld(again,key))
  assert.ok(quizHeld(again,key+'#f9'))
  for(const other of [quizAnswerKey(course,'15',0,'other'),quizAnswerKey({...course,cpi:'31'},'15',0,account),
    quizAnswerKey({...course,clazzid:'21'},'15',0,account),quizAnswerKey(course,'15',1,account)])
    assert.equal(quizHeld(again,other),false)
  assert.doesNotMatch(JSON.stringify(again.get('quizAttempts')),/mock-fingerprint|local|answer|stem|http/)
  let openings=0
  const hub={async openTaskPage(){openings++;throw Error('unexpected navigation')}}
  const engine=new Engine({store:again,hub})
  engine.logLine=()=>{}
  return (async()=>{
    for(const quizPolicy of ['auto','cached']){
      const job={course,account,quizPolicy,progress:{quizzesSkipped:0}}
      const result=await engine.solveQuizNode(job,{},hub,{kid:'15'},{idx:0})
      assert.equal(result.reason,'pending-receipt')
      assert.equal(job.progress.quizzesUnconfirmed,1)
    }
    const tool=createToolDefinitions({engine,store:again,hub}).find(t=>t.name==='chaoxing_exam')
    for(const action of ['quiz_fetch','quiz_submit']){
      const output=await tool.execute({action,account,course,kid:'15',num:0,answers:[{i:0,letters:['A']}],confirm:true})
      assert.equal(output.result.ok,false)
      assert.match(output.result.error,/未知/)
    }
    assert.equal(openings,0)
  })()
})
test('rc13 ambiguous, interrupted and stopped-after-send results remain held; concurrent sends are denied',async t=>{
  const {store}=fixture(t)
  for(const [n,send] of [async()=>({unconfirmed:true}),async()=>{throw Error('closed')},async()=>null,async()=>({stopped:true,unconfirmed:true})].entries()){
    let calls=0
    const k=key+':'+n
    const attempt=()=>guardedQuizSubmit({store,key:k,fingerprint,send:async()=>{calls++;return send()}})
    const [a,b]=await Promise.all([attempt(),attempt()])
    assert.equal(a.unconfirmed,true)
    assert.equal(b.duplicate,true)
    assert.equal((await attempt()).duplicate,true)
    assert.equal(calls,1)
  }
})
test('rc13 confirmed receipts cover this exact paper across refresh; different verified papers remain independent',async t=>{
  const {store,open}=fixture(t)
  let calls=0
  const submit=(s,paper)=>guardedQuizSubmit({store:s,key,fingerprint:paper,send:async()=>{calls++;return {ok:true}}})
  assert.ok((await submit(store,fingerprint)).ok)
  store.dispose()
  const next=open()
  assert.ok(quizConfirmed(next,key,fingerprint))
  assert.ok(!quizHeld(next,key))
  assert.equal((await submit(next,fingerprint)).duplicate,true)
  assert.equal((await submit(next,'distinct-paper')).ok,true)
  assert.equal(calls,2)
})
test('rc13 no dispatch when reservation cannot be saved, and failed receipt persistence leaves durable hold',async t=>{
  const {store,file,open}=fixture(t)
  const original=store.flush.bind(store)
  let ok=false,sent=0
  store.flush=()=>ok&&original()
  const send=async()=>{sent++;ok=false;return {ok:true}}
  assert.equal((await guardedQuizSubmit({store,key:'test',fingerprint,send})).stage,'persistence-failed')
  assert.equal(sent,0)
  ok=true
  assert.equal((await guardedQuizSubmit({store,key,fingerprint,send})).stage,'receipt-write-failed')
  assert.equal(sent,1)
  store.dispose()
  assert.ok(fs.existsSync(file))
  assert.equal(quizHeld(open(),key),true)
})
test('rc13 a pre-click stop or definite rejection does not manufacture a confirmed receipt',async t=>{
  const {store}=fixture(t)
  let calls=0
  const send=async()=>{calls++;return {ok:false,stage:'rejected'}}
  assert.equal((await guardedQuizSubmit({store,key,fingerprint,send,shouldStop:()=>true})).stopped,true)
  assert.equal(calls,0)
  assert.equal((await guardedQuizSubmit({store,key,fingerprint,send})).stage,'rejected')
  assert.ok(!quizConfirmed(store,key,fingerprint))
  assert.ok(!quizHeld(store,key))
})
