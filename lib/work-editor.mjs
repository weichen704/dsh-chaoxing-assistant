// Nested questionLi wrappers can contain shared material and distinct
// answerable children. Never discard a parent with its own answer controls.
export function workScopes(doc){
  return Array.from(doc.querySelectorAll('div.questionLi')).filter(n=>{
    if(!n.querySelector?.('div.questionLi'))return true
    const controls=n.querySelectorAll('.answerBg,textarea,input,select,button,iframe,[contenteditable],img,svg,video,audio,canvas,object,embed,math')
    return Array.from(controls).some(el=>el.closest('div.questionLi')===n)
  })
}

// UEditor adds a blank, negative-z-index iframe behind its notification.
// Only remove that exact presentation layer alongside a real editing host.
// An inaccessible, nonempty or editable frame remains a blocking control.
export function workFrames(scope){
  const frames=Array.from(scope.querySelectorAll?.('iframe')||[])
  if(frames.length<2)return frames
  return frames.filter(f=>{
    try{
      if(f.id || f.name || f.getAttribute('src')!=='about:blank' || f.hasAttribute('srcdoc') ||
        f.style.zIndex!=='-1' || f.style.position!=='absolute' ||
        !f.matches('.edui-message > .edui-message-body > iframe') ||
        !f.parentElement.querySelector('.edui-message-content'))return true
      const root=f.closest('.edui-editor')
      const body=f.contentDocument?.body
      if(!root || !body || body.isContentEditable || body.childNodes.length ||
        f.contentWindow?.editor || f.contentDocument.designMode==='on')return true
      return !frames.some(real=>real!==f && root.contains(real) &&
        real.matches('.edui-editor-iframeholder > iframe[id^=ueditor_]') &&
        real.contentWindow?.editor?.iframe===real)
    }catch{return true}
  })
}

// Split only explicit fill questions. Reject a hidden template, swapped index,
// duplicate form ID, stray answer field or differently sized group.
export function workSlots(scope,qid,primary,parts,framesOf) {
  if(!Array.isArray(parts)||parts.length<2||!qid||!/填空|简答|论述|案例分析|综合题|材料题|阅读理解|计算题|程序设计|编程/.test(scope.getAttribute('typename')||''))return null
  const fields=Array.from(scope.querySelectorAll('textarea,input[type=text]'))
  const frames=framesOf(scope)
  if(fields.length!==parts.length || (frames.length && frames.length!==fields.length))return null
  const unique=el=>el.closest('div.questionLi')===scope && (!el.id ||
    document.querySelectorAll('[id="'+CSS.escape(el.id)+'"]').length===1)
  if(!fields.every(unique)||!frames.every(unique)||(primary&&!unique(primary)))return null
  const indexed=(s,k)=>['answer','answerEditor'].some(p=>['','_','-'].some(sep=>s===p+qid+sep+(k+1)))
  const slots=fields.map((field,k)=>({k,field,frame:frames[k],primary,count:fields.length}))
  const summaries=[]
  for(const el of scope.querySelectorAll('input[type=hidden]')){
    const keys=[el.id,el.name].filter(v=>/^answer(?:Editor)?\d/i.test(v))
    if(!keys.length)continue
    if(!unique(el))return null
    const candidates=slots.filter(s=>keys.some(v=>indexed(v,s.k)))
    if(candidates.length===1){
      const slot=candidates[0]
      if(slot.hid || keys.some(v=>v!=='answer'+qid && !indexed(v,slot.k)))return null
      slot.hid=el
    }else if(keys.every(v=>v==='answer'+qid))summaries.push(el)
    else return null
  }
  if(summaries.length>1 || (primary&&!fields.includes(primary)&&!summaries.includes(primary)&&
      !frames.some(f=>primary.matches('div')&&primary.contains(f))))return null
  for(const slot of slots){
    const {field,frame,k}=slot
    const host=frame?.closest('[id^=answerEditor]')
    const keys=[field.id,field.name,host?.id].filter(v=>/^answer(?:Editor)?\d/i.test(v)&&v!=='answer'+qid)
    if((host && !unique(host)) || keys.some(v=>!indexed(v,k)))return null
    slot.indexed=keys.length>0
    if(!slot.indexed && (!frame || !/填空/.test(scope.getAttribute('typename')||'')))return null
  }
  return {slots,summary:summaries[0]}
}

// Serialized into the same browser evaluation as the paper and draft checks.
// UE.getEditor may create an instance. Only inspect already registered objects.
export function workEditor(scope, qid, hid, slot, framesOf=workFrames) {
  const fields = slot?[slot.field]:Array.from(scope.querySelectorAll?.('textarea, input[type=text]') || [])
  const frames = slot?(slot.frame?[slot.frame]:[]):framesOf(scope)
  const field = fields.find(el=>el!==hid)
  const frame = frames[0]
  const info = {fields:fields.length,frames:frames.length,answer:!!hid,instances:0,ready:false,path:'none'}
  if(slot)Object.assign(info,{blank:slot.k+1,blanks:slot.count})
  const result = {fields,field,frame,info,slot}
  const error = code=>Object.assign(result,{error:code})
  const own = el=>!el?.closest || el.closest('div.questionLi')===scope
  const visible = el=>!el?.getClientRects || (el.getClientRects().length>0 &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    !['hidden','collapse'].includes(el.ownerDocument.defaultView.getComputedStyle(el).visibility))
  if(fields.length>1 || frames.length>1 || !own(hid) || !own(field) || !own(frame))return error('controls')
  // UE can move a textarea's ID onto the generated wrapper and keep
  // the original (now anonymous) textarea as the actual form control.
  result.wrapper=!!(frame && hid?.matches?.('div') && hid.contains(frame))
  if(hid?.ownerDocument && (hid.ownerDocument.querySelectorAll('[id="'+CSS.escape(hid.id)+'"]').length!==1 ||
      !result.wrapper && !hid.matches('textarea,input[type=hidden],input[type=text]')))return error('controls')
  const named=slot?[]:Array.from(scope.querySelectorAll?.('input[type=hidden]')||[]).filter(el=>
    el!==hid && el.name==='answer'+qid)
  if(named.length>1 || !own(named[0]))return error('controls')
  result.named=named[0]
  if(!slot && [hid,field,result.named].some(el=>el && [el.id,el.name].some(k=>/^answer\d+$/.test(k) && k!=='answer'+qid)))
    return error('editor-binding')
  if(scope.querySelector?.('[contenteditable=true]'))return error('controls')
  if(!frame){
    if(scope.querySelector?.('[id^=answerEditor],.edui-editor-iframeholder,.edui-editor'))return error('editor-pending')
    const input = fields[0]
    if(!input || !visible(input) || input.readOnly || input.disabled ||
       input.getAttribute?.('aria-readonly')==='true')return error('editor-unavailable')
    info.ready=true
    info.path='plain'
    result.input=input
    return result
  }
  try{
    const doc = frame.contentDocument
    const body = doc?.querySelector('body[contenteditable=true],.edui-body-container') ||
      doc?.querySelector('body[contenteditable=false]')
    if(!body || !visible(body) || !visible(frame) || body.getAttribute?.('aria-hidden')==='true')return error('editor-unavailable')
    result.body=body
    result.locked=body.getAttribute?.('contenteditable')==='false' || body.getAttribute?.('aria-readonly')==='true'
    const win = scope.ownerDocument?.defaultView
    const ue = win?.UE
    const editors = new Set()
    const add = ed=>{
      if(typeof ed?.setContent!=='function')return
      const anchors = [[ed.body,body],[ed.iframe,frame],[ed.document,doc],[ed.window,frame.contentWindow]]
      if(!anchors.some(([a,b])=>a && a===b))return
      if(anchors.some(([a,b])=>a && a!==b) || (ed.container?.contains && !ed.container.contains(frame))){
        result.error='editor-binding'
        return
      }
      editors.add(ed)
    }
    add(frame.contentWindow?.editor)
    for(const registry of [ue?.instants,ue?.instances]){
      for(const ed of Object.values(registry||{}))add(ed)
    }
    for(const suffix of slot?[String(slot.k+1),'_'+(slot.k+1)]:['','1','_1'])add(win?.['answerEditor'+qid+suffix])
    info.instances=editors.size
    if(result.error || editors.size>1)return error('editor-binding')
    const [ed]=editors
    result.ed=ed
    if(!ed){
      if(win)return error('editor-pending')
      return result
    }
    // A UE sync target is allowed to be outside the question only when it
    // is an auxiliary form field with no other question as its owner.
    const target=typeof ed.textarea==='string'?document.getElementById(ed.textarea):ed.textarea
    if(slot){
      if(target?.closest?.('div.questionLi')===scope && target!==field && target!==hid)return error('editor-binding')
      if(target!==field && !slot.indexed)return error('editor-binding')
      if(/^answerEditor\d/.test(ed.key||'') && !['','_','-'].some(sep=>ed.key==='answerEditor'+qid+sep+(slot.k+1)))
        return error('editor-binding')
    }
    if(target?.ownerDocument && (target.ownerDocument!==document || !target.isConnected ||
       !target.matches('textarea,input[type=hidden],input[type=text]')))return error('editor-binding')
    if(target?.closest?.('div.questionLi') && !own(target))return error('editor-binding')
    if(target && target!==hid && target!==field && target!==result.named){
      // UE adds its own textarea directly under the enclosing form on
      // sync. Reject arbitrary off-question elements or shared targets.
      const form=frame.closest('form')
      if(!form || target.form!==form || !target.id || target.id!=='ueditor_textarea_'+ed.options?.textarea ||
        target.ownerDocument.querySelectorAll('[id="'+CSS.escape(target.id)+'"]').length!==1)
        return error('editor-binding')
      result.transport=target
    }
    info.path='ue'
    info.ready=ed.isReady===true || ed.isReady===1 || (ed.isReady===undefined && !ed.ready)
    if(!info.ready)return error('editor-pending')
    if(typeof ed.getContent==='function'){
      result.html=ed.getContent()
      if(typeof result.html!=='string')return error('editor-unavailable')
    }
    else if(typeof ed.getContentTxt==='function')result.apiText=ed.getContentTxt()
    return result
  }catch{return error('editor-unavailable')}
}

// The only write routes. Never repair an empty rich body by modifying the
// transport field. Events notify existing page handlers. No deferred writes.
export function writeWorkText(t, text, framesOf) {
  const {scope,qid,hid,body,ed,input,field,frame,transport}=t
  if(t.slot){
    const {k,count}=t.slot
    const fields=scope.querySelectorAll('textarea,input[type=text]'),frames=framesOf(scope)
    if(fields.length!==count||fields[k]!==field || frames.length!==(frame?count:0)||frames[k]!==frame)return 'editor-binding'
  }
  const id=String(scope.getAttribute('data')||scope.getAttribute('data-qid')||scope.id||'').replace(/^question/,'')
  if(id!==qid || !scope.isConnected || (qid && document.getElementById('answer'+qid)!==(t.slot?t.slot.primary:hid)) ||
     [hid,field,transport,input,t.named].some(el=>el && (!el.isConnected || String(el.value||'').trim())))return 'answer-changed'
  try{
    if(frame){
      if(!frame.isConnected || !scope.contains(frame) || !frame.contentDocument?.contains(body) ||
         !body.isContentEditable || body.getAttribute('aria-readonly')==='true' ||
         !ed || ed.isReady===false || ed.isReady===0 || (ed.body && ed.body!==body) || (ed.iframe && ed.iframe!==frame) ||
         String(body.textContent||'').trim() || body.querySelector('img,svg,video,audio,canvas,object,embed,math,iframe,input,textarea,script,style'))
        return 'editor-binding'
      const p=document.createElement('p')
      const lines=String(text).replace(/\r\n?/g,'\n').split('\n')
      for(const [i,line] of lines.entries()){
        if(i)p.append(document.createElement('br'))
        p.append(document.createTextNode(line))
      }
      ed.setContent(p.outerHTML)
      // setContent normally fires contentchange. Some course pages also
      // serialize the form on native input or on UE's blur notification.
      if(!frame.isConnected || !frame.contentDocument?.contains(body))return 'editor-binding'
      body.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}))
      ed.sync?.()
      ed.fireEvent?.('blur')
    }else{
      if(!input || input.disabled || input.readOnly || !scope.contains(input))return 'editor-unavailable'
      input.value=String(text)
      for(const type of ['input','change','blur'])input.dispatchEvent(new Event(type,{bubbles:true}))
    }
    return ''
  }catch{return 'editor-write'}
}
