// Local stress fixture. Creates and removes only its own temporary directory.
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createTaskCache,taskPaths} from '../lib/task-cache.mjs'
import {createCache} from '../lib/cache.mjs'

const lab=fs.mkdtempSync(path.join(tmpdir(),'cx-batch-'))
const base=path.join(lab,'.dsh-chaoxing')
fs.mkdirSync(base)
const cache=createTaskCache({base})
const preview=createCache({home:lab,dataDir:base,workDir:path.join(lab,'.dsh-chaoxing-tmp')})
try {
  await cache.run(()=>{
    const images=taskPaths().captchas
    for(let i=0;i<10001;i++) fs.writeFileSync(path.join(images,'work_'+(1700000000000+i)+'.png'),'x')
  })
  assert.equal(cache.status().last.deleted,10001)
  assert.equal(cache.status().last.bytes,10001)
  const depot=path.join(base,'task-cache')
  assert.deepEqual(fs.readdirSync(depot),[])
  console.log('PASS: 10001 recognized files removed in bounded batches from one task, empty run removed')
  const keep=path.join(base,'shots')
  fs.mkdirSync(keep)
  for(let i=0;i<10001;i++) fs.writeFileSync(path.join(keep,'unknown-'+i+'.jpg'),'x')
  for(let i=0;i<501;i++)fs.mkdirSync(path.join(depot,'done-'+randomUUID()))
  const ordered=fs.readdirSync(depot)
  const dir=path.join(depot,ordered.at(-1),'captchas')
  fs.mkdirSync(dir)
  const file=path.join(dir,'work_1700000000000.png')
  fs.writeFileSync(file,'test')
  fs.utimesSync(file,new Date(0),new Date(0))
  let found=false,pages=0
  while(pages++<5){
    const p=await preview.prepare(1)
    if(pages===1)assert.equal(p.limited,true)
    if(p.count) {
      assert.equal(p.count,1)
      assert.equal((await preview.remove(p.ticket)).deleted,1)
      found=true
      break
    }
    assert.equal(p.limited,true)
    preview.cancel(p.ticket)
  }
  assert.ok(found)
  assert.equal(fs.existsSync(file),false)
  assert.equal(fs.readdirSync(keep).length,10001)
  console.log('PASS: history preview pages',pages,'501 finished folders, 10001 unknown photos retained, 1 eligible file removed')
} finally {
  preview.close()
  cache.close()
  assert.equal(path.dirname(lab),path.resolve(tmpdir()))
  assert.ok(path.basename(lab).startsWith('cx-batch-'))
  fs.rmSync(lab,{recursive:true,force:true})
}
