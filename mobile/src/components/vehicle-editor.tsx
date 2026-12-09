import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Text, View, type ScrollViewInstance, type TextInputInstance } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Check } from "lucide-react-native";
import type { MobileVehicleInput, MobileVehicleOptions, MobileVehicleProfile } from "../../../shared/mobile-vehicles";
import { useSession } from "@/providers/session";
import { useVehicleProfileWrite } from "@/hooks/use-vehicle-profile-write";
import { useTheme } from "@/theme";
import { VEHICLE_PROFILE_FIELDS } from "../../../shared/vehicle-profile-fields";
import { Button, Card, InlineError, StateView } from "./ui";
import { ChoiceField, FormField } from "./form-fields";
import { ConfirmEdit } from "./editor-sheet";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { VehicleRegistrationOcr } from "./vehicle-registration-ocr";
import { isAdminAccount } from "../../../shared/mobile-managed-accounts";

type Form = { [K in keyof Omit<MobileVehicleInput, "revision">]-?: string };
const fields = VEHICLE_PROFILE_FIELDS;
const MONEY_FIELDS = new Set<keyof Form>(["daily_price", "cost_price"]);
const groupThousands = (value: string) => value.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const displayValue = (key: keyof Form, value: string) => {
  if (!MONEY_FIELDS.has(key) || !value.trim()) return value;
  const amount = Number(value);
  return Number.isFinite(amount) ? groupThousands(String(Math.trunc(amount))) : value;
};

function initialForm(profile: MobileVehicleProfile | null, store: string, options: MobileVehicleOptions): Form {
  const row = profile?.values;
  return {
    name: row?.name || "",
    license: row?.license || "",
    brand: row?.brand || "honda",
    type: row?.type || options.types[0].value,
    year: row?.year == null ? "" : String(row.year),
    store_id: row ? String(row.store_id) : store === "all" ? "" : store,
    status: row?.status || "ready",
    color: row?.color || "",
    chassis: row?.chassis || "",
    engine: row?.engine || "",
    odometer: row?.odometer == null ? "" : String(row.odometer),
    daily_price: row?.daily_price == null ? "" : String(row.daily_price),
    cost_price: row?.cost_price == null ? "" : String(row.cost_price),
    note: "",
  };
}

function VehicleForm({
  profile,
  options,
  store,
}: {
  profile: MobileVehicleProfile | null;
  options: MobileVehicleOptions;
  store: string;
}) {
  const { session } = useSession();
  const theme = useTheme();
  const [initial] = useState(() => initialForm(profile, store, options));
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [photosBusy, setPhotosBusy] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const inputs = useRef<Partial<Record<keyof Form, TextInputInstance | null>>>({});
  const dirty = Object.keys(form).some((key) => form[key as keyof Form] !== initial[key as keyof Form]);
  const write = useVehicleProfileWrite(profile ? String(profile.id) : null, dirty);
  const change = (key: keyof Form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };
  const stores = options.stores.map((row) => ({ value: String(row.id), label: row.name }));
  if (profile && !stores.some((row) => row.value === form.store_id)) {
    stores.unshift({ value: form.store_id, label: profile.storeName || `Cơ sở #${form.store_id}` });
  }
  const locked = write.busy || write.pending || write.checking || photosBusy;
  const storeLocked = locked || profile?.hasOpenContract || profile?.inTransit;

  function buildInput(): MobileVehicleInput {
    const { daily_price, cost_price, ...rest } = form;
    return {
      ...rest,
      year: Number(form.year),
      store_id: Number(form.store_id),
      odometer: form.odometer === "" ? null : Number(form.odometer),
      ...(!profile || profile.values.daily_price !== undefined || daily_price !== initial.daily_price
        ? { daily_price: daily_price === "" ? null : Number(daily_price) }
        : {}),
      ...(!profile || profile.values.cost_price !== undefined || cost_price !== initial.cost_price
        ? { cost_price: cost_price === "" ? null : Number(cost_price) }
        : {}),
      ...(profile ? { revision: profile.revision } : {}),
    };
  }

  function submit() {
    const next: typeof errors = {};
    for (const field of fields) {
      if (field.required && !form[field.key].trim()) {
        next[field.key] = `Vui lòng nhập ${field.label.toLowerCase()}.`;
      }
    }
    if (
      form.year.trim() &&
      (!Number.isSafeInteger(Number(form.year)) ||
        Number(form.year) < 1980 ||
        Number(form.year) > new Date().getFullYear() + 1)
    ) {
      next.year = "Năm sản xuất không hợp lệ.";
    }
    if (form.odometer.trim() && (!Number.isSafeInteger(Number(form.odometer)) || Number(form.odometer) < 0)) {
      next.odometer = "Nhập một số nguyên không âm.";
    }
    for (const key of ["daily_price", "cost_price"] as const) {
      if (form[key].trim() && (!/^\d+$/.test(form[key]) || !Number.isSafeInteger(Number(form[key])))) {
        next[key] = "Nhập số tiền nguyên không âm hợp lệ.";
      }
    }
    if (!form.store_id) next.store_id = "Chọn cơ sở cho xe.";
    if (!options.types.some((row) => row.value === form.type)) next.type = "Chọn loại xe hợp lệ.";
    if (!options.statuses.some((row) => row.value === form.status)) next.status = "Chọn trạng thái xe hợp lệ.";
    setErrors(next);
    if (Object.keys(next).length) {
      scroll.current?.scrollTo({ y: 0 });
      requestAnimationFrame(() => inputs.current[Object.keys(next)[0] as keyof Form]?.focus());
      return;
    }
    void write.save(buildInput());
  }

  function renderField(field: (typeof fields)[number]) {
    const { key, label, max } = field;
    const required = "required" in field && field.required;
    const isMoney = MONEY_FIELDS.has(key);
    return (
      <FormField
        key={key}
        label={`${label}${required ? " *" : ""}`}
        value={displayValue(key, form[key])}
        onChangeText={(value) => change(key, isMoney ? value.replace(/\D/g, "") : value)}
        editable={!locked}
        maxLength={isMoney ? max + 4 : max}
        keyboardType={"numeric" in field || isMoney ? "number-pad" : "default"}
        autoCapitalize={key === "license" || key === "chassis" || key === "engine" ? "characters" : "none"}
        error={errors[key]}
        inputRef={(value) => {
          inputs.current[key] = value;
        }}
      />
    );
  }

  return (
    <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: profile ? "Chỉnh sửa xe" : "Thêm xe" }} />
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 24,
          gap: 14,
          width: "100%",
          maxWidth: 760,
          alignSelf: "center",
        }}
        footer={
          <View
            style={{
              padding: 14,
              gap: 8,
              borderTopWidth: 1,
              borderTopColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            <View style={{ maxWidth: 724, width: "100%", alignSelf: "center", gap: 8 }}>
              <Text style={{ color: theme.muted, fontSize: 12 }}>* Thông tin bắt buộc</Text>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Button
                  equalWidth
                  secondary
                  label="Hủy"
                  disabled={write.busy}
                  onPress={() => router.back()}
                />
                <Button
                  equalWidth
                  icon={<Check size={16} color={theme.primaryText} />}
                  label={profile ? "Lưu xe" : "Thêm xe"}
                  loading={write.busy || write.checking}
                  disabled={locked}
                  onPress={submit}
                />
              </View>
            </View>
          </View>
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>
            {profile ? "Chỉnh sửa xe" : "Thêm xe"}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>
            {profile ? `#${profile.id} · ${profile.values.license} · ${profile.values.name}` : "Lưu trực tiếp vào hệ thống"}
          </Text>
        </View>

        {Object.keys(errors).length > 0 && (
          <InlineError message="Kiểm tra các trường được đánh dấu trước khi lưu xe." />
        )}
        {write.pending && (
          <InlineError message="Xe còn thao tác chưa rõ kết quả. Mở Tài khoản → Thao tác cần đối chiếu trước khi lưu tiếp." />
        )}
        {!!write.error && <InlineError message={write.error} />}
        {(write.pending || write.error) && (
          <Button size="sm" secondary label="Mở Tài khoản để đối chiếu" onPress={() => router.push("/(tabs)/account")} />
        )}

        {isAdminAccount(session?.user) && (
          <VehicleRegistrationOcr
            onBusyChange={setPhotosBusy}
            vehicleId={profile?.id}
            values={{
              license: form.license,
              chassis: form.chassis,
              engine: form.engine,
              color: form.color,
              year: form.year,
            }}
            disabled={write.busy || write.pending || write.checking}
            onApply={(values, appliedKeys) => {
              setForm((current) => ({ ...current, ...values }));
              setErrors((current) => {
                const next = { ...current };
                for (const key of appliedKeys) next[key] = undefined;
                return next;
              });
            }}
          />
        )}

        <Card style={{ gap: 14 }}>
          {fields.slice(0, 4).map(renderField)}
          <ChoiceField
            label="Loại xe *"
            value={form.type}
            choices={options.types}
            onChange={(value) => change("type", value)}
            disabled={locked}
            error={errors.type}
          />
          <ChoiceField
            label="Cơ sở hiện tại *"
            value={form.store_id}
            choices={stores}
            onChange={(value) => change("store_id", value)}
            disabled={!!storeLocked}
            searchable
            error={errors.store_id}
          />
          {!!profile?.ownerStoreName && (
            <Text style={{ color: theme.muted, fontSize: 12.5 }}>Cơ sở sở hữu: {profile.ownerStoreName}</Text>
          )}
          <ChoiceField
            label="Trạng thái *"
            value={form.status}
            choices={options.statuses.filter((row) => row.value !== "in_transit" || profile?.inTransit)}
            onChange={(value) => change("status", value)}
            disabled={locked || profile?.inTransit}
            error={errors.status}
          />
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            {profile?.inTransit
              ? "Xe đang Chờ luân chuyển. Cần xử lý lượt chuyển trước khi đổi trạng thái."
              : "Trạng thái xe được lưu độc lập, kể cả xe nợ xấu. Đổi Lưu kho không trả xe, đóng hợp đồng hoặc xóa công nợ."}
          </Text>
          {fields.slice(4).map(renderField)}
          <FormField
            label="Ghi chú"
            value={form.note}
            onChangeText={(value) => change("note", value)}
            placeholder="VD: đưa xe đi sửa phanh, chuyển xe sang cơ sở khác…"
            multiline
            maxLength={500}
            editable={!locked}
            hint="Mọi trường thay đổi được ghi giá trị cũ → mới trong tab Lịch sử, cùng ngày giờ và người thao tác."
          />
        </Card>
      </KeyboardFormScrollView>

      {write.exit && (
        <ConfirmEdit
          title="Thông tin xe chưa được lưu. Bỏ thay đổi?"
          message="Thông tin chưa gửi trong biểu mẫu sẽ mất. Yêu cầu đã gửi vẫn giữ mã để đối chiếu trong Tài khoản."
          confirmLabel="Bỏ thay đổi"
          busy={write.busy}
          onCancel={write.cancelExit}
          onConfirm={write.leave}
        />
      )}
    </SafeAreaView>
  );
}

export function VehicleEditor({ id, store = "all" }: { id: string | null; store?: string }) {
  const { api, session } = useSession();
  const allowed = !!api && session?.user.permissions.includes("vehicles.write");
  const valid = id === null || /^[1-9]\d{0,14}$/.test(id);
  const options = useQuery({
    queryKey: ["vehicle-options", session?.user.id],
    queryFn: ({ signal }) => api!.vehicleOptions(signal),
    enabled: allowed && valid,
  });
  const profile = useQuery({
    queryKey: ["vehicle-profile", session?.user.id, id],
    queryFn: ({ signal }) => api!.vehicleProfile(id!, signal),
    enabled: allowed && valid && id !== null,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!allowed || !valid) return <StateView title="Không có quyền chỉnh sửa hồ sơ xe" />;
  if (options.isPending || (id !== null && profile.isPending)) return <StateView title="Đang mở hồ sơ xe" loading />;
  if (options.isError || (id !== null && profile.isError)) {
    return (
      <StateView
        title="Chưa mở được hồ sơ xe"
        message={options.error?.message || profile.error?.message}
        retry={() => {
          void options.refetch();
          if (id) void profile.refetch();
        }}
      />
    );
  }
  if (id && !profile.data?.canEdit) {
    return (
      <StateView
        title="Xe ngoài phạm vi chỉnh sửa"
        message="Có thể tra cứu đội xe; chỉnh sửa vẫn áp dụng quyền và cơ sở như web."
      />
    );
  }
  return <VehicleForm key={profile.data?.revision || "new"} options={options.data!} profile={id ? profile.data! : null} store={store} />;
}
