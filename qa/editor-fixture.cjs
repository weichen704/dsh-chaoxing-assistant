// All data are synthetic. Designed to run under page.evaluate on about:blank.
function mount({n,mode}) {
  window.events=[]
  window.values=[]
  window.writes=[]
  window.guesses=0
  window.UE={instants:{},getEditor(key){
    guesses++
    const id=key.match(/^answerEditor(\d+)1$/)?.[1]
    if(!id)throw Error('no such host')
    if(mode==='delayed')return UE.instants['instance-'+id]
    // A lookup by an invented ID writes to a detached body, but the
    // fallback transport field gets a value. The live frame stays empty.
    return {setContent(v){document.getElementById('answer'+id).value=v},sync(){}}
  }}
  document.body.innerHTML='<div id="questions"></div><div id="submitFocus"><a class="completeBtn" href="#">提交</a></div>'+
    '<div id="workpop" style="display:none"><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>'
  for(let i=0;i<n;i++){
    const id=String(901+i), rich=n===1||i>=80
    const type=rich?'简答题':i<45?'单选题':i<65?'判断题':'填空题'
    const html=rich?'<div id="customHost'+id+'"><iframe id="ueditor_'+i+'"></iframe></div><textarea hidden id="answer'+id+'"></textarea>':
      i>=65?'<textarea id="answer'+id+'"></textarea>':
      ['A','B'].map(l=>'<div class="answerBg"><span class="num_option">'+l+'</span><p>示例选项'+l+'</p></div>').join('')+
      '<input type="hidden" id="answer'+id+'">'
    questions.insertAdjacentHTML('beforeend','<div class="questionLi" data="'+id+'" typename="'+type+'"><h3 class="mark_name">离线练习题'+i+'</h3>'+html+'</div>')
    const scope=questions.lastElementChild
    const field=scope.querySelector('#answer'+id)
    for(const box of scope.querySelectorAll('.answerBg'))box.onclick=()=>{field.value=box.querySelector('span').innerText;events.push('choice')}
    if(!rich)continue
    const iframe=scope.querySelector('iframe'), body=iframe.contentDocument.body
    body.contentEditable='true'
    const ed={body,iframe,document:iframe.contentDocument,container:iframe.parentElement,isReady:true,
      getContent(){return body.innerHTML},setContent(v){
        if(!this.isReady)throw Error('not ready')
        writes.push(i+1)
        const update=()=>{body.innerHTML=v}
        if(mode==='delayed')setTimeout(update,1200)
        else if(mode!=='empty')update()
        this.raw=v
      },sync(){
        const update=()=>{field.value=this.raw}
        if(mode==='late-field')setTimeout(update,1250)
        else if(mode!=='unsynced')update()
      }}
    UE.instants['instance-'+id]=ed
    if(mode==='not-ready'||mode==='never-ready'){
      ed.isReady=false
      body.contentEditable='false'
      if(mode==='not-ready')setTimeout(()=>{ed.isReady=true;body.contentEditable='true'},850)
    }
  }
  document.querySelector('a.completeBtn').onclick=()=>{events.push('submit');workpop.style.display='block';return false}
  popok.onclick=()=>{
    events.push('confirm')
    values=Array.from(questions.children,s=>{
      const f=s.querySelector('iframe')
      return f?f.contentDocument.body.innerText:s.querySelector('input,textarea').value
    })
    document.body.textContent='作业已提交！'
  }
}
const planFor=n=>Array.from({length:n},(_,i)=>({i,qid:String(901+i),...(n>1&&i<65?{letters:['A']}:{text:'本地合成答案'+i})}))
module.exports={mount,planFor}
