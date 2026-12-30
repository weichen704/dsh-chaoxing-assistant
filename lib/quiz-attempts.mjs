import {createHash,randomUUID} from 'node:crypto'
import {stopResult} from './submission.mjs'

const stamp=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const card=key=>stamp(['quiz-card',key.replace(/#f\d+$/,'')])
const receipt=(key,fingerprint)=>stamp(['quiz-receipt',card(key),fingerprint])
const protectedResult=()=>({ok:false,unconfirmed:true,duplicate:true,stage:'pending-receipt'})

// Frame order can change. While the result of one send is unknown, hold
// that card in every entry point. Do not store question text or answers.
export function quizHeld(store,key){
  return !!store?.get?.('quizAttempts',{})?.[card(key)]
}
export function quizConfirmed(store,key,fingerprint){
  return !!fingerprint&&store?.get?.('quizAttempts',{})?.[receipt(key,fingerprint)]?.status==='confirmed'
}
export async function guardedQuizSubmit({store,key,fingerprint,shouldStop,send}){
  if(shouldStop?.())return stopResult()
  if(quizHeld(store,key))return protectedResult()
  if(quizConfirmed(store,key,fingerprint))return {ok:false,duplicate:true,stage:'previously-confirmed'}
  if(!fingerprint||!key||!store?.get||!store.set||!store.flush||store.canRun?.(true)===false)
    return {ok:false,stage:'persistence-failed'}
  const id=card(key),token=randomUUID(),at=new Date().toISOString()
  const put=value=>{
    try{
      store.set('quizAttempts',value)
      return store.flush()!==false&&store.canRun?.(true)!==false
    }catch{return false}
  }
  if(!put({...store.get('quizAttempts',{}),[id]:{status:'unknown',at,token}}))
    return {ok:false,stage:'persistence-failed'}
  if(store.get('quizAttempts',{})[id]?.token!==token)return protectedResult()
  let result
  try{result=shouldStop?.()?stopResult():await send()}
  catch(error){result={ok:false,unconfirmed:true,stage:error?.cxStop||'interrupted'}}
  if(!result||result.unconfirmed)return {...result,ok:false,unconfirmed:true}
  // Only the writer who reserved this send may finalize the record.
  const next={...store.get('quizAttempts',{})}
  if(next[id]?.token!==token||store.canRun?.(true)===false)return protectedResult()
  delete next[id]
  if(result.ok===true)next[receipt(key,fingerprint)]={status:'confirmed',at}
  if(!put(next))return {ok:false,unconfirmed:true,stage:'receipt-write-failed'}
  return result
}
