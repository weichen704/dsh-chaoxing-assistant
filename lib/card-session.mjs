import {CARD_ARGS,FRAMES} from './extract.mjs'
import {inferMedia} from './card-view.mjs'
import {pairEvidence,bindView,sameCard} from './course-check.mjs'

// A long wait for a playback slot can outlive a complete frame redraw.
// Re-read card, attachment and frame metadata in the same DOM turn.
export const CARD_VIEW='(()=>({href:location.href,args:'+CARD_ARGS+',frames:'+FRAMES+'}))()'
const identity=a=>a.jobid||a.objectid||a.mid
const canonical={vid:'video',pdf:'document',work:'workid'}

export function actionEvidence(snapshot,url,kind,index,all,att){
  if(!snapshot||!sameCard(snapshot.href,url)||!snapshot.frames)return 'wrong-card'
  const f=snapshot.frames
  const pairs=bindView(f,kind,all)
  if(!pairs.some(x=>x.index===index&&x.att===att))return 'frame-changed'
  if(!canonical[kind]||!snapshot.args?.list)return 'unavailable'
  const current=inferMedia(snapshot.args.list,f).filter(x=>x.type===canonical[kind])
  let item
  if(identity(att)){
    item=pairEvidence(all,current)[all.indexOf(att)]
  }else{
    // Older pages without identifiers are usable only with a stable,
    // complete list of the original kind, name and ordinal.
    if(all.length===current.length&&all.every((a,i)=>!identity(a)&&!identity(current[i])&&
       a.name===current[i].name&&a.idx===current[i].idx))item=current[all.indexOf(att)]
  }
  if(!item||item.conflict)return 'identity'
  if(item.passed===1)return 'completed'
  if(item.role==='material'||item.job?.from==='conflict'||item.pass?.from==='conflict')return 'changed-role'
  if(att.role==='required'&&item.role!=='required')return 'changed-role'
  return 'ready'
}

export async function refreshAction(page,ctx,url,kind,index,all,att){
  if(ctx.shouldStop?.())return 'stopped'
  await ctx.checkHuman?.(page)
  if(ctx.shouldStop?.())return 'stopped'
  const data=await page.evaluate(CARD_VIEW,{timeoutMs:3500}).catch(()=>null)
  if(ctx.shouldStop?.())return 'stopped'
  return actionEvidence(data,url,kind,index,all,att)
}

export function readerFinished(result){
  return result?.k==='already'||result?.atEnd===true||result?.atBottom===true||
    (result?.k==='rolled'&&result.ch>0&&result.sh>result.ch+50&&result.st+result.ch>=result.sh-6)
}
export function retryReaders(pairs,expected,finished,status){
  // Do not revisit a finished or acknowledged sibling because a different
  // document was missing. Never re-open solely to manufacture a receipt.
  return pairs.filter(({att})=>{
    const i=expected.indexOf(att)
    if(i<0||finished.has(att)||status.accepted?.includes(i))return false
    return ['pending','missing-pass-flag','unknown-pass-flag'].includes(status.reasons?.[i]||status.reason)
  })
}
