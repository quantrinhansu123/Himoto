import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { uuid } from 'expo';
import type { MobileDraftCustomer } from '@himoto/mobile-contract';
import type { useCustomerDocuments } from '@/hooks/use-customer-documents';
import { useSession } from '@/providers/session';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { toast } from './toast';

/**
 * Auto-uploads customer identity/GPLX documents immediately without blocking
 * behind a giant slideshow or extra ConfirmEdit popup (matching Web CustomerCreateDialog).
 * Only pauses to let the user retry or skip if a network/permission error occurs.
 */
export function CustomerDocumentSave({
  customer,
  documents,
  inline = false,
  onClose,
  onComplete,
}: {
  customer: MobileDraftCustomer;
  documents: ReturnType<typeof useCustomerDocuments>;
  inline?: boolean;
  onClose: () => void;
  onComplete: () => Promise<void>;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const alive = useRef(true);
  const running = useRef(false);
  const started = useRef(false);
  const token = useRef(session?.token);
  const docs = useRef(documents);
  const finishRef = useRef(onComplete);
  const requestKeys = useRef(new Map<string, { key: string; attempted: boolean }>());
  useEffect(() => {
    token.current = session?.token;
    docs.current = documents;
    finishRef.current = onComplete;
  }, [session?.token, documents, onComplete]);

  const target = useMemo(
    () => ({ entity: 'customers' as const, id: customer.id, kind: 'customer' as const, referenceId: customer.id }),
    [customer.id],
  );

  const [busy, setBusy] = useState(true);
  const [progress, setProgress] = useState('Đang lưu ảnh giấy tờ vào hồ sơ khách…');
  const [error, setError] = useState('');

  const remaining = documents.photos.filter((row) => row.savedTo !== customer.id);

  const runUpload = useCallback(async () => {
    if (!api || running.current) return;
    const at = token.current;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const pending = docs.current.getPhotos().filter((row) => row.savedTo !== customer.id);
      for (let i = 0; i < pending.length; i++) {
        const row = pending[i];
        if (!alive.current || token.current !== at) return;
        setProgress(`Đang tải ảnh giấy tờ ${i + 1}/${pending.length}…`);
        let entry = requestKeys.current.get(row.id);
        if (!entry) {
          entry = { key: uuid.v4().toLowerCase(), attempted: false };
          requestKeys.current.set(row.id, entry);
        }
        if (entry.attempted) {
          const existing = (await api.mediaReceipt(entry.key)).receipt;
          if (existing?.current && existing.target.id === customer.id) {
            docs.current.markSaved(row.id, customer.id);
            continue;
          }
        }
        const info = await api.mediaSlotInfo(target, row.slot);
        if (!alive.current || token.current !== at) return;
        if (info.target.canWrite === false) {
          throw Error('Tài khoản hiện tại không có quyền gắn ảnh vào cơ sở của khách hàng này.');
        }
        const bytes = await row.photo.bytes();
        if (!alive.current || token.current !== at) return;
        entry.attempted = true;
        await api.uploadRecordMedia(info.target, info.slot, info.photo?.revision ?? null, bytes, entry.key);
        if (!alive.current || token.current !== at) return;
        docs.current.markSaved(row.id, customer.id);
      }
      if (!alive.current || token.current !== at) return;
      if (pending.length > 0) {
        haptics.success();
        toast.success(`Đã lưu ${pending.length} ảnh giấy tờ khách hàng.`);
      }
      await finishRef.current();
    } catch (cause) {
      if (alive.current && token.current === at) {
        setError((cause as Error).message || 'Chưa tải được ảnh giấy tờ. Bấm thử lại hoặc tiếp tục không cần ảnh.');
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }, [api, customer.id, target]);

  useEffect(() => {
    alive.current = true;
    if (!started.current) {
      started.current = true;
      void runUpload();
    }
    return () => {
      alive.current = false;
    };
  }, [runUpload]);

  const content = (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView contentContainerStyle={{ padding: 18, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
        <Card style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800' }}>
            {busy ? 'Đang lưu ảnh giấy tờ khách hàng' : error ? 'Chưa tải hết ảnh giấy tờ' : 'Đã lưu ảnh giấy tờ'}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
            {customer.details.name} · #{customer.id} · {customer.storeName}
          </Text>
          {busy && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
              <ActivityIndicator size="small" color={theme.primary} />
              <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '700' }}>{progress}</Text>
            </View>
          )}
          {!!error && <InlineError message={error} />}
        </Card>

        {!busy && remaining.length > 0 && (
          <Card style={{ gap: 10 }}>
            <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
              Còn {remaining.length} ảnh chưa lưu
            </Text>
            <PhotoGrid>
              {remaining.map((row, idx) => (
                <PhotoGridCell key={row.id}>
                  <BillPhoto compact context="giấy tờ" source={{ uri: row.photo.uri }} label={`Ảnh ${idx + 1}`} caption={row.slot} />
                </PhotoGridCell>
              ))}
            </PhotoGrid>
          </Card>
        )}

        {!busy && (
          <View style={{ gap: 10 }}>
            {remaining.length > 0 && (
              <Button label="Thử tải lại ảnh chưa lưu" onPress={() => { void runUpload(); }} />
            )}
            <Button
              secondary
              label={remaining.length > 0 ? 'Tiếp tục không cần ảnh này' : 'Tiếp tục với hồ sơ đã lưu'}
              onPress={() => {
                docs.current.clear();
                void onComplete().catch((cause) => setError((cause as Error).message));
              }}
            />
            {remaining.length > 0 && (
              <Button secondary label="Quay lại biểu mẫu khách" onPress={onClose} />
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
  if (inline) return content;
  return <Modal animationType={reduced ? 'none' : 'fade'} onRequestClose={() => { if (!busy) onClose(); }} accessibilityViewIsModal>{content}</Modal>;
}
