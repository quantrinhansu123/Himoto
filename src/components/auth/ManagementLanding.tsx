'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
export function ManagementLanding({ defaultHref }: { defaultHref?: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(defaultHref || (window.matchMedia('(max-width: 767px)').matches ? '/operations' : '/vehicles'));
  }, [router, defaultHref]);
  return <p role="status">Đang mở quản lý…</p>;
}
