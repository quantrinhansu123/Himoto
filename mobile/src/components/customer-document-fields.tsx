import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { Camera, ImagePlus, RotateCcw, Trash2 } from 'lucide-react-native';
import { useTheme } from '@/theme';
import type { useCustomerDocuments } from '@/hooks/use-customer-documents';
import { Button, Card, InlineError } from './ui';
import { BillPhoto } from './bill-photo';
import { ConfirmEdit } from './editor-sheet';

export function CustomerDocumentFields({
  documents,
  disabled,
  license = false,
  foreign = false,
}: {
  documents: ReturnType<typeof useCustomerDocuments>;
  disabled: boolean;
  license?: boolean;
  foreign?: boolean;
}) {
  const theme = useTheme();
  const [removing, setRemoving] = useState<string | null>(null);
  const locked = disabled || documents.picking;
  const section = license ? documents.sections.license : documents.sections.id;
  const slots = license
    ? [{ key: 'driver_license', label: 'Giấy phép lái xe' }]
    : foreign
      ? [
          { key: 'id_front', label: 'Trang hộ chiếu / giấy tờ' },
          { key: 'id_back', label: 'Trang bổ sung (nếu có)' },
        ]
      : [
          { key: 'id_front', label: 'CCCD mặt trước' },
          { key: 'id_back', label: 'CCCD mặt sau' },
        ];

  return (
    <View style={{ gap: 12 }}>
      {!license && (
        <Card style={{ gap: 10 }}>
          <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
            Chọn ảnh CCCD, hộ chiếu hoặc GPLX của cùng một khách. AI đọc tối đa 3 ảnh đầu để tự điền; kiểm tra lại thông tin trước khi lưu. Địa chỉ hiện tại nhập bằng tay.
          </Text>
          <Button
            size="sm"
            secondary
            icon={<ImagePlus size={16} color={theme.text} />}
            label="Chọn ảnh · AI đọc giấy tờ"
            disabled={locked || documents.reading}
            loading={documents.picking}
            onPress={() => {
              void documents.pick('id_front', false, 'all');
            }}
          />
          {!!section.error && <InlineError message={section.error} />}
          {!!section.notice && (
            <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
              {section.notice}
            </Text>
          )}
          {section.reading && (
            <Button size="sm" secondary label="Bỏ qua đọc giấy tờ" onPress={() => documents.skip('id')} />
          )}
        </Card>
      )}

      <Card style={{ gap: 12 }}>
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '700' }}>
            {license
              ? 'Chụp GPLX · Tự điền bằng AI'
              : foreign
                ? 'Chụp hộ chiếu · Tự điền bằng AI'
                : 'Chụp CCCD · Tự điền bằng AI'}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            {license
              ? 'Chụp hoặc chọn nhiều ảnh giấy phép lái xe để AI tự điền số và ngày cấp.'
              : 'Chọn nhiều ảnh từ thư viện hoặc chụp từng mặt. Ảnh sẽ được lưu cùng hồ sơ khách hàng.'}
          </Text>
        </View>

        <Button
          size="sm"
          secondary
          icon={<ImagePlus size={15} color={theme.text} />}
          label="Chọn nhiều ảnh"
          disabled={locked || documents.reading}
          onPress={() => {
            if (license) void documents.pick('driver_license', false, false);
            else void documents.pick('id_front', false, 'cccd');
          }}
        />

        {license && (
          <>
            {!!section.error && <InlineError message={section.error} />}
            {!!section.notice && (
              <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                {section.notice}
              </Text>
            )}
            {section.reading && (
              <Button size="sm" secondary label="Bỏ qua đọc giấy tờ" onPress={() => documents.skip('license')} />
            )}
          </>
        )}

        {slots.map((slot) => {
          const slotRows = documents.photos.filter(
            (row) => row.slot === slot.key || row.slot.startsWith(`${slot.key}-extra-`),
          );
          return (
            <View
              key={slot.key}
              style={{
                gap: 8,
                paddingTop: 8,
                borderTopWidth: 1,
                borderTopColor: theme.border,
              }}
            >
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                {slot.label}
                {slotRows.length > 0 ? ` (${slotRows.length})` : ''}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {Platform.OS !== 'web' && (
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    icon={<Camera size={15} color={theme.text} />}
                    label="Chụp ảnh"
                    disabled={locked || documents.reading}
                    onPress={() => {
                      void documents.pick(slot.key, true);
                    }}
                  />
                )}
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<ImagePlus size={15} color={theme.text} />}
                  label="Chọn ảnh"
                  disabled={locked || documents.reading}
                  onPress={() => {
                    void documents.pick(slot.key, false);
                  }}
                />
              </View>
              {slotRows.map((row, index) => (
                <View
                  key={row.id}
                  style={{
                    gap: 8,
                    padding: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  }}
                >
                  <BillPhoto
                    context="giấy tờ"
                    source={{ uri: row.photo.uri }}
                    label={`${slot.label} · ảnh ${index + 1}`}
                  />
                  <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                    {slot.label} · ảnh {index + 1} · {row.photo.width} × {row.photo.height} ·{' '}
                    {Math.ceil(row.photo.size / 1024)} KB
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      icon={<RotateCcw size={14} color={theme.text} />}
                      label="Đọc lại ảnh"
                      disabled={locked || documents.reading}
                      onPress={() => {
                        void documents.read([row]);
                      }}
                    />
                    <Button
                      size="sm"
                      equalWidth
                      secondary
                      danger
                      icon={<Trash2 size={14} color={theme.danger} />}
                      label="Bỏ ảnh"
                      disabled={locked || documents.reading}
                      onPress={() => setRemoving(row.id)}
                    />
                  </View>
                </View>
              ))}
            </View>
          );
        })}
      </Card>

      {removing && (
        <ConfirmEdit
          title="Bỏ ảnh đang chọn?"
          message="Ảnh này sẽ không được gắn vào hồ sơ. Ảnh gốc trên thiết bị được giữ nguyên."
          confirmLabel="Bỏ ảnh này"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            documents.remove(removing);
            setRemoving(null);
          }}
        />
      )}
    </View>
  );
}
