// Stop jobs independently. A failed stop must not prevent cancellation of the
// remaining jobs or invalidate the request to persist a manual restart.
export async function stopWebTasks(deps, reason) {
  const {engine,autopilot}=deps
  const results=[]
  let failed=false, snapshot={}
  const active=new Set(['starting','running','need_captcha'])
  try {
    const jobs=engine.list ? engine.list() : [...engine.jobs.values()]
    for (const job of jobs) {
      if (!active.has(job?.state)) continue
      try {
        results.push(Promise.resolve(engine.stop(job.id)).then(r=>r?.ok===true,()=>false))
      } catch { failed=true }
    }
  } catch { failed=true }
  try {
    if (autopilot) snapshot=(await (autopilot.abort ? autopilot.abort(reason) : autopilot.stop(reason))) || {}
  } catch { failed=true }
  const accepted=await Promise.all(results)
  if (snapshot.persistError) throw Error('停止请求已发出，但未能保存停止状态。请检查数据目录权限和剩余空间，重启前再次点停止。')
  if (failed || snapshot.ok===false || snapshot.queueCleared===false || snapshot.running===true || accepted.includes(false)) throw Error('未能确认全部任务停止，请刷新核对。')
  return {count:accepted.length,snapshot}
}
