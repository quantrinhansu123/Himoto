import { useRef, useState } from 'react';
import { Modal, Platform, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '@/theme';
import { printFailure } from '@/lib/print-feedback';
import { PrintPaper } from './print-paper';
import { Button, InlineError, StateView } from './ui';

export function BatteryPrintDialog({ code, html, loading, error, onClose, onRetry }: {
  code?: string;
  html?: string;
  loading?: boolean;
  error?: string;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const theme = useTheme();
  const running = useRef(false);
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState('');
  async function print() {
    if (!html || running.current) return;
    running.current = true;
    setPrinting(true);
    setPrintError('');
    try {
      const Print = await import('expo-print');
      await Print.printAsync({ html, width: 595.28, height: 841.89, orientation: Print.Orientation.portrait });
    } catch (cause) {
      setPrintError(printFailure(cause, 'print').error);
    } finally {
      running.current = false;
      setPrinting(false);
    }
  }
  return <Modal visible animationType="slide" onRequestClose={() => { if (!printing) onClose(); }}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <View style={{ padding: 14, gap: 4, borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: theme.surface }}>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>Xem trước hợp đồng thuê pin</Text>
        <Text style={{ color: theme.muted }}>{code || 'Chưa lưu'} · A4 dọc</Text>
      </View>
      <View style={{ flex: 1 }}>
        {html ? <PrintPaper html={html} /> : <StateView title={loading ? 'Đang tạo mẫu giấy' : 'Chưa tạo được mẫu giấy'}
          loading={loading} message={error} retry={onRetry} />}
      </View>
      {!!printError && <InlineError message={printError} />}
      <View style={{ padding: 12, flexDirection: 'row', justifyContent: 'flex-end', gap: 8, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.surface }}>
        <Button size="sm" secondary label="Đóng xem trước" disabled={printing} onPress={onClose} />
        {Platform.OS !== 'web' && <Button size="sm" label="In hợp đồng" loading={printing} disabled={!html} onPress={() => void print()} />}
      </View>
    </SafeAreaView>
  </Modal>;
}
