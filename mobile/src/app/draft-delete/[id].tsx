import { useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { useSession } from '@/providers/session';
import { useDraftDeleteWrite } from '@/hooks/use-draft-delete-write';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from '@/components/ui';
import { ConfirmEdit } from '@/components/editor-sheet';
export default function DraftDeleteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>(), { api, session } = useSession();
  if (!api || !session || !/^[1-9]\d{0,14}$/.test(id) || !session.user.permissions.includes('contracts.read') || !session.user.permissions.includes('contracts.draft')) return <StateView title="Không mở được ẩn bản nháp" />;
  return <DraftDeleteView key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${id}`} id={id} />;
}
function DraftDeleteView({ id }: { id: string }) {
  const write = useDraftDeleteWrite(id), theme = useTheme(), [confirm, setConfirm] = useState(false);
  const disablePrevention = usePreventRemove(write.busy, () => {}), p = write.query.data?.profile, text = { color: theme.text, fontSize: 16, lineHeight: 24 }, muted = { color: theme.muted, fontSize: 14, lineHeight: 22 };
  return <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: theme.background }}><Stack.Screen options={{ title: 'Ẩn bản nháp' }} /><ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
    {!!write.error && <InlineError message={write.error} />}{!!write.notice && <Text style={muted}>{write.notice}</Text>}
    {write.query.isPending && <StateView title="Đang kiểm tra bản nháp" loading />}{write.query.isError && <StateView title="Chưa kiểm tra được bản nháp" message={(write.query.error as Error).message} retry={() => void write.query.refetch()} />}
    {write.key ? <Card style={{ gap: 12 }}><Text selectable style={muted}>Mã lần ẩn: {write.key}</Text>{write.proof ? <><Text accessibilityRole="header" style={{ ...text, fontSize: 21, fontWeight: '700' }}>Đã ẩn bản nháp #{write.proof.receipt.id}</Text><Text style={text}>Phiên bản lần ẩn: {write.proof.receipt.revision}</Text><Text style={muted}>Bản nháp đã được ẩn khỏi danh sách và giữ lại để đối chiếu. Bản đang soạn trên thiết bị vẫn cần xử lý riêng.</Text><Button label="Đã xem kết quả, về danh sách hợp đồng" loading={write.busy} onPress={() => void write.acknowledge(disablePrevention)} /></> : <Button label="Đối chiếu kết quả ẩn bản nháp" loading={write.busy} onPress={() => void write.resolve()} />}</Card> : p && <Card style={{ gap: 14 }}><Text accessibilityRole="header" style={{ ...text, fontSize: 22, fontWeight: '700' }}>{p.code}</Text><Text style={muted}>Mã hồ sơ #{p.id} · Phiên bản {p.revision}</Text><Text style={text}>Bản nháp chưa phát hành, chưa có phiếu thu/chi hoặc lịch sử xe sẽ được ẩn khỏi danh sách. Hệ thống giữ nội dung bản nháp để đối chiếu. Bản đang soạn và ảnh chưa gửi trên thiết bị được giữ riêng.</Text><Text style={muted}>Nháp có số hợp đồng, đã phát hành, có phiếu hoặc bất kỳ lịch sử dòng xe sẽ bị chặn ẩn.</Text>{p.blockedReason && <InlineError message={p.blockedReason} />}<Button label="Kiểm tra và ẩn bản nháp" disabled={!p.canDelete || write.busy || write.query.isFetching} onPress={() => setConfirm(true)} /><Button secondary label="Tải lại tình trạng bản nháp" disabled={write.busy || write.query.isFetching} onPress={() => void write.query.refetch()} /></Card>}
  </ScrollView>{confirm && p && <ConfirmEdit title="Ẩn bản nháp?" message={`${p.code} · Hồ sơ #${p.id}\n\nBản nháp chưa phát hành, chưa có phiếu thu/chi hoặc lịch sử xe sẽ được ẩn khỏi danh sách. Hệ thống giữ nội dung bản nháp để đối chiếu và lưu người thao tác cùng thời điểm ẩn.`} confirmLabel="Ẩn bản nháp" busy={write.busy} onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void write.save({ revision: p.revision }, disablePrevention); }} />}</SafeAreaView>;
}
