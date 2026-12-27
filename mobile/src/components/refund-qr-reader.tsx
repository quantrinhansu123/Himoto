import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { uuid } from 'expo';
import { Camera, ImagePlus } from 'lucide-react-native';
import { useSession } from '@/providers/session';
import { haptics } from '@/lib/haptics';
import { selectRecordMediaPhoto } from '@/lib/record-media-photo';
import { useTheme } from '@/theme';
import { Button, InlineError } from './ui';
import { toast } from './toast';

type RefundRecipientFields = { bank: string; recipientAccount: string; recipientName: string };

/**
 * 1-tap auto-uploading QR reader matching Web RefundQrUpload:
 * captures or picks a QR image, saves it straight to `return-{itemId}-document-2`,
 * and reads recipient bank/account/name via OCR in a single smooth action.
 */
export function RefundQrReader<T extends RefundRecipientFields>({
  id,
  itemId,
  value,
  onRead,
  onPendingChange,
}: {
  id: string;
  itemId: number;
  value: T;
  onRead: (
    fields: Partial<Record<'recipient_bank' | 'recipient_account' | 'recipient_name', string>>,
    before: T,
  ) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { api } = useSession();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const current = useRef(value);
  const latestRead = useRef(onRead);
  useLayoutEffect(() => {
    current.current = value;
    latestRead.current = onRead;
  }, [value, onRead]);
  const alive = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abortRef.current?.abort();
    };
  }, []);
  const pendingCallback = useRef(onPendingChange);
  useLayoutEffect(() => {
    pendingCallback.current = onPendingChange;
  }, [onPendingChange]);
  useEffect(() => {
    pendingCallback.current(busy);
  }, [busy]);
  useEffect(() => () => pendingCallback.current(false), []);

  async function pickQr(camera: boolean) {
    if (!api || busy) return;
    const at = ++epoch.current;
    const before = { ...current.current };
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError('');
    setNotice('Đang chuẩn bị & đọc ảnh QR…');
    let photo: Awaited<ReturnType<typeof selectRecordMediaPhoto>> = null;
    try {
      photo = await selectRecordMediaPhoto(camera, controller.signal);
      if (!photo || !alive.current || epoch.current !== at) return;
      const bytes = await photo.bytes();
      if (!alive.current || epoch.current !== at) return;
      const target = { entity: 'contracts' as const, id: Number(id), kind: 'return' as const, referenceId: itemId };
      const slot = `return-${itemId}-document-2`;
      let uploadSlot = await api.mediaSlotInfo(target, slot, controller.signal);
      if (!alive.current || epoch.current !== at) return;
      while (uploadSlot.photo && uploadSlot.nextSlot) {
        uploadSlot = await api.mediaSlotInfo(target, uploadSlot.nextSlot, controller.signal);
      }
      let uploaded = false;
      if (uploadSlot.target.canWrite !== false) {
        await api.uploadRecordMedia(
          uploadSlot.target,
          uploadSlot.slot,
          uploadSlot.photo?.revision ?? null,
          bytes,
          uuid.v4().toLowerCase(),
        );
        uploaded = true;
      }
      if (!alive.current || epoch.current !== at) return;
      setNotice('Đã lưu ảnh QR. Đang đọc thông tin người nhận…');
      // Avoid resending full JPEG bytes over cellular: read OCR from the already-saved slot on the server.
      const ocrResult = await (uploaded
        ? api.refundQrFromSlot(id, uploadSlot.slot, controller.signal).catch(async () => api.refundQr(id, bytes, false, controller.signal))
        : api.refundQr(id, bytes, false, controller.signal)
      ).catch((cause) => ({ error: cause as Error }));
      if (!alive.current || epoch.current !== at) return;
      if ('error' in ocrResult) {
        setNotice('Đã lưu ảnh QR. Chưa đọc tự động được thông tin — nhập tay các ô bên dưới.');
      } else {
        latestRead.current(ocrResult.fields, before);
        haptics.success();
        toast.success('Đã lưu & đọc ảnh QR hoàn tiền.');
        setNotice(
          ['Đã lưu & đọc ảnh QR. Kiểm tra lại thông tin tài khoản bên dưới.', ...ocrResult.warnings].join('\n'),
        );
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && epoch.current === at) {
        setError((cause as Error).message || 'Chưa tải được ảnh QR.');
      }
    } finally {
      photo?.dispose();
      if (alive.current && epoch.current === at) setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
        Ảnh QR / tài khoản nhận hoàn
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {Platform.OS !== 'web' && (
          <Button
            size="sm"
            equalWidth
            secondary
            icon={<Camera size={14} color={theme.text} />}
            label="Chụp ảnh QR"
            disabled={busy}
            loading={busy}
            onPress={() => { void pickQr(true); }}
          />
        )}
        <Button
          size="sm"
          equalWidth
          secondary
          icon={<ImagePlus size={14} color={theme.text} />}
          label="Tải ảnh QR để tự điền"
          disabled={busy}
          loading={busy && Platform.OS === 'web'}
          onPress={() => { void pickQr(false); }}
        />
      </View>
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
          {notice}
        </Text>
      )}
      {!!error && <InlineError message={error} />}
    </View>
  );
}
