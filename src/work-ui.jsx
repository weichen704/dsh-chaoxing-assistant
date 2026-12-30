// Components for platform-bound assignments. Nothing in the paste-only
// exercise notebook carries a review token or reaches the submit action.
const titles={inherit:'沿用宿主',review:'审核后提交',auto:'全部答完后自动提交'}
const effectiveTitles={preview:'仅存草稿',review:'审核后提交',auto:'全答完自动提交'}
const modeName=(policy,mode)=>policy?.mode==='inherit'&&mode==='auto'?'达标后自动提交':effectiveTitles[mode]
const explanations={
  inherit:'按宿主原有的演练、自动提交与置信度设置执行。',
  review:'先保存草稿。你逐份核对后，在任务页确认提交。',
  auto:'无需逐份审核。每题都有有效答案，且网页复核无空题时自动交卷。'
}
const shortList=nums=>nums.slice(0,12).join('、')+(nums.length>12?' 等 '+nums.length+' 题':'')
const timestamp=value=>new Date(value).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})

export function createWorkUI(React,icon,postAction){
  const {useState,useEffect,useRef}=React

  function WorkPolicy({panel,tell}){
    const {policy,busy,pending,live,update,refresh}=panel||{}
    const [ask,setAsk]=useState(null)
    const [fast,setFast]=useState(false)
    const [saving,setSaving]=useState(false)
    const guard=useRef(false)
    const ready=live===true&&!!titles[policy?.mode]&&!!effectiveTitles[policy?.effective]
    const disabled=!ready||busy||pending||saving
    const choice=ready&&ask?.from===policy.mode&&ask.to
    useEffect(()=>{if(!ready||busy){setAsk(null);setFast(false)}},[ready,busy])
    async function save(){
      if(guard.current||!choice||disabled)return
      guard.current=true
      setSaving(true)
      try{
        const response=await update(choice)
        if(response?.ok)tell(response.text||'作业提交方式已更新。','good')
        else tell(response?.text||'未能确认设置，请刷新后核对。','error')
      }finally{
        setSaving(false)
        setAsk(null)
        guard.current=false
      }
    }
    async function setRate(rate){
      if(disabled||guard.current||!panel?.speed)return
      guard.current=true;setSaving(true)
      try{
        setFast(false)
        const result=await panel.speed(rate)
        tell(result?.text||'保存失败，请刷新设置。',result?.ok?'good':'error')
      }finally{guard.current=false;setSaving(false)}
    }
    async function changeVision(){
      if(disabled||!panel?.vision||guard.current)return
      guard.current=true;setSaving(true)
      try{
        const response=await panel.vision(!policy.vision)
        tell(response?.text||'未能更改识图设置，请刷新。',response?.ok?'good':'error')
      }finally{guard.current=false;setSaving(false)}
    }
    async function setOrder(order){
      if(!panel?.order||disabled||guard.current)return
      guard.current=true;setSaving(true)
      try{
        const result=await panel.order(order)
        tell(result?.text||'未能保存，请核对设置。',result?.ok?'good':'error')
      }finally{guard.current=false;setSaving(false)}
    }
    return <>
    {policy?.order&&<section className="xc-box xc-run-order" aria-label="综合任务顺序">
      <div className="xc-row"><h3>执行顺序</h3><small>当前账号</small></div>
      <div className="xc-rate-choices xc-order-choices" style={{gridTemplateColumns:'repeat(3,1fr)'}}>
        {Object.entries({auto:'自动排序','works-first':'作业优先','chapters-first':'章节优先'}).map(([key,name])=>
          <button key={key} type="button" aria-pressed={policy.order===key} disabled={disabled} onClick={()=>setOrder(key)}>{name}</button>)}
      </div>
      <p className="xc-sub">只调整综合任务的先后顺序，不改变提交权限。中断续跑沿用原顺序。</p>
    </section>}
    <section className="xc-box xc-video-speed" aria-label="视频倍速">
      <div className="xc-row"><h3>视频倍速</h3><small>当前账号</small></div>
      <div className="xc-rate-choices" role="group" aria-label="选择播放速度">
        {[1,1.25,1.5,1.75,2].map(rate=><button key={rate} type="button"
          aria-pressed={(policy?.videoRate??1)===rate} disabled={disabled||!panel?.speed||!!choice}
          onClick={()=>setRate(rate)}>{rate}×</button>)}
      </div>
      <button type="button" className="xc-btn plain" aria-pressed={policy?.videoRate===16}
        disabled={disabled||!panel?.speed||!!choice} onClick={()=>policy?.videoRate===16?setRate(1):setFast(!fast)}>
        {policy?.videoRate===16?'强制 16× 已开启 · 恢复 1×':'强制 16×'}
      </button>
      {fast&&<div className="xc-row"><button className="xc-btn plain" onClick={()=>setFast(false)}>取消</button>
        <button className="xc-btn" disabled={disabled||!!choice} onClick={()=>setRate(16)}>确认启用 16×</button></div>}
      <p className="xc-sub">下次播放生效。高倍速可能导致进度回退或不计入。遇到教师限制或播放器重置时保留实际速度。</p>
    </section>
    <section className="xc-box xc-vision" aria-label="宿主识图">
      <div className="xc-row"><h3>宿主识图</h3><button className="xc-btn plain" type="button" role="switch"
        aria-label="使用宿主识别题图" aria-checked={policy?.vision===true} disabled={disabled||!panel?.vision||!!choice}
        onClick={changeVision}>{policy?.vision===true?'已开启':'已关闭'}</button></div>
      <p className="xc-sub">本地未能识别的题图，会交给同一宿主服务的图片模型转写并复核。演练也可能消耗额度。可在缓存清理中单独核对本机识图附件。</p>
    </section>
    <section className="xc-box xc-work-policy" aria-label="作业提交方式">
      <div className="xc-row">
        <h3>作业提交方式</h3>
        {ready&&<span className={'cx-chip '+(policy.effective==='auto'?'amber':'mint')} role="status">下次 · {modeName(policy,policy.effective)}</span>}
      </div>
      <p className="xc-sub">仅控制学习通网页作业。章节测验、手动粘贴的练习不受影响。</p>
      {!ready?<div className="xc-row">
        <small role="status">{live===true?'当前宿主没有返回作业设置，请检查插件版本。':live===false?'作业服务暂未连接。':'正在读取作业设置…'}</small>
        {refresh&&<button className="xc-btn plain" type="button" onClick={refresh}>重新读取</button>}
      </div>:<>
        <div className="xc-work-options" role="group" aria-label="选择作业提交方式">
          {['inherit','review','auto'].map(key=><button type="button" className="xc-work-option" key={key}
            aria-label={titles[key]} aria-pressed={policy.mode===key} disabled={disabled}
            data-next={choice===key?'yes':undefined}
            onClick={()=>setAsk(key===policy.mode||key===choice?null:{to:key,from:policy.mode})}>
            <span className="xc-work-circle" aria-hidden="true">{policy.mode===key?icon('check'):null}</span>
            <span><b>{titles[key]}</b><small>{explanations[key]}</small></span>
          </button>)}
        </div>
        {busy&&<small role="status">请等网页任务结束后再切换。</small>}
        {choice?<div className="xc-caution xc-work-change" role="group" aria-label="确认作业提交设置">
          <b>切换到“{titles[choice]}”</b>
          {choice==='auto'?<p>下次启动作业任务时将跳过人工审核，覆盖宿主默认的演练和自动提交开关。即使有低置信度答案，也可能真实交卷。全答完不代表全答对。</p>:
            choice==='review'?<p>新任务只存作业草稿，需在“任务 → 作业结果与本地草稿”中逐份确认后交卷。</p>:
            <p>恢复宿主默认设置。若宿主允许自动提交，下次启动任务可能真实交卷。</p>}
          <small>本次切换不会提交已有草稿。单次任务明确指定演练时仍不交卷。</small>
          <div className="xc-flex">
            <button className="xc-btn" type="button" disabled={pending||saving} onClick={()=>setAsk(null)}>取消</button>
            <button className="xc-btn main" type="button" disabled={disabled} onClick={save}>
              {pending||saving?'正在保存…':choice==='auto'?'确认开启自动提交':'确认切换'}
            </button>
          </div>
        </div>:<p className="xc-sub">{policy.mode==='auto'?'当前允许低置信度答案随完整作业提交。':'可在“任务 → 作业结果与本地草稿”审核单份作业。'}单次任务明确指定演练时仍不交卷。</p>}
      </>}
    </section></>
  }

  function WorkBanner({policy,resumeInfo,active,scan,onSettings}){
    if(!titles[policy?.mode]||!effectiveTitles[policy?.effective])return null
    const retained=resumeInfo?.workMode || (policy.mode==='inherit'&&resumeInfo&&resumeInfo.mode!=='自动提交已开启'?'preview':null)
    const next=retained||policy.effective
    const current=active&&!scan&&effectiveTitles[policy.active]?policy.active:null
    const shown=current||next
    return <button type="button" className="cx-work-mode" onClick={onSettings} aria-label="设置作业提交方式"
      title="打开设置，调整网页作业的提交方式" data-auto={shown==='auto'?'yes':'no'}>
      {icon('set')}
      <span>{current?'本轮作业':retained?'续跑作业':'下次作业'} · <b>{modeName(policy,shown)}</b>
        {current&&current!==next&&<small>下次作业 · {modeName(policy,next)}</small>}
      </span>{icon('go')}
    </button>
  }

  function WorkResult({row,locked,visible,onApprove,attempts,armed,setArmed}){
    const [draft,setDraft]=useState(null)
    const [open,setOpen]=useState(false)
    const [error,setError]=useState('')
    const [onlyLow,setOnlyLow]=useState(!!row.low?.length)
    const [posting,setPosting]=useState(false)
    const guard=useRef(false)
    const loadVersion=useRef(0)
    const key=row.id+'@'+row.at
    const [receipt,setReceipt]=useState(()=>attempts.current.get(key))
    const listed=/^(已交|已提交|已批阅|已批改|待批阅|待批改)$/.test(row.platform||'')
    const settled=listed || (!row.platform&&row.status==='confirmed')
    const label=listed?'平台'+row.platform:row.platform && row.status==='confirmed'?'待核对':
      ({unknown:'待核对',confirmed:'已确认',failed:'失败',draft:'本地草稿',skipped:'跳过'})[row.status]||'待核对'
    const items=draft?.items
    const low=Array.from(new Set([...(row.low||[]),...(items||[]).filter(q=>q.review).map(q=>q.number)]))
    const complete=items?.length>0 && items.length===row.count && items.every(q=>String(q.answer??'').trim())
    const allowed=!listed && row.status!=='confirmed' && row.canSubmit!==false &&
      draft?.canSubmit===true && complete && typeof draft.reviewToken==='string' && !!draft.reviewToken
    const disabled=locked||posting||!visible||!!receipt
    const confirming=allowed&&armed===key&&!disabled
    useEffect(()=>{if(armed===key&&(!allowed||disabled||!open))setArmed(null)},[armed,key,allowed,disabled,open])
    async function expand(){
      const version=++loadVersion.current
      setArmed(null)
      setDraft(null)
      setError('')
      if(open){setOpen(false);return}
      setOpen(true)
      try{
        const res=await postAction('work-draft',{mode:'web',id:row.id,at:row.at})
        if(loadVersion.current!==version)return
        if(!res.ok||!Array.isArray(res.items))throw Error(res.text||'读取草稿失败，请刷新后再试。')
        setDraft(res)
      }catch(e){if(loadVersion.current===version)setError(e.message||'读取草稿失败，请刷新后再试。')}
    }
    async function approve(){
      if(!confirming||guard.current||attempts.current.has(key))return
      guard.current=true
      setPosting(true)
      setArmed(null)
      setError('')
      const outcome=await onApprove({id:row.id,at:row.at,reviewToken:draft.reviewToken,confirmed:true})
      if(outcome?.ok===false){
        setDraft(null)
        setError(outcome.text||'未能发起提交，请收起草稿后重新打开。')
      }else{
        const message=outcome?.ok?'已发起提交，请在这份作业的结果中核对回执。':'提交结果未确认。请先在学习通核实，避免重复交卷。'
        attempts.current.set(key,message)
        setReceipt(message)
      }
      setPosting(false)
      guard.current=false
    }
    return <article className="cx-work-row">
      <div className="cx-work-title"><b>{row.title}</b><span className={'cx-chip '+(settled?'mint':'amber')}>{label}</span></div>
      <small>{row.course} · {timestamp(row.at)}</small>
      {row.platform&&row.observedAt&&<small>列表核对 · {row.platform} · {timestamp(row.observedAt)}</small>}
      <div>{listed&&row.status!=='confirmed'?'平台已有交卷记录，请勿重复提交。':row.reason}</div>
      {listed&&row.status!=='confirmed'&&<small>此前任务 · {row.reason}</small>}
      {row.previousAttempt&&!listed&&<small className="cx-work-warn">上次交卷待核实 · {row.previousAttempt.reason}</small>}
      {!!low.length&&<span className="cx-work-warn">待核对题号 {shortList(low)}</span>}
      {!!row.reused&&<small>已复用 {row.reused} 题</small>}
      {!!row.count&&<button type="button" className="cx-work-link" aria-expanded={open} disabled={posting} onClick={expand}>
        {open?'收起草稿':'查看本地草稿 · '+row.count+' 题'}
      </button>}
      {receipt&&!settled&&<div className="xc-note" role="status">{receipt}</div>}
      {open&&(!items?<div role="status">{error||'正在读取…'}</div>:<>
        <div className="cx-work-draft">
          <small>按本次读题顺序排列。请对照学习通原题和选项核对答案。</small>
          {!!low.length&&<button type="button" className="cx-work-link" onClick={()=>setOnlyLow(v=>!v)}>
            {onlyLow?'查看全部题目':'只看待核对'}
          </button>}
          <div className="cx-work-answers" tabIndex={0} role="region" aria-label={row.title+'的草稿答案'}>
            {items.filter(q=>!onlyLow||q.review||low.includes(q.number)).map(q=>
              <div key={q.number} className="cx-work-question">
                <b className={q.review?'cx-work-warn':''}>第 {q.number} 题{q.review?' · 待核对':''}{Number.isFinite(q.score)?' · 置信度 '+Math.round(q.score*100)+'%':''}</b>
                <small>{q.stem}</small>
                {Array.isArray(q.options)&&q.options.map((opt,i)=><small className="cx-work-option" key={i}>{opt.letter}　{opt.text}</small>)}
                <div className="cx-work-answer">{q.answer||'未取得答案'}</div>
              </div>)}
          </div>
        </div>
        {!settled&&!receipt&&(allowed?confirming?<div className="xc-caution cx-work-confirm" role="group" aria-label="确认提交作业">
          <b>确认向学习通交卷？</b>
          <div>{row.course} · {row.title}</div>
          <p>仅提交这份作业的全部 {items.length} 题。{low.length?'请确认已核对 '+low.length+' 道存疑题（第 '+shortList(low)+' 题）。':'没有标记为存疑的题目。'}</p>
          <p>即使草稿来自演练，本次确认也会真实交卷，可能消耗提交次数。</p>
          <div className="xc-flex">
            <button type="button" className="xc-btn" onClick={()=>setArmed(null)}>取消</button>
            <button type="button" className="xc-btn main" disabled={disabled} onClick={approve}>确认提交这份作业</button>
          </div>
        </div>:<>
          <button type="button" className="xc-btn main cx-work-approve" disabled={disabled} onClick={()=>setArmed(key)}>
            {icon('check')}{posting?'正在发起提交…':'审核通过并提交'}
          </button>
          <small>{locked?'请等任务结束后再提交。':'仅提交这份作业的全部 '+items.length+' 题，下一步会请你确认。'}</small>
        </>:<small className="cx-work-warn">{row.blockReason||draft.blockReason||(!complete?'草稿仍有缺答，请在学习通核对。':'当前草稿仅供查看，请刷新后重新打开。')}</small>)}
      </>)}
    </article>
  }
  return {WorkPolicy,WorkBanner,WorkResult}
}
