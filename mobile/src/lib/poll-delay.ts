// Query counters are local. No timer is created when the caller returns false.
export function pendingDelay(state:{dataUpdateCount:number;errorUpdateCount:number}) {
  const count=state.dataUpdateCount+state.errorUpdateCount;
  return count<4 ? 4000 : count<8 ? 8000 : 15000;
}
export function paymentDelay(state:{dataUpdateCount:number;errorUpdateCount:number}) {
  return state.dataUpdateCount+state.errorUpdateCount<6 ? 5000 : 12000;
}
