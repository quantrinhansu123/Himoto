import { Platform, Text, View } from 'react-native';
import { Camera, ImagePlus, RotateCcw } from 'lucide-react-native';
import { useTheme } from '@/theme';
import type { useCustomerDocuments } from '@/hooks/use-customer-documents';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';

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
    <Card style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '700' }}>
          {license
            ? 'Ảnh GPLX · AI tự điền'
            : foreign
              ? 'Ảnh hộ chiếu / giấy tờ · AI tự điền'
              : 'Ảnh CCCD / giấy tờ · AI tự điền'}
        </Text>
        <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
          {license
            ? 'Chụp hoặc chọn ảnh giấy phép lái xe. Ảnh tự lưu cùng hồ sơ khi bấm Lưu khách hàng.'
            : 'Chọn nhiều ảnh CCCD/GPLX cùng lúc để AI tự điền hoặc chụp từng mặt. Ảnh tự lưu cùng hồ sơ.'}
        </Text>
      </View>

      <Button
        size="sm"
        secondary
        icon={<ImagePlus size={15} color={theme.text} />}
        label={license ? 'Chọn nhiều ảnh GPLX' : 'Chọn nhiều ảnh CCCD / GPLX (AI tự điền)'}
        disabled={locked}
        loading={documents.picking}
        onPress={() => {
          if (license) void documents.pick('driver_license', false, 'license');
          else void documents.pick('id_front', false, 'all');
        }}
      />

      {!!section.error && <InlineError message={section.error} />}
      {!!section.notice && (
        <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
          {section.notice}
        </Text>
      )}
      {section.reading && (
        <Button size="sm" secondary label="Bỏ qua đọc AI" onPress={() => documents.skip(license ? 'license' : 'id')} />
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
            <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
              {slot.label}
              {slotRows.length > 0 ? ` (${slotRows.length})` : ''}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {Platform.OS !== 'web' && (
                <Button
                  size="sm"
                  equalWidth
                  secondary
                  icon={<Camera size={14} color={theme.text} />}
                  label="Chụp ảnh"
                  disabled={locked}
                  onPress={() => {
                    void documents.pick(slot.key, true, false);
                  }}
                />
              )}
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<ImagePlus size={14} color={theme.text} />}
                label="Chọn ảnh"
                disabled={locked}
                onPress={() => {
                  void documents.pick(slot.key, false, false);
                }}
              />
            </View>
            {slotRows.length > 0 && (
              <PhotoGrid>
                {slotRows.map((row, index) => (
                  <PhotoGridCell key={row.id}>
                    <BillPhoto
                      compact
                      context="giấy tờ"
                      source={{ uri: row.photo.uri }}
                      label={`${slot.label} · ảnh ${index + 1}`}
                      caption={slotRows.length > 1 ? `Ảnh ${index + 1}` : slot.label}
                      onDelete={() => documents.remove(row.id)}
                      deleteDisabled={locked}
                    />
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            )}
            {slotRows.length > 0 && !section.reading && (
              <Button
                size="sm"
                secondary
                icon={<RotateCcw size={13} color={theme.text} />}
                label="Đọc lại AI ảnh này"
                disabled={locked}
                onPress={() => {
                  void documents.read([slotRows[0]], false);
                }}
              />
            )}
          </View>
        );
      })}
    </Card>
  );
}
