import { Readable } from 'node:stream'
import { BASE } from './bridge.mjs'

// Reuse the very same snapshot, action queue, busy guard and stop semantics
// as the original plugin, without sending requests to a second local process.
export function taskRoutes(bridge){
  const handler=bridge.taskHandler
  const fail=code=>Response.json({ok:false,text:'任务面板请求无效'},{status:code,headers:{'Cache-Control':'no-store'}})
  function spec(name,method){
    const path=BASE+'/tasks/'+name
    return {path,methods:[method],...(method==='POST'?{requestBody:'buffered'}:{}),async fetch(req){
      const url=new URL(req.url)
      if(req.method!==method||url.pathname!==path)return fail(400)
      let body
      if(method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return fail(415)
        const raw=await req.text()
        if(Buffer.byteLength(raw)>65536)return fail(413)
        try{body=JSON.parse(raw)}catch{return fail(400)}
        if(!body||Array.isArray(body)||typeof body.action!=='string'||!body.action)return fail(400)
      }
      const mode=url.searchParams.get('mode')
      const input=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[])
      input.method=method
      input.url='/'+name+(mode==='web'?'?mode='+mode:'')
      input.headers={'content-type':'application/json'}
      return new Promise((resolve,reject)=>{
        let status=200,mime='application/json'
        const output={
          on(){},
          writeHead(code,headers){status=code;mime=headers['Content-Type']||mime},
          end(text){
            this.writableEnded=true
            resolve(new Response(text,{status,headers:{'Content-Type':mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}}))
          }
        }
        input.once('error',reject)
        handler(input,output)
      }).catch(()=>fail(500))
    }}
  }
  return [spec('snapshot','GET'),spec('action','POST')]
}

