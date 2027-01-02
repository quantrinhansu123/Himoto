import type { MobileContractFormInput } from "../../../shared/mobile-contract-edit";
import { useEffect, useRef, useState, type PropsWithChildren, type ReactNode } from "react";
import { FlatList, Keyboard, Platform, Pressable, Text, View } from "react-native";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react-native";
import type {
  MobileContractDraft,
  MobileDraftOptions,
  MobileDraftStaff,
} from "@himoto/mobile-contract";
import { useTheme, money, dateTime } from "@/theme";
import { draftWindowDifferences } from "@himoto/mobile-draft-validation";
import { staffRoles, hasSalesCommissionRole } from "../../../shared/staff-positions";
import {
  draftBillingUnitLabel,
  draftRentalQuote,
  emptyDraftVehicle,
  type DraftErrors,
} from "@/lib/draft-form";
import { Card, Button, Chip } from "./ui";
import { CheckboxField, FormField, ChoiceField } from "./form-fields";
import { DateField } from "./date-field";
import { RentalDateTime } from "./rental-date-time";
import { EditorSheet } from "./editor-sheet";

type Props<T extends MobileContractFormInput> = {
  input: T;
  change: (next: T) => void;
  disabled: boolean;
  errors: DraftErrors;
};

const groupThousands = (value: string) =>
  value ? value.replace(/\B(?=(\d{3})+(?!\d))/g, ".") : "";
const cleanDigits = (value: string) => value.replace(/\D/g, "");
const normalizeKey = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().trim();

export function DraftSection({
  title,
  children,
}: PropsWithChildren<{ title: string }>) {
  const theme = useTheme();
  return (
    <Card style={{ padding: 16, gap: 14 }}>
      {!!title && <Text
        accessibilityRole="header"
        style={{ color: theme.text, fontSize: 16.5, fontWeight: "800" }}
      >
        {title}
      </Text>}
      {children}
    </Card>
  );
}

function Disclosure({
  title,
  initial = false,
  children,
}: PropsWithChildren<{ title: string; initial?: boolean }>) {
  const theme = useTheme(),
    [open, setOpen] = useState(initial);
  return (
    <Card style={{ padding: 16, gap: open ? 14 : 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen((value) => !value)}
        style={{
          minHeight: 44,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
        }}
      >
        <Text
          style={{
            flex: 1,
            color: theme.text,
            fontSize: 16,
            fontWeight: "700",
          }}
        >
          {title}
        </Text>
        {open ? (
          <ChevronUp size={20} color={theme.muted} />
        ) : (
          <ChevronDown size={20} color={theme.muted} />
        )}
      </Pressable>
      {open && children}
    </Card>
  );
}

function MoneyField({
  label,
  value,
  onChange,
  disabled,
  error,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  error?: string;
  hint?: string;
}) {
  return (
    <FormField
      label={label}
      value={groupThousands(value)}
      onChangeText={(raw) => onChange(cleanDigits(raw))}
      editable={!disabled}
      error={error}
      keyboardType="number-pad"
      maxLength={18}
      autoComplete="off"
      hint={hint}
    />
  );
}

function ComposerSuggest({ label, placeholder, value, disabled, hint, choices, onChange, onPick }: {
  label: string;
  placeholder?: string;
  value: string;
  disabled: boolean;
  hint?: string;
  choices: { value: string; label: string }[];
  onChange: (value: string) => void;
  onPick: (value: string) => void;
}) {
  const theme = useTheme(), [open, setOpen] = useState(false);
  const blur = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(blur.current), []);
  const filtered = choices.filter(row => row.value && normalizeKey(row.label).includes(normalizeKey(value))).slice(0, 8);
  return <View style={{ gap: 4 }}>
    <FormField label={label} value={value} placeholder={placeholder} editable={!disabled} hint={hint} maxLength={191}
      onChangeText={onChange} onFocus={() => { clearTimeout(blur.current); setOpen(true); }}
      onBlur={() => { blur.current = setTimeout(() => setOpen(false), 180); }} />
    {open && !disabled && filtered.map(row => <Pressable key={row.value} accessibilityRole="button"
      style={{ minHeight: 44, padding: 10, backgroundColor: theme.background }}
      onPress={() => { clearTimeout(blur.current); onPick(row.value); setOpen(false); Keyboard.dismiss(); }}>
      <Text style={{ color: theme.text }}>{row.label}</Text>
    </Pressable>)}
  </View>;
}

export function DraftPeople<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  staff,
  representative = false,
  composer = false,
}: Omit<Props<T>, "errors"> & {
  staff: MobileDraftStaff[];
  stores: MobileDraftOptions["vehicleStores"];
  representative?: boolean;
  composer?: boolean;
}) {
  const theme = useTheme();
  const d = input.draft;
  const [manualTls, setManualTls] = useState(false);
  const salesFollowsSource = useRef(
    !d.sales_staff_id && !d.sales_staff_name?.trim() && !d.tls_staff_id,
  );
  const commissionStaff = staff
    .filter((row) => {
      if (/^tls$/i.test(row.name.trim())) return false;
      if (String(row.id) === d.sales_staff_id || String(row.id) === d.tls_staff_id) return true;
      const roles = staffRoles(row.position);
      return (
        hasSalesCommissionRole(row.position) ||
        roles.includes("TPKD") ||
        roles.includes("TLS") ||
        row.roles.includes("telesales") ||
        row.roles.includes("sales")
      );
    })
    .sort((a, b) => {
      const rank = (row: MobileDraftStaff) => {
        const roles = staffRoles(row.position);
        const sales = hasSalesCommissionRole(row.position) || row.roles.includes("sales");
        if ((roles.includes("TLS") || row.roles.includes("telesales")) && !sales) return 0;
        if (roles.includes("TPKD")) return 1;
        return 2;
      };
      return rank(a) - rank(b) || a.name.localeCompare(b.name, "vi");
    });
  const sourceStaff = staff.filter(
    (row) =>
      !/^tls$/i.test(row.name.trim()) &&
      (commissionStaff.includes(row) ||
        staffRoles(row.position).includes("PT") ||
        String(row.storeId) === (d.vehicle_store_id ?? d.store_id) ||
        String(row.storeId) === d.store_id),
  );
  const set = (next: Partial<MobileContractDraft>) =>
    change({ ...input, draft: { ...d, ...next } });

  const normalizeKey = (v: string) =>
    v
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleLowerCase("vi");

  function changeSource(value: string) {
    const needle = normalizeKey(value);
    if (["tls", "telesale", "telesales"].includes(needle)) {
      set({ customer_source: "TLS", tls_staff_id: "" });
      return;
    }
    const exact = commissionStaff.filter((row) =>
      [row.name, row.sourceLabel || ""].some((label) => normalizeKey(label) === needle),
    );
    const partial =
      needle.length >= 2
        ? commissionStaff.filter((row) =>
          [row.name, row.sourceLabel || ""].some((label) =>
            normalizeKey(label).includes(needle),
          ),
        )
        : [];
    const matched =
      exact.length === 1
        ? exact[0]
        : exact.length === 0 && partial.length === 1
          ? partial[0]
          : undefined;
    const sales = Boolean(
      matched && (hasSalesCommissionRole(matched.position) || matched.roles.includes("sales")),
    );
    const tls = Boolean(matched && isPureTls(matched));
    set({
      customer_source: tls ? "TLS" : value,
      ...(salesFollowsSource.current
        ? matched
          ? sales
            ? {
              sales_staff_id: String(matched.id),
              sales_staff_name: matched.name,
              tls_staff_id: "",
            }
            : tls
              ? {
                sales_staff_id: "",
                sales_staff_name: "",
                tls_staff_id: String(matched.id),
              }
              : {}
          : { sales_staff_id: "", sales_staff_name: "", tls_staff_id: "" }
        : {}),
    });
  }

  // Exact Web NVKD / TPKD / TLS ghi nhận doanh số logic (NO "Nhập tên" option!)
  const isPureTls = (row: MobileDraftStaff) => {
    const roles = staffRoles(row.position);
    return (
      (roles.includes("TLS") || row.roles.includes("telesales")) &&
      !hasSalesCommissionRole(row.position) &&
      !row.roles.includes("sales")
    );
  };
  const tlsSelected = Boolean(d.tls_staff_id || (!d.sales_staff_id && !d.sales_staff_name?.trim() && d.customer_source === 'TLS' && manualTls));
  const salesValue = tlsSelected
    ? "TLS"
    : d.sales_staff_name ||
    staff.find((row) => String(row.id) === d.sales_staff_id)?.name ||
    "";

  function changeSalesText(value: string) {
    const needle = normalizeKey(value);
    salesFollowsSource.current = !needle;
    setManualTls(['tls', 'telesale', 'telesales'].includes(needle));
    if (!needle) {
      set({ sales_staff_id: "", sales_staff_name: "", tls_staff_id: "" });
      return;
    }
    if (["tls", "telesale", "telesales"].includes(needle)) {
      set({
        sales_staff_id: "",
        sales_staff_name: "",
        tls_staff_id: d.tls_staff_id,
        customer_source: "TLS",
      });
      return;
    }
    const exact = commissionStaff.filter((row) => normalizeKey(row.name) === needle);
    if (exact.length === 1) {
      const person = exact[0];
      if (isPureTls(person)) {
        set({
          sales_staff_id: "",
          sales_staff_name: "",
          tls_staff_id: String(person.id),
          customer_source: "TLS",
        });
      } else {
        set({
          sales_staff_id: String(person.id),
          sales_staff_name: person.name,
          tls_staff_id: "",
        });
      }
      return;
    }
    set({ sales_staff_id: "", sales_staff_name: value, tls_staff_id: "" });
  }

  const salesPickerChoices = (() => {
    let addedTls = false;
    const nameCounts = new Map<string, number>();
    for (const row of commissionStaff) {
      if (!isPureTls(row)) {
        const key = normalizeKey(row.name);
        nameCounts.set(key, (nameCounts.get(key) || 0) + 1);
      }
    }
    const list: { value: string; label: string }[] = [
      { value: "", label: "Chưa ghi nhận" },
    ];
    for (const row of commissionStaff) {
      if (isPureTls(row)) {
        if (!addedTls) {
          addedTls = true;
          list.push({ value: "TLS", label: "TLS" });
        }
      } else {
        const dup = (nameCounts.get(normalizeKey(row.name)) || 0) > 1;
        list.push({
          value: String(row.id),
          label: dup ? `${row.name} · #${row.id}` : row.name,
        });
      }
    }
    if (
      d.sales_staff_id &&
      !list.some((item) => item.value === d.sales_staff_id)
    ) {
      list.push({
        value: d.sales_staff_id,
        label: d.sales_staff_name || `Nhân sự #${d.sales_staff_id}`,
      });
    }
    return list;
  })();

  const sourcePickerChoices = [
    { value: "", label: "Tự nhập nguồn khác" },
    { value: "Cửa hàng", label: "Cửa hàng" },
    { value: "TLS", label: "TLS" },
    { value: "PKD1", label: "PKD1" },
    { value: "PKD2", label: "PKD2" },
    ...sourceStaff.map((row) => ({
      value: `staff:${row.id}`,
      label: row.sourceLabel || row.name,
    })),
  ];

  function selectSource(val: string) {
    if (!val) {
      changeSource("");
      return;
    }
    if (!val.startsWith("staff:")) {
      changeSource(val);
      return;
    }
    const staffId = val.slice(6);
    const row = staff.find((item) => String(item.id) === staffId);
    if (!row) return;
    const pureTls = isPureTls(row);
    set({
      customer_source: pureTls ? "TLS" : row.sourceLabel || row.name,
      ...(salesFollowsSource.current && commissionStaff.includes(row)
        ? pureTls
          ? { sales_staff_id: "", sales_staff_name: "", tls_staff_id: String(row.id) }
          : { sales_staff_id: String(row.id), sales_staff_name: row.name, tls_staff_id: "" }
        : {}),
    });
  }
  function selectSales(val: string) {
    salesFollowsSource.current = !val;
    setManualTls(val === 'TLS');
    if (!val) {
      set({ sales_staff_id: "", sales_staff_name: "", tls_staff_id: "" });
      return;
    }
    if (val === "TLS") {
      set({
        sales_staff_id: "",
        sales_staff_name: "",
        tls_staff_id: d.tls_staff_id,
        customer_source: "TLS",
      });
      return;
    }
    const person = staff.find((row) => String(row.id) === val);
    if (person) {
      set({
        sales_staff_id: String(person.id),
        sales_staff_name: person.name,
        tls_staff_id: "",
      });
    }
  }
  if (composer) return <>
    <ComposerSuggest label="Nguồn khách" placeholder="Tự nhập nguồn khách hoặc chọn gợi ý"
      value={d.customer_source} disabled={disabled} choices={sourcePickerChoices} onChange={changeSource} onPick={selectSource}
      hint='Nguồn telesale ghi chung TLS. Tên nhân sự kèm phòng (PGD), ví dụ "Nguyễn Hải Đăng _PKD 1". Có thể tự nhập nguồn khác.' />
    <ComposerSuggest label="NVKD / TPKD / TLS ghi nhận doanh số" placeholder="Gõ tên hoặc chọn NVKD / TPKD / TLS"
      value={salesValue} disabled={disabled} choices={salesPickerChoices} onChange={changeSalesText} onPick={selectSales}
      hint="PKD và trụ sở chính được chọn mọi cơ sở. TLS hiện đúng nhãn TLS. Tự nhập họ tên NVKD nếu chưa có trong danh sách." />
  </>;
  return (
    <View style={{ gap: 14 }}>
      {representative && (
        <DraftRepresentative
          input={input}
          change={change}
          disabled={disabled}
          staff={staff}
        />
      )}

      <View style={{ gap: 8 }}>
        <FormField
          label="Nguồn khách"
          placeholder="Tự nhập nguồn khách hoặc chọn gợi ý"
          value={d.customer_source}
          editable={!disabled}
          onChangeText={changeSource}
          maxLength={191}
          hint='Nguồn telesale ghi chung TLS. Tên nhân sự kèm phòng (PGD), ví dụ "Nguyễn Hải Đăng _PKD 1". Có thể tự nhập nguồn khác.'
        />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {["Cửa hàng", "TLS", "PKD1", "PKD2"].map((preset) => (
            <Chip
              key={preset}
              label={preset}
              selected={d.customer_source === preset}
              disabled={disabled}
              onPress={() => changeSource(preset)}
            />
          ))}
        </View>
        {sourceStaff.length > 0 && (
          <ChoiceField
            label="Chọn gợi ý nguồn khách từ nhân sự"
            value={
              ["Cửa hàng", "TLS", "PKD1", "PKD2"].includes(d.customer_source)
                ? d.customer_source
                : staff.find((row) => (row.sourceLabel || row.name) === d.customer_source)
                  ? `staff:${staff.find((row) => (row.sourceLabel || row.name) === d.customer_source)!.id}`
                  : ""
            }
            disabled={disabled}
            searchable
            choices={sourcePickerChoices}
            onChange={selectSource}
          />
        )}
      </View>

      <View style={{ gap: 8 }}>
        <FormField
          label="NVKD / TPKD / TLS ghi nhận doanh số"
          placeholder="Gõ tên hoặc chọn NVKD / TPKD / TLS"
          value={salesValue}
          editable={!disabled}
          onChangeText={changeSalesText}
          maxLength={191}
          autoComplete="off"
          hint="PKD và trụ sở chính được chọn mọi cơ sở. TLS hiện đúng nhãn TLS. Tự nhập họ tên NVKD nếu chưa có trong danh sách."
        />
        <ChoiceField
          label="Chọn từ danh sách NVKD / TPKD / TLS"
          value={tlsSelected ? "TLS" : d.sales_staff_id || ""}
          disabled={disabled}
          searchable
          choices={salesPickerChoices}
          onChange={selectSales}
        />
      </View>
      {false && <Text style={{ color: theme.muted }} />}
    </View>
  );
}

export function DraftRepresentative<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  staff,
  error,
  composer = false,
}: Omit<Props<T>, "errors"> & { staff: MobileDraftStaff[]; error?: string; composer?: boolean }) {
  const d = input.draft;
  const set = (id: string, name: string) =>
    change({ ...input, draft: { ...d, staff_id: id, staff_name: name } });
  if (composer) return <ComposerSuggest
    label={`Người làm hợp đồng / đại diện Bên A${d.document_requirements?.representative ? " · cần khi in" : ""}`}
    value={d.staff_name || staff.find(person => String(person.id) === d.staff_id)?.name || ""}
    disabled={disabled} choices={staff.map(person => ({ value: String(person.id), label: person.name }))}
    hint="Có thể nhập nhân viên mới hoặc nhân viên cơ sở khác đến hỗ trợ. Tên được lưu cùng hợp đồng."
    onChange={name => {
      const matches = staff.filter(person => normalizeKey(person.name) === normalizeKey(name));
      set(matches.length === 1 ? String(matches[0].id) : "", name);
    }} onPick={id => { const person = staff.find(row => String(row.id) === id); if (person) set(id, person.name); }} />;
  return (
    <View style={{ gap: 8 }}>
      <FormField
        label={`Người làm hợp đồng / đại diện Bên A${d.document_requirements?.representative ? " · cần khi in" : ""}`}
        placeholder="Chọn hoặc tự nhập họ tên"
        value={
          d.staff_name ||
          staff.find((person) => String(person.id) === d.staff_id)?.name ||
          ""
        }
        editable={!disabled}
        maxLength={191}
        error={error}
        hint="Có thể nhập nhân viên mới hoặc nhân viên cơ sở khác đến hỗ trợ. Tên được lưu cùng hợp đồng."
        onChangeText={(name) => {
          const matches = staff.filter(
            (person) =>
              person.name.toLocaleLowerCase("vi") ===
              name.trim().toLocaleLowerCase("vi"),
          );
          set(matches.length === 1 ? String(matches[0].id) : "", name);
        }}
      />
      {!!staff.length && (
        <ChoiceField
          label="Chọn gợi ý người làm hợp đồng"
          value={d.staff_id}
          disabled={disabled}
          searchable
          choices={staff.map((person) => ({
            value: String(person.id),
            label: person.name,
          }))}
          onChange={(id) => {
            const person = staff.find((row) => String(row.id) === id);
            if (person) set(id, person.name);
          }}
        />
      )}
    </View>
  );
}

export function DraftParty<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  errors,
  licensePhotos,
  identityPhotos,
  allowCustomerTypeEdit = true,
  editingIssued = false,
  composer = false,
}: Props<T> & {
  licensePhotos?: ReactNode;
  identityPhotos?: ReactNode;
  allowCustomerTypeEdit?: boolean;
  editingIssued?: boolean;
  composer?: boolean;
}) {
  const theme = useTheme();
  const d = input.draft;
  const customer = d.customer;
  const foreign = customer.customer_type === "foreign";
  const requirements = d.document_requirements || {
    phone: true,
    id_card: true,
    address: true,
    representative: true,
    relatives: 2 as const,
  };

  const set = <K extends keyof typeof customer>(
    key: K,
    value: (typeof customer)[K],
  ) =>
    change({
      ...input,
      draft: { ...d, customer: { ...customer, [key]: value } },
    });

  function relative(
    index: number,
    key: "name" | "relationship" | "phone",
    value: string,
  ) {
    const relatives = d.relatives.map((row, i) =>
      i === index ? { ...row, [key]: value } : row,
    ) as MobileContractDraft["relatives"];
    const text = relatives
      .filter((row) => row.name || row.phone)
      .map(
        (row) =>
          `${row.name}${row.relationship ? ` (${row.relationship})` : ""}${row.phone ? `: ${row.phone}` : ""}`,
      )
      .join(" - Và: ");
    change({
      ...input,
      draft: {
        ...d,
        relatives,
        customer: {
          ...customer,
          relatives_text: text,
          relatives_json: JSON.stringify(relatives),
        },
      },
    });
  }

  return (
    <View style={{ gap: 14 }}>
      <Card style={{ gap: 14 }}>
        <CheckboxField
          label="Khách nước ngoài"
          checked={foreign}
          disabled={!allowCustomerTypeEdit}
          onChange={(checked) =>
            set("customer_type", checked ? "foreign" : "vietnam")
          }
        />
        {foreign && (
          <View style={{ gap: 12 }}>
            <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
              Nhập hộ chiếu / giấy tờ quốc tế. Có thể dùng số quốc tế, WhatsApp hoặc Facebook; không bắt buộc số điện thoại Việt Nam.
            </Text>
            <FormField
              label="Quốc tịch"
              value={customer.nationality}
              onChangeText={(value) => set("nationality", value)}
              editable={!disabled}
              maxLength={1000}
            />
            <FormField
              label="Kênh liên hệ"
              placeholder="WhatsApp, Facebook, email…"
              value={customer.contact_channel}
              onChangeText={(value) => set("contact_channel", value)}
              editable={!disabled}
              maxLength={1000}
            />
            {!composer && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {["WhatsApp", "Facebook", "Email", "Điện thoại quốc tế"].map((ch) => (
                <Chip
                  key={ch}
                  label={ch}
                  selected={customer.contact_channel === ch}
                  disabled={disabled}
                  onPress={() => set("contact_channel", ch)}
                />
              ))}
            </View>}
            <FormField
              label={`Số / tài khoản / liên kết liên hệ${!customer.phone.trim() ? " *" : ""}`}
              value={customer.contact_detail}
              onChangeText={(value) => set("contact_detail", value)}
              editable={!disabled}
              maxLength={1000}
              error={errors.contact_detail}
            />
          </View>
        )}

        <FormField
          label="Tên khách hàng"
          value={customer.name}
          onChangeText={(value) => set("name", value)}
          editable={!disabled}
          autoComplete="off"
          maxLength={200}
          error={errors.name}
        />
        <FormField
          label={foreign ? "SĐT quốc tế (nếu có)" : "SĐT"}
          value={customer.phone}
          onChangeText={(value) => set("phone", value)}
          editable={!disabled}
          autoComplete="off"
          keyboardType="phone-pad"
          maxLength={1000}
          error={errors.phone}
        />
        <FormField
          label={foreign ? "Hộ chiếu / Giấy tờ quốc tế" : "Số CMTND/CCCD"}
          value={customer.id_card}
          onChangeText={(value) => set("id_card", value)}
          editable={!disabled && (editingIssued || !d.customer_id)}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={100}
          error={errors.id_card}
        />
        <DateField
          label="Ngày cấp CCCD"
          value={customer.id_card_issued_on}
          onChange={(value) => set("id_card_issued_on", value)}
          disabled={disabled}
          error={errors.id_card_issued_on}
        />
        <FormField
          label="Nơi cấp CCCD"
          value={customer.id_card_issued_by}
          onChangeText={(value) => set("id_card_issued_by", value)}
          editable={!disabled}
          maxLength={255}
          error={errors.id_card_issued_by}
        />
        <FormField
          label="Số giấy phép lái xe"
          value={customer.driver_license_number}
          onChangeText={(value) => set("driver_license_number", value)}
          editable={!disabled}
          autoComplete="off"
          maxLength={100}
          error={errors.driver_license_number}
        />
      </Card>

      {licensePhotos}

      <Card style={{ gap: 14 }}>
        <DateField
          label="Ngày cấp GPLX"
          value={customer.driver_license_issued_on}
          onChange={(value) => set("driver_license_issued_on", value)}
          disabled={disabled}
          error={errors.driver_license_issued_on}
        />
        <FormField
          label="Nơi ở hiện tại"
          value={customer.address}
          onChangeText={(value) => set("address", value)}
          editable={!disabled}
          autoComplete="off"
          multiline={!composer}
          maxLength={4000}
          hint="Ghi số nhà, phường/xã, quận/huyện."
          error={errors.address}
        />
      </Card>

      {identityPhotos}

      <Card style={{ gap: 14 }}>
        {!composer && <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16, fontWeight: "800" }}>
          Thông tin người thân
        </Text>}
        {d.relatives.map((row, index) => (
          <View
            key={index}
            style={{
              gap: 10,
              paddingTop: index > 0 ? 12 : 0,
              borderTopWidth: index > 0 ? 1 : 0,
              borderTopColor: theme.border,
            }}
          >
            <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: "700" }}>
              Người thân {index + 1}
              {!composer && !d.reservation && index < requirements.relatives ? " · cần khi in" : ""}
            </Text>
            <FormField
              label={`Họ tên người thân ${index + 1}${composer && !d.reservation && index < requirements.relatives ? ' · cần khi in' : ''}`}
              value={row.name}
              editable={!disabled}
              onChangeText={(value) => relative(index, "name", value)}
              maxLength={200}
              error={errors[`relative_${index}_name`]}
            />
            <FormField
              label={`Quan hệ người thân ${index + 1}${composer && !d.reservation && index < requirements.relatives ? ' · cần khi in' : ''}`}
              value={row.relationship}
              editable={!disabled}
              onChangeText={(value) => relative(index, "relationship", value)}
              maxLength={200}
              error={errors[`relative_${index}_relationship`]}
            />
            <FormField
              label={`SĐT người thân ${index + 1}${composer && !d.reservation && index < requirements.relatives ? ' · cần khi in' : ''}`}
              value={row.phone}
              editable={!disabled}
              onChangeText={(value) => relative(index, "phone", value)}
              keyboardType="phone-pad"
              maxLength={50}
              error={errors[`relative_${index}_phone`]}
            />
          </View>
        ))}
        <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
          {d.reservation
            ? "Giữ xe đặt cọc: có thể lưu hồ sơ nhanh chỉ với tên khách; bổ sung CCCD, GPLX và người thân khi giao xe."
            : "Thông tin chỉnh tại đây dùng cho hợp đồng và bản in, không ghi đè hồ sơ khách hàng đã có."}
        </Text>
      </Card>
    </View>
  );
}

export function DraftVehicleLines<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  errors,
  onPickVehicle,
  branchName,
  composer = false,
  vehicleStatus,
}: Props<T> & {
  onPickVehicle?: (index: number) => void;
  branchName?: string;
  composer?: boolean;
  vehicleStatus?: (vehicleId: string) => ReactNode;
}) {
  const theme = useTheme();
  const d = input.draft;
  return (
    <View style={{ gap: 14 }}>
      {d.vehicles.map((row, index) => (
        <Card key={`${row.id || "empty"}:${index}`} style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              accessibilityRole="header"
              style={{ color: theme.text, fontSize: 15.5, fontWeight: "800", flex: 1 }}
            >
              Thông tin xe thuê số {index + 1}
            </Text>
            {(d.vehicles.length > 1 || (!composer && row.id)) && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Bỏ xe ${index + 1}`}
                disabled={disabled}
                onPress={() => {
                  const vehicles = d.vehicles.filter((_, i) => i !== index);
                  change({
                    ...input,
                    draft: {
                      ...d,
                      vehicles: vehicles.length ? vehicles : [emptyDraftVehicle()],
                    },
                  });
                }}
                style={{
                  minWidth: 40,
                  minHeight: 40,
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: disabled ? 0.45 : 1,
                }}
              >
                <Trash2 size={18} color={theme.danger} />
              </Pressable>
            )}
          </View>

          {composer && <Text style={{ color: theme.text, fontSize: 13, fontWeight: "600" }}>Chọn xe thuê *</Text>}
          {onPickVehicle && (
            <Button
              size="sm"
              secondary
              label={
                row.id
                  ? `${row.license || `#${row.id}`} — ${row.name} (Đổi xe)`
                  : "Chọn xe thuê *"
              }
              disabled={disabled}
              onPress={() => onPickVehicle(index)}
            />
          )}

          {!!errors[`vehicle_${index}`] && (
            <Text style={{ color: theme.danger, fontSize: 12.5 }}>
              {errors[`vehicle_${index}`]}
            </Text>
          )}

          {!!row.id && (
            <View
              style={{
                padding: 10,
                borderRadius: 10,
                backgroundColor: theme.background,
                borderWidth: 1,
                borderColor: theme.border,
                gap: 2,
              }}
            >
              <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700" }}>
                {[row.license, row.brand, row.type_text, row.year || "Chưa có năm SX"]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                Cơ sở quản lý xe: {row.stock_store_name || "Chưa xác định"} · Doanh thu:{" "}
                {branchName || "Chưa chọn nguồn khách"}
              </Text>
            </View>
          )}

          {draftWindowDifferences(d).includes(index) && (
            <Text style={{ color: theme.warning, fontSize: 13, lineHeight: 19 }}>
              Thời gian cũ trên dòng xe: {dateTime(row.rent_at)} → {dateTime(row.return_at)}.{" "}
              {input.status === "draft"
                ? "Khi phát hành sẽ dùng lịch chung của hợp đồng."
                : "Giữ lịch đang lưu nếu không đổi lịch chung hợp đồng."}
            </Text>
          )}

          {!!row.id && vehicleStatus?.(row.id)}
          <FormField
            label="Tên người lái"
            value={row.driver_name}
            editable={!disabled}
            onChangeText={(value) =>
              change({
                ...input,
                draft: {
                  ...d,
                  vehicles: d.vehicles.map((vehicle, i) =>
                    i === index ? { ...vehicle, driver_name: value } : vehicle,
                  ),
                },
              })
            }
            maxLength={200}
            autoComplete="off"
          />
          <FormField
            label="Số giấy phép lái xe"
            value={row.driver_license_number}
            editable={!disabled}
            onChangeText={(value) =>
              change({
                ...input,
                draft: {
                  ...d,
                  vehicles: d.vehicles.map((vehicle, i) =>
                    i === index ? { ...vehicle, driver_license_number: value } : vehicle,
                  ),
                },
              })
            }
            maxLength={100}
            autoComplete="off"
          />
          <DateField
            label="Ngày cấp GPLX"
            value={row.driver_license_issued_on}
            disabled={disabled}
            onChange={(value) =>
              change({
                ...input,
                draft: {
                  ...d,
                  vehicles: d.vehicles.map((vehicle, i) =>
                    i === index ? { ...vehicle, driver_license_issued_on: value } : vehicle,
                  ),
                },
              })
            }
            error={errors[`vehicle_${index}_driver_license_issued_on`]}
          />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <View style={{ flex: 1 }}>
              <FormField
                label="Số mũ mượn"
                value={row.borrow_hats}
                editable={!disabled}
                onChangeText={(value) =>
                  change({
                    ...input,
                    draft: {
                      ...d,
                      vehicles: d.vehicles.map((vehicle, i) =>
                        i === index ? { ...vehicle, borrow_hats: cleanDigits(value).slice(0, 2) } : vehicle,
                      ),
                    },
                  })
                }
                keyboardType="number-pad"
                maxLength={2}
                error={errors[`vehicle_${index}_borrow_hats`]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <FormField
                label="Số áo mưa"
                value={row.borrow_raincoats}
                editable={!disabled}
                onChangeText={(value) =>
                  change({
                    ...input,
                    draft: {
                      ...d,
                      vehicles: d.vehicles.map((vehicle, i) =>
                        i === index ? { ...vehicle, borrow_raincoats: cleanDigits(value).slice(0, 2) } : vehicle,
                      ),
                    },
                  })
                }
                keyboardType="number-pad"
                maxLength={2}
                error={errors[`vehicle_${index}_borrow_raincoats`]}
              />
            </View>
          </View>
          <FormField
            label="Màu xe"
            value={row.color}
            editable={!disabled}
            maxLength={100}
            onChangeText={(color) =>
              change({
                ...input,
                draft: {
                  ...d,
                  vehicles: d.vehicles.map((vehicle, i) =>
                    i === index ? { ...vehicle, color } : vehicle,
                  ),
                },
              })
            }
          />
        </Card>
      ))}
    </View>
  );
}

export function DraftRequirements<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
}: Props<T>) {
  const theme = useTheme();
  const d = input.draft;
  const requirements = d.document_requirements || {
    phone: true,
    id_card: true,
    address: true,
    representative: true,
    relatives: 2 as const,
  };
  const set = <K extends keyof MobileContractDraft>(
    key: K,
    value: MobileContractDraft[K],
  ) => change({ ...input, draft: { ...d, [key]: value } });

  return (
    <Disclosure title="Yêu cầu hồ sơ khi in hợp đồng">
      <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
        Lưu vận hành không bắt buộc người thân, địa chỉ hoặc CCCD chưa có. Anh/chị có thể chọn các mục cần hoàn tất khi in; lựa chọn lưu cùng hợp đồng này.
      </Text>
      {(
        [
          ["phone", "Số điện thoại khách"],
          ["id_card", "CCCD/CMND"],
          ["address", "Địa chỉ khách"],
          ["representative", "Đại diện Bên A"],
        ] as const
      ).map(([key, label]) => (
        <CheckboxField
          key={key}
          label={label}
          checked={requirements[key]}
          disabled={disabled}
          onChange={(checked) =>
            set("document_requirements", { ...requirements, [key]: checked })
          }
        />
      ))}
      <ChoiceField
        label="Số người thân cần khi in"
        value={String(requirements.relatives)}
        disabled={disabled}
        choices={[
          { value: "0", label: "Không bắt buộc" },
          { value: "1", label: "1 người thân" },
          { value: "2", label: "2 người thân" },
        ]}
        onChange={(value) =>
          set("document_requirements", {
            ...requirements,
            relatives: Number(value) as 0 | 1 | 2,
          })
        }
      />
    </Disclosure>
  );
}

const EXPECTED_METHODS = ["Tiền mặt", "CK tk cá nhân", "CK tk công ty"] as const;

export function DraftFees<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  errors,
  editingIssued = false,
  composer = false,
  evidencePhotos,
  pickedVehiclePricing,
}: Props<T> & {
  editingIssued?: boolean;
  composer?: boolean;
  evidencePhotos?: ReactNode;
  pickedVehiclePricing?: { dailyPrice?: number | null; monthlyPrice?: number | null } | null;
}) {
  const theme = useTheme();
  const d = input.draft;
  const [schedule, setSchedule] = useState(false);

  const set = <K extends keyof MobileContractDraft>(
    key: K,
    value: MobileContractDraft[K],
  ) => change({ ...input, draft: { ...d, [key]: value } });

  const quote = draftRentalQuote(d);
  const vehicleCount =
    quote?.vehicle_count ??
    Math.max(
      d.vehicles.filter((v) => v.id || v.license.trim() || v.name.trim()).length,
      1,
    );
  const unitPriceNum = /^\d+$/.test(d.unit_price) ? Number(d.unit_price) : 0;
  const extraChargesSum = (d.extra_charges || []).reduce(
    (sum, item) => sum + (/^\d+$/.test(item.amount) ? Number(item.amount) : 0),
    0,
  );
  const totalAmountNum = /^\d+$/.test(d.total_amount) ? Number(d.total_amount) : 0;
  const depositAmountNum = /^\d+$/.test(d.deposit_amount) ? Number(d.deposit_amount) : 0;
  const rentalBaseNum = Math.max(totalAmountNum - extraChargesSum, 0);

  const unitLabel = draftBillingUnitLabel(d.package_name);
  const periodCount = quote?.period_count ?? 0;
  const suggestedBase = quote?.rental_amount ?? 0;
  const totalQuotedLocked =
    !editingIssued && !d.reservation && d.package_name !== "Tùy chọn" && quote !== null;

  function defaultChargeMethod(): "cash" | "transfer" | "company_transfer" {
    const raw = (d.payment_method || "").toLowerCase();
    if (raw.includes("công ty") || raw.includes("company")) return "company_transfer";
    if (raw.includes("tiền mặt") || raw.includes("cash")) return "cash";
    return "transfer";
  }

  function applyUnitAndPackage(nextPackage: string, nextUnitPrice: string) {
    let resolvedUnitPrice = nextUnitPrice;
    if (!editingIssued && nextPackage !== d.package_name && pickedVehiclePricing) {
      const autoPrice =
        nextPackage === "Theo tháng"
          ? pickedVehiclePricing.monthlyPrice
          : nextPackage === "Theo tuần" && pickedVehiclePricing.dailyPrice != null
            ? pickedVehiclePricing.dailyPrice * 7
            : nextPackage === "Theo ngày"
              ? pickedVehiclePricing.dailyPrice
              : null;
      if (autoPrice != null && autoPrice > 0) {
        resolvedUnitPrice = String(autoPrice);
      }
    }
    const nextDraft = {
      ...d,
      package_name: nextPackage,
      unit_price: resolvedUnitPrice,
    };
    let nextTotal = d.total_amount;
    if (!editingIssued && !composer) {
      if (d.reservation) {
        if (resolvedUnitPrice && /^\d+$/.test(resolvedUnitPrice) && (!d.total_amount || d.total_amount === "0")) {
          nextTotal = resolvedUnitPrice;
        }
      } else {
        const nextQuote = draftRentalQuote(nextDraft);
        if (nextQuote) nextTotal = String(nextQuote.total_amount);
      }
    }
    change({
      ...input,
      draft: {
        ...nextDraft,
        total_amount: nextTotal,
      },
    });
  }

  function changeCharges(nextCharges: NonNullable<MobileContractDraft["extra_charges"]>) {
    const nextSum = nextCharges.reduce(
      (sum, item) => sum + (/^\d+$/.test(item.amount) ? Number(item.amount) : 0),
      0,
    );
    const diff = nextSum - extraChargesSum;
    const nextTotal =
      totalAmountNum > 0 || nextSum > 0 ? String(Math.max(totalAmountNum + diff, 0)) : d.total_amount;
    change({
      ...input,
      draft: {
        ...d,
        extra_charges: nextCharges,
        total_amount: nextTotal,
      },
    });
  }

  function renderExpectedMethods(
    fieldKey: "deposit_payment_method" | "payment_method",
    label: string,
  ) {
    const selected = d[fieldKey]
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    const methods = (
      <View style={{ gap: 6 }}>
        {!composer && <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "600" }}>{label}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {EXPECTED_METHODS.map((method) => {
            const active = selected.includes(method);
            return (
              <Chip
                key={method}
                label={method}
                selected={active}
                disabled={disabled}
                onPress={() =>
                  set(
                    fieldKey,
                    (active
                      ? selected.filter((s) => s !== method)
                      : [...selected, method]
                    ).join(", "),
                  )
                }
              />
            );
          })}
        </View>
      </View>
    );
    return composer ? <View style={{ gap: 4 }}><Text style={{color:theme.text,fontWeight:"600"}}>{label}</Text><Disclosure title="Chọn một hoặc nhiều hình thức">{methods}</Disclosure></View> : methods;
  }

  const totalDue = (d.reservation ? 0 : depositAmountNum) + totalAmountNum;

  return (
    <View style={{ gap: 14 }}>
      <DraftSection title={d.reservation ? "Tiền giữ xe / Đặt cọc" : "Tiền cọc"}>
        <MoneyField
          label={d.reservation ? "Số tiền cọc giữ xe (VNĐ)" : "Số tiền đặt cọc (VNĐ)"}
          value={d.deposit_amount}
          onChange={(value) => set("deposit_amount", value)}
          disabled={disabled}
          error={errors.deposit_amount}
        />
        {renderExpectedMethods("deposit_payment_method", "Hình thức dự kiến nhận cọc")}
      </DraftSection>

      <DraftSection title="Phí thuê xe">
        <ChoiceField
          label="Kỳ tính tiền thuê"
          mode={composer ? "modal" : undefined}
          value={d.package_name}
          disabled={disabled}
          choices={[
            { value: "Theo ngày", label: "1 ngày" },
            { value: "Theo tuần", label: "1 tuần" },
            { value: "Theo tháng", label: "1 tháng" },
            ...(d.package_name === "Tùy chọn"
              ? [{ value: "Tùy chọn", label: "Tùy chọn" }]
              : []),
            ...(!["Theo ngày", "Theo tuần", "Theo tháng", "Tùy chọn"].includes(d.package_name) &&
              d.package_name
              ? [{ value: d.package_name, label: d.package_name }]
              : []),
          ]}
          onChange={(value) => applyUnitAndPackage(value, d.unit_price)}
        />
        <MoneyField
          label="Đơn giá áp dụng (VNĐ)"
          value={d.unit_price}
          onChange={(value) => applyUnitAndPackage(d.package_name, value)}
          disabled={disabled}
          error={errors.unit_price}
          hint={
            !editingIssued && !composer
              ? `Đơn giá cho toàn bộ xe trong hợp đồng / ${unitLabel}. Không nhân thêm số xe.`
              : "Đơn giá và tổng tiền theo hợp đồng đã lưu."
          }
        />
        <MoneyField
          label="Tiền thuê xe (VNĐ)"
          value={String(rentalBaseNum)}
          onChange={(value) =>
            set("total_amount", String((Number(value) || 0) + extraChargesSum))
          }
          disabled={disabled || !editingIssued}
        />
        {renderExpectedMethods("payment_method", "Hình thức dự kiến thu thuê/phí")}

        {vehicleCount > 1 && !editingIssued && !composer && unitPriceNum > 0 && (
          <Button
            size="sm"
            secondary
            label={`Tính đơn giá cho cả ${vehicleCount} xe (${groupThousands(String(unitPriceNum * vehicleCount))} đ)`}
            disabled={disabled}
            onPress={() =>
              applyUnitAndPackage(d.package_name, String(unitPriceNum * vehicleCount))
            }
          />
        )}

        {suggestedBase > 0 && (!composer || quote?.total_amount === totalAmountNum) && (
          <View
            style={{
              padding: 10,
              borderRadius: 10,
              backgroundColor: theme.background,
              borderWidth: 1,
              borderColor: theme.border,
              gap: 6,
            }}
          >
            <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
              {periodCount} {unitLabel} × {groupThousands(String(unitPriceNum))} đ ={" "}
              <Text style={{ color: theme.text, fontWeight: "700" }}>
                {groupThousands(String(suggestedBase))} đ
              </Text>{" "}
              tiền thuê cho {vehicleCount} xe. Phí khác và tiền cọc tính riêng theo hợp đồng.
            </Text>
            {totalAmountNum !== suggestedBase + extraChargesSum && !editingIssued && (
              <Button
                size="sm"
                secondary
                label={`Áp dụng tổng ${money(suggestedBase + extraChargesSum)}`}
                disabled={disabled}
                onPress={() => set("total_amount", String(suggestedBase + extraChargesSum))}
              />
            )}
          </View>
        )}
      </DraftSection>

      <DraftSection title="Phí khác trong hợp đồng">
        {(d.extra_charges || []).map((row, index) => (
          <View
            key={index}
            style={{
              gap: 10,
              paddingTop: index > 0 ? 12 : 0,
              borderTopWidth: index > 0 ? 1 : 0,
              borderTopColor: theme.border,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: "700", flex: 1 }}>
                Khoản phí {index + 1}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Bỏ khoản phí ${index + 1}`}
                disabled={disabled}
                onPress={() =>
                  changeCharges((d.extra_charges || []).filter((_, i) => i !== index))
                }
                style={{
                  minWidth: 40,
                  minHeight: 40,
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: disabled ? 0.45 : 1,
                }}
              >
                <Trash2 size={18} color={theme.danger} />
              </Pressable>
            </View>
            <FormField
              label={`Tên khoản phí ${index + 1}`}
              placeholder="Ví dụ: Phí ship"
              value={row.name}
              editable={!disabled}
              maxLength={100}
              error={errors[`charge_${index}_name`]}
              onChangeText={(value) =>
                changeCharges(
                  (d.extra_charges || []).map((item, i) =>
                    i === index ? { ...item, name: value } : item,
                  ),
                )
              }
            />
            <MoneyField
              label="Số tiền (VNĐ)"
              value={row.amount}
              disabled={disabled}
              onChange={(value) =>
                changeCharges(
                  (d.extra_charges || []).map((item, i) =>
                    i === index ? { ...item, amount: value } : item,
                  ),
                )
              }
              error={errors[`charge_${index}`]}
            />
            <ChoiceField
              label="Hình thức thanh toán"
              value={row.method || "transfer"}
              disabled={disabled}
              choices={[
                { value: "cash", label: "Tiền mặt" },
                { value: "transfer", label: "CK tài khoản cá nhân" },
                { value: "company_transfer", label: "CK tài khoản công ty" },
              ]}
              onChange={(value) =>
                changeCharges(
                  (d.extra_charges || []).map((item, i) =>
                    i === index
                      ? {
                        ...item,
                        method: value as "cash" | "transfer" | "company_transfer",
                      }
                      : item,
                  ),
                )
              }
            />
          </View>
        ))}
        {!!errors.extra_charges && (
          <Text style={{ color: theme.danger, fontSize: 13 }}>{errors.extra_charges}</Text>
        )}
        <Button
          size="sm"
          secondary
          icon={<Plus size={15} color={theme.text} />}
          label="Thêm khoản phí"
          disabled={disabled || (d.extra_charges?.length || 0) >= 20}
          onPress={() =>
            changeCharges([
              ...(d.extra_charges || []),
              { name: "", amount: "", method: defaultChargeMethod() },
            ])
          }
        />
      </DraftSection>

      <DraftSection title={composer ? "" : "Tổng giá trị hợp đồng"}>
        <MoneyField
          label="Tổng tiền thuê và phí khác (VNĐ)"
          value={d.total_amount}
          onChange={(value) => set("total_amount", value)}
          disabled={disabled || totalQuotedLocked}
          error={errors.total_amount}
        />
        <MoneyField
          label={d.reservation ? "Tổng tiền thuê và phí (VNĐ)" : "Tổng cần thu gồm cọc (VNĐ)"}
          value={String(totalDue)}
          onChange={(value) =>
            set(
              "total_amount",
              String(Math.max((Number(value) || 0) - (d.reservation ? 0 : depositAmountNum), 0)),
            )
          }
          disabled={disabled || !editingIssued}
          hint={
            d.reservation
              ? "Tiền giữ xe được trừ vào tiền thuê, không cộng thêm vào tổng. Xác nhận ở bước tiếp theo để ghi phiếu thu."
              : "Gồm cọc + tiền thuê + phí khác. Đây là số cần thu, chưa phải tiền đã nhận."
          }
        />
        {(!editingIssued || composer) && (
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            Bấm Hoàn tất & thanh toán để xác nhận tiền đã nhận, chọn tài khoản/tiền mặt và lưu hợp đồng. Có thể ghi nhận đã thanh toán đủ, thu một phần hoặc chưa thu.
          </Text>
        )}
      </DraftSection>

      {!composer && (d.ownership ||
        input.rental_type === "ownership" ||
        input.rental_type === "ownership_cd" ||
        !!d.custom_installments?.length) && (
          <Disclosure
            title="Kỳ đóng tiền"
            initial={!!d.custom_installments?.length}
          >
            <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
              Lịch riêng đã lưu: {d.custom_installments?.length || 0} kỳ.
            </Text>
            <Button
              size="sm"
              secondary
              label="Chỉnh lịch đóng tiền"
              disabled={disabled}
              onPress={() => setSchedule(true)}
            />
          </Disclosure>
        )}

      {evidencePhotos}

      {schedule && (
        <InstallmentSheet
          items={d.custom_installments || []}
          onClose={() => setSchedule(false)}
          onApply={(items) => {
            set("custom_installments", items);
            setSchedule(false);
          }}
        />
      )}
    </View>
  );
}

export function DraftSigning<T extends MobileContractFormInput>({
  input,
  change,
  disabled,
  editingIssued = false,
  customerFound = true,
  representativeName,
  evidencePhotos,
}: Props<T> & {
  editingIssued?: boolean;
  customerFound?: boolean;
  representativeName?: string;
  evidencePhotos?: ReactNode;
}) {
  const d = input.draft;
  const set = <K extends keyof MobileContractDraft>(
    key: K,
    value: MobileContractDraft[K],
  ) => change({ ...input, draft: { ...d, [key]: value } });

  return (
    <View style={{ gap: 14 }}>
      <DraftSection title="Ký kết & Ghi chú">
        <FormField
          label="Tài sản thế chấp / Đặt cọc tài sản"
          placeholder="Chi tiết giấy tờ hoặc tài sản đặt cọc"
          value={d.collateral_description}
          onChangeText={(value) => set("collateral_description", value)}
          editable={!disabled}
          multiline
          maxLength={4000}
        />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {["CCCD", "BLX"].map((option) => (
            <Chip
              key={option}
              label={option}
              selected={d.collateral_description === option}
              disabled={disabled}
              onPress={() => set("collateral_description", option)}
            />
          ))}
        </View>
        <FormField
          label="Người ký Bên A (Himoto)"
          placeholder="Theo đại diện đã chọn"
          value={d.staff_name || representativeName || ""}
          editable={!disabled && editingIssued}
          onChangeText={(staff_name) =>
            change({ ...input, draft: { ...d, staff_id: "", staff_name } })
          }
          maxLength={191}
        />
        <FormField
          label="Người ký Bên B (Khách thuê)"
          placeholder="Theo khách hàng đã chọn"
          value={d.customer.name}
          editable={!disabled && editingIssued}
          onChangeText={(name) =>
            change({
              ...input,
              draft: { ...d, customer: { ...d.customer, name } },
            })
          }
          maxLength={200}
        />
        <FormField
          label="Ghi chú hợp đồng"
          value={input.notes}
          onChangeText={(notes) => change({ ...input, notes })}
          editable={!disabled}
          multiline
          maxLength={4000}
        />
        <FormField
          label="Cảnh báo"
          value={d.customer.warning_note}
          onChangeText={(warning_note) =>
            change({
              ...input,
              draft: { ...d, customer: { ...d.customer, warning_note } },
            })
          }
          editable={!disabled && (editingIssued || customerFound)}
          multiline
          maxLength={4000}
        />
      </DraftSection>
      {evidencePhotos}
    </View>
  );
}

function InstallmentSheet({
  items,
  onClose,
  onApply,
}: {
  items: NonNullable<MobileContractDraft["custom_installments"]>;
  onClose: () => void;
  onApply: (
    items: NonNullable<MobileContractDraft["custom_installments"]>,
  ) => void;
}) {
  const theme = useTheme();
  const [rows, setRows] = useState(() =>
    items.map((value, index) => ({
      key: String(index),
      value: { ...value },
    })),
  );
  const next = useRef(items.length);
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const update = (key: string, value: Partial<(typeof items)[number]>) =>
    setRows((current) =>
      current.map((row) =>
        row.key === key ? { ...row, value: { ...row.value, ...value } } : row,
      ),
    );
  return (
    <EditorSheet title="Lịch đóng tiền" onClose={onClose}>
      <View style={{ padding: 18, gap: 14 }}>
        <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 22 }}>
          {rows.length} kỳ · Chọn Áp dụng để đưa thay đổi vào bản nháp.
        </Text>
        <Button
          secondary
          label="Thêm kỳ đóng"
          disabled={rows.length >= 3659}
          onPress={() => {
            const key = String(next.current++);
            setRows((current) => [
              ...current,
              { key, value: { due_at: "", amount: "" } },
            ]);
          }}
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => row.key}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={3}
        windowSize={5}
        renderItem={({ item, index }) => (
          <View
            style={{
              padding: 18,
              gap: 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.border,
            }}
          >
            <RentalDateTime
              label={`đóng kỳ ${index + 1}`}
              value={item.value.due_at}
              onChange={(due_at) => update(item.key, { due_at })}
            />
            <MoneyField
              label={`Số tiền kỳ ${index + 1} (VND)`}
              value={item.value.amount}
              onChange={(amount) => update(item.key, { amount })}
              disabled={false}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Bỏ kỳ ${index + 1}`}
              onPress={() =>
                setRows((current) =>
                  current.filter((row) => row.key !== item.key),
                )
              }
              style={{
                minHeight: 48,
                minWidth: 48,
                alignSelf: "flex-end",
                justifyContent: "center",
              }}
            >
              <Trash2 size={22} color={theme.danger} />
            </Pressable>
          </View>
        )}
      />
      {!keyboardVisible && (
        <View style={{ padding: 18, borderTopWidth: 1, borderTopColor: theme.border }}>
          <Button
            label="Áp dụng lịch đóng tiền"
            onPress={() => onApply(rows.map((row) => row.value))}
          />
        </View>
      )}
    </EditorSheet>
  );
}
