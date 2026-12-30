// Optional first argument: independently unpacked, unmodified rc.11 root.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

test('empty probes, first three cards, deterministic timers and zero navigation latency',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout']})
 for(const [label,root] of [['baseline',process.argv[2]],['current',path.resolve('.')]]){
   if(!root)continue
   const load=name=>import(pathToFileURL(path.resolve(root,'lib',name+'.mjs')).href)
   const cx=await load('chaoxing'),ex=await load('extract')
   const c={courseid:'1',clazzid:'2',cpi:'3'}
   let num=0,href='',miss=0,visits=0
   const page={goto:async url=>{href=url;num=Number(new URL(url).searchParams.get('num'));visits++;return true},
     evaluate:async e=>{
       if(e===ex.CAPTCHA_STATE)return {inCaptcha:false}
       if(e===ex.CARD_ARGS)return num===0&&miss<32?null:{count:0,list:[]}
       if(e===ex.FRAMES)return {total:0,ready:true,href}
       return 0
     }}
   let running=true
   const started=Date.now()
   const op=(async()=>{
    for(miss=0;miss<39;miss++){
      if(cx.discoverCards){
        const r=await cx.discoverCards(page,c,'4')
        assert.equal(r.cards.length,0)
        assert.equal(r.gaps.length,0)
      }else{
        await cx.readCardArgs(page,c,'4')
        for(let i=1;i<=2;i++){
          await page.goto(cx.cardsUrl(c,'4',i))
          const a=await cx.cardArgsOnPage(page)
          assert.ok(!a?.list?.length)
        }
      }
    }
   })().finally(()=>running=false)
   for(let i=0;running&&i<30000;i++){
     await new Promise(r=>setImmediate(r))
     if(running)t.mock.timers.tick(50)
   }
   assert.equal(running,false);await op
   assert.equal(visits,117)
   const seconds=(Date.now()-started)/1000
   console.log(label,{nodes:39,visits,seconds,mean:seconds/39})
   assert.equal(seconds,label==='baseline'?32*23+7*21:32*4.3+7*3.3)
 }
})

