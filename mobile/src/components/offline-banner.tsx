import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { CloudOff, RefreshCw, TriangleAlert } from 'lucide-react-native';
import { useOffline } from '@/hooks/use-offline';
import { activeWork } from '@/lib/active-work';
import { useSession } from '@/providers/session';
import { dateTime, useTheme } from '@/theme';

export function OfflineBanner() {
  const theme = useTheme(), state = useOffline(), { session } = useSession();
  const [uploads, setUploads] = useState(() => activeWork.get().uploads);
  useEffect(() => activeWork.subscribe(() => setUploads(activeWork.get().uploads)), []);
  if (!session || (state.connected && !state.verifying && !state.pending && !state.cachedAt && !state.error)) return null;
  const Icon = state.conflicts || state.error ? TriangleAlert : state.connected ? RefreshCw : CloudOff;
  const title = !state.connected
    ? (uploads > 0 ? 'Đang mất mạng · Giữ ảnh chờ tải lại' : 'Đang ngoại tuyến')
    : state.conflicts ? `${state.conflicts} thao tác cần đối chiếu`
      : state.pending ? `${state.pending} thao tác chờ xác nhận`
        : state.error ? 'Lưu offline cần kiểm tra'
          : state.verifying ? 'Đang cập nhật dữ liệu'
            : 'Đang xem dữ liệu tạm trên máy';
  const subtitle = state.error || (!state.connected
    ? 'Bản đang nhập và ảnh đã chọn vẫn được giữ trên máy. Khi có mạng trở lại sẽ tiếp tục.'
    : state.cachedAt ? `Cập nhật lúc ${dateTime(new Date(state.cachedAt).toISOString())}. Kiểm tra riêng trạng thái ảnh và phiếu.`
      : state.syncing ? 'Đang đồng bộ với máy chủ' : 'Chạm để xem trạng thái đồng bộ');
  return <SafeAreaView edges={['top']} style={{ backgroundColor: theme.surface }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}. ${subtitle}. Mở trạng thái đồng bộ`} onPress={() => router.navigate('/offline-sync')}
      style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 10, minHeight: 56, opacity: pressed ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderColor: theme.border })}>
      <Icon size={22} color={theme.warning} accessible={false}/>
      <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
        <Text style={{ color: theme.text, fontWeight: '700', fontSize: 14 }}>{title}</Text>
        <Text style={{ color: theme.muted, fontSize: 12, lineHeight: 18 }}>{subtitle}</Text>
      </View>
    </Pressable>
  </SafeAreaView>;
}
