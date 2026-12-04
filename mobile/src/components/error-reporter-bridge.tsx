import { useEffect } from 'react';
import { usePathname } from 'expo-router';
import { useSession } from '@/providers/session';
import {
  installGlobalErrorHandler,
  setErrorReporterApi,
  setErrorReporterScreen,
} from '@/lib/error-reporter';

export function ErrorReporterBridge() {
  const { api } = useSession();
  const pathname = usePathname();

  useEffect(() => {
    installGlobalErrorHandler();
  }, []);

  useEffect(() => {
    setErrorReporterApi(api ?? null);
    return () => {
      setErrorReporterApi(null);
    };
  }, [api]);

  useEffect(() => {
    setErrorReporterScreen(pathname || '');
  }, [pathname]);

  return null;
}
