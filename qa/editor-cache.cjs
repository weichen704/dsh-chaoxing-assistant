const {pathToFileURL}=require('node:url'),path=require('node:path'),assert=require('node:assert/strict')
const {chromium}=require('playwright-core'),{mount,planFor}=require('./editor-fixture.cjs')
async function main(){
 const roots=process.argv.slice(2).map(p=>path.resolve(p))
 assert.equal(roots.length,2,'Pass the rc.8 directory and the current isolated directory')
 const both=async name=>Promise.all(roots.map(dir=>import(pathToFileURL(path.join(dir,'lib',name+'.mjs')).href)))
 const [extract8,extract9]=await both('extract'),[draft8,draft9]=await both('work-drafts')
 const [sub8,sub9]=await both('submission'),[,web9]=await both('work')
 const browser=await chromium.launch({channel:process.env.DSH_QA_EDGE==='1'?'msedge':'chrome',headless:true})
 try{
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),requests=[]
 await ctx.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort()})
 const job={account:'synthetic',course:{title:'离线课',courseid:'11',clazzid:'12',cpi:'13'},minConfidence:0.75}
 const store={data:{},get(k,d){return this.data[k]??d},set(k,v){this.data[k]=v}}
 const route={provider:'synthetic',model:'offline'}
 let retried=0,totals=0
 for(const [index,n] of [1,83,83,83].entries()){
   const p=await ctx.newPage(),plan=planFor(n)
   await p.evaluate(mount,{n,mode:['misdirected','misdirected','delayed','late-field'][index]})
   const work={title:'合成练习'+index,status:'未交',canDo:true,url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=11&classId=12&cpi=13&workId='+(14+index)+'&enc=old&answerId=15'}
   const old=await p.evaluate(extract8.WORK_EXTRACT),fresh=await p.evaluate(extract9.WORK_EXTRACT)
   old.fingerprint=sub8.paperFingerprint(old);fresh.fingerprint=sub9.paperFingerprint(fresh)
   assert.ok(old.fingerprint)
   assert.equal(old.fingerprint,fresh.fingerprint)
   const first=draft8.startReport(store,job,work)
   const llm={route,async text({user}){
     const rows=JSON.parse(user.split('\n').find(line=>line.startsWith('[{')))
     return {text:JSON.stringify({answers:rows.map(({i,qid})=>{const a=plan.find(q=>q.qid===qid)
      return {i,confidence:0.94,...(a.text?{text:a.text}:{letters:a.letters})}})})}
   }}
   await draft8.solveWithDraft({job,report:first,work,f:old,llm,log(){}})
   assert.ok(first.row.binding.complete)
   first.row.status='skipped';first.save()
   store.data=JSON.parse(JSON.stringify(store.data))
   assert.equal(draft9.reviewDraft(store,job.account,first.row.id,first.row.at).canSubmit,false)
   const report=draft9.startReport(store,job,work)
   const result=await draft9.solveWithDraft({job,report,work,f:fresh,llm:{route,async text(){retried++;throw Error('Unexpected request')}},log(){}})
   assert.equal(report.row.reused,n);assert.equal(result.plan.length,n)
   const verified=await web9.fillWork(p,result.plan,{},fresh.fingerprint)
   assert.equal(verified.answered,n);assert.equal(verified.verified,true)
   assert.deepEqual(await p.evaluate(()=>events.filter(e=>e==='submit'||e==='confirm')),[])
   console.log('PASS',index+1,'skipped blocked, paper key stable, reused',report.row.reused,'matched',verified.answered)
   totals+=verified.answered;await p.close()
 }
 assert.equal(totals,250);assert.equal(retried,0);assert.deepEqual(requests,[])
 console.log('PASS 250/250 synthetic rc.8 to '+require(path.join(roots[1],'package.json')).version+', zero repeat queries, no submit or external requests')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})

