import {createHash} from 'node:crypto'
import {sleepUnless} from './util.mjs'

const speeds=[1,1.25,1.5,1.75,2]
const accountKey=account=>createHash('sha256').update(String(account||'default')).digest('hex')
export function readVideoRate(store,account){
  const rate=store?.get?.('videoRates',{})?.[accountKey(account)]
  return !store?.loadError && speeds.includes(rate)?rate:null
}
export function saveVideoRate(store,account,rate){
  if(!account||!speeds.includes(rate)||!store?.set||store.loadError)return {ok:false,text:'无法保存视频倍速，请核对账号和档位。'}
  const old=store.get('videoRates',{})
  try{
    store.set('videoRates',{...old,[accountKey(account)]:rate})
    if(store.flush?.()===false)throw Error()
  }catch{
    try{store.set('videoRates',old);store.flush?.()}catch{}
    return {ok:false,text:'倍速设置未能保存。'}
  }
  return {ok:true,text:'下次播放优先使用 '+rate+'×，以课程播放器允许的档位为准。'}
}

// Select only an enabled player speed, with a native-controls option on
// standalone HTML5 video. Never modify time, completion or player policy.
function playerRate(index,wanted,apply){
  try{
    const iframe=Array.from(document.querySelectorAll('iframe')).filter(f=>f.src.includes('modules/video'))[index]
    const doc=iframe?.contentDocument
    const media=doc?.querySelectorAll('video')
    if(media?.length!==1)return {status:'unavailable'}
    const video=media[0]
    const actual=Number(video.playbackRate)
    if(!apply || actual===wanted)return {status:actual===wanted?'applied':'unchanged',actual}
    if(video.ended||video.paused||video.readyState<1)return {status:'loading',actual}
    const disabled=el=>!!el?.closest('[disabled],[aria-disabled=true],[hidden],[inert],.vjs-disabled,.vjs-hidden')
    if(disabled(video)||video.controlsList?.contains('noplaybackrate')||video.hasAttribute('disableremoteplaybackrate'))
      return {status:'restricted',actual}
    const host=video.closest('.video-js,[data-vjs-player]')||doc
    const buttons=Array.from(host.querySelectorAll('.vjs-playback-rate'))
    if(buttons.length){
      if(buttons.length!==1 || disabled(buttons[0]) || !buttons[0].getClientRects().length ||
         doc.defaultView.getComputedStyle(buttons[0]).visibility==='hidden')return {status:'restricted',actual}
      const menu=buttons[0]
      const candidates=Array.from(menu.querySelectorAll('.vjs-menu-item,[role=menuitemradio]')).filter(el=>{
        const text=String((el.querySelector('.vjs-menu-item-text')||el).textContent||'').trim()
        const m=text.match(/^(\d+(?:\.\d+)?)\s*(?:x|×|倍速|倍)?$/i)
        return m && Number(m[1])===wanted && !disabled(el)
      })
      if(candidates.length!==1)return {status:'unsupported',actual}
      candidates[0].click()
      return {status:'requested',source:'menu',actual:Number(video.playbackRate)}
    }
    if(host!==doc || !video.controls || !video.getClientRects().length)return {status:'unsupported',actual}
    video.playbackRate=wanted
    return {status:'requested',source:'native',actual:Number(video.playbackRate)}
  }catch{return {status:'unavailable'}}
}
export function rateExpr(index,rate,apply=false){
  if(!Number.isSafeInteger(index)||index<0||!speeds.includes(rate))throw Error('Invalid playback setting')
  return '('+playerRate+')('+index+','+rate+','+(apply===true)+')'
}
export async function setPlayerRate(page,index,rate,{beforeAction,shouldStop}={}){
  if(!speeds.includes(rate)||shouldStop?.())return {status:'skipped'}
  await beforeAction?.()
  if(shouldStop?.())return {status:'stopped'}
  const r=await page.evaluate(rateExpr(index,rate,true)).catch(()=>null)
  if(!r||!['requested','applied'].includes(r.status))return r||{status:'unavailable'}
  await sleepUnless(350,shouldStop)
  if(shouldStop?.())return {status:'stopped'}
  const read=await page.evaluate(rateExpr(index,rate,false)).catch(()=>null)
  if(!read)return {status:'unavailable'}
  return {status:read.actual===rate?'applied':'not-applied',actual:read.actual,source:r.source||'current'}
}
