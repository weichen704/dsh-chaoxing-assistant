// Multi-blank answers are allowed only on explicitly identified fill questions.
// The existing rc.9 cache uses a Chinese semicolon to join answer arrays.
// Never split Python punctuation, commas, newlines or a single-blank answer.
export function blankCount(q) {
  const {inputs:n,editors:e=0,blanks:b}=q||{}
  if(!(n>1 || e>1 || b>1))return 1
  return /填空|简答|论述|案例分析|综合题|材料题|阅读理解|计算题|程序设计|编程/.test(q.typename||'') && Number.isSafeInteger(n) && n>1 &&
    (e===0||e===n) && (b==null||b===n) ? n : 0
}

export function blankParts(q,a) {
  const n=blankCount(q)
  if(!n || typeof a?.text!=='string')return null
  const parts=a.texts==null?(n===1?[a.text]:a.text.split('；')):a.texts
  if(!Array.isArray(parts)||parts.length!==n||parts.join('；')!==a.text ||
      !parts.every(s=>typeof s==='string' && s.replace(/[\s\u200b-\u200d\ufeff]/gu,'')))return null
  if(n>1 && !a.texts){
    if(!/填空/.test(q.typename||''))return null
    let quote='',escaped=false
    for(const c of a.text){
      if(escaped){escaped=false;continue}
      if(c==='\\'){escaped=true;continue}
      if(quote){
        if(c==='；')return null
        if(c===quote)quote=''
      }else if(c==='"'||c==="'"||c==='\x60')quote=c
    }
    if(quote||escaped)return null
  }
  return parts.map(x=>x.trim())
}
