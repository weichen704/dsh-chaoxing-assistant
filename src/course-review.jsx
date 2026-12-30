const issues={
  empty:'首卡附件列表为空',noargs:'首卡缺少附件参数',unpaired:'框架与附件无法配对',
  inaccessible:'部分框架不可读',loading:'页面未能加载完整',unsupported:'仅发现未支持类型'
}
const reasons={
  pending:'平台尚未确认',identity:'附件身份不符',unavailable:'未读到附件',
  'different-card':'卡片归属不符','missing-pass-flag':'未给出通过标志','unknown-pass-flag':'通过标志未知',
  'conflicting-flags':'状态相互矛盾','not-required':'任务属性变化','reload-failed':'重新读取失败'
}
const kinds={required:'必做',unknown:'属性未知',material:'资料',completed:'原已完成'}

export function createCourseReview(React){
  return function CourseReview({stats}){
    const [filter,select]=React.useState('all')
    const rows=stats.cardReviews||[]
    const groups=[
      ['all','全部',()=>true],['doc','文档',r=>r.missing?.length],
      ['card','卡片',r=>r.issue],['video','视频',r=>r.video],['catalog','目录已完',r=>r.catalog]
    ].map(([id,title,match])=>({id,title,rows:rows.filter(match)})).filter(g=>g.rows.length)
    const group=groups.find(g=>g.id===filter)||groups[0]
    if(!stats.nodesPlanned&&!rows.length)return null
    const values=[
      ['必做',stats.requiredAttachments],['资料',stats.materialAttachments],
      ['原已完成',stats.completedAttachments],['属性未知',stats.unknownAttachments],
      ['视频回执',stats.videosByAttachment],['播放器确认',stats.videosByPlayer],
      ['已有视频完成信号',stats.videosAlreadyDone],['文档回执',stats.documentsConfirmed],
      ['文档缺回执',stats.documentsPending],['缺通过标志',stats.docsMissingSignal],
      ['章节已完成',stats.catalogCompleted],['目录解除',stats.catalogDocReleased],['测验演练',stats.quizPreviews]
    ].filter(([,n])=>n>0)
    if(!values.length&&!rows.length)return null
    return <details className="cx-work-history cx-evidence">
      <summary>附件与目录核对<small>{rows.length?'查看 '+rows.length+' 个节点':'查看统计'}</small></summary>
      <div className="cx-evidence-body">
        <div className="cx-evidence-counts">
          {values.map(([label,value])=><span key={label}>{label} <b>{value}</b></span>)}
        </div>
        <small>目录解除只针对章节。一个节点可以同时缺少多份附件的回执。</small>
        {groups.length>1&&<div role="group" aria-label="筛选核对记录" className="cx-evidence-tabs">
          {groups.map(g=><button type="button" key={g.id} aria-pressed={group.id===g.id} onClick={()=>select(g.id)}>{g.title} {g.rows.length}</button>)}
        </div>}
        {group&&<ol className="cx-evidence-list" key={group.id}>
          {group.rows.map((r,i)=><li key={i}>
            <div><b>{stats.courses>1&&r.courseNo?'课程 '+r.courseNo+' · ':''}{r.section?'章节 '+r.section:'节点 '+r.ordinal}</b>
            {r.catalog&&<span>目录已完</span>}</div>
            {r.issue&&<small>{issues[r.issue]||'卡片待核对'}</small>}
            {r.video&&<small>视频尚未确认</small>}
            {r.preview&&<small>测验仅演练，未交卷</small>}
            {(r.missing||[]).map((d,j)=><small key={j}>卡 {d.card+1} · {kinds[d.role]||'文档'} · {reasons[d.reason]||'待核对'}</small>)}
          </li>)}
        </ol>}
        {rows.length>=300&&<small>面板最多保留 300 条节点明细。上方统计按本轮全量计算。</small>}
      </div>
    </details>
  }
}
