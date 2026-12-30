// In-page reader probes. A successful scroll or page turn never asserts credit.
import {treeExpression} from './card-view.mjs'

function reader(root,step){
  const docs=[],seen=new Set()
  const collect=(doc,level)=>{
    if(!doc||seen.has(doc)||level>4||docs.length>=32)return
    docs.push(doc)
    seen.add(doc)
    for(const f of doc.querySelectorAll('iframe')){
      try{
        if(f.getClientRects().length&&!/\/modules\/(?:work|video|audio)\b/i.test(f.src||''))collect(f.contentDocument,level+1)
      }catch{}
    }
  }
  collect(root,0)
  let best=null,fit=null,pages=null,ambiguous=false,loading=false,timed=false
  const visible=el=>el&&el.getClientRects().length>0&&el.ownerDocument.defaultView.getComputedStyle(el).visibility!=='hidden'
  for(const doc of docs){
    const win=doc.defaultView
    const view=doc.scrollingElement||doc.documentElement
    const containers=doc.querySelectorAll('#viewerContainer,.viewerContainer,.reader-container,.file-content,.read-content,.doc-viewer,.pdfViewer,[data-document-viewer],#img.imglook,.pdf-container')
    const candidates=new Set([view,...containers])
    for(const el of containers){
      let parent=el.parentElement
      for(let i=0;parent&&i<3;i++,parent=parent.parentElement)candidates.add(parent)
    }
    if(doc.readyState==='loading'||[...doc.querySelectorAll('[aria-busy="true"],.loading,.pdf-loading')].some(visible))loading=true
    if(doc.querySelector('iframe[name="bookifame"][src*="timing"]')||/\/timing\b/.test(doc.URL||''))timed=true
    const images=[...doc.querySelectorAll('img')].filter(visible)
    if(images.some(el=>!el.complete))loading=true
    const readyContent=!!(images.some(el=>el.complete&&el.naturalWidth>0)||doc.querySelector('canvas,.pdfViewer,.page[data-page-number]')||doc.body?.innerText.trim())
    for(const se of candidates){
      if(!se||se.clientHeight<20||se.clientWidth<20)continue
      if(se!==view && (!visible(se)||!/(auto|scroll|overlay)/.test(win.getComputedStyle(se).overflowY)))continue
      const st=Math.round(se.scrollTop||0),sh=Math.round(se.scrollHeight||0),ch=Math.round(se.clientHeight||0)
      const cur={se,st,sh,ch,win,container:se!==view}
      if(!best||sh-ch>best.sh-best.ch)best=cur
      if(readyContent)fit=cur
    }
    // Only operate a unique enabled next-page control with a reliable page
    // counter. Generic "continue", keyboard shortcuts and sibling frames
    // cannot prove intent to navigate within this document.
    const get=selector=>doc.querySelector(selector)
    const number=el=>Number(String(el?.value||el?.textContent||'').trim().replace(/^(?:共|\/)\s*/,'').replace(/\s*页$/,''))
    let page=number(get('.swiper-pagination-current,#pageNumber,.current-page,[data-reader-page]'))
    let total=number(get('.swiper-pagination-total,#numPages,.total-pages,[data-reader-total]'))
    if(!page||!total){
      const counter=get('.page-num,.pageNum,.page-info,.pageInfo,.swiper-pagination,[data-reader-counter]')
      const match=counter?.textContent?.trim().match(/^(?:第\s*)?(\d{1,5})\s*(?:\/|／|共)\s*(\d{1,5})\s*页?$/)
      if(match){page=Number(match[1]);total=Number(match[2])}
    }
    if(!page||!total){
      const slides=[...doc.querySelectorAll('.swiper-wrapper > .swiper-slide:not(.swiper-slide-duplicate)')]
      const active=slides.filter(el=>el.classList.contains('swiper-slide-active'))
      if(active.length===1){page=slides.indexOf(active[0])+1;total=slides.length}
    }
    const valid=Number.isSafeInteger(page)&&Number.isSafeInteger(total)&&page>0&&page<=total&&total<10000
    const controls=[...doc.querySelectorAll('.swiper-button-next,.next-page,.next-btn,.arrow-next,#next,#nextPage,.next,[title="下一页"],[aria-label="下一页"],[data-reader-next]')]
      .filter(el=>visible(el)&&!el.closest('[hidden],[inert],form,[role="dialog"],.TiMu,.ans-videoquiz'))
    const relevant=controls.length||doc.querySelector('.swiper-container,[data-reader-counter],.swiper-wrapper')
    if(!relevant||!valid)continue
    const button=controls.length===1?controls[0]:null
    const disabled=!button||button.matches(':disabled,[disabled],[aria-disabled="true"],.disabled,.swiper-button-disabled,.swiper-button-lock')||
      button.closest('a[href]:not([href="#"]):not([href="javascript:void(0)"])')||
      /下(?:一)?章|下一节|提交|确认|完成阅读|验证/.test(button.textContent||'')
    if(pages)ambiguous=true
    pages={page,total,next:!disabled&&page<total,button}
  }
  if(step==='scroll')return best
  if(!docs.length)return {layout:'unavailable'}
  if(timed)return {layout:'timed'}
  if(loading)return {layout:'loading'}
  if(ambiguous)return {layout:'ambiguous'}
  if(pages&&(!best||best.sh-best.ch<=50)){
    const {page,total,next,button}=pages
    const info={layout:'pages',page,total,next}
    if(step&&step.page===page&&step.total===total&&next){
      button.scrollIntoView({block:'center'})
      button.click()
      return {...info,clicked:true}
    }
    return info
  }
  if(best&&best.sh-best.ch>50)return {layout:'scroll',container:best.container}
  if(fit)return {layout:'fits'}
  return {layout:'empty'}
}

function readerCall(index,action){
  if(!Number.isSafeInteger(index)||index<0)throw Error('无效阅读器序号')
  return '('+reader+')('+treeExpression+'.nodes['+index+']?.el?.contentDocument,'+JSON.stringify(action)+')'
}
export function readerStateExpr(index){
  return readerCall(index,null)
}
export function readerTurnExpr(index,page,total){
  if(![page,total].every(Number.isSafeInteger)||page<1||page>=total)throw Error('无效阅读器页码')
  return readerCall(index,{page,total})
}
export function readerMetricExpr(index){
  return '(()=>{const got='+readerCall(index,'scroll')+';if(!got)return null;return [got.st, got.sh, got.ch]})()'
}
export function readerScrollExpr(index,delta){
  if(!Number.isFinite(delta)||delta<=0)throw Error('无效阅读步长')
  return '(()=>{const got='+readerCall(index,'scroll')+';if(!got)return null;'+
    'const target=Math.min(got.sh,got.st+Number('+Math.round(delta)+'));'+
    'got.se.scrollTop = target;return [Math.round(got.se.scrollTop||0),got.sh,got.ch]})()'
}
