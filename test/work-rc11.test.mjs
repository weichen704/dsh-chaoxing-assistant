import test from 'node:test'
import assert from 'node:assert/strict'
import {workOptions} from '../lib/work-options.mjs'
import {bindFrames} from '../lib/course-check.mjs'
import {rateExpr,readVideoRate,saveVideoRate,setPlayerRate} from '../lib/video-rate.mjs'
import {FRAMES} from '../lib/extract.mjs'
import {playVideo} from '../lib/actions.mjs'
import {Engine} from '../lib/engine.mjs'
function options(codes,labels='ABCD'){
 const nodes=Array.from(labels,(letter,i)=>{
   const lab={innerText:letter,getAttribute:()=>codes[i]}
   return {getAttribute:()=>null,querySelector:s=>s.includes('num_option')?lab:null}
 })
 return workOptions({querySelectorAll:()=>nodes})
}
function permutations(s){
 return s.length===1?[s]:[...s].flatMap(c=>permutations(s.replace(c,'')).map(v=>c+v))
}
test('rc.11 24 unique letter permutations round trip every possible nonempty answer subset',()=>{
 let checks=0
 for(const code of permutations('ABCD')){
  const view=options(code)
  assert.equal(view.valid,true)
  for(let mask=1;mask<=15;mask++){
   const want=[...'ABCD'].filter((x,i)=>mask&(1<<i))
   const field=[...code].filter((x,i)=>mask&(1<<i)).reverse().join(',')
   assert.equal(view.decode(field),want.join(''))
   checks++
  }
 }
 assert.equal(checks,360)
})
test('rc.11 duplicates, partial mappings and unrecognized codes fail closed',()=>{
 for(const bad of ['BBAD','ABCE','ACB','1ABC']){
   assert.equal(options(bad).valid,false,bad)
   assert.equal(options(bad).decode('A'),'')
 }
 const view=options('BCDA')
 assert.equal(view.decode('A'),'D')
 assert.equal(view.decode('BCBC'),'')
 assert.equal(view.decode('Z'),'')
})
test('rc.11 boolean order is read from the exact option, never assumed',()=>{
 const view=options(['false','true'],'AB')
 assert.equal(view.decode('true'),'B')
 assert.equal(view.decode('false'),'A')
 assert.equal(options(['false','false'],'AB').valid,false)
})
test('rc.11 course frame identifiers take precedence over DOM order',()=>{
 const frames=['banner','pdf','video','video','pdf'].map((type,i)=>({src:'https://example.invalid/modules/'+type,getAttribute:()=>JSON.stringify({_jobid:String(i)})}))
 const f=Function('document','return '+FRAMES)({querySelectorAll:()=>frames})
 const v=bindFrames(f.vid,f.ids.vid,[{jobid:'3'},{jobid:'2',passed:1}])
 assert.deepEqual(v.map(x=>x.index),[1])
 assert.deepEqual(bindFrames(f.pdf,f.ids.pdf,[{jobid:'4'},{jobid:'1'}]).map(x=>x.index),[4,1])
 assert.deepEqual(bindFrames([0,1],['a','a'],[{jobid:'a'}]),[])
 assert.deepEqual(bindFrames([0,1],[],[{jobid:'a'}]),[])
})
test('rc.11 speed preferences persist independently; invalid values and failed saves roll back',()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=v}
 assert.equal(readVideoRate(store,'a'),null)
 for(const rate of [1,1.25,1.5,1.75,2]){
   assert.equal(saveVideoRate(store,'a',rate).ok,true)
   assert.equal(readVideoRate(store,'a'),rate)
   assert.equal(readVideoRate(store,'b'),null)
 }
 for(const v of [0,2.5,4,'2',Infinity,NaN,null])assert.equal(saveVideoRate(store,'a',v).ok,false)
 store.flush=()=>false
 assert.equal(saveVideoRate(store,'a',1).ok,false)
 assert.equal(readVideoRate(store,'a'),2)
 assert.deepEqual(Object.keys(db),['videoRates'])
 assert.throws(()=>rateExpr(-1,2))
})
test('rc.11 stopped or unselected speed produces no player change',async()=>{
 const page={evaluate(){assert.fail('late write')}}
 assert.equal((await setPlayerRate(page,0,null)).status,'skipped')
 assert.equal((await setPlayerRate(page,0,2,{shouldStop:()=>true})).status,'skipped')
})
test('rc.11 playVideo reports an applied speed and a subsequent player reset without reapplying',async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date']})
 const logs=[];let ticks=0,attempts=0,done=false
 const page={async evaluate(s){
  if(s.includes('function playerRate')){
    if(s.endsWith(',true)'))attempts++
    return {status:'applied',actual:1.5}
  }
  if(s.includes('v.currentTime')&&s.includes('v.playbackRate')){
    ticks++;return [ticks*5,20,0,ticks===4?1:0,1]
  }
  if(s.includes('getBoundingClientRect')&&!s.includes('quiz'))return [12,32]
  return null
 }}
 const op=playVideo(page,0,90,{videoRate:1.5,guard:async()=>({hit:false}),log:e=>logs.push(e)}).finally(()=>done=true)
 for(let i=0;i<100&&!done;i++){await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(500)}
 assert.equal(done,true)
 assert.equal((await op).k,'fin')
 assert.equal(attempts,1)
 assert.deepEqual(logs.filter(e=>e.ev==='video-rate').map(e=>e.status),['applied','changed'])
})
test('rc.11 account preference is captured in a new engine job',async()=>{
 const db={},store={get:(k,d)=>db[k]??d,set:(k,v)=>db[k]=v}
 saveVideoRate(store,'qa',1.75)
 const engine=new Engine({store,hub:{store}})
 engine.run=async job=>{job.state='done';return job}
 const job=engine.start({account:'qa',course:{courseid:'11',clazzid:'12',cpi:'13'},kinds:['video'],quizPolicy:'skip',dryRun:true})
 await job.promise
 assert.equal(job.videoRate,1.75)
})
