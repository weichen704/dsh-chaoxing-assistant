// The Python fixture supplies isolated storage and synthetic inline images.
// No platform, browser, provider or API credentials are used.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {resolveQuizImages} from '../lib/stemimg.mjs'
import {solveQuiz} from '../lib/solver.mjs'
import {answerCacheUsable} from '../lib/quiz.mjs'
const [path,badPath,python]=process.argv.slice(2)
assert.equal(process.env.CHAOXING_PYDEPS_AUTO,'0')
assert.ok(process.env.CHAOXING_DATA_DIR&&process.env.CHAOXING_WORKDIR)
const src=file=>'data:image/png;base64,'+fs.readFileSync(file).toString('base64')
const items=[{i:0,type:'single',stem:'[[CXIMG:0]]',imgs:[{src:src(path)}],opts:[
 {letter:'A',text:'one'},{letter:'B',text:'two'}]},
 {i:1,type:'single',stem:'[[CXIMG:0]]',imgs:[{src:src(badPath)}],opts:[]}]
const images=await resolveQuizImages(items,{python})
assert.equal(images.imgTotal,2)
assert.equal(images.imgResolved,1)
assert.equal(images.imgUnresolved,1)
assert.equal(images.images[0].engine,'resistor-network')
assert.match(items[0].stem,/R1 连接 N1 和 N2/)
assert.equal(items[1].stem,'【图片】')
const study=items.slice(0,1),course={courseid:'3',clazzid:'4',cpi:'5',title:'offline'}
const quiz={items:study,fingerprint:'fixture',imgSig:images.imgSig}
for(const mode of ['agree','disagree','low','timeout']){
 let calls=0
 const llm={text:async({user})=>{
   calls++
   if(calls===2&&mode==='timeout')throw Error('fixture unavailable')
   assert.ok(user.includes('R2 连接 N1 和 N2'))
   const answer={i:0,letters:[calls===2&&mode==='disagree'?'B':'A'],confidence:calls===2&&mode==='low'?.4:.96}
   return {text:JSON.stringify({answers:[answer]})}
 }}
 const result=await solveQuiz({items:study,course,llm,minConfidence:.75})
 assert.equal(calls,2)
 assert.equal(result.gate.ok,mode==='agree')
 assert.equal(result.diagramVerified,mode==='agree')
 if(mode!=='agree')assert.equal(result.gate.diagramIssues[0].number,1)
 const cached={answers:result.plan,gateMin:.96,minConfidence:.75,fingerprint:quiz.fingerprint,imgSig:images.imgSig}
 assert.equal(answerCacheUsable(cached,quiz,.75).ok,false)
 assert.equal(answerCacheUsable({...cached,diagramVerified:result.diagramVerified},quiz,.75).ok,mode==='agree')
}
console.log('PASS inline PNG -> Python structure -> original item -> independent model stub; disagreement, low score, missing reply and legacy cache blocked')

