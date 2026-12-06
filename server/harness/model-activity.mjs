/** Observe gate admission outside the integrity-checked native model transport. */
export function observeModelAdmissions(acquire,{queued=()=>{},cancelled=()=>{}}={}){
 const waiting=new Map(),cancel=id=>{const event=waiting.get(id);if(event){waiting.delete(id);cancelled(event);}};
 return {
  started(event){waiting.delete(event.id);},
  async acquire(ticket){
   const event={id:ticket.id,requestId:ticket.requestId};waiting.set(ticket.id,event);queued(event);
   try{const permit=await acquire?.(ticket);return {release(){try{permit?.release();}finally{cancel(ticket.id);}}};}
   catch(error){cancel(ticket.id);throw error;}
  }
 };
}
