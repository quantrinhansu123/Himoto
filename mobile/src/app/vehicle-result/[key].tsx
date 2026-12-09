import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "@/providers/session";
import { pendingWrites } from "@/lib/pending-writes";
import { useTheme } from "@/theme";
import { Button, Card, InlineError, KeyValueRow, StateView, StatusBadge } from "@/components/ui";
import { ConfirmEdit } from "@/components/editor-sheet";
import { VehicleProfileCard } from "@/components/vehicle-profile-card";
import {RecordPhotoBatch} from '@/components/record-photo-batch';
import {bindStagedPhotos,completeStagedPhotos} from '@/lib/staged-photo-work';
function VehicleResult({ requestKey,savePhotos }: { requestKey: string;savePhotos:boolean }) {
  const { api, session } = useSession(), theme = useTheme(), alive = useRef(true);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [photosPending, setPhotosPending] = useState(true);
  const [exitAction, setExitAction] = useState<(() => void) | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const allowed = /^[0-9a-f-]{36}$/.test(requestKey) && session!.user.permissions.includes("vehicles.read");
  const query = useQuery({ queryKey: ["vehicle-result", session!.user.id, requestKey], queryFn: async({ signal }) => {const result=await api!.vehicleResult(requestKey, signal);const photoBatchId=result.operation==='vehicle.create'?await bindStagedPhotos({origin:api!.origin,userId:session!.user.id,storeId:session!.user.allStores?null:session!.user.storeId,allStores:session!.user.allStores},result.receipt.id,requestKey):null;return{...result,photoBatchId};}, enabled: allowed });
  const disableExitGuard = usePreventRemove(
    Boolean(query.data?.photoBatchId && photosPending) || busy,
    ({ repeat }) => setExitAction(() => repeat),
  );
  if (!allowed) return <StateView title="Không mở được xác nhận lưu xe" />;
  if (query.isPending) return <StateView title="Đang đối chiếu kết quả lưu xe" loading />;
  if (query.isError) return <StateView title="Chưa tải được xác nhận lưu xe" message={query.error.message} retry={() => { void query.refetch(); }} />;
  const result = query.data;
  async function acknowledge() {
    if (!api || !session || busy) return;
    setBusy(true); setError("");
    try {
      const scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores };
      // Use the original create destination from the actor's exact ledger entry;
      // never complete a similarly named create in the current/different scope.
      const owner = await pendingWrites.entryScope(scope, result.operation, requestKey);
      if(result.operation==='vehicle.create')await completeStagedPhotos(scope,result.receipt.id,requestKey);
      if (!alive.current) return;
      if (owner) await pendingWrites.complete(owner, result.operation, requestKey);
      if (alive.current) {
        disableExitGuard();
        router.replace({ pathname: "/vehicle/[id]", params: { id: String(result.receipt.id) } });
      }
    } catch (cause) { if (alive.current) setError((cause as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  return <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 12, width: "100%", maxWidth: 760, alignSelf: "center" }}>
      <Card style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Text accessibilityRole="header" style={{ color: theme.success, fontSize: 20, fontWeight: "800", flexShrink: 1 }}>Đã lưu xe #{result.receipt.id}</Text>
          <StatusBadge label={result.operation === "vehicle.create" ? "Thêm xe" : "Sửa hồ sơ xe"} tone="success" />
        </View>
        <KeyValueRow label="Phiên bản xác nhận" value={String(result.receipt.revision)} />
        <Text selectable style={{ color: theme.muted, fontSize: 12 }}>Mã yêu cầu: {requestKey}</Text>
        <Text style={{ color: theme.muted, fontSize: 13 }}>Thông tin xe hiện tại{result.current.revision !== result.receipt.revision ? " đã thay đổi sau lần lưu này" : ""}.</Text>
      </Card>
      <VehicleProfileCard profile={result.current} />
      {result.photoBatchId&&<RecordPhotoBatch target={{entity:'vehicles',id:result.receipt.id,kind:'vehicle',referenceId:result.receipt.id}} slot="registration-front" queueId={result.photoBatchId} autoSave={savePhotos} showTelegram={false} onPendingChange={setPhotosPending}/>}
      {!!error && <InlineError message={error} />}
      <Button label="Đã kiểm tra xác nhận lưu xe" disabled={!!result.photoBatchId&&photosPending} loading={busy} onPress={() => { void acknowledge(); }} />
    </ScrollView>
    {exitAction && (
      <ConfirmEdit
        title={busy ? "Đang hoàn tất xác nhận" : "Ảnh giấy tờ xe chưa lưu xong"}
        message={busy ? "Vui lòng chờ hệ thống hoàn tất xác nhận." : "Ảnh đã chọn cho xe mới chưa được tải lên máy chủ. Nếu rời đi ngay, hãy mở lại từ Tài khoản để tải tiếp."}
        confirmLabel="Vẫn rời trang"
        busy={busy}
        onCancel={() => setExitAction(null)}
        onConfirm={() => {
          const repeat = exitAction;
          disableExitGuard();
          setExitAction(null);
          repeat?.();
        }}
      />
    )}
  </SafeAreaView>;
}
export default function VehicleResultRoute() {
  const { key,savePhotos } = useLocalSearchParams<{ key: string;savePhotos?:string }>(), { api, session } = useSession();
  if (!api || !session) return <StateView title="Đăng nhập để đối chiếu" />;
  return <VehicleResult key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(",")}`} requestKey={key} savePhotos={savePhotos==='1'} />;
}
