import { useState } from 'react';
import { Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { uuid } from 'expo';
import { Trash2 } from 'lucide-react-native';
import { isMobileMediaSlot, type MobileMediaIdentity, type MobileMediaPhoto } from '../../../shared/mobile-record-media';
import type { ContractTelegramAttachment } from '../../../shared/contract-telegram';
import { useSession } from '@/providers/session';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { RecordVideoPlayer } from './record-video-player';
import { ConfirmEdit } from './editor-sheet';
import { toast } from './toast';

function targetForSlot(id: number, slot: string): MobileMediaIdentity | null {
  const match = /^(renewal-receipt|renewal|battery-swap|vehicle-swap|return|plate)-([1-9]\d{0,14})(?:-|$)/.exec(slot);
  const kinds = {
    'renewal-receipt': 'renewal_receipt',
    renewal: 'renewal',
    'battery-swap': 'battery_swap',
    'vehicle-swap': 'swap',
    return: 'return',
    plate: 'plate',
  } as const;
  const target: MobileMediaIdentity = {
    entity: 'contracts',
    id,
    kind: match ? kinds[match[1] as keyof typeof kinds] : 'rental',
    referenceId: match ? Number(match[2]) : id,
  };
  return isMobileMediaSlot(target, slot) ? target : null;
}

export function TelegramAttachments({
  id,
  attachments,
  version,
  disabled,
  onDeleted,
}: {
  id: number;
  attachments: ContractTelegramAttachment[];
  version: string;
  disabled: boolean;
  onDeleted?: () => void;
}) {
  const { api } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [deleteItem, setDeleteItem] = useState<{ target: MobileMediaIdentity; attachment: ContractTelegramAttachment } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const images = attachments.filter((a) => !(a.mime_type === 'video/mp4' && /-video-[1-3]$/.test(a.slot)));
  const videos = attachments.filter((a) => a.mime_type === 'video/mp4' && /-video-[1-3]$/.test(a.slot));

  async function confirmDelete() {
    if (!api || !deleteItem || deleting) return;
    const item = deleteItem;
    setDeleteItem(null);
    setDeleting(true);
    setDeleteError('');
    try {
      const info = await api.mediaSlotInfo(item.target, item.attachment.slot);
      if (info.photo) {
        await api.deleteRecordMedia(info, uuid.v4().toLowerCase());
      }
      haptics.success();
      toast.success('Đã xóa tệp khỏi danh sách gửi.');
      void cache.invalidateQueries({ queryKey: ['record-media'] });
      void cache.invalidateQueries({ queryKey: ['telegram'] });
      onDeleted?.();
    } catch (cause) {
      setDeleteError((cause as Error).message || 'Chưa xóa được tệp.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      {!!deleteError && <InlineError message={deleteError} />}
      {!attachments.length && (
        <Text style={{ color: theme.muted, fontSize: 13.5 }}>Giao dịch chưa có ảnh hoặc video đã lưu.</Text>
      )}
      {images.length > 0 && (
        <PhotoGrid>
          {images.map((photo) => (
            <PhotoGridCell key={`${photo.slot}:${version}`}>
              <ImageAttachmentTile
                target={targetForSlot(id, photo.slot)}
                attachment={photo}
                disabled={disabled || deleting}
                onRequestDelete={(target) => setDeleteItem({ target, attachment: photo })}
              />
            </PhotoGridCell>
          ))}
        </PhotoGrid>
      )}
      {videos.map((vid) => (
        <VideoAttachmentCard
          key={`${vid.slot}:${version}`}
          target={targetForSlot(id, vid.slot)}
          attachment={vid}
          disabled={disabled || deleting}
          onRequestDelete={(target) => setDeleteItem({ target, attachment: vid })}
        />
      ))}
      {deleteItem && (
        <ConfirmEdit
          title="Xóa tệp trước khi gửi Telegram?"
          message={`Xóa "${deleteItem.attachment.label}" khỏi hồ sơ hợp đồng?`}
          confirmLabel="Xóa tệp"
          busy={deleting}
          onCancel={() => setDeleteItem(null)}
          onConfirm={() => { void confirmDelete(); }}
        />
      )}
    </View>
  );
}

function ImageAttachmentTile({
  target,
  attachment,
  disabled,
  onRequestDelete,
}: {
  target: MobileMediaIdentity | null;
  attachment: ContractTelegramAttachment;
  disabled: boolean;
  onRequestDelete: (target: MobileMediaIdentity) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const { slot, label } = attachment;
  const directPhoto: MobileMediaPhoto | null = target && attachment.revision ? {
    slot,
    label,
    revision: attachment.revision,
    mimeType: attachment.mime_type,
    bytes: attachment.bytes ?? null,
    updatedAt: attachment.updated_at || new Date(0).toISOString(),
    kind: ['image/jpeg', 'image/png', 'image/webp'].includes(attachment.mime_type) && !/-video-[1-3]$/.test(slot) ? 'image' : 'unknown',
    readable: attachment.readable !== false,
    blockedReason: attachment.blocked_reason ?? null,
  } : null;
  const query = useQuery({
    queryKey: ['record-media', 'telegram-attachment', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, target, slot],
    queryFn: ({ signal }) => api!.mediaSlotInfo(target!, slot, signal),
    enabled: !!target && !directPhoto,
    retry: false,
    gcTime: 0,
  });
  const info = query.data;
  const photo = directPhoto ?? info?.photo;
  const mediaTarget = directPhoto ? target : info?.target;

  if (!target || (!directPhoto && query.isError)) {
    return (
      <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, aspectRatio: 1, justifyContent: 'center' }}>
        <Text style={{ color: theme.muted, fontSize: 11, textAlign: 'center' }} numberOfLines={3}>
          {query.error?.message || label}
        </Text>
      </View>
    );
  }
  if (!directPhoto && !info) {
    return (
      <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, aspectRatio: 1, justifyContent: 'center' }}>
        <Text style={{ color: theme.muted, fontSize: 11, textAlign: 'center' }}>Đang tải…</Text>
      </View>
    );
  }
  if (!photo?.readable || !mediaTarget || photo.kind !== 'image') {
    return (
      <View style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, aspectRatio: 1, justifyContent: 'center' }}>
        <Text style={{ color: theme.muted, fontSize: 11, textAlign: 'center' }} numberOfLines={3}>
          {photo?.blockedReason || label}
        </Text>
      </View>
    );
  }
  return (
    <BillPhoto
      compact
      previewSource={api!.recordMediaImageSource(mediaTarget, photo, true)}
      source={api!.recordMediaImageSource(mediaTarget, photo)}
      label={label}
      caption={label}
      context="gửi Telegram"
      onDelete={() => onRequestDelete(target)}
      deleteDisabled={disabled}
    />
  );
}

function VideoAttachmentCard({
  target,
  attachment,
  disabled,
  onRequestDelete,
}: {
  target: MobileMediaIdentity | null;
  attachment: ContractTelegramAttachment;
  disabled: boolean;
  onRequestDelete: (target: MobileMediaIdentity) => void;
}) {
  const { api } = useSession();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const { slot, label } = attachment;
  const photo: MobileMediaPhoto | null = target && attachment.revision ? {
    slot,
    label,
    revision: attachment.revision,
    mimeType: attachment.mime_type,
    bytes: attachment.bytes ?? null,
    updatedAt: attachment.updated_at || new Date(0).toISOString(),
    kind: 'video',
    readable: attachment.readable !== false,
    blockedReason: attachment.blocked_reason ?? null,
  } : null;

  return (
    <Card style={{ gap: 8 }}>
      <Text style={{ color: theme.text, fontWeight: '700', fontSize: 14 }}>
        {label}{attachment.bytes ? ` · ${(attachment.bytes / (1024 * 1024)).toFixed(1)} MB` : ''}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {photo?.readable && target && (
          <Button size="sm" equalWidth secondary label={open ? 'Ẩn video' : 'Xem video'} onPress={() => setOpen((v) => !v)} />
        )}
        {target && (
          <Button
            size="sm"
            equalWidth
            secondary
            danger
            icon={<Trash2 size={13} color={theme.danger} />}
            label="Xóa video"
            disabled={disabled}
            onPress={() => onRequestDelete(target)}
          />
        )}
      </View>
      {open && photo?.readable && target && (
        <RecordVideoPlayer source={api!.recordVideoSource(target, photo)} label={label} />
      )}
    </Card>
  );
}
