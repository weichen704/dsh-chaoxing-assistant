import test from 'node:test'
import assert from 'node:assert/strict'
import {completePlan} from '../lib/work-drafts.mjs'
import {workPrompt,parseWorkPlan} from '../lib/solver.mjs'
import {workReadProblems,workReadIssue} from '../lib/work.mjs'
import {blankParts} from '../lib/work-blanks.mjs'
const q={i:0,qid:'401',typename:'填空题',type:'text',inputs:2,editors:2,stem:'离线示例',opts:[]}
const plan=(answer,question=q)=>completePlan([{i:0,answer:{i:0,qid:'401',...answer}}],[question])
test('rc.10 two blanks from a legacy draft retain order and identity',()=>{
 assert.deepEqual(plan({text:'first；second'}),[{i:0,qid:'401',text:'first；second',texts:['first','second']}])
})
test('rc.10 blank widths come from the controls, never the count of underscores',()=>{
 assert.equal(plan({text:'a；b'},{...q,stem:'__init__ __x__'}).length,1)
 assert.equal(plan({text:'a；b'},{...q,inputs:1,editors:1})[0].texts,undefined)
 for(const fields of [{inputs:1},{editors:1},{blanks:3},{typename:'简答题'},{editors:3},{inputs:0}]){
   assert.deepEqual(plan({text:'a；b'},{...q,...fields}),[])
 }
})
test('rc.10 preserves literal semicolons in structured code fragments',()=>{
 const texts=['print("；")','a;b']
 const raw=JSON.stringify({answers:[{i:0,text:texts,confidence:.9}]})
 assert.deepEqual(parseWorkPlan(raw,[q]).plan[0].texts,texts)
 assert.deepEqual(plan({texts,text:texts.join('；')})[0].texts,texts)
 assert.deepEqual(plan({text:texts.join('；')}),[])
 assert.deepEqual(plan({text:'"a；b"'}),[])
})
test('rc.10 rejects missing, ambiguous, whitespace-only or extraneous parts',()=>{
 for(const text of ['a','a;b','a\nb','a,b','a；','a；\u200b','a；b；c','；x'])assert.deepEqual(plan({text}),[])
 assert.deepEqual(plan({texts:['b','a'],text:'a；b'}),[])
 for(const text of [['only'],['x',''],['x',null],['x','y','z']]){
   assert.deepEqual(parseWorkPlan(JSON.stringify({answers:[{i:0,text}]}),[q]).plan,[])
 }
})
test('rc.10 plain indexed fill and explicit solver array contract',()=>{
 assert.deepEqual(blankParts({...q,editors:0},{text:'a；b'}),['a','b'])
 const prompt=workPrompt({items:[q]}).user
 assert.match(prompt,/"blanks":2/)
 assert.match(prompt,/字符串数组/)
})
test('rc.10 diagnostics isolate unreadable options without revealing text',()=>{
 const items=[{...q,stem:'私有题干',type:'unknown'},{...q,qid:'402',opts:[{text:'内容'},{text:' '}]}]
 const issues=workReadProblems(items)
 assert.deepEqual(issues.map(x=>[x.number,x.code,x.empty]),[[1,'unknown-type',[]],[2,'empty-option',[2]]])
 assert.doesNotMatch(JSON.stringify(issues),/私有题干|内容|401/)
 assert.match(workReadIssue({items,fingerprint:'local'}),/第 1 题.*第 2 题选项 2/)
})

test('rc.10 structured essay sections require order, never split paragraph punctuation',()=>{
 const essay={...q,typename:'案例分析题',stem:'共用材料'.repeat(600)+'末尾小题'}
 assert.deepEqual(plan({text:'内容一；内容二'},essay),[])
 const texts=['方法；补充','结论']
 assert.deepEqual(plan({text:texts.join('；'),texts},essay)[0].texts,texts)
 assert.match(workPrompt({items:[essay]}).user,/末尾小题/)
 assert.deepEqual(parseWorkPlan(JSON.stringify({answers:[{text:texts}]}),[essay]).plan,[])
})
test('rc.10 supports three, five, eight and twelve independently bound answers',()=>{
 for(const n of [3,5,8,12]){
   const texts=Array.from({length:n},(_,i)=>String(i))
   const item={...q,inputs:n,editors:n}
   assert.deepEqual(plan({text:texts.join('；'),texts},item)[0].texts,texts)
   assert.equal(plan({text:texts.slice(0,-1).join('；')},item).length,0)
 }
})
