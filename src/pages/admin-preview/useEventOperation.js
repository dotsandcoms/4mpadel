import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
// Only opt in for operations that can safely repeat the exact submitted request.
export function useEventOperation({client,event,session,scopeId,onClose,onSaved,onBusyChange,timeoutMs=30000,canRetryError,lockScroll=true}) {
  const ref=useRef(null), mounted=useRef(true), lock=useRef(false), attempted=useRef(false);
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState(null),[result,setResult]=useState(null);
  const identity=useMemo(()=>({active:true,client,eventId:event.id,userId:session?.user?.id,scopeId}),[client,event.id,session?.user?.id,scopeId]);
  const [original]=useState(identity);
  useLayoutEffect(()=>{identity.active=true;return()=>{identity.active=false;};},[identity]);
  const isCurrent=()=>mounted.current && identity===original && identity.active;
  useEffect(()=>{mounted.current=true; const node=ref.current,trigger=document.activeElement,overflow=document.body.style.overflow; node.showModal();if(lockScroll)document.body.style.overflow='hidden';return()=>{mounted.current=false;node.close();if(lockScroll)document.body.style.overflow=overflow;trigger?.isConnected&&trigger.focus();};},[lockScroll]);
  const close=()=>{if(!lock.current)onClose?.({refresh:attempted.current});};
  async function execute(operation) {
    if(lock.current || result)return;
    if(!isCurrent()){setFailure({message:'The workspace changed. Close and reopen this action.'});return;}
    lock.current=true;setBusy(true);setFailure(null);onBusyChange?.(true);
    let expired=false, submitted=false, timer;
    const controller=canRetryError ? new AbortController() : null;
    try{
      const request=operation({
        isCurrent:()=>!expired&&isCurrent(),
        onAttempt:()=>{attempted.current=true;submitted=true;},
        ...(controller && {signal:controller.signal}),
      });
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{
        expired=true;
        controller?.abort();
        reject(new Error('The request timed out. Its outcome may be unknown.'));
      },timeoutMs);});
      const data=await Promise.race([request,timeout]);
      if(isCurrent()){setResult(data);onSaved?.(data);}
    }catch(err){
      if(mounted.current){
        const retry=canRetryError && submitted && (expired || canRetryError(err)) && isCurrent();
        const message=err?.message || 'The action could not be confirmed.';
        setFailure(retry ? {message,operation} : {message:`${message} Close and refresh before trying again.`});
      }
    }
    finally{clearTimeout(timer);lock.current=false;if(mounted.current)setBusy(false);onBusyChange?.(false);}
  }
  const bindDialog=useCallback(node=>{ref.current=node;},[]);
  const run=operation=>{if(!failure)return execute(operation);};
  const retry=failure?.operation ? ()=>execute(failure.operation) : null;
  const resetResult=()=>{if(!lock.current&&!failure)setResult(null);};
  return {bindDialog,busy,error:failure?.message || '',result,close,run,retry,resetResult};
}
