import { createTasks } from './tasks.js'
import taskCss from './tasks.css'
import {createCacheView,resultText} from './cache-view.jsx'
import cacheCss from './cache.css'
import css from './panel.css'
import { id, empty, restore, backup, timer, elapsedMs, clock, week, dayKey, splitQuestions, arithmetic, csv, verification, courseUrl } from '../lib/study.mjs'
import { call, makeStore, batchRunner, copyText, download, latest } from './model.mjs'

const KEY=__PACKAGE__, VERSION=__VERSION__
// rc.11 and rc.12 did not bind their manually inserted style to the
// Cordis scope. Only retire the two exact shipped styles, never a fork.
const legacyStyles=new Map([
  ['3.0.0-rc.11','cff814106209c0d47fa3e616ea80fb5a54b45c61456afae5a226b2427beae925'],
  ['3.0.0-rc.12','f83104593ccd9e0261fb51690d502177d20a026db8beafa577a14cd81119742c']
])
async function retireStyle(node,current){
  const version=node.dataset.chaoxing,expected=legacyStyles.get(version)
  if(!expected||!window.crypto?.subtle)return
  const text=node.textContent
  const sum=await window.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  const hex=Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')
  if(hex===expected&&current.isConnected&&node.parentNode===document.head&&
      node.dataset.chaoxing===version&&node.textContent===text)node.remove()
}
const TABS=['任务','课程','草稿','记录','设置']
const minutes=s=>s<60?s+' 秒':Math.floor(s/60)+' 分钟'
const day=t=>new Date(t).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})
const today=()=>dayKey(Date.now())
const stamp=()=>today().replaceAll('-','')
const ICONS={
  tasks:'M8 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M8 3h8v4H8z M7 14l3 3 6-6',
  book:'M12 6C8 3 5 3 2 4v15c3-1 6-1 10 2 4-3 7-3 10-2V4c-3-1-6-1-10 2v15',
  work:'M10 4H4v17h16v-7 M8 12l10-10 4 4-10 10-5 1z M16 4l4 4',
  log:'M3 12a9 9 0 1 0 3-6L3 9 M3 4v5h5 M12 7v5l4 3',
  set:'M3 6h5m6 0h7M3 18h9m6 0h3M14 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M18 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  web:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c5 4 5 14 0 18-5-4-5-14 0-18Z',
  cache:'M12 2C10 7 4 11 4 15a8 8 0 0 0 16 0c0-4-6-9-8-13ZM8 15q0 3 3 4',
  scan:'M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4m0 6v4a2 2 0 0 1-2 2h-4m-6 0H5a2 2 0 0 1-2-2v-4M3 12h18',
  run:'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 8.5l5 3.5-5 3.5Z',
  login:'M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5M3 12h13M11 7l5 5-5 5',
  refresh:'M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 14-3l3 4M20 15a8.5 8.5 0 0 1-14 3l-3-4',
  shield:'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8 12l3 3 5-6',
  add:'M12 4v16M4 12h16',go:'M8 5l7 7-7 7',open:'M8 5H4v15h15v-5 M12 4h8v8M10 14L20 4',
  check:'M4 12l5 5L20 5',play:'M6 4l13 8-13 8z',stop:'M5 5h14v14H5z',pause:'M8 5v14M16 5v14',
  arrow:'M4 12h16M14 6l6 6-6 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 6v6l4 2'
}
function icon(k){
  return <svg width="17" height="17" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[k]}/></svg>
}
let React
window.__ModuleLoader__.load({id:KEY,factory(load){
  React=load('react')
  const {useEffect,useState,useRef}=React
  let storage
  try{storage=window.localStorage}catch{}
  const db=makeStore(storage)
  const autoKey='chaoxing.study.v3.cache.optin'
  let lastCleanup=''
  function autoEnabled(){try{return storage.getItem(autoKey)==='yes'}catch{return false}}
  async function autoSweep(){
    if(!autoEnabled()||db.get().active)return
    try{lastCleanup=resultText(await call('cache-sweep',{optIn:true},30000))}
    catch{lastCleanup='本次自动清理未确认，请通过手动扫描核对。'}
  }
  const jobs=batchRunner(db.get,db.update,call,undefined,autoSweep)
  function useSub(source,channel){
    const [s,set]=useState(()=>source())
    useEffect(()=>{const off=channel(v=>set(v));set(source());return off},[])
    return s
  }
  function Button({children,tone='',glyph,...props}){
    return <button type="button" className={'xc-btn '+tone} {...props}>{glyph&&icon(glyph)}{children}</button>
  }
  function Notice({text,kind='info'}){
    if(!text)return null
    return <div className={'xc-note '+kind} role={kind==='error'?'alert':'status'}>{text}</div>
  }
  function Choose({list,value,set,none='所有课程',lock=false}){
    return <select aria-label="课程" value={value} disabled={lock} onChange={e=>set(e.target.value)}>
      {none&&<option value="">{none}</option>}
      {list.map(x=><option value={x.id} key={x.id}>{x.name}</option>)}
    </select>
  }
  function Water(){
    const uid=useRef('wave'+id()).current
    return <svg className="xc-water" aria-hidden="true" viewBox="0 0 460 280" preserveAspectRatio="xMaxYMid slice">
      <defs>
        <linearGradient id={uid} x1=".1" y1=".3" x2=".7" y2=".8">
          <stop stopColor="#cefaff" stopOpacity=".04"/><stop offset=".53" stopColor="#acf4ff" stopOpacity=".75"/>
          <stop offset=".62" stopColor="#ffffff" stopOpacity=".93"/><stop offset=".68" stopColor="#d4d8ff" stopOpacity=".48"/><stop offset="1" stopColor="#7766de" stopOpacity=".14"/>
        </linearGradient>
        <linearGradient id={uid+'b'} x1="0" y1="1" x2="1" y2="0"><stop stopColor="#74deff" stopOpacity=".05"/><stop offset=".4" stopColor="#95d8ff" stopOpacity=".3"/><stop offset=".9" stopColor="#f4f9ff" stopOpacity=".74"/><stop offset="1" stopColor="#fff" stopOpacity=".02"/></linearGradient>
        <linearGradient id={uid+'foil'} x1=".15" y1=".84" x2=".98" y2=".1">
          <stop stopColor="#70eaff" stopOpacity=".05"/><stop offset=".35" stopColor="#80f6ef" stopOpacity=".58"/>
          <stop offset=".59" stopColor="#729cff" stopOpacity=".12"/><stop offset=".84" stopColor="#f3eeff" stopOpacity=".86"/><stop offset="1" stopColor="#c1d7ff" stopOpacity=".15"/>
        </linearGradient>
        <radialGradient id={uid+'orb'} cx=".75" cy=".92" r=".95">
          <stop stopColor="#b6ffff" stopOpacity=".86"/><stop offset=".31" stopColor="#64e0ff" stopOpacity=".25"/>
          <stop offset=".77" stopColor="#526ce2" stopOpacity=".15"/><stop offset=".98" stopColor="#ddfaff" stopOpacity=".58"/>
        </radialGradient>
      </defs>
      <g>
      <path d="M54 287 C160 96 279 296 358 94 C396 -6 467 43 519 -17 L520 299Z" fill={'url(#'+uid+'foil)'} opacity=".6"/>
      <path d="M54 287 C160 96 279 296 358 94 C396 -6 467 43 519 -17" stroke={'url(#'+uid+')'} fill="none" strokeWidth="1.4"/>
      <ellipse cx="403" cy="133" rx="88" ry="145" transform="rotate(42 403 133)" fill={'url(#'+uid+'orb)'} stroke={'url(#'+uid+'foil)'} strokeWidth="1.1"/>
      <path d="M147 313 C229 215 303 258 326 134 S447 120 490 -38 L490 300Z" fill={'url(#'+uid+'b)'} />
      <path d="M210 299 C265 151 407 232 390 100 C380 21 446 54 475 -22 L482 300Z" fill={'url(#'+uid+')'} />
      <path d="M160 304 C240 210 304 247 326 134 S442 127 490 -38" fill="none" stroke={'url(#'+uid+')'} strokeWidth="2.4" />
      <path d="M210 299 C265 151 407 232 390 100 C380 21 446 54 475 -22" fill="none" stroke="#ffffff" strokeOpacity=".46" strokeWidth="1.1"/>
      <path d="M242 310 C285 171 377 261 444 163 S530 111 564 80 L560 310Z" fill={'url(#'+uid+'b)'} />
      </g>
    </svg>
  }
  const {Tasks,WorkPolicy}=createTasks(React,Water,k=>icon(k==='works'?'work':k==='check'?'shield':k))
  function Courses({s,commit,tell,now,pick,select,jump,memo}){
    const [edit,setEdit]=useState(null),[confirm,setConfirm]=useState(''),[search,setSearch]=useState('')
    const active=s.active
    const [note,setNote]=useState(()=>memo.current.get('note:'+active?.id)||'')
    useEffect(()=>setNote(memo.current.get('note:'+active?.id)||''),[active?.id])
    const selected=s.courses.find(x=>x.id===(active?.courseId||pick))||s.courses[0]
    const totals=new Map()
    s.sessions.forEach(x=>totals.set(x.courseId,(totals.get(x.courseId)||0)+x.seconds))
    const filtered=s.courses.filter(x=>x.name.toLowerCase().includes(search.trim().toLowerCase()))
    const save=(e)=>{
      e.preventDefault()
      if(s.courses.some(x=>x.id!==edit.id&&x.name.toLowerCase()===edit.name.trim().toLowerCase()))return tell('已有同名课程','error')
      try{
        const c={...edit,id:edit.id||id(),goal:Number(edit.goal),url:courseUrl(edit.url)}
        if(commit(d=>({...d,courses:edit.id?d.courses.map(x=>x.id===c.id?c:x):[c,...d.courses]}))){
          setEdit(null);select(c.id);setSearch('');tell(c.url!==edit.url.trim()?'课程已保存，已去除非必要链接参数。':'课程已保存。','good')
        }
      }catch(e){tell(e.message,'error')}
    }
    const act=(action,params={})=>{
      if(commit(d=>timer(d,action,{id:active?.id,courseId:selected?.id,note,...params}))){
        setConfirm('')
        if(action==='stop'||action==='discard'){
          memo.current.delete('note:'+active.id);setNote('');tell(action==='stop'?'计时已结束，学习记录已保存。':'本次计时已取消。')
          if(action==='stop')autoSweep()
        }
      }
    }
    const remove=()=>{
      if(commit(d=>{
        if(d.active?.courseId===edit.id)throw Error('请先结束这门课的计时')
        return {...d,courses:d.courses.filter(x=>x.id!==edit.id),sessions:d.sessions.filter(x=>x.courseId!==edit.id),
          work:d.work.map(x=>x.courseId===edit.id?{...x,courseId:''}:x)}
      })){setEdit(null);select('');setConfirm('');tell('已删除课程和相关计时记录，保留题目草稿。')}
    }
    const live=active&&active.started!==null
    return <>
      {!edit&&<section className={'xc-hero '+(selected?'':'welcome')}>
        <Water/>
        <div className="xc-row"><span className="xc-eyebrow">{active?(live?'正在专注':'已暂停'):'自主学习计时'}</span><span className="xc-tag">{day(now)}</span></div>
        {selected?<><h2>{selected.name}</h2><div className="xc-time">{clock(elapsedMs(active,now)/1000)}</div>
          <div className="xc-flex">
            {!active&&<Button tone="light" glyph="play" onClick={()=>act('start')}>开始计时</Button>}
            {active&&<><Button tone="light" glyph={live?'pause':'play'} onClick={()=>act(live?'pause':'resume')}>{live?'暂停':'继续'}</Button>
            <Button tone="glass" glyph="stop" onClick={()=>act('stop')}>结束并保存</Button></>}
            {!active&&selected.url&&<a className="xc-btn glass" href={selected.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开课程 {icon('open')}</a>}
          </div>
          {active&&<div className="xc-meter-note"><input aria-label="学习备注" maxLength={1000} placeholder="本次学习备注（可选）" value={note} onChange={e=>{setNote(e.target.value);memo.current.set('note:'+active.id,e.target.value)}}/>
            <Button tone="plainLight" onClick={()=>setConfirm('discard')}>放弃</Button></div>}
          {confirm==='discard'&&<div className="xc-flex"><span>放弃本次记录？</span><Button tone="glass" onClick={()=>setConfirm('')}>返回</Button><Button tone="light" onClick={()=>act('discard')}>确认放弃</Button></div>}
          <p className="xc-fine">{elapsedMs(active,now)>=86400000?'本次已达 24 小时上限，请结束并保存。':'仅记录个人用时，不写入平台进度。'}</p>
        </>:<><h2>开始一门课</h2><p>设定目标，记录每次专注时间。</p>
          <Button tone="light" glyph="add" onClick={()=>setEdit({name:'',url:'',goal:60,due:''})}>添加第一门课程</Button></>}
      </section>}
      {edit?<form className="xc-box" onSubmit={save}>
        <div className="xc-row"><h2>{edit.id?'编辑课程':'添加课程'}</h2><Button tone="plain" onClick={()=>{setEdit(null);setConfirm('')}}>取消</Button></div>
        <label>课程名称<input autoFocus required maxLength={72} value={edit.name} onChange={e=>setEdit({...edit,name:e.target.value})} placeholder="例如 高等数学"/></label>
        <label>目标时长（分钟）<input type="number" required min="1" max="60000" step="1" value={edit.goal} onChange={e=>setEdit({...edit,goal:e.target.value})}/></label>
        <label>目标日期（可选）<input type="date" value={edit.due} onChange={e=>setEdit({...edit,due:e.target.value})}/></label>
        <label>课程链接（可选）<input type="url" maxLength={1500} placeholder="https://www.chaoxing.com/" value={edit.url} onChange={e=>setEdit({...edit,url:e.target.value})}/></label>
        <p className="xc-sub">只保留超星或学习通的 HTTPS 链接和课程编号。不要填写登录链接。</p>
        <div className="xc-row"><button type="submit" className="xc-btn main">保存课程</button>
          {edit.id&&<Button tone="dangerText" disabled={active?.courseId===edit.id} onClick={()=>setConfirm('remove')}>删除课程</Button>}</div>
        {confirm==='remove'&&<div className="xc-caution"><p>这将删除该课程的学习记录，题目会保留。此操作无法撤销。</p><div className="xc-flex"><Button onClick={()=>setConfirm('')}>取消</Button><Button tone="danger" onClick={remove}>确认删除</Button></div></div>}
      </form>:s.courses.length>0&&<>
        <div className="xc-row"><h2>我的课程 <small>{s.courses.length}</small></h2>
          <Button tone="plain" glyph="add" onClick={()=>setEdit({name:'',goal:60,due:'',url:''})}>添加课程</Button></div>
        {s.courses.length>3&&<input type="search" placeholder="搜索课程" aria-label="搜索课程" value={search} onChange={e=>setSearch(e.target.value)}/>}
        {filtered.map(c=>{
          const done=totals.get(c.id)||0,percent=Math.floor(done/(c.goal*60)*100)
          return <section className={'xc-course '+(selected?.id===c.id?'selected':'')} key={c.id}>
            <div className="xc-row"><button type="button" className="xc-select" aria-pressed={selected?.id===c.id} disabled={!!active&&c.id!==active.courseId} onClick={()=>select(c.id)}>{c.name}</button>
            <Button tone="plain" onClick={()=>{setConfirm('');setEdit(c)}}>编辑</Button></div>
            <div className="xc-row xc-sub"><span>{Math.floor(done/60)} / {c.goal} 分钟</span><span>{percent>=100?'已达目标':percent+'%'}</span></div>
            <progress max="100" value={Math.min(100,percent)} aria-label={c.name+' 自定目标进度'}/>
            {c.due&&<p className={c.due<today()&&percent<100?'xc-late':'xc-sub'}>目标日期 {c.due}</p>}
          </section>
        })}
        {!filtered.length&&<p className="xc-sub">没有匹配的课程。</p>}
        {active&&<p className="xc-sub">切换课程前请先结束本次计时。计时按实际经过时间计算，关闭面板不会暂停。</p>}
      </>}
      {!s.courses.length&&!edit&&<>
        <div className="xc-box xc-jumps">
          <button type="button" onClick={()=>jump(2)}><span className="xc-gem">{icon('work')}</span><span><b>整理作业</b><small>粘贴题目，逐题起草与复核</small></span>{icon('go')}</button>
          <a href="https://www.chaoxing.com/" target="_blank" rel="noopener noreferrer"><span className="xc-gem">{icon('open')}</span><span><b>超星官网</b><small>在新页面打开课程平台</small></span>{icon('open')}</a>
        </div>
        <p className="xc-sub xc-privacy">记录和草稿保存在本机，换设备前请在设置中备份。</p>
      </>}
    </>
  }

  function Work({s,commit,tell,connection,refresh,run,paused,block,memo,showReports}){
    const [text,updateText]=useState(()=>memo.current.get('input')||''),[course,setCourse]=useState(()=>s.courses.some(c=>c.id===memo.current.get('work.course'))?memo.current.get('work.course'):''),[selected,setSelected]=useState(()=>memo.current.get('work.selected')||'')
    const setText=t=>{memo.current.set('input',t);updateText(t)}
    const [filter,setFilter]=useState(()=>memo.current.get('work.filter')||'all'),[panel,setPanel]=useState(()=>memo.current.get('input')?'input':''),[provider,setProvider]=useState('')
    const [models,setModels]=useState([]),[model,setModel]=useState(''),[reading,setReading]=useState(false)
    const [selectedIds,setIds]=useState([]),[confirm,setConfirm]=useState(false)
    const loadGuard=useRef(latest())
    const visible=s.work.filter(x=>(!course||x.courseId===course)&&(filter==='all'||(filter==='empty'?!x.answer:!x.reviewed)))
    const item=visible.find(x=>x.id===selected)||visible[0]
    useEffect(()=>{memo.current.set('work.selected',item?.id||'');memo.current.set('work.course',course);memo.current.set('work.filter',filter)},[item?.id,course,filter])
    const [,redraw]=useState(0)
    const busy=run?.busy
    const drafts=visible.filter(x=>!x.answer&&!x.reviewed&&!memo.current.get('answer:'+x.id)?.trim())
    const available=connection?.providers||[]
    const pending=drafts.filter(x=>selectedIds.includes(x.id))
    function add(){
      try{
        const qs=splitQuestions(text).map(question=>({question,answer:'',reviewed:false,id:id(),courseId:course}))
        if(commit(d=>({...d, work:[...qs,...d.work]}))){
          setText('');setPanel('');setSelected(qs[0].id);setFilter('all')
          tell('已添加 '+qs.length+' 题，仅保存在本机。','good')
        }
      }catch(e){tell(e.message,'error')}
    }
    function local(){
      const values=new Map()
      for(const q of drafts){
        const v=arithmetic(q.question)
        if(v!=null)values.set(q.id,'参考结果：'+v)
      }
      if(!values.size)return tell('没有可直接计算的空白题目。离线模式支持四则运算和括号。')
      if(commit(d=>({...d,work:d.work.map(x=>values.has(x.id)&&!x.answer?{...x,answer:values.get(x.id)}:x)}))){
        setFilter('all');setSelected([...values.keys()][0]);tell('已计算 '+values.size+' 题，请复核。','good');autoSweep()
      }
    }
    function modify(patch){
      return commit(d=>({...d,work:d.work.map(x=>x.id===item.id?{...x,...patch}:x)}))
    }
    async function chooseProvider(value){
      setProvider(value);setModel('');setModels([]);setConfirm(false)
      const valid=loadGuard.current.begin()
      if(!value){setReading(false);return}
      setReading(true)
      try{
        const result=await call('models',{provider:value})
        if(valid()){
          setModels(result.models)
          if(!result.models.length)tell('宿主未提供可用的 DeepSeek 模型。','error')
        }
      }catch(e){if(valid())tell(e.message,'error')}
      finally{if(valid())setReading(false)}
    }
    function preview(){
      setIds(drafts.slice(0,10).map(x=>x.id))
      setConfirm(false);setPanel('model')
      if(!connection)refresh()
    }
    async function generate(){
      if(!pending.length||!confirm||!provider||!model||busy||paused)return
      if(pending.some(q=>verification(q.question))){block(true);return}
      setSelected(pending[0].id);setFilter('all');setPanel('');setConfirm(false)
      try{await jobs.execute(pending,provider,model,true)}catch(e){tell(e.message,'error')}
    }
    const exportWork=()=>{
      download('作业草稿-'+stamp()+'.csv','text/csv;charset=utf-8',csv([['课程','题目','草稿','复核状态'],...visible.map(x=>[s.courses.find(c=>c.id===x.courseId)?.name||'',x.question,x.answer,x.reviewed?'已复核':'待复核'])]))
    }
    return <>
      <div className="xc-row"><h2>作业草稿 <small>{visible.length}</small></h2>
        {s.work.length>0&&panel!=='input'&&<Button glyph="add" tone="main" disabled={busy||paused||panel==='model'} onClick={()=>setPanel('input')}>添加题目</Button>}</div>
      <div className="xc-work-route">
        <p className="xc-sub">这里是手动粘贴的本地练习，无法直接交卷。</p>
        <Button tone="plain" glyph="work" onClick={showReports}>去任务页审核网页作业</Button>
      </div>
      {s.courses.length>0&&<Choose list={s.courses} value={course} set={v=>{setCourse(v);setConfirm(false);setPanel('')}} lock={busy||panel==='model'}/>}
      {(panel==='input'||!s.work.length)&&<section className="xc-box">
        <label>题目文本<textarea aria-label="题目文本" rows="6" value={text} maxLength={50000} disabled={busy||paused}
          placeholder={'每题用空行或题号分隔，例如：\n1. (12 + 3) × 2\n2. 请说明蒸发与沸腾的区别。'}
          onChange={e=>{const value=e.target.value;if(verification(value,{editing:true})){setText('');block(true);return}setText(value)}}/></label>
        <p className="xc-sub">支持单选题的多行选项。不要粘贴登录信息、验证码或个人资料。{!course&&'未选择课程时，题目将单独保存。'}</p>
        <div className="xc-flex"><Button tone="main" disabled={!text.trim()||busy||paused} onClick={add}>拆分并保存</Button>
        {s.work.length>0&&<Button onClick={()=>{setPanel('');setText('')}}>取消</Button>}</div>
      </section>}
      {!!s.work.length&&<>
        <div className="xc-flex">
          <Button onClick={local} disabled={!drafts.length||busy||paused||panel==='model'}>离线计算</Button>
          <Button onClick={preview} disabled={!drafts.length||busy||paused||panel==='model'}>宿主模型起草</Button>
          <Button tone="plain" onClick={exportWork} disabled={!visible.length}>导出 CSV</Button>
        </div>
        {panel==='model'&&<div className="xc-box">
          <div className="xc-row"><h3>确认发送范围</h3><Button tone="plain" onClick={()=>{loadGuard.current.reset();setReading(false);setPanel('')}}>关闭</Button></div>
          {!connection||!connection.allowed||!available.length?<><p className="xc-sub">{!connection?'尚未连接宿主。':!connection.allowed?'当前配置只允许离线练习。':'请在 DSH 配置 DeepSeek 账号或 API 服务。'}</p>
            <Button onClick={refresh}>重新检查</Button></>:<>
            <label>宿主服务<select value={provider} onChange={e=>chooseProvider(e.target.value)}>
              <option value="">选择服务</option>{available.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
            <label>DeepSeek 模型<select disabled={!models.length||reading} value={model} onChange={e=>{setModel(e.target.value);setConfirm(false)}}>
              <option value="">{reading?'正在读取模型…':'请选择模型'}</option>{models.map(m=><option key={m} value={m}>{m}</option>)}
            </select></label>
            <p className="xc-sub">只发送勾选题目的原文，每批最多 10 题。调用会使用宿主额度，不会覆盖已有答案。</p>
            <div className="xc-list">{drafts.map(x=><label className="xc-tick" key={x.id}>
              <input type="checkbox" checked={selectedIds.includes(x.id)} disabled={pending.length>=10&&!selectedIds.includes(x.id)} onChange={e=>{setIds(e.target.checked?[...selectedIds,x.id]:selectedIds.filter(v=>v!==x.id));setConfirm(false)}}/>{x.question}</label>)}</div>
            <label className="xc-tick"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>我已检查题目内容，同意发送给选中的模型。</label>
            <Button tone="main" onClick={generate} disabled={paused||busy||!confirm||!model||!pending.length}>生成 {pending.length} 份草稿</Button>
          </>}
        </div>}
        {!busy&&run?.info&&<Notice text={run.info} kind={run.kind}/>}
        <div className="xc-pills">{[['all','全部'],['empty','未作答'],['check','待复核']].map(([v,t])=>
          <button type="button" key={v} disabled={busy||panel==='model'} aria-pressed={v===filter} onClick={()=>{setFilter(v);setPanel('')}}>{t}</button>)}</div>
        {visible.length>0?<><div className="xc-grid">{visible.map((x,i)=>
          <button type="button" className={x.reviewed?'finished':x.answer?'answered':''} key={x.id} aria-label={'第 '+(i+1)+' 题，'+(x.reviewed?'已复核':x.answer?'有草稿':'未作答')} aria-pressed={x===item}
            onClick={()=>{setSelected(x.id);if(panel==='remove')setPanel('')}}>{i+1}{x.reviewed?'✓':x.answer?'·':''}</button>)}</div>
          <div className="xc-box">
            <div className="xc-row"><h3>第 {visible.indexOf(item)+1} 题</h3><span className="xc-sub">{item.reviewed?'已复核':item.answer?'待复核':'未作答'}</span></div>
            <p className="xc-q">{item.question}</p>
            <Answer key={item.id+'-'+item.answer+'-'+item.reviewed} item={item} modify={modify} locked={busy||paused||panel==='model'} tell={tell} memo={memo} changed={()=>redraw(n=>n+1)}/>
            <div className="xc-row">
              <Button tone="plain" disabled={busy||paused||panel==='model'||!item.answer||(memo.current.get('answer:'+item.id)??item.answer)!==item.answer} onClick={()=>modify({reviewed:!item.reviewed})}>{item.reviewed?'撤销复核':'标记已复核'}</Button>
              <Button tone="dangerText" disabled={busy||panel==='model'} onClick={()=>setPanel('remove')}>删除此题</Button>
            </div>
            {panel==='remove'&&<div className="xc-flex"><Button onClick={()=>setPanel('')}>取消</Button><Button tone="danger" onClick={()=>{if(commit(d=>({...d,work:d.work.filter(x=>x.id!==item.id)})))setPanel('')}}>确认删除此题</Button></div>}
          </div></>:<p className="xc-sub">当前筛选下没有题目。</p>}
      </>}
    </>
  }
  function Answer({item,modify,locked,tell,memo,changed}){
    const [value,setValue]=useState(()=>memo.current.get('answer:'+item.id)??item.answer)
    return <>
      <label>参考答案与解析<textarea placeholder="写下你的解法，或使用上方的起草功能" rows="6" maxLength={6000} value={value}
        disabled={locked} onChange={e=>{setValue(e.target.value);memo.current.set('answer:'+item.id,e.target.value);changed()}}/></label>
      {value!==item.answer&&<small>当前修改尚未保存。复核和导出使用已保存的版本。</small>}
      <div className="xc-flex"><Button disabled={locked||value===item.answer} onClick={()=>{if(modify({answer:value.trim(),reviewed:false})){memo.current.delete('answer:'+item.id);setValue(value.trim());tell('已保存草稿。','good')}}}>保存修改</Button>
        <Button disabled={!value.trim()} onClick={async()=>{try{await copyText(value);tell('已复制当前草稿。','good')}catch{tell('复制失败，请手动复制。','error')}}}>复制草稿</Button>
      </div>
    </>
  }

  function History({s,now,commit,tell}){
    const [course,setCourse]=useState(''),[remove,setRemove]=useState(''),[limit,more]=useState(20)
    const rows=s.sessions.filter(x=>!course||x.courseId===course)
    const data=week(rows,now)
    const high=Math.max(60,...data.map(x=>x.seconds))
    const name=x=>s.courses.find(c=>c.id===x.courseId)?.name||'未命名'
    const exportData=()=>download('学习记录-'+stamp()+'.csv','text/csv;charset=utf-8',
      csv([['课程','结束时间','时长（秒）','笔记'],...rows.map(x=>[name(x),new Date(x.at).toLocaleString('zh-CN'),x.seconds,x.note])]))
    return <>
      <div className="xc-row"><h2>学习记录</h2><Button disabled={!rows.length} onClick={exportData}>导出 CSV</Button></div>
      {s.courses.length>0&&<Choose list={s.courses} value={course} set={setCourse}/>}
      <section className="xc-box">
        <div className="xc-row"><h3>近 7 天</h3><strong>{minutes(data.reduce((v,x)=>v+x.seconds,0))}</strong></div>
        <div className="xc-chart" role="img" aria-label={'最近七天的个人学习记录，'+data.map(x=>x.date+' '+minutes(x.seconds)).join('，')}>{data.map((x,i)=>
          <div key={x.date} title={x.date+' '+minutes(x.seconds)}><small>{x.seconds?minutes(x.seconds).replace(' 分钟','分'):''}</small>
          <div className="xc-bar"><i className={i===6?'recent':''} style={{height:(x.seconds?Math.max(4,100*x.seconds/high):0)+'%'}}/></div><small>{i===6?'今天':String(Number(x.date.slice(-2)))+'日'}</small></div>)}</div>
        <p className="xc-sub">以结束计时的本地日期归档，只统计已保存记录。</p>
      </section>
      <div className="xc-row"><h3>全部记录</h3><small>{rows.length} 次</small></div>
      {rows.length?rows.slice(0,limit).map(x=><section className="xc-box" key={x.id}>
        <div className="xc-row"><h3>{name(x)}</h3><b>{clock(x.seconds)}</b></div>
        <p className="xc-q">{x.note}</p>
        <div className="xc-row"><small>{new Date(x.at).toLocaleString('zh-CN',{hour12:false})}</small><Button tone="dangerText" onClick={()=>setRemove(x.id)}>删除</Button></div>
        {remove===x.id&&<div className="xc-flex"><Button onClick={()=>setRemove('')}>取消</Button><Button tone="danger" onClick={()=>{if(commit(d=>({...d,sessions:d.sessions.filter(y=>y.id!==x.id)}))){setRemove('');tell('已删除此记录。')}}}>确认删除记录</Button></div>}
      </section>):<p className="xc-sub">结束并保存一次计时后，这里会显示用时和笔记。</p>}
      {limit<rows.length&&<Button onClick={()=>more(limit+20)}>查看更多</Button>}
    </>
  }
  const CacheView=createCacheView(React,call)
  function Cache({locked,tell}){
    const [on,setOn]=useState(autoEnabled),[policy,setPolicy]=useState(null)
    const [pending,setPending]=useState(false),[ask,enable]=useState(''),[failed,fail]=useState(false)
    const lock=useRef(false),alive=useRef(true)
    async function refreshPolicy(value){
      if(lock.current&&value===undefined)return
      if(lock.current){tell('正在读取设置，请稍后重试。');return}
      lock.current=true
      if(value!==undefined)setPending(true)
      try{
        const r=await call('cache-policy',value===undefined?{}:{enabled:value,confirmed:true},6000)
        if(!alive.current)return
        if(typeof r.enabled!=='boolean')throw Error('宿主版本不支持此设置。')
        fail(false);setPolicy(r)
        if(value!==undefined){
          enable('')
          tell(value?'新任务将在退出后清理本轮临时文件。':'任务结束清理已关闭，原有定时维护仍按配置运行。','good')
        }
      }catch(e){if(alive.current){fail(true);if(value!==undefined)tell(e.message,'error')}}
      finally{lock.current=false;if(alive.current)setPending(false)}
    }
    useEffect(()=>{
      alive.current=true
      refreshPolicy()
      const tick=setInterval(()=>{if(!document.hidden)refreshPolicy()},6000)
      const update=()=>setOn(autoEnabled())
      window.addEventListener('storage',update)
      return ()=>{alive.current=false;clearInterval(tick);window.removeEventListener('storage',update)}
    },[])
    function toggle(value){
      try{
        if(value)storage.setItem(autoKey,'yes')
        else storage.removeItem(autoKey)
        setOn(value);enable('')
      }catch{tell('偏好未保存，请检查本地存储权限。','error')}
    }
    const last=policy?.last
    const blocked=locked||!!policy?.running
    return <>
      <section className="xc-box xc-policy">
        <div className="xc-row">
          <h3>任务结束后清理缓存</h3>
          <button type="button" role="switch" aria-label="任务结束后清理缓存" aria-checked={!!policy?.enabled} className="xc-switch"
            disabled={pending||failed||!policy?.allowed||policy.running} onClick={()=>enable(policy.enabled?'off':'on')}><i/></button>
        </div>
        <p className="xc-sub">每次刷课、做作业或扫描结束后，清理本轮的临时图片、题图、识别结果和操作文件。手动停止时等任务退出再清理。</p>
        {failed?<div className="xc-row"><small>暂时无法读取清理设置</small><Button onClick={()=>refreshPolicy()}>重试</Button></div>:
          !policy?<small>正在读取设置…</small>:!policy.allowed?<small>宿主配置已关闭自动清理。</small>:policy.running?<small role="status">任务正在运行，退出后可调整设置。</small>:
          <small className="xc-policy-state">{policy.enabled?'已开启 · 仅清理本轮临时文件':'已关闭 · 沿用原有缓存目录'}</small>}
        {['off','on'].includes(ask)&&<div className="xc-caution">
          <p>{ask==='on'?'从下一次任务开始，退出后将永久删除本轮产生的临时文件。':'新任务将沿用原有缓存目录。原版停止清理和定时维护仍按配置运行。'}</p>
          <div className="xc-flex"><Button disabled={pending} onClick={()=>enable('')}>取消</Button>
            <Button tone="main" disabled={pending||policy?.running} onClick={()=>refreshPolicy(ask==='on')}>{ask==='on'?'确认开启':'确认关闭'}</Button></div>
        </div>}
        {last&&<div className="xc-divider" role="status"><b>最近一次清理</b><small> · {new Date(last.at).toLocaleString('zh-CN',{hour12:false})}</small>
          <p>{last.unavailable?'未能创建任务专用目录，本轮使用原有缓存。':resultText(last)}{last.retained&&!last.unavailable&&!last.busyFiles&&!last.limited?'部分内容无法安全删除，已保留。':''}</p></div>}
      </section>
      <CacheView locked={blocked}/>
      <details className="xc-box xc-maintain">
        <summary>旧缓存维护</summary>
        <div className="xc-row"><span>学习计时或草稿完成后清旧缓存</span>
          <button type="button" role="switch" aria-label="学习计时或草稿完成后清旧缓存" aria-checked={on} className="xc-switch" disabled={blocked} onClick={()=>on?toggle(false):enable('legacy')}><i/></button>
        </div>
        <p className="xc-sub">仅在保存计时、离线计算或草稿生成结束后，尝试清理超过 24 小时的旧缓存。发现近期活动会跳过。</p>
        {ask==='legacy'&&<div className="xc-caution"><p>启用后将永久删除符合条件的旧缓存。请确认其他学习任务已关闭。</p>
          <div className="xc-flex"><Button onClick={()=>enable('')}>取消</Button><Button tone="main" disabled={blocked} onClick={()=>toggle(true)}>确认开启</Button></div></div>}
        {lastCleanup&&<p role="status">{lastCleanup}</p>}
        <p className="xc-sub">原版的任务日志与旧临时文件仍由停止清理和定时维护单独管理。</p>
      </details>
    </>
  }


  function Settings({s,commit,connection,refresh,waiting,tell,run,select,memo,workPanel}){
    const [review,setReview]=useState(null),[clear,setClear]=useState(false)
    const blocked=db.blocked()
    const locked=!!s.active||!!run?.busy
    const info=['学习通助手 '+VERSION,'面板服务 '+(connection?'已连接':'未连接'),'存储 '+(blocked?'不可用':'可读取'),
      '模型入口 '+(connection?.providers?.length||0)+' 个','草稿生成 '+(run?.busy?'进行中':'空闲')].join('\n')
    async function loadFile(e){
      const file=e.target.files?.[0]
      e.target.value=''
      if(!file)return
      if(file.size>4500000)return tell('文件超过 4.5 MB。','error')
      try{setReview(restore(await file.text()));setClear(false)}
      catch(err){setReview(null);tell(err.message,'error')}
    }
    return <>
      <div className="xc-row"><h2>设置与诊断</h2><small>v{VERSION}</small></div>
      <WorkPolicy panel={workPanel} tell={tell}/>
      <Cache locked={locked} tell={tell}/>
      <section className="xc-box">
        <h3>宿主连接</h3>
        <div className="xc-row"><span>DeepSeek Harness</span><strong>{waiting?'检查中':connection?'已连接':'未连接'}</strong></div>
        <div className="xc-row"><span>草稿服务</span><small>{!connection?'仅离线':!connection.allowed?'配置已禁用':connection.providers.length?connection.providers.map(p=>p.name).join('、'):'未配置模型'}</small></div>
        <div className="xc-row"><span>面板存储</span><small>{blocked?'不可用，请检查存储权限':'可读取'}</small></div>
        <div className="xc-flex"><Button disabled={waiting} onClick={refresh}>重新检查</Button><Button onClick={async()=>{try{await copyText(info);tell('已复制诊断，不含题目或课程名。','good')}catch{tell('无法复制，请检查剪贴板权限。','error')}}}>复制诊断</Button></div>
        <p className="xc-sub">诊断仅包含版本、连接、存储和服务数量。可用 /chaoxing-study status 在对话中查看状态。</p>
      </section>
      <section className="xc-box">
        <h3>本地备份</h3>
        <p>{s.courses.length} 门课程 · {s.sessions.length} 条记录 · {s.work.length} 道题</p>
        <p className="xc-sub">备份包含个人课程、笔记和全部草稿，文件未加密。请妥善保管。恢复时正在计时的课程会变为暂停。</p>
        <div className="xc-flex">
          <Button disabled={blocked} onClick={()=>download('学习通助手-'+stamp()+'.json','application/json',backup(s))}>导出备份</Button>
          <label className={'xc-btn pick '+(locked?'locked':'')}>选择备份<input type="file" aria-label="选择备份" accept=".json,application/json" disabled={locked} onChange={loadFile}/></label>
        </div>
        {locked&&<p className="xc-sub">结束计时和草稿任务后才能恢复或清空。</p>}
        {review&&<div className="xc-caution">
          <p>备份内有 {review.courses.length} 门课程、{review.sessions.length} 条记录、{review.work.length} 道题。恢复将替换面板现有数据，请先导出备份。</p>
          <div className="xc-flex"><Button onClick={()=>setReview(null)}>取消</Button><Button disabled={locked} tone="danger" onClick={()=>{
            try{
              if(blocked)db.recover(JSON.stringify(review))
              else if(!commit(()=>review))return
              memo.current.clear();select('');setReview(null);tell('已恢复本地备份。','good')
            }catch{tell('恢复失败，请检查存储权限。','error')}
          }}>确认恢复</Button></div>
        </div>}
        {!clear?<Button tone="dangerText" disabled={locked||blocked} onClick={()=>{setReview(null);setClear(true)}}>清空本地数据</Button>:
          <div className="xc-caution"><p>清空后无法撤销。只删除本插件 3.x 的本地记录，旧缓存清理偏好保留。</p><div className="xc-flex"><Button onClick={()=>setClear(false)}>取消</Button><Button tone="danger" disabled={locked} onClick={()=>{if(commit(()=>empty())){memo.current.clear();select('');setClear(false);tell('本地数据已清空。')}}}>确认清空</Button></div></div>}
      </section>
      <section className="xc-box"><h3>数据与账户</h3>
      <p className="xc-sub">任务页沿用原有学习通账户和队列。点击开始前，请核对课程范围、作业提交方式和测验设置。</p>
      <p className="xc-sub">课程、草稿和记录保存在当前面板。草稿页只在确认后发送所选题目，结果请自行核对。</p></section>
    </>
  }
  function Panel(){
    const s=useSub(db.get,db.subscribe),run=useSub(jobs.view,jobs.watch)
    const [workPanel,setWorkPanel]=useState(null),[openHistory,requestHistory]=useState(0)
    const [tab,setTab]=useState(0),[pick,select]=useState(''),[note,tellRaw]=useState(null),[now,tick]=useState(Date.now)
    const [conn,connect]=useState(null),[waiting,busy]=useState(false),[paused,pause]=useState(false)
    const g=useRef(latest()),box=useRef(null),memo=useRef(new Map())
    const tell=(text,kind='info')=>tellRaw({text,kind})
    const commit=fn=>{
      try{db.update(fn);return true}catch(e){tell(e.message||'本地写入失败','error');return false}
    }
    const refresh=async()=>{
      const current=g.current.begin()
      busy(true)
      try{
        const r=await call('status',{},5500)
        if(!Array.isArray(r.providers)||r.version!==VERSION)throw Error('version')
        if(current())connect(r)
      }catch{if(current())connect(null)}
      finally{if(current())busy(false)}
    }
    useEffect(()=>{refresh();return ()=>g.current.reset()},[])
    useEffect(()=>{tick(Date.now());const handle=setInterval(()=>tick(Date.now()),s.active&&s.active.started!==null?1000:60000);return ()=>clearInterval(handle)},[s.active?.started])
    useEffect(()=>{if(!note)return;const t=setTimeout(()=>tellRaw(null),note.kind==='error'?9000:5000);return ()=>clearTimeout(t)},[note])
    useEffect(()=>{if(box.current)box.current.scrollTop=0},[tab])
    const onBlock=flag=>{
      pause(flag)
      if(flag){
        if(run?.busy)jobs.stop()
        if(s.active&&s.active.started!==null)commit(d=>timer(d,'pause',{id:s.active.id}))
      }
    }
    const props={s,commit,tell,pick,select,now,run,connection:conn,refresh,waiting,paused,block:onBlock,jump:setTab,memo,workPanel,showReports:()=>{requestHistory(n=>n+1);setTab(0)}}
    const Current=[Tasks,Courses,Work,History,Settings][tab]
    return <div className="xc3" lang="zh-CN">
      <header className="xc-title"><div><span className="xc-brand">{icon('book')}</span><b>学习通助手</b></div>
        <button className="xc-signal" type="button" onClick={()=>setTab(4)} title="查看连接状态"><i className={conn?'online':''}/>{waiting?'检查中':conn?'已连接':'本地模式'}</button></header>
      <nav aria-label="学习通助手栏目"><span className="xc-lens" aria-hidden="true" style={{transform:'translateX('+(tab*100)+'%)'}}/>{TABS.map((name,i)=><button type="button" aria-pressed={i===tab} key={name} onClick={()=>setTab(i)}>
        {icon(['tasks','book','work','log','set'][i])}{name}</button>)}</nav>
      {note&&<button type="button" className="xc-toast" onClick={()=>tellRaw(null)} title="点击关闭"><Notice {...note}/></button>}
      {db.blocked()&&<Notice kind="error" text="本机存储异常，写入已暂停。请检查设置。"/>}
      {paused&&<section className="xc-caution"><strong>检测到验证提示，已暂停</strong><p>请在原页面完成人工验证，题目输入已清空。不会自动继续。</p><Button onClick={()=>pause(false)}>已处理，返回练习</Button></section>}
      {run?.busy&&<div className="xc-run"><span role="status">{run.info}</span><Button tone="dangerText" disabled={run.checking} onClick={()=>jobs.stop()}>{run.stopping?'核对状态':'停止生成'}</Button></div>}
      <div className="xc-task-page" hidden={tab!==0}><Tasks visible={tab===0} settingsVisible={tab===4} jump={setTab}
        onPolicy={setWorkPanel} paused={paused} draftBusy={!!run?.busy} openHistory={openHistory}/></div>
      {tab!==0&&<div ref={box} className="xc-body"><Current {...props}/></div>}
      {tab!==1&&s.active&&<button type="button" className="xc-live" onClick={()=>setTab(1)}>
        {icon('clock')}{s.active.started===null?'已暂停':'正在计时'} · {clock(elapsedMs(s.active,now)/1000)} {icon('go')}</button>}
    </div>
  }
  class Guard extends React.Component{
    constructor(p){super(p);this.state={failed:false}}
    static getDerivedStateFromError(){return {failed:true}}
    render(){return this.state.failed?<div className="xc3"><p>面板无法显示，本地记录已保留。</p><Button onClick={()=>this.setState({failed:false})}>重新打开</Button></div>:this.props.children}
  }
  function apply(app){
    const off=[]
    let disposed=false
    const keep=f=>{if(typeof f==='function')off.push(f)}
    function dispose(){
      if(disposed)return
      disposed=true
      try{if(jobs.view()?.busy)jobs.stop()}finally{
        while(off.length){try{off.pop()()}catch{}}
      }
    }
    // The 0.4 client disposes effects on HMR. Some older hosts and the
    // standalone panel harness invoke the returned disposer instead.
    if(typeof app.effect==='function')app.effect(()=>dispose)
    const style=document.createElement('style');style.textContent=[css,taskCss,cacheCss].join("\n");style.dataset.chaoxing=VERSION
    document.head.appendChild(style);keep(()=>style.remove())
    for(const old of document.head.querySelectorAll?.('style[data-chaoxing]')||[]){
      if(old!==style)void retireStyle(old,style).catch(()=>{})
    }
    window.addEventListener('storage',db.onStorage)
    keep(()=>window.removeEventListener('storage',db.onStorage))
    const kind='sidebar.right.pane.tab'
    let registered=false,count=0
    function register(){
      if(disposed||registered)return
      let tabs
      try{tabs=app.get?.('sidebarRightTabs')||app.sidebarRightTabs}catch{return}
      if(!tabs?.register)return
      try{
        keep(tabs.register({id:KEY,kind:KEY,priority:'extension',title:()=>'学习通',keepMounted:true,
          guide:[{id:KEY,order:40,title:()=>'学习通',description:()=>'任务与作业进度、学习记录及缓存清理'}]}))
        registered=true
      }catch{}
    }
    const pane=()=>disposed?undefined:app.slots.register({name:kind,key:KEY},()=> <Guard><Panel/></Guard>)
    if(app.slots.inject){
      keep(app.slots.inject(kind,pane))
      keep(app.slots.inject(kind,register))
    }else keep(pane())
    register()
    if(!registered){
      const t=setInterval(()=>{register();if(registered||++count>=60)clearInterval(t)},350)
      keep(()=>clearInterval(t))
    }
    return dispose
  }
  return {inject:['slots'],apply}
}})
