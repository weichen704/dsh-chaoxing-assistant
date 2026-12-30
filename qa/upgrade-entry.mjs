// Verify post-upgrade cold loading with a synthetic stopped queue only.
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
const profile=process.env.DSH_HOME,base=process.env.CHAOXING_DATA_DIR
assert.match(profile,/[\\/]qa-up13-[a-z0-9-]+[\\/]host$/)
assert.equal(path.dirname(profile),path.dirname(base))
assert.equal(fs.realpathSync.native(base),base)
assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'.upgrade-qa.json'))).type,'synthetic-only')
const pkg=path.join(profile,'profiles','web','node_modules','dsh-chaoxing-assistant')
const load=file=>import(pathToFileURL(path.join(pkg,file)).href)
const file=path.join(base,'state.json'),before=fs.readFileSync(file)
const data=JSON.parse(before)
assert.equal(data.fixture,'rc13-qa')
assert.deepEqual(data.accounts,{})
assert.equal(data.auto.phase,'stopped')
assert.equal(Object.values(data.workReports)[0][0].count,25)
const {apply}=await load('index.js')
const {workLocked}=await load('lib/work-drafts.mjs')
const {readOrder}=await load('lib/automation.mjs')
const {readVideoRate}=await load('lib/video-rate.mjs')
const {readWorkPolicy}=await load('lib/work-policy.mjs')
const store={get:(k,d)=>data[k]??d}
assert.ok(workLocked(store,'default',{courseid:'101',clazzid:'102',cpi:'103',title:'synthetic'},
  {url:'https://mooc1.chaoxing.com/mooc2/work/task?courseId=101&classId=102&cpi=103&workId=104&enc=new',title:'held'}))
assert.equal(readWorkPolicy(store,'default'),'auto')
assert.equal(readVideoRate(store,'default'),2)
assert.equal(readOrder(store,'default'),'auto')
const tools=new Map()
const ctx={tools:{register(t){assert(!tools.has(t.name));tools.set(t.name,t);return ()=>tools.delete(t.name)}},get(n){return this[n]}}
for(let i=1;i<=3;i++){
  const dispose=apply(ctx,{autoStart:false,legacyBridge:false,pythonDeps:{autoInstall:false},auto:{dryRun:true,autoSubmit:false},cleanup:{enabled:false}})
  try{
    const status=await tools.get('chaoxing_status').execute({})
    const {result:s}=await tools.get('chaoxing_auto').execute({action:'status',logLines:0})
    const {result:t}=await tools.get('chaoxing_tasks').execute({action:'list'})
    const fields=['resumed','persistError','manualRestartRequired','stopReason','finishedAt']
    assert.equal(status.split('\n')[0],'学习通助手 3.0.0-rc.13')
    assert.equal(tools.size,7)
    for(const k of fields)assert.ok(Object.hasOwn(s,k))
    assert.ok(s.runtime.writable)
    assert.equal(s.ok,true);assert.equal(s.persistError,false);assert.equal(s.running,false)
    assert.equal(s.manualRestartRequired,true);assert.equal(s.current,null)
    assert.deepEqual(t.jobs,[]);assert.deepEqual(s.queue,[])
    console.log('PASS cold cycle',i,'version rc.13, 7 tools, 5 keys, writer active, manual lock intact')
  }finally{await dispose()}
  assert.equal(tools.size,0)
  assert.equal(fs.readFileSync(file).equals(before),true)
  assert.ok(!fs.existsSync(file+'.rc13.writer'))
}
assert(!fs.readdirSync(path.join(base,'logs')).some(n=>n.startsWith('job_')))
console.log('PASS stopped bytes, 25-question pending hold, work policy and 2x retained; no jobs, lock released')
