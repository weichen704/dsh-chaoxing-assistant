import {withVisionFiles} from './host-images.mjs'
import { taskRoutes } from './task-channel.mjs'
import { VERSION, BASE, actions, createDrafts, choices, route } from './bridge.mjs'
import { arithmetic } from './study.mjs'
import { createCache } from './cache.mjs'
import { dataDir } from './paths.mjs'
export function applyPanel(ctx, config={}, deps={}){
  const get=(c,key)=>{try{return typeof c.get==='function'?c.get(key):c[key]}catch{return undefined}}
  const getLlm=()=>get(ctx,'llm')
  const drafts=createDrafts(getLlm)
  const {taskCache,uiBridge}=deps
  deps.visionBusy=()=>disposed||drafts.busy()
  const cache=withVisionFiles(createCache({
    dataDir:config.legacyDataDir??config.dataDir??dataDir(),
    workDir:config.legacyWorkDir??config.cleanup?.workDir??process.env.CHAOXING_WORKDIR,
    running:()=>disposed||drafts.busy()||!!taskCache?.status().running}),deps.visionFiles)
  deps.stopDrafts=()=>drafts.stopAll()
  const allowed=config.allowModelDrafts!==false
  let disposed=false,web=false
  const offs=[]
  const add=fn=>{if(typeof fn==='function')offs.push(fn)}
  const status=()=>[
    '学习通助手 '+VERSION,
    ...(deps.store?.runtimeStatus?['写入实例 · '+deps.store.runtimeStatus().instance+' · '+(deps.store.runtimeStatus().writable?'就绪':'保护中 '+deps.store.runtimeStatus().fault)]:[]),
    '右侧栏 → 学习通 · 任务 / 课程 / 草稿 / 记录 / 设置',
    '面板服务 · '+(web?'已挂载':'等待宿主提供'),
    '草稿 · '+(drafts.busy()?'任务尚未结束':'空闲'),
    '模型 · '+(!allowed?'仅离线':choices(getLlm()).map(x=>x.name).join('、')||'未检测到 DeepSeek 服务'),
    '课程笔记与草稿保存在当前面板。原有平台任务和账号由任务页管理。'
  ].join('\n')
  function hang(key,register){
    if(typeof ctx.inject==='function'){
      const injection=ctx.inject([key],child=>{
        const c=child||ctx
        const service=get(c,key)
        if(!service||disposed)return
        const off=register(service)
        if(typeof off==='function'){
          if(typeof c.effect==='function')c.effect(()=>off)
          else add(off)
        }
      })
      add(typeof injection==='function'?injection:injection?.dispose?.bind(injection))
    }else{const service=get(ctx,key); if(service)add(register(service))}
  }
  const handler=async inv=>{
    const raw=String(inv?.rawInput||'').trim()
    const [op='status',...words]=raw.split(/\s+/)
    const ok=text=>({kind:'success',text})
    if(!op||['status','doctor','progress','check'].includes(op))return ok(status())
    if(op==='stop')return ok(drafts.stopAll()?
      '已请求取消当前宿主的草稿生成，请等待结束。学习计时请在面板中停止。':
      '当前没有进行中的模型请求。学习计时请在面板中停止。')
    if(op==='calc'){
      const n=arithmetic(words.join(' '))
      return n==null?{kind:'error',text:'请输入有效的四则运算，如 /chaoxing-study calc (12+3)*2'}:ok('本地计算结果为 '+n)
    }
    return ok('学习通助手 '+VERSION+'\\n/chaoxing-study status 查看状态\\n/chaoxing-study calc 2*(6+3) 本地计算\\n/chaoxing-study stop 取消本配置中的模型草稿请求\\n在右栏管理课程、计时和作业草稿。原任务命令见 /chaoxing。'.replaceAll('\\n','\n'))
  }
  const output={schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]}
  const dispose=()=>{
    if(disposed)return
    disposed=true
    drafts.close()
    cache.close()
    while(offs.length){try{offs.pop()()}catch{}}
  }
  try{
    const tools=get(ctx,'tools')||ctx.tools
    add(tools.register({name:'chaoxing_status',description:'查看学习通助手的版本、服务状态及本地功能说明。不读取题目或学习通账号。',parameters:{type:'object',properties:{},additionalProperties:false},output,execute:async()=>status()}))
    add(tools.register({name:'chaoxing_calculate',description:'离线计算简单四则表达式。不访问课程或提交内容。',parameters:{type:'object',properties:{expression:{type:'string',description:'数字、括号及四则运算符'}},required:['expression'],additionalProperties:false},output,execute:async args=>arithmetic(args?.expression)??'表达式不支持或除数为零'}))
    hang('commands',service=>service.register({name:'chaoxing-study',description:'学习通助手 · 本地课程与作业草稿',input:{hint:'status | calc | stop | help'},handler}))
    hang('connection',service=>{
      if(!service.fetch?.register)return
      const fetch=route({drafts,getLlm,allowed,cache,taskCache,store:deps.store})
      const off=[]
      try{
        const specs=actions.map(action=>({path:BASE+'/'+action,methods:['POST'],requestBody:'buffered',fetch}))
        if(uiBridge)specs.push(...taskRoutes(uiBridge))
        for(const spec of specs)off.push(service.fetch.register(spec))
      }catch(err){for(const fn of off.reverse())try{fn?.()}catch{};throw err}
      web=true
      return async()=>{web=false;await Promise.all(off.map(cb=>cb?.()))}
    })
    if(typeof ctx.effect==='function')ctx.effect(()=>dispose)
    return dispose
  }catch(error){dispose();throw error}
}
