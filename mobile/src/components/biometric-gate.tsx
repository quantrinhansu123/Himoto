import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Fingerprint, ScanFace, ShieldCheck } from 'lucide-react-native';
import { biometricLabel, biometricLock, type BiometricKind } from '@/lib/biometric-lock';
import { haptics } from '@/lib/haptics';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { Brand, Button, InlineError } from './ui';

export function BiometricGate({ children }: PropsWithChildren) {
  const { api, session, logout } = useSession(), theme = useTheme(), reduced = useReducedMotion();
  const actor = api && session ? `${api.origin}:${session.user.id}:${session.sessionId || session.token}` : '';
  const [gate, setGate] = useState({ actor: '', ready: false, enabled: false, locked: false });
  const [kind, setKind] = useState<BiometricKind>('biometric');
  const [privacy, setPrivacy] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const authenticating = useRef(false), backgroundAt = useRef(0), latestActor = useRef(actor), autoPrompt = useRef('');
  useEffect(() => { latestActor.current = actor; }, [actor]);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let alive = true;
    void biometricLock.kind().then(detected => { if (alive) setKind(detected); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!api || !session || Platform.OS === 'web') return;
    let alive = true;
    const load = async () => {
      try {
        const enabled = await biometricLock.enabled(api.origin, session.user.id);
        if (alive) setGate(old => ({ actor, ready: true, enabled, locked: enabled && (old.actor === actor ? old.locked : !biometricLock.hasPasswordProof(api.origin, session.sessionId || session.token)) }));
      } catch { if (alive) { setGate({ actor, ready: true, enabled: true, locked: true }); setError('Không đọc được cài đặt bảo vệ phiên. Thử mở khóa để tiếp tục.'); } }
    };
    void load(); const unsubscribe = biometricLock.subscribe(() => { void load(); });
    return () => { alive = false; unsubscribe(); };
  }, [api, session, actor]);
  const unlock = useCallback(async () => {
    if (authenticating.current) return;
    authenticating.current = true; setBusy(true); setError(''); const at = latestActor.current;
    try { await biometricLock.authenticate(); haptics.success(); if (at === latestActor.current) setGate(old => ({ ...old, locked: false })); }
    catch (cause) { haptics.error(); if (at === latestActor.current) setError((cause as Error).message); }
    finally { authenticating.current = false; setBusy(false); }
  }, []);
  useEffect(() => {
    if (gate.actor === actor && gate.ready && gate.enabled && gate.locked && autoPrompt.current !== actor) {
      autoPrompt.current = actor; void unlock();
    }
  }, [actor, gate, unlock]);
  useEffect(() => {
    if (!gate.enabled) return;
    const listener = AppState.addEventListener('change', state => {
      if (authenticating.current) return;
      if (state !== 'active') {
        if (!backgroundAt.current) backgroundAt.current = Date.now();
        setPrivacy(true);
      } else {
        setPrivacy(false);
        if (backgroundAt.current && Date.now() - backgroundAt.current >= 60000) {
          autoPrompt.current = ''; setGate(old => ({ ...old, locked: true }));
        }
        backgroundAt.current = 0;
      }
    });
    return () => listener.remove();
  }, [gate.enabled]);
  const blocked = Platform.OS !== 'web' && !!actor && (gate.actor !== actor || !gate.ready || gate.enabled && (gate.locked || privacy));
  const BiometricIcon = kind === 'face' ? ScanFace : Fingerprint;
  const label = biometricLabel(kind);
  return <View style={{ flex: 1 }}>
    <View style={{ flex: 1 }} importantForAccessibility={blocked ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={blocked}>{children}</View>
    {blocked && <Modal visible animationType={reduced ? 'none' : 'fade'} presentationStyle="fullScreen" supportedOrientations={['portrait', 'landscape']} onRequestClose={() => {}} accessibilityViewIsModal>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24 }}>
      <View style={{ width: '100%', maxWidth: 400, alignSelf: 'center', gap: 18, padding: 24, borderRadius: 20, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface }}>
        <View style={{ alignItems: 'center', gap: 14 }}>
          <Brand small />
          <View style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: theme.tint, alignItems: 'center', justifyContent: 'center' }}>
            <BiometricIcon size={34} color={theme.primary} accessible={false}/>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <ShieldCheck size={16} color={theme.success} accessible={false}/>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>Himoto đã khóa</Text>
          </View>
          <Text style={{ color: theme.muted, fontSize: 14.5, lineHeight: 22, textAlign: 'center' }}>Xác thực bằng {label} hoặc mã khóa thiết bị để tiếp tục. Dữ liệu đang nhập được giữ nguyên.</Text>
        </View>
        <Button label={`Mở khóa bằng ${label}`} icon={<BiometricIcon size={18} color={theme.primaryText} accessible={false}/>} disabled={gate.actor !== actor || !gate.ready} loading={busy} onPress={() => { void unlock(); }}/>
        <Button secondary label="Đăng nhập lại bằng mật khẩu" disabled={busy} onPress={() => {
          setBusy(true); void logout().catch(() => setError('Cần có mạng để kết thúc phiên an toàn và đăng nhập lại. Bản đang soạn vẫn được giữ.')).finally(() => setBusy(false));
        }}/>
        {!!error && <InlineError message={error}/>}
      </View>
      </ScrollView>
    </SafeAreaView>
    </Modal>}
  </View>;
}
