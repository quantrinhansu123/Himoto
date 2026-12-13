'use client';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useManagement } from './ManagementProvider';
export function GpsSyncPulse() {
  const {can,invalidateData}=useManagement(),pathname=usePathname(),allowed=can('vehicles.read')&&pathname==='/vehicles';
  useEffect(()=>{
    if(!allowed)return;
    const controller=new AbortController();
    void fetch('/api/auth/gps/refresh',{method:'POST',credentials:'same-origin',signal:controller.signal})
      .then(response=>{if(response.ok&&!controller.signal.aborted)invalidateData(['vehicles']);}).catch(()=>{});
    return()=>controller.abort();
  },[allowed,invalidateData]);
  return null;
}
