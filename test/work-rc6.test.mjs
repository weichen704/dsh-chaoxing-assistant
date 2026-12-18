import test from 'node:test'
import assert from 'node:assert/strict'
import {countWorkReview,reviewStats,checkedExpr} from '../lib/submission.mjs'
import {workCheckExpr} from '../lib/extract.mjs'

function check({live,hidden,frame=true,before=false}){
  const ed={innerText:live,querySelector:()=>null}
  const doc={querySelector:()=>ed}
  const field={value:hidden}
  const element={getAttribute:()=> '11',querySelectorAll:selector=>
    frame&&selector==='iframe'?[{contentDocument:doc}]:selector.startsWith('textarea')?[field]:[]}
  const document={querySelectorAll:()=>[element],getElementById:()=>field}
  const review=workCheckExpr([{i:0,qid:'11',text:'样本'}],before)
  const result=Function('document','return '+review)(document)
  const call=Function('document','return '+checkedExpr('({ok:true,clicked:true})',null,review,false,true))(document)
  return {result,call}
}
test('first pass cannot rely on a nonempty field when a live editor is empty',()=>{
 for(const before of [false,true])for(const live of ['',' \n ','\u00a0','\u200b']){
   const {result,call}=check({live,hidden:'样本',before})
   assert.equal(result.verified,false)
   assert.equal(call.clicked,undefined)
   assert.ok(call.issues.some(x=>x.code==='empty-editor'))
   assert.equal(call.reason,'answer-changed')
 }
})
test('ordinary textarea and a synchronized editor are still accepted',()=>{
 for(const args of [{frame:false,hidden:'样本'},{live:'样本',hidden:'样本'}]){
   const {result,call}=check(args)
   assert.equal(result.verified,true)
   assert.equal(call.clicked,true)
 }
})
test('question and paper statistics cannot double count or leak out-of-range indices',()=>{
 const p={}
 countWorkReview(p,83,[2,2,3,83,200,-1,NaN,'2'])
 assert.equal(p.worksUnverified,1)
 assert.equal(p.workQuestionsUnverified,2)
 countWorkReview(p,3)
 assert.equal(p.worksUnverified,2)
 assert.equal(p.workQuestionsUnverified,2)
})
test('legacy question counts never become paper counts or override explicit zero',()=>{
 assert.equal(reviewStats({workUnverified:4}).worksUnverified,0)
 assert.equal(reviewStats({workUnverified:4}).workQuestionsUnverified,4)
 assert.equal(reviewStats({workUnverified:4,workQuestionsUnverified:0}).workQuestionsUnverified,0)
 assert.equal(reviewStats({workUnverified:'4'}).workQuestionsUnverified,0)
})

