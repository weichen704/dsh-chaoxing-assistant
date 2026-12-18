// The solver, preview and cache speak in visible letters. Chaoxing can
// serialize a different permutation on EACH question. Do not accept both
// alphabets: after a shuffle, an exact screen letter may mean a wrong option.
export function workOptions(scope){
  let nodes=Array.from(scope.querySelectorAll?.('div.answerBg, label.answerBg, li.answerBg')||[])
  // Some cards use a different wrapper. Only include a parent with an
  // actual, supported choice handler and its own option label.
  if(!nodes.length && scope.ownerDocument){
    nodes=Array.from(scope.querySelectorAll('.stem_answer [onclick],.stem_answer label')).filter(el=>
      (/^\s*(?:return\s+)?add(?:Multiple)?Choice\s*\(/.test(el.getAttribute('onclick')||'')||
        (el.tagName==='LABEL'&&el.querySelector('input[type=radio],input[type=checkbox]'))) &&
      el.querySelector('.answer_p') && el.querySelector('.num_option,.num_option_dx,span[data]'))
  }
  const items=nodes.map((box,i)=>{
    const lab=box.querySelector('.num_option, .num_option_dx')||box.querySelector('i')||box.querySelector('span[data]')
    const text=String(lab?.innerText||lab?.textContent||'').trim().replace(/\s+/g,'')
    const data=String(lab?.getAttribute?.('data')??'').trim()
    const visible=/^[A-Za-z]$/.test(text)
    const letter=(visible?text:/^[A-Za-z]$/.test(data)?data:String.fromCharCode(65+i)).toUpperCase()
    const flags=['aria-checked','aria-pressed'].map(k=>box.getAttribute(k)).filter(x=>x==='true'||x==='false')
    const selected=/(^|\s)(check_answer(_dx)?|select(ed)?|active|cur|checked|on)(\s|$)/.test(box.className||'')||
      /(^|\s)check_answer(_dx)?(\s|$)/.test(lab?.className||'')||
      !!box.querySelector('input[type=radio],input[type=checkbox]')?.checked
    const picked=selected||flags.includes('true')
    return {box,letter,visible,data,picked,inconsistent:picked&&flags.includes('false')}
  })
  const names=items.map(x=>x.letter)
  const hasCode=items.some(x=>/^[A-Za-z]$/.test(x.data))
  const boolean=items.length===2&&items.some(x=>/^(true|false)$/i.test(x.data))
  const codes=items.map(x=>boolean?x.data.toLowerCase():hasCode?x.data.toUpperCase():x.letter)
  const permuted=hasCode&&items.some((x,i)=>x.letter!==codes[i])
  const valid=new Set(names).size===names.length && new Set(codes).size===codes.length &&
    (!hasCode || codes.every(c=>names.includes(c))) &&
    (!permuted || items.every(x=>x.visible)) &&
    (!boolean || codes.slice().sort().join(',')==='false,true')
  const key=permuted?'map-v1:' + JSON.stringify(items.map((x,i)=>[x.letter,codes[i]])):boolean?'truth-v1:'+JSON.stringify(items.map((x,i)=>[x.letter,codes[i]])):undefined
  const decode=value=>{
    if(!items.length)return value.toUpperCase().replace(/[,，\s;；|]/g,'').split('').sort().join('')
    const raw=boolean?[value.toLowerCase()]:value.toUpperCase().replace(/[,，\s;；|]/g,'').split('')
    const ids=raw.map(c=>codes.indexOf(c))
    if(!valid || ids.some(i=>i<0) || new Set(ids).size!==ids.length)return ''
    return ids.map(i=>names[i]).sort().join('')
  }
  return {items,names,valid,permuted,boolean,key,decode}
}

// A type hint never authorizes an operation without actual answer controls.
export function workTypeHint(scope,qid){
  const own=Array.from(scope.querySelectorAll?.('input[id^=answertype],input[name^=answertype]')||[])
    .filter(el=>el.id==='answertype'+qid||el.name==='answertype'+qid)
  if(own.length!==1)return ''
  const value=String(own[0].value||'').trim()
  if(/^(?:[4-9]|10)$/.test(value))return '文字题'
  return ({0:'单选题',1:'多选题',2:'填空题',3:'判断题'})[value]||''
}
