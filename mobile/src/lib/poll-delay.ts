// Query counters are local. No timer is created when the caller returns false.
export function pendingDelay(state:{dataUpdateCount:number;errorUpdateCount:number}):number|false {
  const count=state.dataUpdateCount+state.errorUpdateCount;
  if(count>=24)return false;
  return count<4 ? 4000 : count<8 ? 8000 : 15000;
}
export function paymentDelay(state:{dataUpdateCount:number;errorUpdateCount:number}):number|false {
  const count=state.dataUpdateCount+state.errorUpdateCount;
  if(count>=36)return false;
  return count<6 ? 5000 : count<12 ? 12000 : 20000;
}
