import test from 'node:test'
import assert from 'node:assert/strict'
import {observeWorkList,startReport,reports,draftView} from '../lib/work-drafts.mjs'
import {outcome} from '../lib/work-flow.mjs'
import {workCheckExpr} from '../lib/extract.mjs'
import {reviewStats} from '../lib/submission.mjs'

const course={courseid:'21',clazzid:'31',cpi:'41',title:'测试课'}
const account='test'
const make=(status='未交',id='51')=>({url:'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=21&classId=31&cpi=41&workId='+id+'&answerId=0&enc=first',title:'相同标题',status})
const mock=()=>{
 const db={},store={get:(k,def)=>db[k]??def,set:(k,v)=>db[k]=v}
 const report=startReport(store,{account,course},make())
 Object.assign(report.row,{status:'unknown',reason:'旧版待核对',count:1,draft:[{i:0,stem:'样本',answer:{text:'模拟建议'},review:false,score:0.95}]})
 report.save()
 // Legacy data did not have a platform status or observation time.
 delete report.row.platform; delete report.row.observedAt
 return {store,db,report}
}
test('a later platform observation updates existing reports without claiming a submission or replacing a draft',()=>{
 const {store,report}=mock(),{id,at}=report.row
 const later=make('待批阅')
 later.url=later.url.replace('answerId=0','answerId=101').replace('first','second')
 assert.equal(observeWorkList(store,account,course,[later]),1)
 const [found]=reports(store,account)
 assert.equal(found.platform,'待批阅')
 assert.equal(found.status,'unknown')
 assert.equal(found.reason,'旧版待核对')
 assert.equal(found.at,at)
 assert.equal(draftView(store,account,id,at)[0].answer,'模拟建议')
 assert.doesNotMatch(JSON.stringify(found),/模拟建议|answerId|enc=|样本/)
})
test('do not match shared titles, other accounts, classes or missing rows',()=>{
 const {store,db}=mock(),before=JSON.stringify(db)
 for(const [name,c,items] of [['another',course,[make('待批阅')]],[account,{...course,clazzid:'32'},[make('已提交')]],[account,course,[make('待批阅','52')]],[account,course,[]]]){
   assert.equal(observeWorkList(store,name,c,items),0)
 }
 assert.equal(JSON.stringify(db),before)
})
test('duplicate contradictory statuses, expiry or return cannot masquerade as an accepted submission',()=>{
 const {store}=mock()
 for(const list of [[make('待批阅'),make('未交')],[make('已截止')],[{...make('已交'),text:'退回重做'}]]){
   observeWorkList(store,account,course,list)
   assert.equal(reports(store,account)[0].platform,'待核实')
 }
})
test('a dry run can replace a draft while retaining the last uncertain attempt separately',()=>{
 const {store}=mock()
 observeWorkList(store,account,course,[make()])
 const fresh=startReport(store,{account,course},make())
 Object.assign(fresh.row,{status:'draft',reason:'已保存本地草稿',draft:fresh.previous.draft,count:1})
 fresh.save()
 const [r]=reports(store,account)
 assert.equal(r.status,'draft')
 assert.equal(r.platform,'未交')
 assert.equal(r.previousAttempt.reason,'旧版待核对')
 assert.equal(reviewStats({worksDrafted:4}).worksDrafted,4)
})
test('diagnostic summaries distinguish initial check and dialog recheck without supplying an answer',()=>{
 const event={stage:'answer-changed',issues:[{number:66,code:'editor-text'}]}
 assert.match(outcome(event),/未点击提交.*66.*编辑器/)
 assert.match(outcome({...event,phase:'confirm'}),/未点二次确认.*66.*编辑器/)
})
test('field losing its verified value is not excused by another control still matching',()=>{
 let value='参考文本'
 const field={value:'参考文本'}
 const doc={querySelectorAll:()=>[{getAttribute:()=> '901',querySelectorAll:s=>s.startsWith('textarea')?[field]:[]}],
   getElementById:()=>({value})}
 const probe=evidence=>Function('document','return '+workCheckExpr([{i:0,qid:'901',text:'参考文本'}],false,evidence))(doc)
 const before=probe(null)
 assert.equal(before.verified,true)
 value=''
 const after=probe(before.evidence)
 assert.equal(after.verified,false)
 assert.deepEqual(after.issues,[{number:1,code:'empty-field'}])
})
test('encoded string without a corroborating editor is not silently decoded',()=>{
 const doc={querySelectorAll:()=>[{getAttribute:()=> '902',querySelectorAll:()=>[]}],
   getElementById:()=>({value:encodeURIComponent('<p>样本</p>')})}
 const probe=Function('document','return '+workCheckExpr([{i:0,qid:'902',text:'样本'}],false,{0:{value:true}}))(doc)
 assert.equal(probe.verified,false)
 assert.equal(probe.issues[0].code,'answer-field')
})

