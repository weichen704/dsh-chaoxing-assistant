import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import fs from 'node:fs'
import {webcrypto} from 'node:crypto'

const source=fs.readFileSync(new URL('../client.js',import.meta.url),'utf8')
const version=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))).version
function mock({late=false,manual=false,crypto=webcrypto}={}){
  const styles=new Set(),events=new Set(),timers=new Set(),host=[]
  let factory,removed=0,tabs=0,inject
  const head={
    querySelectorAll:()=>[...styles],
    appendChild(n){styles.add(n);n.isConnected=true;n.parentNode=head}
  }
  const document={head,createElement:()=>({dataset:{},remove(){styles.delete(this);this.isConnected=false;this.parentNode=null}})}
  const window={crypto,localStorage:{getItem:()=>null},__ModuleLoader__:{load(d){factory=d.factory}},
    addEventListener:(k,f)=>events.add(f),removeEventListener:(k,f)=>events.delete(f)}
  const app={get:()=>late?undefined:{register(){tabs++;return ()=>tabs--}},
    slots:{inject(k,fn){inject=fn;return fn()},register(){return ()=>removed++}}}
  if(!manual)app.effect=fn=>host.push(fn())
  const mount=()=>{
    vm.runInNewContext(source,{document,window,TextEncoder,setInterval(fn){timers.add(fn);return fn},clearInterval:fn=>timers.delete(fn)})
    return factory(()=>({Component:class{}})).apply(app)
  }
  return {mount,host,styles,events,document,timers,
    snapshot:()=>[styles.size,events.size,timers.size,tabs,removed],
    late:()=>{late=false;inject()}}
}

test('0.4 client releases the registered effect even when the apply return is ignored',()=>{
  const h=mock()
  for(let i=0;i<5;i++){
    const off=h.mount()
    assert.deepEqual(h.snapshot(),[1,1,0,1,i])
    h.host[i]();off();h.host[i]()
    assert.deepEqual(h.snapshot(),[0,0,0,0,i+1])
  }
})
test('panel teardown still works when the host only consumes apply return',()=>{
  const h=mock({manual:true})
  const off=h.mount()
  assert.deepEqual(h.snapshot(),[1,1,0,1,0])
  off();off()
  assert.deepEqual(h.snapshot(),[0,0,0,0,1])
})
test('late tabs service and a second disposal cannot recreate a registration',()=>{
  const h=mock({late:true})
  const off=h.mount()
  assert.deepEqual(h.snapshot(),[1,1,1,0,0])
  const [tick]=h.timers
  h.host[0]();h.late();tick();off()
  assert.deepEqual(h.snapshot(),[0,0,0,0,1])
})
test('new panel retires exact rc.12 CSS only and keeps other versions or modified contents',async()=>{
  const h=mock()
  const off=h.mount()
  const css=[...h.styles][0].textContent
  off()
  function add(v,body){
    const n=h.document.createElement()
    n.dataset.chaoxing=v;n.textContent=body;h.document.head.appendChild(n)
    return n
  }
  const old=add('3.0.0-rc.12',css),custom=add('3.0.0-rc.12',css+'/* fork */'),other=add('3.0.0-rc.20',css)
  const release=h.mount()
  for(let n=0;n<40&&h.styles.has(old);n++)await new Promise(r=>setTimeout(r,10))
  assert.equal(h.styles.has(old),false)
  assert.ok(h.styles.has(other)&&h.styles.has(custom))
  assert.equal([...h.styles].filter(n=>n.dataset.chaoxing===version).length,1)
  release()
  assert.equal(h.styles.size,2)
})
test('changes during a digest and teardown before completion preserve uncertain nodes',async()=>{
  for(const action of ['edit','dispose','unavailable']){
    const h=mock({crypto:action==='unavailable'?{}:webcrypto})
    const a=h.mount(),css=[...h.styles][0].textContent
    a()
    const n=h.document.createElement()
    n.dataset.chaoxing='3.0.0-rc.12';n.textContent=css;h.document.head.appendChild(n)
    const off=h.mount()
    if(action==='edit')n.textContent+=' '
    if(action==='dispose')off()
    await new Promise(r=>setTimeout(r,25))
    assert.ok(h.styles.has(n));off()
  }
})
