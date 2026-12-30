// This widget is shared with the study panel. Never persist a preview or file names.
export function bytes(n){
  let i=0
  while(n>=1024&&i<4){n/=1024;i++}
  return (i?n.toFixed(1):String(n))+' '+['B','KB','MB','GB','TB'][i]
}
export function resultText(r){
  if(r.deferred)return '发现近期活动或无法核实的文件，已跳过本轮清理。'
  let text='已清理 '+r.deleted+' 个文件，释放 '+bytes(r.bytes)+(r.skipped?'，跳过 '+r.skipped+' 个':'')+'。'
  if(Number.isSafeInteger(r.busyFiles)&&r.busyFiles>0)text+=r.busyFiles+' 个文件被占用或无删除权限。请关闭占用程序、检查权限，保留期结束后再扫描。'
  if(r.limited)text+='已达扫描上限，请稍后手动扫描，分批核对。'
  return text
}
const drawings={
  drop:'M12 2C10 7 4 11 4 15a8 8 0 0 0 16 0c0-4-6-9-8-13ZM8 15q0 3 3 4',
  scan:'M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M3 12h18',
  shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 12l3 3 5-6',
  picture:'M3 4h18v16H3zM3 16l6-6 6 6 3-3 3 3M16 8h.01',
  page:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4',
  folder:'M3 5h7l2 2h9v13H3zM3 10h18',
  ok:'M4 12l5 5 11-11'
}
const categories=['截图与验证临时图','题图与识别缓存','临时操作文件']
const number=n=>Number.isSafeInteger(n)&&n>=0
function validScan(s,hours){
  return s&&s.hours===hours&&typeof s.ticket==='string'&&!!s.ticket&&
    (s.legacyCount===undefined||(number(s.legacyCount)&&s.legacyCount<=s.count))&&
    [s.count,s.bytes,s.recent,s.skipped].every(number)&&Array.isArray(s.groups)&&(hours===0?s.visionOnly===true&&s.groups.length===1:s.groups.length===3)&&
    s.groups.every(g=>g&&number(g.count)&&number(g.bytes))&&
    ['count','bytes'].every(k=>s.groups.reduce((n,g)=>n+g[k],0)===s[k])
}
export function createCacheView(React,request){
  const {useState,useRef,useEffect}=React
  function Icon({name}){
    return <svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={drawings[name]}/></svg>
  }
  return function CacheView({locked=false}){
    const [hours,age]=useState(24),[scan,show]=useState(null),[op,setOp]=useState('')
    const [approved,approve]=useState(false),[info,say]=useState(null),[seconds,setSeconds]=useState(120)
    const guard=useRef(''),mounted=useRef(false),ticket=useRef(null),lockedNow=useRef(locked)
    lockedNow.current=locked
    const busy=!!op
    const revoke=id=>{if(id)request('cache-cancel',{ticket:id},4000).catch(()=>{})}
    function drop(){
      const id=ticket.current
      ticket.current=null
      show(null);approve(false)
      if(guard.current!=='clean')revoke(id)
    }
    function cancel(){
      if(guard.current)return
      drop()
      say({text:'已取消预览，未删除文件。'})
    }
    function expire(){
      drop()
      say({bad:true,text:'预览已过期，请重新扫描。'})
    }
    useEffect(()=>{
      mounted.current=true
      return ()=>{
        mounted.current=false
        if(guard.current!=='clean')revoke(ticket.current)
      }
    },[])
    useEffect(()=>{
      if(locked&&!guard.current&&ticket.current){drop();say(null)}
    },[locked])
    useEffect(()=>{
      if(!scan?.count||busy)return
      const tick=()=>{
        const n=Math.ceil((scan.until-Date.now())/1000)
        if(n<=0&&!guard.current){expire();return}
        setSeconds(Math.max(0,n))
      }
      tick()
      const clock=setInterval(tick,1000)
      return ()=>clearInterval(clock)
    },[scan,busy])
    async function preview(){
      if(guard.current||lockedNow.current)return
      guard.current='scan';setOp('scan');drop();say(null)
      const since=Date.now()
      try{
        const s=await request('cache-preview',{hours},30000)
        if(!mounted.current||lockedNow.current){revoke(s.ticket);return}
        if(!validScan(s,hours)){revoke(s?.ticket);throw Error('预览数据不完整，请重新扫描。')}
        ticket.current=s.ticket
        const ttl=number(s.validForMs)?Math.min(s.validForMs,120000):120000
        if(Date.now()>=since+ttl){expire();return}
        setSeconds(Math.ceil(ttl/1000))
        show({...s,until:since+ttl})
      }catch(e){if(mounted.current)say({bad:true,text:'扫描未完成。'+e.message})}
      finally{guard.current='';if(mounted.current)setOp('')}
    }
    async function clean(){
      if(!approved||guard.current||lockedNow.current||!scan?.count||scan.ticket!==ticket.current)return
      if(Date.now()>=scan.until){expire();return}
      guard.current='clean';setOp('clean')
      try{
        const r=await request('cache-clean',{ticket:scan.ticket,confirmed:true},30000)
        if(![r.deleted,r.bytes,r.skipped].every(number)||r.deleted+r.skipped!==scan.count||r.bytes>scan.bytes)throw Error('未收到完整的清理结果。')
        if(mounted.current)say({text:resultText(r),done:true,bytes:r.bytes})
      }catch(e){
        if(mounted.current)say({bad:true,text:e.message+' 请重新扫描核对。'})
      }finally{
        ticket.current=null;guard.current=''
        if(mounted.current){show(null);approve(false);setOp('')}
      }
    }
    const heading=busy?(op==='scan'?'正在扫描…':'正在清理…'):scan?bytes(scan.bytes):info?.done?bytes(info.bytes):'尚未扫描'
    return <section className="care-widget compact" aria-label="缓存清理">
      <div className="care-hero">
        <div className="care-surf" aria-hidden="true"><i/><i/><i/></div>
        <div className="care-caption"><Icon name="drop"/>手动清理旧缓存</div>
        <strong>{heading}</strong>
        <span>{scan?'可清理 · '+scan.count+' 个文件':info?.done?'本次释放空间':'先预览，再决定是否清理'}</span>
      </div>
      <div className="care-card">
        <div className="care-controls">
          <select aria-label="缓存保留时间" disabled={busy||locked} value={hours} onChange={e=>{drop();age(Number(e.target.value));say(null)}}>
            {[[1,'1 小时'],[24,'1 天'],[168,'7 天'],[720,'30 天']].map(([n,t])=><option key={n} value={n}>保留最近 {t}</option>)}
            <option value={0}>仅宿主识图附件 · 不限时间</option>
          </select>
          <button type="button" className="care-primary" disabled={busy||locked} onClick={preview}><Icon name="scan"/>{scan?'重新扫描':'扫描缓存'}</button>
        </div>
        <div className="care-list">
          {(hours===0?['宿主识图专用附件']:categories).map((label,i)=>{
            const row=scan?.groups[i]
            return <div className="care-row" key={label}>
              <span className="care-mark"><Icon name={['picture','page','folder'][i]}/></span>
              <span>{label}</span><span>{row?row.count+' 个':'—'}</span>
              {row&&<b>{bytes(row.bytes)}</b>}
            </div>
          })}
        </div>
        {hours===0&&<p role="status">仅预览本插件登记的本机识图附件。扫描与清理时会在本机核对宿主会话中的附件引用。已引用、共享或归属不明的文件会保留。不会清理模型服务端数据。</p>}
        {scan?.unverified&&<p role="status">未能完整核对会话引用，附件已全部保留。</p>}
        {locked&&<p role="status">请先结束平台任务、学习计时和草稿生成，再清理缓存。</p>}
        {scan&&<div className="care-details">
          <p>保留期内 {scan.recent} 个，跳过 {scan.skipped} 项。{scan.busyFiles?'其中 '+scan.busyFiles+' 项被占用或权限不足。':''}{scan.limited?'本次扫描已达上限。点「重新扫描」继续分批核对。':''}</p>
          {scan.legacyCount>0&&<p role="status">其中 {scan.legacyCount} 个文件来自另外配置的旧临时目录。请确认该目录属于当前插件。</p>}
          {scan.count>0&&!locked?<div className="care-confirm">
            <label><input type="checkbox" disabled={busy} checked={approved} onChange={e=>approve(e.target.checked)}/>已关闭相关任务，同意永久删除上述缓存。</label>
            <div className="care-actions">
              <button type="button" disabled={busy} onClick={cancel}>取消</button>
              <button type="button" className="care-remove" disabled={!approved||busy} onClick={clean}>确认清理 {scan.count} 个文件</button>
            </div>
            <p className="care-countdown">{op==='clean'?'正在复核文件，请稍候。':'预览还剩 '+seconds+' 秒有效，改动过的文件会跳过。'}</p>
          </div>:!locked&&<p role="status">{scan.limited?'本批未找到可清理的文件。':'本次未找到可清理的文件。'}</p>}
        </div>}
        {info&&<div className={'care-info'+(info.bad?' bad':'')} role={info.bad?'alert':'status'}>{info.done&&<Icon name="ok"/>}{info.text}</div>}
      </div>
      <div className="care-protect"><Icon name="shield"/><div><b>保留登录状态与学习资料</b>
        <p>识图产生的宿主附件请从保留时间菜单单独选择。普通清理仅处理插件图片和临时文件。不会删除账号、课程、草稿、字体和日志。</p>
      </div></div>
    </section>
  }
}

