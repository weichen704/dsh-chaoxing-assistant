import test from 'node:test'
import assert from 'node:assert/strict'
import { arithmetic, backup, validate, timer, week, elapsedMs, restore, empty, clock, splitQuestions, verification, courseUrl, csv } from '../lib/study.mjs'
import { makeStore, latest, call, batchRunner, copyText } from '../src/model.mjs'
const course={id:'a',name:'数学',url:'',goal:150,due:'2028-02-29'}
const state=()=>({...empty(),courses:[course]})
const mkwork=(id='q',question='普通练习')=>({id,question,answer:'',courseId:'',reviewed:false})
const fakeStorage=()=>{let s=null;return {getItem:()=>s,setItem:(_,txt)=>{s=txt},corrupt:()=>{s='?'}}}
const start=()=>timer(state(),'start',{id:'a1',courseId:'a',now:1000})
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {resolve,reject,promise}}
for(const [expr,result] of [
  ['(1 + 2) × 6','18'],['3.25 + 0.15','3.4'],['2. 30 ÷ (4+1)','6'],['-1-3*-4','11'],['1/0',null],
  ['(4+5',null],['1 2 + 3',null],['function()+4',null],['1;2+3',null],['1+'.repeat(201),null],['5e3+1',null]
])test('arithmetic '+expr.slice(0,25),()=>assert.equal(arithmetic(expr),result))
test('handles questions and preserves multiline choices',()=>{
  assert.deepEqual(splitQuestions('1. 题干\r\nA. 甲\r\nB. 乙\r\n2、题干二\n\n第三项'),['1. 题干\nA. 甲\nB. 乙','2、题干二','第三项'])
})
test('verification content never saved or sent',()=>{
  for(const s of ['请先完成安全验证','手机短信验证码','请拖动滑块','captcha','人脸识别','人机验证']){assert.ok(verification(s));assert.throws(()=>splitQuestions(s))}
  assert.equal(verification('请解这道方程'),false)
})
test('question limits enforced',()=>{for(const s of [' ','o'.repeat(3001),'题目\n\n'.repeat(51)])assert.throws(()=>splitQuestions(s))})
test('link saves only course fields',()=>{
  assert.equal(courseUrl('https://mooc1.chaoxing.com/index?courseid=37&extra=temp#stuff'),'https://mooc1.chaoxing.com/index?courseid=37')
  for(const s of ['http://chaoxing.com','https://xxchaoxing.com','https://chaoxing.com.example.com','javascript:void(0)','https://user@chaoxing.com'])assert.throws(()=>courseUrl(s))
})
test('timer pause, continue and save exactly once',()=>{
  const x=start()
  assert.throws(()=>timer(x,'start',{courseId:'a'}))
  const y=timer(x,'pause',{id:'a1',now:12000});assert.equal(elapsedMs(null,24000),0)
  assert.equal(elapsedMs(y.active,24000),11000)
  const z=timer(y,'resume',{id:'a1',now:26000})
  const final=timer(z,'stop',{id:'a1',note:'笔记',now:30000})
  assert.equal(final.sessions[0].seconds,15)
  assert.equal(final.active,null);assert.equal(final.sessions[0].note,'笔记')
  assert.throws(()=>timer(final,'stop',{id:'a1'}))
})
test('discard and wrong session protection',()=>{
  const x=start()
  assert.throws(()=>timer(x,'discard',{id:'old'}))
  assert.equal(timer(x,'discard',{id:'a1'}).sessions.length,0)
})
test('clock bounds and elapsed time clamp',()=>{
  assert.equal(clock(3599),'00:59:59')
  assert.equal(clock(3600),'01:00:00')
  assert.equal(elapsedMs(start().active,0),0)
  assert.equal(elapsedMs(start().active,9999999999),86400000)
})
test('backup preserves elapsed time but cannot resume itself',()=>{
  const decoded=restore(backup(start(),36000));assert.equal(decoded.active.started,null)
  assert.equal(elapsedMs(decoded.active,100000),35000)
})
test('malformed, duplicate and invalid imported data are rejected',()=>{
  for(const o of [{}, {...state(),courses:[course,course]}, {...state(),courses:[{...course,due:'2027-02-29'}]},
    {...state(),sessions:[{id:'b',courseId:'missing',seconds:1,at:100,note:''}]},{...state(),work:[{...mkwork(),question:'a'.repeat(3001)}]},
    {...state(),courses:[{...course,goal:0}]}])assert.throws(()=>restore(JSON.stringify(o)))
  assert.throws(()=>restore('<html>'))
  assert.equal(validate({...state(),extra:'t'}).extra,undefined)
})
test('week uses local date across a month boundary',()=>{
  const n=new Date(2026,2,2,8).getTime()
  const out=week([{at:n,seconds:30},{at:n+600000,seconds:20}],n)
  assert.equal(out.length,7);assert.equal(out[6].seconds,50);assert.equal(out[5].date,'2026-03-01');assert.equal(out[4].date,'2026-02-28')
})
test('CSV quotes data and neutralizes formula prefixes',()=>{
  const result=csv([['=1+2','@demo','a"b','x,y','\tFOO',' +5']])
  assert.ok(result.includes('"\u0027=1+2"'));assert.ok(result.includes('"a""b"'));assert.ok(result.includes('"\u0027 +5"'))
})
test('storage write errors leave state intact',()=>{
  const store=makeStore({getItem:()=>null,setItem:()=>{throw Error('full')}})
  assert.throws(()=>store.update(state));assert.equal(store.get().revision,0)
})
test('corrupt backup is preserved until explicit recovery',()=>{
  const storage=fakeStorage();storage.corrupt()
  const store=makeStore(storage);assert.equal(store.blocked(),true)
  assert.throws(()=>store.update(state));assert.equal(storage.getItem(),'?')
  store.recover(backup(state()));assert.equal(store.get().courses.length,1)
})
test('stale second panel rejects write and reloads',()=>{
  const storage=fakeStorage(),a=makeStore(storage),b=makeStore(storage)
  a.update(state)
  assert.throws(()=>b.update(state),/其他面板/)
  assert.equal(b.get().revision,1)
})
test('outdated success and failure cannot override reconnection',()=>{
  const guard=latest(),first=guard.begin(),second=guard.begin()
  assert.equal(first(),false);assert.equal(second(),true)
  guard.reset();assert.equal(second(),false)
})
test('HTTP failures do not count as success and unexpected data is rejected',async t=>{
  const old=globalThis.fetch
  t.after(()=>{globalThis.fetch=old})
  for(const [status,body] of [[500,{}],[500,{ok:true}],[200,{}],[200,{ok:false}],[200,[]]]){
    globalThis.fetch=async()=>Response.json(body,{status})
    await assert.rejects(call('status'))
  }
  globalThis.fetch=async()=>Response.json({ok:true})
  assert.equal((await call('status')).ok,true)
})
test('clipboard fallback checks the return value and removes scratch nodes on error',async t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'navigator')
  t.after(()=>{delete globalThis.document;if(old)Object.defineProperty(globalThis,'navigator',old);else delete globalThis.navigator})
  Object.defineProperty(globalThis,'navigator',{value:{},configurable:true})
  let count=0
  globalThis.document={body:{append:()=>count++},createElement:()=>({style:{},select(){},remove(){count--}}),execCommand:()=>false}
  await assert.rejects(copyText('测试'));assert.equal(count,0)
  document.execCommand=()=>{throw Error('disabled')}
  await assert.rejects(copyText('测试'));assert.equal(count,0)
})
function batch(send,onFinish){
  let data={work:[mkwork(),mkwork('two','练习二')]}
  const run=batchRunner(()=>data,f=>{data=f(data)},send,async()=>{},onFinish)
  return {get:()=>data,run,start:(ok=true)=>run.execute(data.work,'deepseek-official','deepseek-v4-flash',ok)}
}
test('batch requires consent and saves each reviewed draft locally',async()=>{
  let n=0,done=0;const b=batch(async()=>({text:String(++n)}),()=>done++)
  await b.start(false);assert.equal(n,0)
  await b.start();assert.equal(n,2);assert.equal(done,1)
  assert.deepEqual(b.get().work.map(x=>x.answer),['1','2'])
  assert.ok(b.get().work.every(x=>!x.reviewed))
})
test('cancellation confirmation precedes a late success',async()=>{
  const gate=deferred();let issued=0
  const b=batch(async name=>name==='draft'?(issued++,gate.promise):{running:false})
  const started=b.start();await b.run.stop()
  gate.resolve({text:'迟到结果'});await started
  assert.equal(issued,1);assert.equal(b.get().work[0].answer,'');assert.equal(b.run.view().busy,false)
})
test('late result cannot clear a pending stop',async()=>{
  const gate=deferred(),confirm=deferred()
  const b=batch(name=>name==='draft'?gate.promise:confirm.promise)
  const started=b.start(),stop=b.run.stop()
  gate.resolve({text:'不应写入'});await started
  assert.equal(b.run.view().busy,true);assert.equal(b.run.view().stopping,true)
  confirm.resolve({running:false});await stop;assert.equal(b.run.view().busy,false)
})
test('unconfirmed stop remains pending until verified',async()=>{
  const gate=deferred();let pending=true
  const b=batch(async name=>name==='draft'?gate.promise:{running:pending})
  const started=b.start();await b.run.stop()
  assert.equal(b.run.view().busy,true);assert.equal(b.run.view().checking,false)
  pending=false;await b.run.stop();assert.equal(b.run.view().busy,false)
  gate.resolve({text:'old'});await started
})
test('response after manual edit is discarded',async()=>{
  const gate=deferred()
  const b=batch(()=>gate.promise)
  const started=b.start()
  b.get().work[0]={...b.get().work[0],answer:'保留此内容'}
  gate.resolve({text:'替换内容'});await started
  assert.equal(b.get().work[0].answer,'保留此内容')
  assert.equal(b.run.view().kind,'error')
})

test('classroom explanations about biometrics are ordinary local draft input',()=>{
  const questions=['这是一道关于人脸识别技术的普通选择题','请解释活体检测在身份认证中的作用','人脸识别和活体检测有何区别？','什么是人脸识别？','请简述人脸识别的隐私风险。']
  for(const q of questions){
    assert.equal(verification(q),false,q)
    assert.deepEqual(splitQuestions(q),[q])
  }
  assert.deepEqual(splitQuestions(questions.join('\n\n')),questions)
})
test('academic wording never overrides a real verification instruction or mixed input',()=>{
  const intro='请解释活体检测在身份认证中的作用。'
  for(const s of ['人脸识别','活体检测','请正对摄像头完成人脸识别','请完成人脸识别后继续答题','请进行活体检测','请进行身份认证','请拖动滑块完成拼图',
    '滑块验证','请输入验证码','验证码图片中的字符是什么？','请 先 完 成 安 全 验 证','请扫码验证','请点击开始人脸识别',
    '人脸识别失败，请重试','活体检测已开启','请正对摄像头，保持面部在框内，开始人脸识别']){
    for(const input of [s,intro+'\n'+s,s+'\n'+intro]){
      assert.equal(verification(input),true,input)
      assert.throws(()=>splitQuestions(input),/人工验证/)
    }
  }
})
