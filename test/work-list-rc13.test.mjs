import {test} from 'node:test'
import assert from 'node:assert/strict'
import {WORK_LIST,parseWorkLabel} from '../lib/extract.mjs'
import {listWorks,nextWorkPage,workAvailable} from '../lib/work.mjs'
import {readBack} from '../lib/work-flow.mjs'
import {startReport,workLocked} from '../lib/work-drafts.mjs'
import {createToolDefinitions} from '../lib/tools.mjs'
import {workListUrl} from '../lib/chaoxing.mjs'

const course={courseid:'1122',clazzid:'33',cpi:'44',title:'模拟课'}
const base=workListUrl(course,'key')
const row=(n,status='未交',enc='demo')=>({status,title:'练习'+n,url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=1122&classId=33&cpi=44&workId='+n+'&enc='+enc})
function paged(pageAt){
  const urls=[]
  let current,closed=0
  const page={async goto(u){urls.push(u);current=u;return true},
    async evaluate(expr){
      if(expr==='location.href')return current
      if(expr===WORK_LIST){
        const i=Number(new URL(current).searchParams.get('page')||1)
        return {href:current,...pageAt(i)}
      }
      return {}
    },async close(){closed++}}
  const ctx={_workEnc:{'1122:33:44':'key'}}
  return {page,ctx,urls,closed:()=>closed,run:()=>listWorks(page,course,ctx,{polls:1,attempts:1})}
}
test('rc13 title and independent badges, Chinese semicolon, unknown and conflicting status',()=>{
  for(const [aria,text,badge,status,allowed] of [
    ['已完成的判断；未提交','已完成的判断 未提交','','未提交',true],
    ['未完成的练习；待批阅','未完成的练习 待批阅','','待批阅',false],
    ['','如何理解已完成 未交','','未交',true],
    ['说明;未交','说明 已提交','','待核实',false],
    ['说明;已提交','说明 已提交','未交','待核实',false],
    ['说明','说明','','',false],
    ['说明','说明 退回','退回','退回',false],
    ['说明;未交','说明 未交 已截止','','待核实',false]
  ]){
    const parsed=parseWorkLabel(aria,text,badge)
    assert.equal(parsed.status,status)
    assert.equal(workAvailable(parsed),allowed)
  }
})
test('rc13 same-origin next page is accepted only with unchanged course, class, cpi, route and parameters',()=>{
  const good=base+'&page=2'
  assert.equal(nextWorkPage(base,good,course),good)
  assert.equal(nextWorkPage(base+'&t=1770000012345',good,course),good)
  for(const bad of [good+'#fragment',good+'&page=2',good+'&pageNo=3',good.replace('page=2','page=4'),
    good.replace('page=2','page=1'),good.replace('classId=33','classId=39'),good.replace('cpi=44','cpi='),
    good.replace('key','other'),good.replace('mooc1.','mooc2.'),good.replace('work/list','work/task'),
    good.replace('https:','http:'),good.replace('chaoxing.com','other.invalid'),'javascript:nextPage()']){
    assert.equal(nextWorkPage(base,bad,course),'',bad)
  }
})
test('rc13 complete list includes the last page and deduplicates rotated tokens',async()=>{
  const x=paged(i=>i===1?{items:[row(1)],next:base+'&page=2'}:
    i===2?{items:[row(1,'未交','rotated'),row(2)],next:base+'&page=3'}:{items:[row(3,'已交')]})
  const result=await x.run()
  assert.equal(result.pages,3)
  assert.equal(result.partial,false)
  assert.equal(result.observations.length,4)
  assert.deepEqual(result.items.map(r=>r.canDo),[true,true,false])
})
test('rc13 contradictions across pages veto stale pending copies, including rotated tokens',async()=>{
  const x=paged(i=>i===1?{items:[row(1)],next:base+'&page=2'}:{items:[row(2),row(1,'已提交','new')]})
  const result=await x.run()
  assert.equal(result.items.find(r=>r.title==='练习1').canDo,false)
  assert.equal(result.partial,true)
})
test('rc13 repeated, truncated, cross-class, timed out and unparseable pages remain incomplete',async()=>{
  for(const kind of ['repeat','empty','timeout','cross','too-many','unsupported']){
    const x=paged(i=>{
      if(kind==='too-many')return {items:[row(i)],next:base+'&page='+(i+1)}
      if(kind==='unsupported')return {items:[row(i)],incomplete:true}
      if(i===1)return {items:[row(1)],next:(kind==='cross'?base.replace('classId=33','classId=34'):base)+'&page=2'}
      if(kind==='timeout')throw Error('timeout')
      return {items:kind==='empty'?[]:[row(1,'未交','rotated')]}
    })
    const result=await x.run()
    assert.equal(result.partial,true,kind)
    assert.equal(x.urls.length,kind==='too-many'?20:['unsupported','cross'].includes(kind)?1:2)
    assert.ok(x.urls.every(url=>!url.includes('classId=34')))
  }
})
test('rc13 second-page readback is read-only; stopping never follows another page',async()=>{
  const x=paged(i=>i===1?{items:[row(1)],next:base+'&page=2'}:{items:[row(2,'待批阅','new')]})
  const verdict=await readBack({create:async()=>x.page,course,ctx:x.ctx,work:row(2),enc:'key'})
  assert.equal(verdict,'confirmed')
  assert.equal(x.urls.length,2)
  assert.ok(x.urls.every(url=>url.includes('/work/list?')))
  assert.equal(x.closed(),1)
  let stopped=false
  const y=paged(()=>{stopped=true;return {items:[row(1)],next:base+'&page=2'}})
  y.ctx.shouldStop=()=>stopped
  assert.equal((await y.run()).stopped,true)
  assert.equal(y.urls.length,1)
})
test('rc13 unknown work cannot be opened by the direct fetch or submit tool, even with a new token',async()=>{
  const account='demo',db={accounts:{demo:{name:account,port:9422,profileDir:'dummy'}}}
  const store={get:(k,v)=>db[k]??v,set:(k,v)=>{db[k]=structuredClone(v)},flush:()=>true}
  const report=startReport(store,{account,course},row(1))
  report.row.status='unknown';report.save()
  const next=row(1,'未交','rotated')
  assert.ok(workLocked(store,account,course,next))
  const visited=[]
  const hub={openTaskPage:async()=>({page:{async goto(u){visited.push(u)},async close(){}}})}
  const tool=createToolDefinitions({store,hub,engine:{}}).find(t=>t.name==='chaoxing_exam')
  for(const action of ['work_fetch','work_submit']){
    const reply=await tool.execute({action,account,course,workUrl:next.url,confirm:true,answers:[{i:0,letters:['A']}]})
    assert.equal(reply.result.ok,false)
    assert.match(reply.result.error,/交卷|待核/)
  }
  assert.deepEqual(visited,[])
})
