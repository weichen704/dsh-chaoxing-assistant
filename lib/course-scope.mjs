// A legacy key can only be read when the value identifies the same course.
// Never borrow an entry token across classes, identities or accounts.
const str = v => String(v ?? '')
export const courseId = c => [c?.courseid,c?.clazzid,c?.cpi].map(v=>encodeURIComponent(str(v))).join(':')
export const sameScope = (a,b) => !!a?.courseid && !!b?.courseid && courseId(a)===courseId(b)
const inside = (row,wanted) => row && str(row.courseid)===str(wanted.courseid) &&
  (!wanted.clazzid || str(wanted.clazzid)===str(row.clazzid)) && (!wanted.cpi || str(wanted.cpi)===str(row.cpi))
export function slot(map,account,c) {
  const key=account+':'+courseId(c)
  const old=account+':'+c.courseid
  if(!map[key]&&sameScope(map[old]?.course||map[old],c))return old
  return key
}
export function accountRows(map,account){
  const found=new Map()
  for(const [k,value] of Object.entries(map||{})){
    const row=value?.course||value
    if(!row?.courseid || value.account && (value.account.name||value.account)!==account)continue
    const id=courseId(row)
    if(k===account+':'+id || k===account+':'+row.courseid&&!found.has(id))found.set(id,[k,value])
  }
  return [...found.values()]
}
export function cached(map,account,c){
  const matches=accountRows(map,account).map(([,v])=>v).filter(v=>inside(v.course||v,c))
  if(matches.length>1)throw scopeError()
  return matches[0]
}
function scopeError(){
  return Object.assign(Error('课程班级或身份不唯一或与指定范围不符，请核对 courseid:clazzid:cpi'),{code:'COURSE_SCOPE'})
}
export function resolveIndex(index,c,{allowCorrection=false}={}){
  const all=[...index.values()].filter(v=>str(v.courseid)===str(c.courseid))
  if(!all.length)return
  const rows=all.filter(v=>inside(v,c))
  if(rows.length===1)return rows[0]
  // A standalone read-only catalog inspection can diagnose an obsolete entry.
  // Execution and scan paths pin all supplied identifiers, even for one hit.
  if(allowCorrection&&all.length===1)return all[0]
  throw scopeError()
}
export function distinctCourses(rows) {
  const byScope=new Map()
  const known=new Set()
  for(const c of rows){
    if(!c?.courseid)continue
    const key=courseId(c)
    const prev=byScope.get(key)
    if(!prev)byScope.set(key,c)
    else byScope.set(key,{...prev,title:prev.title||c.title,enc:prev.enc||c.enc})
    if(c.cpi)known.add(courseId({...c,cpi:''}))
  }
  // The same card can also be found as an incomplete HTML data attribute.
  // Keep no token from the incomplete observation.
  for(const key of known)byScope.delete(key)
  return [...byScope.values()]
}
