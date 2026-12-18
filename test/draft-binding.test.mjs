import test from 'node:test'
import assert from 'node:assert/strict'
import {completePlan,matchApprovedDraft,reviewDraft,reports,reportId,startReport,solveWithDraft} from '../lib/work-drafts.mjs'
import {digest} from '../lib/work-flow.mjs'

const account='sample',threshold=0.75
const course={title:'示例课',courseid:'11',clazzid:'12',cpi:'13'}
const work={title:'示例作业',status:'未交',canDo:true,
  url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=11&classId=12&cpi=13&workId=14&enc=old&answerId=15'}
const llm={route:{provider:'mock',model:'offline'},async text({user}){
  const batch=JSON.parse(user.split('\n').find(line=>line.startsWith('[{')))
  return {text:JSON.stringify({answers:batch.map(({i,qid})=>qid==='31'
    ?{i,letters:['B'],confidence:0.98}
    :{i,text:'模拟答案',confidence:0.6})})}
}}
const paper=()=>({ok:true,fingerprint:'first-page',url:work.url,md5:'',items:[
  {i:0,qid:'31',type:'single',typename:'单选题',stem:'示例题干'.repeat(46),inputs:0,editors:0,
   opts:[{letter:'A',text:'示例选择甲'},{letter:'B',text:'示例选择乙'}]},
  {i:1,qid:'32',type:'text',typename:'简答题',stem:'简答题正文',opts:[],inputs:1,editors:1}
]})
const dataStore=()=>({data:{},get(k,d){return this.data[k]??d},set(k,v){this.data[k]=v}})
async function fixture(){
  const store=dataStore(),f=paper()
  const job={account,course:{...course,enc:'private-entry-token',url:work.url},minConfidence:threshold}
  const report=startReport(store,job,work)
  const result=await solveWithDraft({job,report,work,f,llm,log(){}})
  assert.deepEqual(result.low,[2])
  // Reload from disk shape, all undefined values omitted.
  store.data=JSON.parse(JSON.stringify(store.data))
  const row=store.get('workReports')[digest(account)][0]
  return {store,f,row,read:()=>reviewDraft(store,account,row.id,row.at),
    match:(options={})=>matchApprovedDraft({row,account,course,work,f,llm,threshold,...options})}
}

test('approval is bound to one account, draft and full paper without entry tokens in persisted metadata',async()=>{
  const {store,row,f,read,match}=await fixture()
  const view=read()
  assert.equal(view.canSubmit,true)
  assert.equal(view.ok,true)
  assert.equal(view.items[0].stem,f.items[0].stem)
  assert.deepEqual(view.items[0].options,f.items[0].opts)
  assert.equal(view.items[1].review,true)
  assert.equal(view.items[1].answer,'模拟答案')
  assert.deepEqual(view.course,course)
  assert.equal(view.reviewToken.length,64)
  assert.equal(read().reviewToken,view.reviewToken)
  assert.equal(row.id,reportId(digest(account),course,work))
  assert.doesNotMatch(JSON.stringify(row),/private-entry-token|enc=|answerId=|https?:/)
  assert.doesNotMatch(JSON.stringify(reports(store,account)),/示例选择乙|模拟答案|示例题干|reviewToken|courseid|signature|binding/)
  assert.equal(reports(store,account)[0].canSubmit,true)
  assert.equal(reviewDraft(store,'other',row.id,row.at).ok,false)
  assert.equal(reviewDraft(store,account,row.id,'old-time').ok,false)
  assert.deepEqual(match().plan,[{i:0,qid:'31',letters:['B']},{i:1,qid:'32',text:'模拟答案'}])
  assert.equal(match({llm:null}).ok,true)
  const rotated=work.url.replace('enc=old','enc=refreshed').replace('answerId=15','answerId=16')
  assert.equal(match({work:{...work,url:rotated},f:{...f,url:rotated,fingerprint:'rotated'}}).ok,true)
  row.draft[0].answer.letters=['A']
  assert.equal(read().canSubmit,false)
  assert.equal(read().reviewToken,'')
  assert.equal(match().ok,false)
})

test('an identical title cannot designate another course, class, account or assignment',async()=>{
  const {match}=await fixture()
  assert.equal(match({account:'other'}).ok,false)
  for(const field of ['courseid','clazzid','cpi','title'])
    assert.equal(match({course:{...course,[field]:'99'}}).ok,false,field)
  for(const modified of [
    {...work,url:work.url.replace('workId=14','workId=140')},
    {...work,url:work.url.replace('classId=12','classId=13')},
    {...work,url:work.url.replace('cpi=13','cpi=14')},
    {...work,title:'更新作业'}, {...work,status:'待批阅'}, {...work,status:'已完成'},
    {...work,status:''}, {...work,text:'已过期'}, {...work,canDo:false}
  ])assert.equal(match({work:modified}).ok,false)
})

test('same-size paper changes, changed options, input types and read-only pages veto submission',async()=>{
  const {match}=await fixture()
  for(const mutate of [
    f=>f.items[0].stem+='新', f=>f.items[1].qid='31', f=>f.items[0].qid='33',
    f=>f.items[0].opts.reverse(), f=>f.items[0].opts[0].text+='新',
    f=>f.items[0].opts[1].imgs=1, f=>f.items[0].type='multi',
    f=>f.items[1].typename='填空题', f=>f.items[1].imageRefs=['url'],
    f=>f.items[1].inputs=0, f=>f.items[1].editors=0, f=>f.items[1].blanks=1,
    f=>f.items.reverse().forEach((q,i)=>q.i=i), f=>f.items.pop(),
    f=>f.viewMode=true, f=>f.items[0].view=true, f=>f.fingerprint='',
    f=>f.ok=false, f=>{f.fontFound=true;f.decodeRatio=0.1}
  ]){
    const f=paper();mutate(f)
    assert.equal(match({f}).ok,false,mutate.toString())
  }
})

test('confirmed, pending outcome, in-flight and conflicting reports cannot grant an approval token',async()=>{
  const {row,match,read,store}=await fixture()
  for(const status of ['unknown','confirmed','failed','skipped','submitting','working']){
    row.status=status
    assert.equal(read().canSubmit,false)
    assert.equal(reports(store,account)[0].canSubmit,false)
    assert.equal(match().ok,false)
  }
  row.status='draft'
  for(const status of ['已交','待批阅','已批改','待核实','已完成','已截止','']){
    row.platform=status
    assert.equal(read().canSubmit,false)
    assert.equal(read().reviewToken,'')
    assert.equal(match().ok,false)
  }
})

test('rc.7 lookup uses a single account-scoped course hint, then requires exact historical signature',async()=>{
  const store=dataStore(),f=paper(),owner=digest(account)
  const id=reportId(owner,course,work)
  const row={id,title:work.title,course:course.title,at:new Date().toISOString(),status:'draft',platform:'未交',count:2,
    draft:[{i:0,stem:f.items[0].stem.slice(0,160),answer:{i:0,qid:'31',letters:['A']},score:0.8},
      {i:1,stem:f.items[1].stem,answer:{i:1,qid:'32',text:'旧版回答'},score:0.72,review:true}],
    signature:digest([id,f.fingerprint,f.items.map(q=>[q.qid,q.i,q.type,q.stem,q.opts]),
      work.title,course.title,llm.route.provider,llm.route.model,threshold])}
  store.set('workReports',{[owner]:[row]})
  const lookup=()=>reviewDraft(store,account,id,row.at)
  store.set('courses',{'other:11':course})
  assert.equal(lookup().canSubmit,false)
  store.set('courses',{'sample:11':{...course,enc:'not-returned'},'sample:99':{...course,courseid:'99'}})
  assert.equal(lookup().canSubmit,false)
  delete store.data.courses['sample:99']
  assert.equal(lookup().canSubmit,true)
  assert.deepEqual(lookup().course,course)
  const token=lookup().reviewToken
  const match=(options={})=>matchApprovedDraft({row,account,course:lookup().course,work,f,llm,threshold,...options})
  assert.equal(match().ok,true)
  assert.equal(match({llm:null}).ok,false)
  assert.equal(match({threshold:0.7}).ok,false)
  assert.equal(match({f:{...f,fingerprint:'changed'}}).ok,false)
  assert.equal(match({work:{...work,url:work.url.replace('workId=14','workId=99')}}).ok,false)
  row.draft[1].answer.text='新内容'
  assert.notEqual(lookup().reviewToken,token)
  row.draft[1].answer=null
  assert.equal(lookup().canSubmit,false)
  assert.equal(match().ok,false)
})

test('completePlan rejects missing, conflicted, illegal and duplicate answers independent of confidence',async()=>{
  const {row,f}=await fixture()
  const plan=completePlan(row.draft,f.items)
  assert.equal(plan.length,2)
  plan[0].letters[0]='A'
  assert.deepEqual(row.draft[0].answer.letters,['B'])
  for(const mutate of [
    d=>d.pop(), d=>d[0].answer=null, d=>d[1].answer.text=' \u200b \t',
    d=>d[1].answer.i=0,d=>d[1].i=0,d=>d[1].answer.qid='31',
    d=>d[0].answer.letters=['Z'], d=>d[0].answer.letters=['A','B'],
    d=>d[0].answer.letters=['A','A'], d=>d[0].answer.letters=[],
    d=>d[0].answer.text='同时选择和作答', d=>d[0].answer.invalid=true,
    d=>d[1].answer.letters=['B']
  ]){
    const draft=structuredClone(row.draft);mutate(draft)
    assert.deepEqual(completePlan(draft,f.items),[],mutate.toString())
  }
  f.items[0].type='multi'
  row.draft[0].answer.letters=['A','B']
  assert.equal(completePlan(row.draft,f.items).length,2)
  f.items[0].opts[1].letter='A'
  assert.deepEqual(completePlan(row.draft,f.items),[])
})
