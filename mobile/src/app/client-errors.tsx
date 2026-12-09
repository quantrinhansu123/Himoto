import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react-native';
import { useSession } from '@/providers/session';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, SkeletonList, StateView, StatusBadge } from '@/components/ui';

const SOURCE_LABELS: Record<string, string> = {
  error_boundary: 'Lỗi màn hình',
  unhandled_js: 'Lỗi JS',
  unhandled_rejection: 'Lỗi bất đồng bộ',
  api_error: 'Lỗi API',
};

export default function ClientErrorsScreen() {
  const { api, session } = useSession();
  const theme = useTheme();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const isAdmin = session?.user.role === 'admin';

  const query = useQuery({
    queryKey: ['client-errors', session?.user.id],
    queryFn: ({ signal }) => api!.clientErrors(signal),
    enabled: !!api && isAdmin,
    retry: false,
  });

  const pullRefresh = usePullToRefresh(() => query.refetch());

  if (!isAdmin) {
    return (
      <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
        <StateView title="Chỉ dành cho Quản trị viên" message="Tài khoản hiện tại không có quyền xem nhật ký lỗi ứng dụng." />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 36,
          gap: 12,
          maxWidth: 760,
          width: '100%',
          alignSelf: 'center',
        }}
        refreshControl={
          <RefreshControl
            {...pullRefresh}
            tintColor={theme.primary}
          />
        }
      >
        <Card style={{ gap: 6, padding: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <AlertTriangle size={18} color={theme.primary} />
            <Text style={{ color: theme.text, fontSize: 16, fontWeight: '800', flex: 1 }}>
              Giám sát lỗi tự động từ ứng dụng
            </Text>
            {query.data && (
              <StatusBadge
                status={query.data.total > 0 ? 'overdue' : 'ready'}
                label={`${query.data.total} bản ghi`}
              />
            )}
          </View>
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            Tự động thu thập lỗi màn hình và ngoại lệ JS từ các thiết bị nhân viên (đã lọc bỏ token, mật khẩu, SĐT và CCCD).
          </Text>
        </Card>

        {query.isPending ? (
          <SkeletonList count={4} lines={2} />
        ) : query.error ? (
          <Card style={{ gap: 10 }}>
            <InlineError message={query.error.message} />
            <Button secondary size="sm" label="Tải lại" onPress={() => { void query.refetch(); }} />
          </Card>
        ) : !query.data?.rows.length ? (
          <StateView
            title="Chưa ghi nhận lỗi nào"
            message="Ứng dụng trên các thiết bị nhân viên đang hoạt động ổn định."
          />
        ) : (
          query.data.rows.map(row => {
            const expanded = expandedId === row.id;
            return (
              <Pressable
                key={row.id}
                accessibilityRole="button"
                onPress={() => setExpandedId(expanded ? null : row.id)}
              >
                <Card style={{ gap: 6, padding: 13 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <StatusBadge status="overdue" label={SOURCE_LABELS[row.source] || row.source} />
                    <Text style={{ color: theme.muted, fontSize: 12, flex: 1 }}>
                      {row.platform.toUpperCase()} · v{row.appVersion}
                      {row.deviceModel ? ` · ${row.deviceModel}` : ''}
                    </Text>
                    {expanded ? <ChevronUp size={16} color={theme.muted} /> : <ChevronDown size={16} color={theme.muted} />}
                  </View>
                  <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700', lineHeight: 20 }}>
                    {row.message}
                  </Text>
                  <Text style={{ color: theme.muted, fontSize: 12 }}>
                    {row.screen ? `Màn hình: ${row.screen} · ` : ''}
                    {row.userName || (row.userId ? `User #${row.userId}` : 'Khách')} ·{' '}
                    {new Date(row.createdAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
                  </Text>
                  {expanded && row.stack && (
                    <View
                      style={{
                        backgroundColor: theme.background,
                        borderRadius: 8,
                        padding: 10,
                        marginTop: 4,
                        borderWidth: 1,
                        borderColor: theme.border,
                      }}
                    >
                      <Text
                        selectable
                        style={{ color: theme.muted, fontSize: 11, fontFamily: 'monospace', lineHeight: 16 }}
                      >
                        {row.stack}
                      </Text>
                    </View>
                  )}
                </Card>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
