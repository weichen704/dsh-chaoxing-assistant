import test from 'node:test'
import assert from 'node:assert/strict'
import {workEditor} from '../lib/work-editor.mjs'
import {workReadIssue} from '../lib/work.mjs'
import {workCheckExpr,workFillExpr} from '../lib/extract.mjs'
import {workReview} from '../lib/submission.mjs'
import {outcome} from '../lib/work-flow.mjs'

function fixture(){
  const body={innerText:'',querySelector:()=>null}
  const doc={querySelector:()=>body}
  const frame={contentDocument:doc,contentWindow:{}}
  const ed={isReady:1,ready(){throw Error('late callback registered')},body,iframe:frame,document:doc,
    setContent(){throw Error('unexpected write')},getContent(){return body.innerText}}
  const UE={getEditor(){throw Error('must not create instances')},instants:{slot:ed}}
  const field={value:''}
  const scope={ownerDocument:{defaultView:{UE}},getAttribute:k=>k==='data'?'12':'',
    querySelectorAll:q=>q==='iframe'?[frame]:q.startsWith('textarea')?[field]:[]}
  const document={querySelectorAll:()=>[scope],getElementById:()=>field}
  const plan=[{i:0,qid:'12',text:'离线内容'}]
  const check=prior=>Function('document','return '+workCheckExpr(plan,false,prior))(document)
  return {ed,body,frame,field,scope,UE,plan,check,document}
}
test('rc.9 binds by identity, de-duplicates aliases and accepts numeric UE readiness',()=>{
  const {scope,ed,frame,field,UE}=fixture()
  frame.contentWindow.editor=ed
  UE.instances={alternate:ed}
  const target=workEditor(scope,'12',field)
  assert.equal(target.info.instances,1)
  assert.equal(target.info.ready,true)
  assert.equal(target.ed,ed)
})
test('rc.9 does not create an editor or schedule writes for an unready frame',()=>{
  const {ed,plan,document,field}=fixture()
  ed.isReady=0
  const result=Function('document','return '+workFillExpr(plan))(document)
  assert.equal(result.ok,false)
  assert.equal(result.filled,0)
  assert.equal(result.issues[0].code,'editor-pending')
  assert.equal(field.value,'')
})
test('rc.9 refuses a second object with the same frame even if the first one matches',()=>{
  const {ed,UE,field,body,check}=fixture()
  field.value=body.innerText='离线内容'
  UE.instants.second={...ed}
  assert.ok(check().issues.some(x=>x.code==='editor-binding'))
})
test('rc.9 API, frame and backing field remain independent witnesses',()=>{
  const {ed,field,body,check}=fixture()
  field.value=body.innerText='离线内容'
  const ok=check()
  assert.equal(ok.verified,true)
  assert.doesNotMatch(JSON.stringify(ok),/离线内容/)
  ed.getContent=()=>'其他内容'
  assert.ok(check().issues.some(x=>x.code==='editor-api'))
  ed.getContent=()=>field.value
  body.innerText=''
  assert.ok(check(ok.evidence).issues.some(x=>x.code==='empty-editor'))
  body.innerText='离线内容'
  field.value=''
  assert.ok(check().issues.some(x=>x.code==='empty-field'))
})
test('rc.9 cannot approve a paper with a pending mount or an unverified fill',()=>{
  const raw={fingerprint:'digest',items:[{qid:'12',stem:'sample',type:'text',initializing:true}]}
  assert.match(workReadIssue(raw),/初始化/)
  assert.equal(workReview({job:{autoSubmit:true},total:83,blanks:{total:83,blanks:0},
    filled:{expected:83,answered:80,verified:false,affected:[80,81,82],unverified:Array.from({length:83},(_,i)=>i)}}),'unverified')
})
test('rc.9 localized report identifies up to three failed questions without answer text',()=>{
  const issues=[81,82,83].map(number=>({number,code:'empty-editor'}))
  assert.match(outcome({stage:'answer-changed',issues}),/未点击提交.*81.*编辑器为空.*82.*83/)
})
