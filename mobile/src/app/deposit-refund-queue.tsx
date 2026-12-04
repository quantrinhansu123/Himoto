import { Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Button, Card } from '@/components/ui';
import { useTheme } from '@/theme';

export default function RetiredDepositRefundQueue() {
  const theme = useTheme();
  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background, padding: 20 }}>
      <Card style={{ gap: 12, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: '800' }}>
          Đã bỏ bước duyệt hoàn cọc
        </Text>
        <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
          Hệ thống không còn dùng hàng đợi duyệt hoàn cọc cũ. Vào trực tiếp hồ sơ trả xe của hợp đồng để bổ sung hoặc sửa phiếu chi hoàn cọc.
        </Text>
        <Button label="Mở danh sách hợp đồng" onPress={() => router.replace('/(tabs)/contracts')} />
        <Button secondary label="Quay lại" onPress={() => router.back()} />
      </Card>
    </SafeAreaView>
  );
}
