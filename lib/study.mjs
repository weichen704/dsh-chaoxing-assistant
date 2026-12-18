/** Local study data. No external page reads, account state, or platform writes. */
export const FORMAT = 'chaoxing.study.v3'
export const LIMITS = { courses:100, sessions:5000, work:300, question:3000, answer:6000, bytes:2000000 }
const finite = n => Number.isSafeInteger(n) && n>=0 && n<8640000000000000
export function check(ok, reason) { if (!ok) throw new Error(reason) }
export const id = () => globalThis.crypto.randomUUID()
export function empty() { return { format: FORMAT, revision:0, courses:[], sessions:[], work:[], active:null } }
export function courseUrl(text) {
  if(!text?.trim()) return ''
  let u
  try { u = new URL(text.trim()) } catch { throw new Error('请使用完整的 HTTPS 课程链接') }
  check(u.protocol==='https:' && /(^|\.)(chaoxing\.com|xuexitong\.com)$/.test(u.hostname) &&
    !u.username && !u.password && !u.port && u.href.length<=1500, '仅支持超星或学习通的 HTTPS 课程链接')
  for(const name of [...u.searchParams.keys()]) {
    if(!/^(courseid|clazzid|classid|cpi|chapterid|knowledgeid)$/i.test(name) ||
       !u.searchParams.getAll(name).every(x=>/^\d{1,24}$/.test(x))) u.searchParams.delete(name)
  }
  u.hash=''
  return u.href
}
const short = (v,n,allowEmpty=true) => {
  check(typeof v==='string' && v.length<=n && (allowEmpty || v.trim()), '字段为空或超过允许的长度')
  return v.trim()
}
function dateText(s) {
  if(!s)return ''
  check(typeof s==='string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0,10)===s,'目标日期格式错误')
  return s
}
export function cleanCourse(o) {
  check(Number.isInteger(o.goal) && o.goal>=1 && o.goal<=60000,'计划时长应为 1 至 60000 分钟的整数')
  return {id:o.id, name:short(o.name,72,false),goal:o.goal,url:courseUrl(o.url),due:dateText(o.due)}
}
export function validate(o) {
  check(o && o.format===FORMAT && finite(o.revision),'这不是学习通助手 3 的备份')
  for(const k of ['courses','sessions','work'])check(Array.isArray(o[k])&&o[k].length<=LIMITS[k],'数据量超过限制或格式不正确')
  const seen=new Set()
  const validId=v=>{check(typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)&&!seen.has(v),'标识无效或重复');seen.add(v);return v}
  const courses=o.courses.map(x=>{validId(x.id);return cleanCourse(x)})
  const keys=new Set(courses.map(x=>x.id))
  const course=k=>{check(keys.has(k),'学习记录缺少对应课程');return k}
  const sessions=o.sessions.map(x=>{
    check(finite(x.at)&&finite(x.seconds)&&x.seconds>=1&&x.seconds<=86400,'记录时间无效')
    return {id:validId(x.id),courseId:course(x.courseId),at:x.at,seconds:x.seconds,note:short(x.note,1000)}
  })
  const work=o.work.map(x=>({id:validId(x.id),courseId:x.courseId===''?'':course(x.courseId),
    question:short(x.question,LIMITS.question,false),answer:short(x.answer,LIMITS.answer),
    reviewed:x.reviewed===true&&!!x.answer.trim()}))
  let active=null
  if(o.active!=null){
    const x=o.active
    check((x.started===null||finite(x.started))&&finite(x.elapsed)&&x.elapsed<=86400000,'计时状态无效')
    active={id:validId(x.id),courseId:course(x.courseId),started:x.started,elapsed:x.elapsed}
  }
  const safe={format:FORMAT,revision:o.revision,courses,sessions,work,active}
  check(new TextEncoder().encode(JSON.stringify(safe)).length<=LIMITS.bytes,'本地数据超过 2 MB，请先导出并整理')
  return safe
}
export function restore(text) {
  check(typeof text==='string'&&text.length<4500000,'备份文件过大')
  let data
  try {data=JSON.parse(text.replace(/^\uFEFF/,''))} catch {throw new Error('无法解析备份，仅支持 JSON 文件')}
  const clean=validate(data)
  if(clean.active)clean.active.started=null
  return clean
}
export function elapsedMs(t,now=Date.now()){
  if(!t)return 0
  return Math.min(86400000,t.elapsed+(t.started===null?0:Math.max(0,now-t.started)))
}
export function backup(state,now=Date.now()) {
  const x=validate(state)
  if(x.active){x.active.elapsed=elapsedMs(x.active,now);x.active.started=null}
  return JSON.stringify(x)
}
export function timer(state,action,opts={}) {
  const now=opts.now??Date.now()
  const prev=state.active
  if(action==='start'){
    check(!prev,'已有计时，请先结束它')
    check(state.courses.some(x=>x.id===opts.courseId),'请先选择课程')
    return {...state,active:{id:opts.id??id(),courseId:opts.courseId,started:now,elapsed:0}}
  }
  check(prev && prev.id===opts.id,'当前计时已变化，请重试')
  const spent=elapsedMs(prev,now)
  if(action==='pause')return {...state,active:{...prev,elapsed:spent,started:null}}
  if(action==='resume'){
    check(prev.started===null,'正在计时')
    check(spent<86400000,'已达到 24 小时，请结束计时')
    return {...state,active:{...prev,started:now}}
  }
  if(action==='discard')return {...state,active:null}
  check(action==='stop','未知操作')
  const entry={id:prev.id,courseId:prev.courseId,at:now,seconds:Math.max(1,Math.floor(spent/1000)),note:short(opts.note??'',1000)}
  return {...state,active:null,sessions:[entry,...state.sessions]}
}
export function dayKey(ts) {
  const d=new Date(ts)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
export function week(sessions,now) {
  const d=new Date(now)
  const map=new Map()
  for(const x of sessions){const date=dayKey(x.at);map.set(date,(map.get(date)||0)+x.seconds)}
  return Array.from({length:7},(_,i)=>{const date=dayKey(new Date(d.getFullYear(),d.getMonth(),d.getDate()+i-6));return {date,seconds:map.get(date)||0}})
}
export function clock(sec) {
  const s=Math.max(0, Math.floor(sec))
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(x=>String(x).padStart(2,'0')).join(':')
}
// Manual draft input only. Web dialogs, frames and account challenges use
// the independent fail-closed guard. Always reject explicit action prompts
// before considering the subject of a classroom question.
export function verification(value,{editing=false}={}) {
  const text=String(value??'').normalize('NFKC').trim()
  const compact=text.replace(/[\s\u200b-\u200d\ufeff]/gu,'')
  if(/验证码|校验码|安全验证|人机验证|人工验证|滑块验证|身份核验|实名认证|本人验证|刷脸验证|人脸核验|人脸验证|captcha|verify(?:you|that)/i.test(compact))return true
  if(/请(?:先|完成|输入|填写|拖动|点击|通过|进行|按住|滑动).{0,16}(?:验证|滑块|人脸|拼图)|(?:拖动|按住|滑动).{0,8}(?:滑块|拼图)|(?:请|使用).{0,8}(?:扫码|扫描二维码)|扫码(?:验证|登录)|(?:请|立即|需要|必须|先)(?:进行|完成|通过)?身份认证/.test(compact))return true
  const topic=/人脸识别|活体检测/
  if(!topic.test(compact))return false
  const gesture=/(?:正对|面向|看向|对准|打开|开启|授权).{0,8}(?:摄像头|镜头|相机)|请勿遮挡|请(?:眨眼|张嘴|点头|摇头)/
  const action=/(?:点击|请先|立即|正在|需要|必须|重新|开始|完成|通过|进行|配合|等待|启用|开启|启动|请做|请用|须).{0,8}(?:人脸识别|活体检测)|(?:人脸识别|活体检测).{0,12}(?:请点击|请重试|后继续|后方可|已开启|已启动|进行中|立即验证)|(?:人脸识别|活体检测)(?:中请|中$|失败|未通过|超时|重试|验证)/
  if(gesture.test(compact)||action.test(compact))return true
  // The input may be halfway through a technical term. Full checks are
  // mandatory when splitting/saving and before each model request.
  if(editing)return false
  // A knowledge question must not exempt another line in the same batch.
  const academic=/(?:解释|简述|说明|讨论|分析|比较|介绍|阐述|论述|列举|描述|探讨|什么是|何为|下列|以下).{0,32}(?:人脸识别|活体检测)|(?:人脸识别|活体检测).{0,32}(?:原理|概念|定义|特点|区别|技术|用途|作用|应用|优点|缺点|局限|风险|算法|方法|如何|为什么|是什么|选择题|判断题|简答题)/
  const clauses=text.split(/[。！？!?；;\r\n]+/).map(s=>s.replace(/[\s\u200b-\u200d\ufeff]/gu,'')).filter(s=>topic.test(s))
  return !clauses.length || clauses.some(s=>!academic.test(s))
}
export function splitQuestions(raw) {
  check(typeof raw==='string' && raw.length<=50000,'每次最多粘贴 5 万字符')
  check(!verification(raw),'检测到人工验证提示。请先在原页面处理，不要粘贴验证码。')
  const text=raw.replace(/\r\n?/g,'\n').trim()
  check(text,'请先粘贴题目')
  const chunks=text.split(/\n\s*\n+|\n(?=\s*(?:第\s*\d+\s*题|[0-9]{1,3}(?:[、）)]|[.．](?=\s))))/).map(t=>t.trim()).filter(Boolean)
  check(chunks.length<=50,'一次最多导入 50 题')
  for(const q of chunks)check(q.length<=LIMITS.question,'单题请控制在 3000 字以内')
  return chunks
}
// Small expression grammar. No eval, executable code, or external services.
export function arithmetic(value) {
  const input=String(value).trim().replace(/^(?:第\s*\d+\s*题[:：]?|\d{1,3}(?:[、）)]|[.．](?=\s)))\s*/,'')
    .replace(/^(?:请)?(?:计算|求值)[:：]?\s*/,'').replace(/[?？=。＝\s]+$/,'')
    .replace(/[×÷（）−]/g,c=>({'×':'*','÷':'/','（':'(', '）':')','−':'-'})[c])
  if(input.length>180||!/[+\-*/]/.test(input)||!/^[\d .+\-*/()]+$/.test(input))return null
  const text=input
  let p=0
  function take(c){while(text[p]===' ')p++;if(text[p]===c){p++;return true}return false}
  function atom(){
    if(take('+'))return atom()
    if(take('-'))return -atom()
    if(take('(')){const n=expr();if(!take(')'))throw Error();return n}
    const match=text.slice(p).match(/^(?:\d+(?:\.\d*)?|\.\d+)/)
    if(!match)throw Error()
    p+=match[0].length
    const n=Number(match[0])
    if(!Number.isFinite(n)||n>Number.MAX_SAFE_INTEGER)throw Error()
    return n
  }
  function term(){let n=atom();for(;;){if(take('*'))n*=atom();else if(take('/'))n/=atom();else return n}}
  function expr(){let n=term();for(;;){if(take('+'))n+=term();else if(take('-'))n-=term();else return n}}
  try {
    const n=expr()
    if(p!==text.length||!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)return null
    return String(Number(n.toPrecision(14)))
  }catch{return null}
}
export function csv(rows) {
  const q=x=>{let s=String(x??'');if(/^[\s\uFEFF]*[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
  return '\uFEFF'+rows.map(row=>row.map(q).join(',')).join('\r\n')
}
