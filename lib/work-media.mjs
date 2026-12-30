import {createHash} from 'node:crypto'
import {resolveQuizImages} from './stemimg.mjs'

// A flag on a saved record, tool argument or web page cannot unlock a paper.
// Only this process and the same, unchanged extraction can supply evidence.
const matched=new WeakMap()
const signature=q=>createHash('sha256').update(JSON.stringify([q.qid,q.i,q.stem,q.opts,q.imgs,q.imageRefs,q.mediaSlots])).digest('hex')
export function verifiedWorkMedia(q){
  return matched.has(q)&&matched.get(q)===signature(q)
}
export async function readWorkMedia(items,page,ctx){
  if(!ctx.vision||ctx.shouldStop?.()||items.some(q=>q.view))return
  const entries=items.filter(q=>q.imgs>0&&!q.initializing&&q.type!=='unknown'&&!q.sharedUnsafe&&!q.choiceInvalid)
  if(!entries.length)return
  const copies=[]
  for(const q of entries){
    const slots=q.mediaSlots
    if(!Array.isArray(slots)||slots.length!==q.imgs||q.imageRefs?.length!==q.imgs)return
    const fields=[q.stem,...q.opts.map(o=>o.text)]
    for(const [i,slot] of slots.entries()){
      if(!slot?.src||slot.index!==i||!Number.isInteger(slot.option)||slot.option< -1||
          q.imageRefs[i]!==slot.option+'|'+slot.src||!fields[slot.option+1]?.includes('[[CXIMG:'+i+']]'))return
    }
    if(fields.join('').match(/\[\[CXIMG:\d+\]\]/g)?.length!==slots.length)return
    const part=(text,option)=>{
      const imgs=slots.filter(x=>x.option===option)
      return {imgs,text:text.replace(/\[\[CXIMG:(\d+)\]\]/g,(_,idx)=>'[[CXIMG:'+imgs.findIndex(x=>x.index===Number(idx))+']]')}
    }
    const stem=part(q.stem,-1)
    copies.push({stem:stem.text,imgs:stem.imgs,opts:q.opts.map((o,i)=>part(o.text,i))})
  }
  await ctx.checkHuman?.(page)
  if(ctx.shouldStop?.())return
  const result=await resolveQuizImages(copies,{vision:ctx.vision,page,python:ctx.python,log:ctx.log,
    shouldStop:ctx.shouldStop})
  if(ctx.shouldStop?.()||result.imgUnresolved||result.imgResolved!==entries.reduce((n,q)=>n+q.imgs,0))return
  for(const [i,q] of entries.entries()){
    const decoded=copies[i]
    if([decoded.stem,...decoded.opts.map(o=>o.text)].some(t=>!t.trim()||/\[\[CXIMG:|【图片】/.test(t)))return
    q.stem=decoded.stem
    q.opts=q.opts.map((o,k)=>({...o,text:decoded.opts[k].text}))
    matched.set(q,signature(q))
  }
}
