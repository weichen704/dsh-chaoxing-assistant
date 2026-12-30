// Pure browser probes. Keep the same ordering in discovery, controls and receipts.
function cardData(){
  try{
    const args=window.mArg, primary=args?.attachments, secondary=window.attachments
    const items=Array.isArray(primary)&&primary.length ? primary :
      Array.isArray(secondary)&&secondary.length ? secondary : Array.isArray(primary)?primary:secondary
    if(!Array.isArray(items))return null
    const flag=x=>[true,1,'true','1'].includes(x)?true:[false,0,'false','0'].includes(x)?false:null
    const kind=x=>x===null?'null':typeof x
    const source=items===primary?'mArg':'window'
    const key=x=>String(x?.jobid||x?.property?._jobid||x?.property?.jobid||'')
    const object=x=>String(x?.objectId||x?.objectid||x?.property?.objectid||x?.property?.objectId||'')
    const list=items.map((raw,idx)=>{
      const x=raw||{},p=x.property||{},jobid=key(x),objectid=object(x),mid=String(p.mid||x.mid||'')
      const ids=[x.jobid,p._jobid,p.jobid].filter(Boolean).map(String)
      const objIds=[x.objectId,x.objectid,p.objectid,p.objectId].filter(Boolean).map(String)
      let conflict=new Set(ids).size>1||new Set(objIds).size>1
      // A secondary snapshot may fill a missing field only on a unique identity.
      const matches=source==='mArg' && secondary!==primary && Array.isArray(secondary) && jobid
        ?secondary.filter(y=>key(y)===jobid):[]
      const y=matches.length===1?matches[0]:null
      if(matches.length>1||y&&((objectid&&object(y)&&object(y)!==objectid)||
        (x.type&&y.type&&x.type!==y.type)||(mid&&y.property?.mid&&mid!==String(y.property.mid))))conflict=true
      const evidence=(name,allowProperty)=>{
        const fields=[[source,x],...(allowProperty?[[source+'.property',p]]:[]),['window',y]]
          .filter(([,o])=>o&&Object.hasOwn(o,name))
        if(!fields.length)return {value:null,from:'missing',kind:'undefined'}
        const values=fields.map(([,o])=>flag(o[name]))
        const disagree=new Set(values).size>1
        return {value:disagree?null:values[0],from:disagree?'conflict':fields[0][0],kind:kind(fields[0][1][name])}
      }
      const job=evidence('job',true),pass=evidence('isPassed',false)
      const passed=!conflict&&pass.value===true?1:0
      const role=passed?'completed':conflict||pass.from==='conflict'||job.value===null?'unknown':job.value?'required':'material'
      const rawType=String(x.type||p.type||'').toLowerCase()
      const name=String(p.name||p.title||p.bookname||'')
      const file=/^(file|pdf|pptx?|docx?|xlsx?|book|document|attachment|read|timereader|pptwithaudio)$/.test(rawType)
        ||(!rawType&&/\.(?:pdf|pptx?|docx?|xlsx?)$/i.test(name))
      const type=file?'document':rawType
      return {idx,type,rawType,jobid,objectid,mid,conflict,passed,role,job,pass,
        duration:Math.round(Number(x.attDuration||x.duration||0))||0,name}
    })
    return {list,count:list.length,source}
  }catch{return null}
}

// Breadth first. Document indices keep the original top-level iframe positions.
// A nested reader within a PDF shell belongs to that shell, never a second task.
export function frameTree(root){
  const nodes=[],videos=[],pending=[{doc:root,depth:0,parentMeta:{},parentKind:'',parents:[]}]
  const info={href:root.location?.href,total:0,vid:[],pdf:[],work:[],ids:{vid:[],pdf:[],work:[]},meta:{vid:[],pdf:[],work:[]},blocked:0,other:0,
    hasContent:!!root.body?.innerText?.trim(),
    readers:[],playable:[],limited:false,ready:root.readyState==='complete',loading:!!root.querySelector?.('[aria-busy="true"],.loading:not([hidden])')?.getClientRects?.().length}
  const visited=new Set()
  while(pending.length){
    const {doc,depth,parentMeta,parentKind,parents}=pending.shift()
    if(visited.has(doc))continue
    visited.add(doc)
    for(const el of doc.querySelectorAll('iframe')){
      if(nodes.length>=160){info.limited=true;break}
      let data={},inner=null
      const attrs=el.dataset||{}
      const raw=String(el.getAttribute?.('data')||'').trim()
      let conflict=false
      if(raw){
        try{
          data=JSON.parse(/^%7b/i.test(raw)?decodeURIComponent(raw):raw)
          if(!data||typeof data!=='object'||Array.isArray(data)){conflict=true;data={}}
        }catch{conflict=true}
      }
      try{inner=el.contentDocument||null}catch{}
      if(!inner)info.blocked++
      const src=String(el.src||'')
      const unique=(...values)=>{
        const candidates=values.filter(v=>v!=null&&String(v).trim()!=='').map(v=>String(v).trim())
        if(new Set(candidates).size>1)conflict=true
        return candidates[0]||''
      }
      const own={
        jobid:unique(data.jobid,data._jobid,attrs.jobid,attrs.jobId),
        objectid:unique(data.objectid,data.objectId,attrs.objectid,attrs.objectId),
        mid:unique(data.mid,attrs.mid)
      }
      if(!parentKind&&parentMeta.jobid&&own.jobid&&parentMeta.jobid!==own.jobid)conflict=true
      const ownIdentity=own.jobid||own.objectid||own.mid
      const meta=ownIdentity?{...own,conflict:conflict||!!parentMeta.conflict}:
        {...parentMeta,conflict:conflict||!!parentMeta.conflict}
      const job=meta.conflict?'!conflict':meta.jobid||''
      const identified=!!(job||meta.objectid||meta.mid)
      const index=nodes.length
      const entry={el,parents,job}
      nodes.push(entry)
      const has=selector=>!!inner?.querySelector?.(selector)
      let kind='',reader=''
      if(src.includes('modules/video')||identified&&has('video'))kind='vid'
      else if(src.includes('modules/work'))kind='work'
      else if(/\/modules\/(?:pdf|document|file|ppt|book)(?:[./?#]|$)/i.test(src)||
        identified&&(/\/screen\/file/.test(src)||has('#img.imglook,.swiper-container,iframe[name="bookifame"][src*="timing"]'))){
        kind='pdf'
        reader=has('.swiper-container')?'slides':has('iframe[name="bookifame"][src*="timing"]')?'timed':'document'
      }else if(identified&&has('#audio,audio,#hyperlink'))info.other++
      if(kind&&parentKind!==kind){
        info.ids[kind].push(job)
        info.meta[kind].push({...meta,accessible:!!inner})
        info[kind].push(kind==='vid'?videos.length:index)
        if(kind==='vid'){videos.push(entry);info.playable.push(!!has('video'))}
        if(kind==='pdf')info.readers.push(reader)
      }
      if(inner&&depth<5)pending.push({doc:inner,depth:depth+1,parentMeta:meta,parentKind:kind||parentKind,parents:[...parents,el]})
      else if(inner&&inner.querySelector?.('iframe'))info.limited=true
    }
  }
  info.total=nodes.length
  return {nodes,videos,info}
}
function rect(entry){
  for(const el of [...entry.parents,entry.el])el.scrollIntoView?.({block:'center',inline:'center'})
  const r=entry.el.getBoundingClientRect()
  let left=r.left,top=r.top
  for(const parent of entry.parents){
    const box=parent.getBoundingClientRect()
    left+=box.left+(parent.clientLeft||0);top+=box.top+(parent.clientTop||0)
  }
  return {left,top,width:r.width,height:r.height}
}
export const cardExpression='('+cardData+')()'
export const treeExpression='('+frameTree+')(document)'
export const rectExpression='('+rect+')'


export function sameFrameIdentity(a,b){
  if(!a||!b||a.conflict||b.conflict)return false
  let overlap=false
  for(const key of ['jobid','objectid','mid']){
    if(!a[key]||!b[key])continue
    if(String(a[key])!==String(b[key]))return false
    overlap=true
  }
  return overlap
}
export function frameMetadata(view,key){
  return view?.meta?.[key]||view?.ids?.[key]?.map(jobid=>({jobid}))||[]
}
// Missing type alone is insufficient. Only one matching attachment and frame
// can promote an untyped item to a reader or player.
export function inferMedia(list,view){
  return list.map(a=>{
    if(a.type||a.conflict||!(a.jobid||a.objectid||a.mid))return a
    const types=[['vid','video'],['pdf','document']].flatMap(([key,type])=>
      frameMetadata(view,key).filter(b=>sameFrameIdentity(a,b)&&list.filter(c=>sameFrameIdentity(c,b)).length===1).map(()=>type))
    return types.length===1?{...a,type:types[0],inferred:true}:a
  })
}
