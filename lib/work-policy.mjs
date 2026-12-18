import {createHash} from 'node:crypto'

// Preferences are scoped to a browser account. They apply to course assignments
// only, never to quizzes, playback questions, tools for direct submit, or login.
const key = account => createHash('sha256').update(String(account || 'default')).digest('hex')
const modes = ['inherit','review','auto']
export function readWorkPolicy(store,account){
  if(store?.loadError)return 'review'
  const value=store?.get?.('workPolicies',{})?.[key(account)]
  return modes.includes(value) ? value : value===undefined ? 'inherit' : 'review'
}
export function saveWorkPolicy(store,account,mode){
  if(!modes.includes(mode) || !store?.set || !account) return {ok:false,text:'请选择有效的作业提交方式。'}
  if(store.loadError)return {ok:false,text:'无法读取原有设置，请先检查本地存储。'}
  const previous=store.get('workPolicies',{})
  const current={...previous,[key(account)]:mode}
  try{
    store.set('workPolicies',current)
    if(store.flush?.()===false)throw Error()
  }catch{
    try{store.set('workPolicies',previous);store.flush?.()}catch{}
    return {ok:false,text:'作业设置未能保存，请检查磁盘空间和文件权限。'}
  }
  return {ok:true,text:({auto:'已开启全部答完后自动提交，仅对后续网页作业任务生效。',review:'已设置为审核后提交。',inherit:'已恢复沿用宿主的作业提交设置。'})[mode]}
}

// Explicit restrictions on the current request always win. The settings
// panel allows the user to replace the installation defaults for homework.
export function resolveWorkMode(preference,opts={}){
  const dry=!!opts.dryRun||opts.autoSubmit===false
  if(opts.workMode==='preview'||(dry&&opts.useWorkPreference!==true))return 'preview'
  if(preference==='review'||opts.workMode==='review')return 'review'
  if(preference==='auto'&&(!opts.workMode||opts.workMode==='auto'))return 'auto'
  return dry?'preview':'inherit'
}
export function displayWorkMode(mode){
  return mode==='approved'||mode==='review'?'review':mode==='preview'?'preview':'auto'
}
export function resumeWorkMode(requested,scope={}){
  const old=scope.workMode || (scope.dryRun||scope.autoSubmit===false?'preview':'inherit')
  if(old==='preview'||requested==='preview')return 'preview'
  if(old==='review'||requested==='review')return 'review'
  if(old==='auto'&&requested==='auto')return 'auto'
  // Inherited queues use the original confidence gate. If their dry-run
  // flag came from a former assignment-only override, do not infer consent.
  if(scope.dryRun||scope.autoSubmit===false)return 'preview'
  return 'inherit'
}
