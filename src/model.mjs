import {empty,restore,validate,verification,FORMAT} from '../lib/study.mjs'
const KEY=FORMAT+'.data'
export function makeStore(storage){
  const changes=new Set()
  let state=empty(),blocked=false
  function initial(){
    try {
      const raw=storage.getItem(KEY)
      if(raw)state=validate(JSON.parse(raw))
      blocked=false
    }catch{blocked=true}
  }
  initial()
  const notify=()=>{for(const f of changes)f(state)}
  function update(edit){
    if(blocked)throw Error('无法安全读取本地记录，已阻止覆盖。请在设置中检查存储。')
    const raw=storage.getItem(KEY)
    if(raw && JSON.parse(raw).revision!==state.revision || !raw && state.revision!==0){
      initial();notify();throw Error('其他面板刚刚更新了记录，请核对后重试')
    }
    const next=validate({...edit(state),revision:state.revision+1})
    try{storage.setItem(KEY,JSON.stringify(next))}catch{throw Error('本地写入失败，原记录未变。请检查浏览器存储空间。')}
    state=next;notify()
    return next
  }
  return {update,get:()=>state,blocked:()=>blocked,subscribe:f=>{changes.add(f);return ()=>changes.delete(f)},
    onStorage:e=>{if(e.key===null||e.key===KEY){initial();notify()}},
    recover:text=>{const next=restore(text);storage.setItem(KEY,JSON.stringify(next));state=next;blocked=false;notify()}}
}
export function latest(){
  let seq=0
  return {begin:()=>{const id=++seq;return ()=>id===seq},reset:()=>{seq++}}
}
export async function call(path,data={},timeout=10000,signal){
  const ctl=new AbortController()
  const abort=()=>ctl.abort()
  if(signal?.aborted)abort()
  else signal?.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,timeout)
  try {
    let res,body
    try {
      const transport=globalThis.__DSH_TRANSPORT__
      const send=transport?.fetch?.bind(transport)||globalThis.fetch.bind(globalThis)
      res=await send('/api/chaoxing/v3/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Chaoxing-Panel':'3'},
        cache:'no-store',credentials:'same-origin',signal:ctl.signal,body:JSON.stringify(data)})
      body=await res.json()
    }catch{
      throw Error(ctl.signal.aborted?'请求已取消或超时':'无法连接面板服务。本地课程和记录仍可使用。')
    }
    if(!res.ok||body?.ok!==true)throw Error(typeof body?.message==='string'?body.message.slice(0,120):'宿主没有确认本次操作')
    return body
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
}
export function batchRunner(state,save,send=call,wait=ms=>new Promise(r=>setTimeout(r,ms)),onFinish=()=>{}){
  const watch=new Set()
  let current=null
  function notify(v){for(const f of watch)f(v)}
  function set(v){current=v;notify(v)}
  function finish(run,note,kind='info'){
    if(current?.token===run.token){
      set({busy:false,info:note,kind})
      if(kind!=='error')onFinish()
    }
  }
  async function execute(questions,provider,model,consent){
    if(current?.busy||!questions.length||!consent)return
    if(questions.some(x=>verification(x.question)))throw Error('请先在原页面完成人工验证')
    const run={token:{},busy:true,info:'正在准备',kind:'info',jobId:null,done:0,stopping:false,controller:new AbortController()}
    set(run)
    try{
      for(const q of questions){
        if(run.stopping||current?.token!==run.token)return
        const id=crypto.randomUUID()
        run.jobId=id
        run.info='正在生成第 '+(run.done+1)+' / '+questions.length+' 题'
        notify({...run})
        const r=await send('draft',{question:q.question,model,provider,consent:true,jobId:id},110000,run.controller.signal)
        if(run.stopping||current?.token!==run.token)return
        if(typeof r.text!=='string'||!r.text.trim())throw Error('收到空草稿，已暂停')
        const item=state().work.find(x=>x.id===q.id)
        if(!item||item.question!==q.question||item.answer!==q.answer||item.reviewed)throw Error('题目已修改，停止写入草稿')
        save(s=>({...s,work:s.work.map(x=>x.id===q.id?{...x,answer:r.text,reviewed:false}:x)}))
        run.done++
      }
      finish(run,'已生成 '+run.done+' 份草稿，请逐题核对。','good')
    }catch(e){if(!run.stopping)finish(run,'已保存 '+run.done+' 题。'+e.message,'error')}
  }
  async function stop(){
    const run=current
    if(!run?.busy||run.checking)return
    run.stopping=true
    run.checking=true
    run.info='等待宿主确认取消…'
    notify({...run})
    run.controller.abort()
    try{
      if(!run.jobId){finish(run,'没有待处理的请求');return}
      let v=await send('stop',{jobId:run.jobId},4500)
      for(let i=0;v.running===true&&i<6;i++){
        await wait(450)
        v=await send('state',{jobId:run.jobId},3000)
      }
      if(v.running!==false)throw Error()
      finish(run,'已确认本批结束。保留已保存的 '+run.done+' 题。','good')
    }catch{
      if(current?.token!==run.token)return
      run.checking=false
      run.info='尚未确认宿主已停止。后续题目不会发送。'
      run.kind='error'
      notify({...run})
    }
  }
  return {execute,stop,view:()=>current,watch:f=>{watch.add(f);return ()=>watch.delete(f)}}
}
export async function copyText(text){
  if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return}
  const node=document.createElement('textarea')
  try{
    node.value=text
    node.style.position='fixed'
    node.style.opacity='0'
    document.body.append(node)
    node.select()
    if(!document.execCommand('copy'))throw Error('复制失败')
  }finally{node.remove()}
}
export function download(name,type,text){
  const url=URL.createObjectURL(new Blob([text],{type}))
  const a=document.createElement('a')
  a.download=name;a.href=url
  try{document.body.append(a);a.click()}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
}
