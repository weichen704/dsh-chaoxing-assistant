// Offline 10 single, 7 fill (two double), 8 judgement.
const plan25=()=>Array.from({length:25},(_,i)=>{
 const base={i,qid:String(500+i)}
 if(i<10||i>=17)return {...base,letters:['A']}
 if(i===14||i===15){
   const texts=['item['+i+']','val + '+i]
   return {...base,text:texts.join('；'),texts}
 }
 return {...base,text:'val_'+i}
})
function mount25({mode}){
 window.events=[];window.values=[];window.writes=[]
 window.UE={instants:{},getEditor(){throw Error('Unexpected creation')}}
 document.body.innerHTML='<div id="questions"></div><div id="submitFocus"><a class="completeBtn" href="#">提交</a></div>'+
    '<div id="workpop" style="display:none"><p id="popcontent">确认提交？</p><button id="popok">提交</button></div>'
 for(let i=0;i<25;i++){
   const id=String(500+i),type=i<10?'单选题':i<17?'填空题':'判断题'
   const el=document.createElement('div')
   el.className='questionLi'
   el.setAttribute('data',id)
   el.setAttribute('typename',type)
   el.innerHTML='<h3 class="mark_name">离线题目 '+i+'</h3>'
   questions.append(el)
   if(type!=='填空题'){
    const opts=i<10?['A','B','C','D']:['A','B']
    el.innerHTML+=opts.map(l=>'<div class="answerBg"><span class="num_option">'+l+'</span><p>选项内容 '+l+'</p></div>').join('')+'<input type="hidden" id="answer'+id+'">'
    for(const box of el.querySelectorAll('.answerBg'))box.onclick=()=>{el.querySelector('input').value=box.querySelector('span').innerText;events.push('choice')}
    if(mode==='shuffle'){
      // Synthetic values. Seven chosen positions use a different storage code.
      const display=i<10?'ABCD':'AB'
      const indices=[1,2,4,5,6,8,9]
      const codes=i>=17?['false','true']:Array.from(indices.includes(i)?'CADB':'ACDB')
      const field=el.querySelector('input')
      const boxes=[...el.querySelectorAll('.answerBg')]
      for(const [k,box] of boxes.entries()){
        const label=box.querySelector('span')
        label.dataset.visible=display[k]
        label.setAttribute('data',codes[k])
        box.onclick=()=>{
          for(const b of boxes){
            b.querySelector('span').classList.toggle('check_answer',b===box)
            b.setAttribute('aria-checked',String(b===box));b.setAttribute('aria-pressed',String(b===box))
          }
          field.value=label.getAttribute('data')
          events.push('choice')
        }
      }
    }
    continue
   }
   const count=i===14||i===15?2:1
   for(let k=1;k<=count;k++){
     const host=document.createElement('div')
     host.id='answerEditor'+id+'_'+k
     const field=document.createElement('textarea')
     field.id='answer'+id+(count>1?'_'+k:'')
     el.append(host,field)
     const specific=i===14&&k===2
     if(mode==='plain'&&count>1){
       host.remove()
       field.addEventListener('input',()=>writes.push([i+1,k]))
       continue
     }
     field.hidden=true
     const iframe=document.createElement('iframe')
     host.append(iframe)
     const body=iframe.contentDocument.body
     body.contentEditable='true'
     const ed={iframe,body,key:host.id,textarea:field,isReady:1,getContent:()=>body.innerHTML,
       setContent(v){writes.push([i+1,k]);this.raw=v;if(!specific||mode!=='empty')body.innerHTML=v},
       sync(){
         const update=()=>{field.value=this.raw}
         if(specific&&mode==='delay')setTimeout(update,1220)
         else if(specific&&mode==='wrong')field.value='其他内容'
         else update()
       }}
     UE.instants[host.id]=ed
     if(i===14&&k===1&&mode==='partial')field.value=body.innerText='item[14]'
     if(specific&&mode==='conflict')field.value=body.innerText='人工改答'
     if(specific&&mode==='swapped')ed.textarea=el.querySelector('textarea')
     if(specific&&mode==='ambiguous')el.insertAdjacentHTML('beforeend','<textarea hidden></textarea>')
     if(specific&&mode==='order')host.id='answerEditor'+id+'_1'
   }
 }
 document.querySelector('a.completeBtn').onclick=()=>{
   events.push('submit')
   if(mode==='dialog')UE.instants.answerEditor514_2.body.innerText='确认前改答'
   workpop.style.display='block'
   return false
 }
 popok.onclick=()=>{
   events.push('confirm')
   values=Array.from(questions.children,s=>{
    const fs=[...s.querySelectorAll('iframe')]
    return fs.length?fs.map(f=>f.contentDocument.body.innerText).join('；'):mode==='shuffle'?s.querySelector('.check_answer').innerText:s.querySelector('input').value
   })
   document.body.textContent='作业已提交！'
 }
}
module.exports={mount25,plan25}
