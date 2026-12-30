// Runs inside the quiz DOM. Preserve the original mathematical structure and
// reject unknown layouts. Never treat generic alt text as an image solution.
export function mathText(root){
  let size=0
  function part(el,depth){
    if(depth>10||++size>100)throw Error()
    const k=el.localName.toLowerCase()
    if(['mi','mo','mn','mtext'].includes(k)){
      const t=String(el.textContent||'').trim()
      if(!t||t.length>64||el.children.length)throw Error()
      return t
    }
    const children=Array.from(el.children)
    if(k==='semantics')return part(children[0],depth+1)
    const v=children.map(c=>part(c,depth+1))
    if(!v.length)throw Error()
    if(['math','mrow','mstyle'].includes(k))return v.join(' ')
    if(k==='msqrt')return '√('+v.join(' ')+')'
    if(k==='msubsup'&&v.length===3)return v[0]+'_('+v[1]+')^('+v[2]+')'
    if(v.length!==2)throw Error()
    if(k==='mfrac')return '(('+v[0]+')/('+v[1]+'))'
    if(k==='msup'||k==='msub')return '('+v[0]+')'+(k==='msup'?'^':'_')+'('+v[1]+')'
    if(k==='mroot')return 'root('+v[0]+','+v[1]+')'
    throw Error()
  }
  try{return part(root,0)}catch{return ''}
}

// Vector diagrams with a complete, explicit set of straight-line primitives.
// Reject styles, transformations, external references and hidden annotations.
export function vectorText(root){
  try{
    const parts=[],nodes=Array.from(root.children)
    if(nodes.length<2||nodes.length>64||root.querySelector('style,script,use,image,foreignObject'))return ''
    const keys={line:['x1','y1','x2','y2'],circle:['cx','cy','r'],rect:['x','y','width','height'],
      polyline:['points'],polygon:['points'],text:['x','y']}
    for(const el of [root,...nodes]){
      const k=el.localName
      if(el!==root&&(!Object.hasOwn(keys,k)||el.children.length))return ''
      const valid=el===root?['xmlns','width','height','viewBox']:keys[k]
      if(Array.from(el.attributes).some(a=>![...valid,'stroke','fill','stroke-width','font-size'].includes(a.name)))return ''
      const style=el.ownerDocument.defaultView.getComputedStyle(el)
      if(style.display==='none'||style.visibility!=='visible'||style.opacity!=='1'||style.transform!=='none'||
        style.strokeDasharray!=='none'||style.markerEnd!=='none'||style.markerStart!=='none')return ''
      if(el===root)continue
      const values=keys[k].map(key=>el.getAttribute(key))
      if(values.some(v=>!v||v.length>180||!/^[\d.,+\s-]+$/.test(v)))return ''
      if(k==='text'){
        const t=el.textContent.trim()
        if(!t||t.length>24||!/^[-+a-zA-Z0-9Ωωμθπ°±∠.=_αβφΦΔ\s]+$/u.test(t))return ''
        values.push(t)
      }
      parts.push([k,...values,'stroke='+style.stroke,'fill='+style.fill,'width='+style.strokeWidth])
    }
    const text=JSON.stringify(parts)
    if(text.length>2800||!parts.some(x=>x[0]==='text')||!parts.some(x=>x[0]==='line'||x[0]==='polyline'))return ''
    return '【矢量图，原点在左上，向右、向下为正。line 两端坐标，rect 左上角和宽高，circle 圆心和半径，text 位置和标签。请核对连线、交叉点和标注】'+text
  }catch{return ''}
}

export function hasDiagram(item){
  return [item?.stem,...(item?.opts||[]).map(o=>o.text)].some(t=>/【(?:电路图，黑白矩形电阻网络|矢量图，原点在左上|宿主题图 )/u.test(String(t||'')))
}

// Only collect a single visible question image. Do not capture browser
// screenshots, controls, dialogs, answer editors, identity or captcha UI.
export function questionImage(el){
  try{
    if(el.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true],.captcha-box,.verify-box,.face-box,.Py_answer,.mark_answer,[contenteditable=true],[hidden],[aria-hidden=true]'))return ''
    if(/captcha|verify|头像|二维码|验证码|人脸验证|avatar|faceverify/i.test([el.id,el.getAttribute('class'),el.getAttribute('alt')].join(' ')))return ''
    const tag=String(el.tagName).toUpperCase()
    if(tag==='IMG'){
      const src=el.getAttribute('data-original')||el.getAttribute('data-src')||el.getAttribute('data-lazy-src')||el.currentSrc||el.getAttribute('src')
      if(!src||src.length>5600000)return ''
      const url=new URL(src,el.ownerDocument.baseURI)
      if(/captcha|verify|avatar|headpic|ucode/i.test(url.pathname)&&url.protocol!=='data:')return ''
      if(url.protocol==='data:')return url.href
      if(el.complete&&el.naturalWidth>0&&el.naturalHeight>0&&el.naturalWidth*el.naturalHeight<=4000000){
        try{
          const c=el.ownerDocument.createElement('canvas')
          c.width=el.naturalWidth;c.height=el.naturalHeight
          c.getContext('2d').drawImage(el,0,0)
          const uri=c.toDataURL('image/png')
          if(uri.length<=5600000)return uri
        }catch{}
      }
      if(/^https?:$/.test(url.protocol))return url.href
    }
    if(tag==='CANVAS'&&el.width*el.height>0&&el.width*el.height<=4000000){
      const uri=el.toDataURL('image/png')
      return uri.length<=5600000?uri:''
    }
    if(tag==='SVG'&&el.outerHTML.length<140000&&
       !el.querySelector('script,style,foreignObject,image,use,iframe,a,animate,animateTransform,set')&&
       !/url\s*\(|\bon\w+\s*=|href\s*=/i.test(el.outerHTML)){
      const copy=el.cloneNode(true)
      copy.setAttribute('xmlns','http://www.w3.org/2000/svg')
      const rect=el.getBoundingClientRect()
      if(rect.width>0&&rect.height>0&&rect.width*rect.height<=4000000){
        copy.setAttribute('width',String(Math.ceil(rect.width)))
        copy.setAttribute('height',String(Math.ceil(rect.height)))
        return 'svg-local:'+new XMLSerializer().serializeToString(copy)
      }
    }
  }catch{}
  return ''
}
export function rasterSvg(xml){
  return new Promise(resolve=>{
    if(xml.length>150000||!/^<svg\b/i.test(xml)||/<(?:script|foreignObject|style|image|use|iframe|animate|set)\b|url\s*\(|\bon\w+\s*=|href\s*=/i.test(xml))return resolve('')
    const img=new Image()
    const timer=setTimeout(()=>resolve(''),2000)
    img.onerror=()=>{clearTimeout(timer);resolve('')}
    img.onload=()=>{
      clearTimeout(timer)
      try{
        const c=document.createElement('canvas')
        c.width=img.naturalWidth;c.height=img.naturalHeight
        if(c.width*c.height>4000000||!c.width||!c.height)return resolve('')
        c.getContext('2d').drawImage(img,0,0)
        const uri=c.toDataURL('image/png')
        resolve(uri.length<=5600000?uri:'')
      }catch{resolve('')}
    }
    img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml)
  })
}
