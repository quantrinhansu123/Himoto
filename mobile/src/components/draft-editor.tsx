import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Plus, Search, UserPlus } from "lucide-react-native";
import type {
  MobileContractDraft,
  MobileDraftCustomer,
  MobileDraftInput,
  MobileDraftOptions,
  MobileDraftProfile,
  MobileVehicleAvailability,
} from "@himoto/mobile-contract";
import {
  validDraftTime,
  draftWindowDifferences,
  alignDraftWindow,
} from "@himoto/mobile-draft-validation";
import { useSession } from "@/providers/session";
import { useTheme, dateTime } from "@/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useDraftWrite } from "@/hooks/use-draft-write";
import { ApiError } from "@/lib/api";
import {
  addDraftVehicle,
  clearDraftCustomer,
  emptyDraftVehicle,
  changeDraftTime,
  chooseDraftCustomer,
  chooseDraftType,
  draftErrors,
  draftSteps,
  errorDraftStep,
  newDraftInput,
  restoreDraftType,
  shiftDraftStartDate,
  syncDraftQuoteTotal,
  type DraftErrors,
} from "@/lib/draft-form";
import { Button, Card, InlineError, StateView, StatusBadge } from "./ui";
import { ContractTypeManager } from "./contract-type-manager";
import { ChoiceField, FormField } from "./form-fields";
import { DateField } from "./date-field";
import { RentalDateTime } from "./rental-date-time";
import { ConfirmEdit, EditorSheet } from "./editor-sheet";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { PrintPaper } from "./print-paper";
import { canFinalizeRentalContract, requiresOwnershipApproval } from "../../../shared/contract-approval";
import { DraftCustomerPicker, DraftVehiclePicker } from "./draft-pickers";
import { CustomerCreateSheet } from "./customer-editor";
import { useDraftWorkLifecycle } from "@/hooks/use-draft-work-lifecycle";
import { DraftWorkGate } from "./draft-work-gate";
import type { DraftWorkController, WorkLocalPhoto } from "@/lib/draft-work-controller";
import type { WorkLocalVideo } from '@/lib/draft-work-videos';
import { useContractPhotos } from "@/hooks/use-contract-photos";
import { ContractPhotoFields } from "./contract-photo-fields";
import { ContractPhotoSave } from "./contract-photo-save";
import { InlineRecordMedia } from "./inline-record-media";
import { CustomerPhotoCopyStage } from "./customer-photo-copy";
import { addRentalDays, addRentalDuration, rentalDayCount } from "../../../shared/rental-time";
import { plateSelectionIndex } from "../../../shared/mobile-plate-ocr";
import { mergeCustomerOcr } from "../../../shared/mobile-customer-ocr";
import {
  DraftFees,
  DraftRequirements,
  DraftParty,
  DraftPeople,
  DraftRepresentative,
  DraftSection,
  DraftSigning,
  DraftVehicleLines,
} from "./draft-document-fields";

export function DraftEditor({
  id,
  workId,
  backfill = false,
  reservation = false,
  defaultStore,
}: {
  id: string | null;
  workId?: string;
  backfill?: boolean;
  reservation?: boolean;
  defaultStore?: string;
}) {
  const { api, session } = useSession();
  const allowed =
    !!session?.user.permissions.includes("contracts.draft") &&
    session.user.permissions.includes("contracts.read");
  const valid = id === null || /^[1-9]\d{0,14}$/.test(id);
  const scope = [
    session?.user.id,
    session?.user.storeId,
    session?.user.allStores,
  ];
  const options = useQuery({
    queryKey: ["draft-options", ...scope],
    queryFn: ({ signal }) => api!.draftOptions(signal),
    enabled: !!api && allowed && valid,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const profile = useQuery({
    queryKey: ["draft-edit", ...scope, id],
    queryFn: ({ signal }) => api!.draft(id!, signal),
    enabled: !!api && allowed && valid && id !== null,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!allowed || !valid)
    return (
      <StateView
        title="Không mở được bản nháp"
        message="Kiểm tra liên kết và quyền soạn hợp đồng."
      />
    );
  if (options.isPending || (id !== null && profile.isPending))
    return <StateView title="Đang mở bản nháp" loading />;
  if (!options.data)
    return (
      <StateView
        title="Chưa tải được thông tin hợp đồng"
        message={options.error?.message}
        retry={() => {
          void options.refetch();
        }}
      />
    );
  if (
    id !== null &&
    profile.isError &&
    (!profile.data ||
      (profile.error instanceof ApiError &&
        [403, 404, 409].includes(profile.error.status)))
  )
    return (
      <StateView
        title="Chưa mở được bản nháp"
        message={profile.error.message}
        retry={() => {
          void profile.refetch();
        }}
      />
    );
  return (
    <DraftWorkGate
      key={`${api?.origin}:${session?.token}:${session?.user.permissions.join(",")}:${scope.join(":")}:${id || "new"}:${workId || ""}:${reservation ? "res" : ""}`}
      id={id}
      workId={workId}
      backfill={backfill}
    >
      {(work, initialPhotos, initialVideos) => (
        <DraftForm
          key={`${api?.origin}:${session?.token}:${session?.user.permissions.join(",")}:${scope.join(":")}:${id || "new"}:${work?.id || "memory"}:${reservation ? "res" : ""}`}
          id={
            work?.getHead()
              ? work.getHead()!.work.baseDraftId === null
                ? null
                : String(work.getHead()!.work.baseDraftId)
              : id
          }
          work={work}
          initialPhotos={initialPhotos}
          initialVideos={initialVideos}
          options={options.data!}
          backfill={backfill}
          reservation={reservation}
          defaultStore={defaultStore}
          profile={id === null ? undefined : profile.data}
        />
      )}
    </DraftWorkGate>
  );
}

function DraftForm({
  id,
  options,
  profile,
  work,
  initialPhotos,
  initialVideos,
  backfill = false,
  reservation = false,
  defaultStore,
}: {
  id: string | null;
  options: MobileDraftOptions;
  profile?: MobileDraftProfile;
  work: DraftWorkController | null;
  initialPhotos: WorkLocalPhoto[];
  initialVideos: WorkLocalVideo[];
  backfill?: boolean;
  reservation?: boolean;
  defaultStore?: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const { api, session } = useSession();
  const [input, setInput] = useState(() => {
    const raw =
      work?.initialInput ??
      (profile
        ? restoreDraftType(profile.input, options)
        : (() => {
          const value = newDraftInput(options);
          if (defaultStore && options.stores.some((s) => String(s.id) === defaultStore)) {
            value.draft.store_id = defaultStore;
            value.draft.vehicle_store_id = defaultStore;
            value.draft.customer_source_url =
              options.stores.find((s) => String(s.id) === defaultStore)?.name ?? "";
          }
          if (backfill) value.draft.backfill = { note: "" };
          else if (reservation) {
            value.draft.reservation = true;
            const nextStart = addRentalDuration(value.draft.start_date, 1, "day") || value.draft.start_date;
            const nextEnd = addRentalDuration(nextStart, 1, "day") || value.draft.end_date;
            value.draft = alignDraftWindow({
              ...value.draft,
              start_date: nextStart,
              end_date: nextEnd,
            });
          }
          return value;
        })());
    if (raw.draft.tls_staff_id && raw.draft.customer_source !== "TLS") {
      return { ...raw, draft: { ...raw.draft, customer_source: "TLS" } };
    }
    return raw;
  });
  const [baseline, setBaseline] = useState(() => JSON.stringify(input));
  const [step, setStep] = useState(work?.initialStep ?? 0);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [typeManager, setTypeManager] = useState(false);
  const [daysDraft, setDaysDraft] = useState<string | null>(null);
  const [lookup, setLookup] = useState(() => input.draft.customer_lookup || "");
  const [submittedLookup, setSubmittedLookup] = useState("");
  const debouncedLookup = useDebouncedValue(lookup.trim(), 350);
  const [selectedCustomerInfo, setSelectedCustomerInfo] = useState<{
    status: string;
    storeId: number | null;
    storeName: string;
  } | null>(null);
  const [printHtml, setPrintHtml] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const previewRequest = useRef<AbortController | null>(null);
  const nextAction = useRef<"issue" | "approve" | null>(null);
  useEffect(() => () => previewRequest.current?.abort(), []);

  const [customerPicker, setCustomerPicker] = useState(false);
  const [customerCreate, setCustomerCreate] = useState(false);
  const [vehiclePickerIndex, setVehiclePickerIndex] = useState<number | null>(null);
  const [alignWindow, setAlignWindow] = useState(false);
  const [pendingCustomer, setPendingCustomer] = useState<MobileDraftCustomer | null>(null);
  const [availabilityRequest, setAvailabilityRequest] = useState<{
    vehicleIds: number[];
    startsAt: string;
    endsAt: string;
    draftId?: number;
  } | null>(null);
  const [localError, setLocalError] = useState("");
  const [pickedVehiclePricing, setPickedVehiclePricing] = useState<{
    dailyPrice?: number | null;
    monthlyPrice?: number | null;
  } | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const { width, height } = useWindowDimensions();
  const compact = width > height && height < 500;

  const d = input.draft;
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  const [photoStage, setPhotoStage] = useState(false);
  const [copyStage, setCopyStage] = useState(false);
  function updateVehiclePricing(packageName: string, meta?: { dailyPrice?: number | null; monthlyPrice?: number | null }) {
    const daily = meta?.dailyPrice ?? null, monthly = meta?.monthlyPrice ?? null;
    setPickedVehiclePricing({ dailyPrice: daily, monthlyPrice: monthly });
    if (packageName === "Tùy chọn") return null;
    return packageName === "Theo tháng" ? monthly : daily && (packageName === "Theo tuần" ? daily * 7 : daily);
  }

  const photos = useContractPhotos({
    work,
    initialPhotos,
    initialVideos,
    draftId: id ? Number(id) : undefined,
    getVehicleIds: () => inputRef.current.draft.vehicles.map((v) => v.id),
    onVehicle: (meta, before, scan) => {
      const vehicle = meta.vehicle;
      const value = inputRef.current;
      const index = plateSelectionIndex(
        before,
        value.draft.vehicles.map((v) => v.id),
        vehicle.id,
        scan,
      );
      if (value.draft.vehicles[index]?.id === vehicle.id) return;
      const line = addDraftVehicle(
        { ...value, draft: { ...value.draft, vehicles: [value.draft.vehicles[index]] } },
        vehicle,
      ).draft.vehicles[0];
      const rate = index === 0 ? updateVehiclePricing(value.draft.package_name, meta) : null;
      change({
        ...value,
        draft: {
          ...value.draft,
          ...(index === 0 && meta.storeId ? { vehicle_store_id: String(meta.storeId) } : {}),
          ...(rate ? { unit_price: String(rate) } : {}),
          vehicles: value.draft.vehicles.map((v, i) => (i === index ? line : v)),
        },
      });
    },
    getCustomer: () => inputRef.current.draft.customer,
    onCustomerOcr: (fields, before, previous) => {
      const current = inputRef.current;
      const merged = mergeCustomerOcr(
        current.draft.customer as any,
        fields,
        before as any,
        previous,
      );
      const nextCustomer = { ...current.draft.customer, ...merged.applied };
      const idCardChanged =
        Boolean(merged.applied.id_card) &&
        merged.applied.id_card!.replace(/\s/g, "") !==
        (current.draft.customer.id_card || "").replace(/\s/g, "");
      const nextVehicles = current.draft.vehicles.map((v) => ({
        ...v,
        ...(!v.driver_name || v.driver_name === current.draft.customer.name
          ? { driver_name: nextCustomer.name }
          : {}),
        ...(!v.driver_license_number ||
          v.driver_license_number === current.draft.customer.driver_license_number
          ? { driver_license_number: nextCustomer.driver_license_number }
          : {}),
        ...(!v.driver_license_issued_on ||
          v.driver_license_issued_on === current.draft.customer.driver_license_issued_on
          ? { driver_license_issued_on: nextCustomer.driver_license_issued_on }
          : {}),
      }));
      const next: MobileDraftInput = {
        ...current,
        draft: {
          ...current.draft,
          ...(idCardChanged ? { customer_id: null } : {}),
          customer: nextCustomer,
          vehicles: nextVehicles,
        },
      };
      inputRef.current = next;
      setInput(next);
      if (idCardChanged && merged.applied.id_card) {
        setSelectedCustomerInfo(null);
        setLookup(merged.applied.id_card);
        setSubmittedLookup(merged.applied.id_card.trim());
      }
      return merged.applied;
    },
  });

  const dirty =
    JSON.stringify(input) !== baseline ||
    photos.photos.length > 0 ||
    photos.videos.length > 0;
  useDraftWorkLifecycle(!!work, photos.prepareTransition, (cause) =>
    setLocalError((cause as Error).message),
  );
  const stepRef = useRef(step);
  const [localSave, setLocalSave] = useState(
    () => work?.getState() ?? { saving: false, error: "", scopeChanged: false, waiting: false },
  );
  useEffect(() => {
    stepRef.current = step;
  }, [step]);
  useEffect(() => {
    if (!work) return;
    work.setReader(() => ({ input: inputRef.current, step: stepRef.current }));
    return work.subscribe(() => setLocalSave(work.getState()));
  }, [work]);
  useEffect(() => {
    if (work && dirty && !work.metadataReceipt()) work.schedule();
  }, [work, input, step, dirty]);
  useEffect(() => () => {
    if (work) void work.detach().catch(() => { });
  }, [work]);

  function reset(next: MobileDraftInput) {
    const normalized = restoreDraftType(next, options);
    setInput(normalized);
    setBaseline(JSON.stringify(normalized));
    setErrors({});
    setLocalError("");
    setStep(0);
    setAvailabilityRequest(null);
    setPendingCustomer(null);
    setAlignWindow(false);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  function reveal(fields: DraftErrors) {
    setErrors(fields);
    if (Object.keys(fields).length) setStep(errorDraftStep(fields));
    scroll.current?.scrollTo({ y: 0, animated: !reduced });
    AccessibilityInfo.announceForAccessibility("Kiểm tra thông tin bản nháp để tiếp tục.");
  }

  const write = useDraftWrite({
    id,
    work,
    beforeLeave: photos.prepareTransition,
    input,
    dirty,
    onReload: reset,
    onReset: () => reset(newDraftInput(options)),
    onError: reveal,
    onCommitted: (result) => {
      if (
        photos.getPhotos().some((row) => row.savedTo !== result.id) ||
        photos.getVideos().some((row) => row.savedTo !== result.id)
      ) {
        setPhotoStage(true);
        return true;
      }
      if (inputRef.current.draft.customer_id &&
        !work?.getHead()?.work.attempts.some(row => row.kind === 'copy' && row.state === 'committed' && row.acknowledged)) {
        setCopyStage(true);
        return true;
      }
      return false;
    },
    onOpen: (result) => {
      const action = nextAction.current;
      if (!action) return false;
      router.replace({ pathname: "/contract/[id]", params: { id: String(result.id) } });
      return true;
    },
  });

  const disabled =
    write.busy ||
    !!write.receipt ||
    !!pendingCustomer ||
    customerCreate ||
    localSave.scopeChanged ||
    localSave.waiting;
  const canReadCustomers = !!session?.user.permissions.includes("customers.read");
  const canWriteCustomers =
    canReadCustomers && !!session?.user.permissions.includes("customers.write");
  const canIssue = canFinalizeRentalContract(
    session ? { access_role: session.user.role, permissions: session.user.permissions } : null,
    input.rental_type,
  );
  const needsApproval = requiresOwnershipApproval(input.rental_type);

  const isValidLookupQuery = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const digits = trimmed.replace(/\D/g, "");
    if (digits.length >= 9) return true;
    return d.customer.customer_type === "foreign" && trimmed.length >= 4;
  };
  const activeLookup = submittedLookup || (isValidLookupQuery(debouncedLookup) ? debouncedLookup : "");

  const exactCustomer = useQuery({
    queryKey: [
      "draft-inline-customer",
      api?.origin,
      session?.user.id,
      session?.user.storeId,
      activeLookup,
    ],
    queryFn: ({ signal }) => api!.draftCustomer({ query: activeLookup }, signal),
    enabled: !!api && canReadCustomers && step === 1 && !!activeLookup,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });

  // Auto-select unique customer match when no customer is selected yet (matches Web ContractComposer).
  const autoAppliedLookup = useRef("");
  useEffect(() => {
    if (!activeLookup || !exactCustomer.data || exactCustomer.data.rows.length !== 1) return;
    const match = exactCustomer.data.rows[0];
    const sig = `${activeLookup}:${match.id}`;
    if (autoAppliedLookup.current === sig) return;
    if (!inputRef.current.draft.customer_id) {
      autoAppliedLookup.current = sig;
      const timer = setTimeout(() => {
        const applied = chooseDraftCustomer(inputRef.current, match);
        inputRef.current = applied;
        setInput(applied);
        setSelectedCustomerInfo({
          status: match.status,
          storeId: match.storeId,
          storeName: match.storeName,
        });
        setErrors({});
        write.clearError();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [activeLookup, exactCustomer.data, write]);

  const staff = useQuery({
    queryKey: ["draft-staff", session?.user.id],
    queryFn: ({ signal }) => api!.draftStaff(signal),
    enabled: !!api && (step === 0 || step === 1),
    staleTime: 60_000,
    gcTime: 60_000,
  });

  const availability = useQuery({
    queryKey: ["draft-availability", session?.user.id, availabilityRequest],
    queryFn: ({ signal }) => api!.draftAvailability(availabilityRequest!, signal),
    enabled: !!api && !!availabilityRequest,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const selected = d.vehicles.filter((row) => row.id).map((row) => Number(row.id));
  const currentSignature = JSON.stringify({
    vehicleIds: [...new Set(selected)].sort((a, b) => a - b),
    startsAt: d.start_date,
    endsAt: d.end_date,
    ...(id ? { draftId: Number(id) } : {}),
  });
  const availabilityCurrent =
    availabilityRequest && JSON.stringify(availabilityRequest) === currentSignature;

  function change(next: MobileDraftInput) {
    if (disabled) return;
    const synced = syncDraftQuoteTotal(next, false);
    inputRef.current = synced;
    setInput(synced);
    setErrors({});
    setLocalError("");
    write.clearError();
  }

  const set = <K extends keyof MobileContractDraft>(
    key: K,
    value: MobileContractDraft[K],
  ) => change({ ...input, draft: { ...d, [key]: value } });

  function jump(index: number) {
    Keyboard.dismiss();
    stepRef.current = index;
    setStep(index);
    if (work && dirty) {
      void work
        .flush(inputRef.current, index)
        .catch((cause) => setLocalError((cause as Error).message));
    }
    scroll.current?.scrollTo({ y: 0, animated: !reduced });
    AccessibilityInfo.announceForAccessibility(`Bước ${index + 1}: ${draftSteps[index]}`);
  }

  function save(action: "issue" | "approve" | null = null) {
    if (photos.picking || photos.pickingVideo || photos.reading) return;
    Keyboard.dismiss();
    const fields = draftErrors(input);
    if (Object.keys(fields).length) {
      reveal(fields);
      return;
    }
    if (action && !d.customer_id) {
      reveal({ id_card: "Tra cứu hoặc tạo hồ sơ khách trước khi hoàn tất." });
      return;
    }
    nextAction.current = action;
    void photos
      .ensurePersistent()
      .then(() => write.submit())
      .catch((cause) => setLocalError((cause as Error).message));
  }

  async function previewPrint() {
    if (!api || previewRequest.current) return;
    const controller = new AbortController();
    previewRequest.current = controller;
    setPreviewBusy(true);
    setLocalError("");
    Keyboard.dismiss();
    try {
      const preview = await api.draftPrintPreview(inputRef.current, controller.signal, id);
      if (!controller.signal.aborted) setPrintHtml(preview.html);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.fields) reveal(cause.fields);
      setLocalError((cause as Error).message);
    } finally {
      previewRequest.current = null;
      if (!controller.signal.aborted) setPreviewBusy(false);
    }
  }

  function check() {
    Keyboard.dismiss();
    if (
      !selected.length ||
      !validDraftTime(d.start_date) ||
      !validDraftTime(d.end_date) ||
      d.end_date <= d.start_date
    ) {
      setLocalError("Chọn xe và nhập đủ ngày giờ nhận/trả hợp lệ trước khi kiểm tra lịch.");
      scroll.current?.scrollTo({ y: 0, animated: !reduced });
      return;
    }
    const next = {
      vehicleIds: [...new Set(selected)].sort((a, b) => a - b),
      startsAt: d.start_date,
      endsAt: d.end_date,
      ...(id ? { draftId: Number(id) } : {}),
    };
    setLocalError("");
    if (JSON.stringify(next) === JSON.stringify(availabilityRequest)) void availability.refetch();
    else setAvailabilityRequest(next);
  }

  const typeChoices = options.types
    .filter((row) => row.active || row.id === d.contract_type_id)
    .map((row) => ({
      value: row.id,
      label: `${row.label}${row.active ? "" : " (đã ẩn)"}`,
    }));

  const branchName =
    options.stores.find((row) => String(row.id) === d.store_id)?.name || "";
  const isOwnership =
    d.ownership || input.rental_type === "ownership" || input.rental_type === "ownership_cd";
  const isOwnershipStoreName = (name: string) =>
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .includes("thue so huu");
  const ownershipVehicleStores = isOwnership
    ? options.vehicleStores.filter((row) => isOwnershipStoreName(row.name))
    : options.vehicleStores;
  const effectiveVehicleStores =
    ownershipVehicleStores.length > 0 ? ownershipVehicleStores : options.vehicleStores;
  const resolvedRepName =
    d.staff_name ||
    staff.data?.rows.find((row) => String(row.id) === d.staff_id)?.name ||
    "";
  const mediaBusy = photos.picking || photos.pickingVideo || photos.reading;
  const hasCustomerPhotos = !!d.customer_id && photos.photos.some(
    (row) => /^(customer-id-front|customer-id-back|customer-driver-license|driver-license)(-extra-\d+)?$/.test(row.slot),
  );
  const lockCustomerSwitch = Boolean(mediaBusy || hasCustomerPhotos);
  const props = { input, change, disabled, errors };

  const footerContent = (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: theme.border,
        backgroundColor: theme.surface,
      }}
    >
      <View
        style={{
          maxWidth: 724,
          width: "100%",
          alignSelf: "center",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", gap: 8 }}>
          {step > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Quay lại"
              disabled={disabled}
              onPress={() => jump(step - 1)}
              style={{
                minHeight: 44,
                minWidth: 44,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
                borderColor: theme.controlBorder,
                borderRadius: 12,
              }}
            >
              <ChevronLeft size={20} color={theme.text} accessible={false} />
            </Pressable>
          )}
          <Button
            size="sm"
            equalWidth
            label={needsApproval && !canIssue ? "Lưu nháp chờ duyệt" : "Lưu nháp"}
            loading={write.busy}
            disabled={
              !write.checked ||
              !!write.receipt ||
              !!pendingCustomer ||
              customerCreate ||
              mediaBusy ||
              localSave.scopeChanged ||
              localSave.waiting
            }
            onPress={() => save()}
          />
          {step < draftSteps.length - 1 && (
            <Button
              size="sm"
              equalWidth
              secondary
              label="Tiếp tục"
              disabled={disabled}
              onPress={() => jump(step + 1)}
            />
          )}
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button
            size="sm"
            equalWidth
            secondary
            label="Xem mẫu in"
            loading={previewBusy}
            disabled={disabled || mediaBusy}
            onPress={() => {
              void previewPrint();
            }}
          />
          {canIssue && (
            <Button
              size="sm"
              equalWidth
              label={
                needsApproval
                  ? "Duyệt hợp đồng"
                  : d.reservation
                    ? "Ghi nhận cọc giữ xe"
                    : "Hoàn tất & thanh toán"
              }
              disabled={disabled || !write.checked || mediaBusy || previewBusy}
              onPress={() => save(needsApproval ? "approve" : "issue")}
            />
          )}
        </View>
        {work && (
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: localSave.error ? theme.danger : theme.muted,
              fontSize: 12,
            }}
          >
            {localSave.error ||
              (localSave.saving
                ? "Đang giữ bản trên thiết bị…"
                : work.getHead()
                  ? "Đã giữ bản trên thiết bị"
                  : "Bản chưa có thay đổi")}
          </Text>
        )}
      </View>
    </View>
  );

  return (
    <SafeAreaView
      edges={compact ? ["top", "left", "right", "bottom"] : ["left", "right", "bottom"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <Stack.Screen
        options={{
          title: profile
            ? `Soạn ${profile.code}`
            : d.backfill
              ? "Nhập bổ sung lịch sử"
              : d.reservation
                ? "Nhận cọc giữ xe"
                : "Nhập hợp đồng",
          headerShown: !compact,
        }}
      />

      <View
        style={{
          backgroundColor: theme.surface,
          borderBottomWidth: 1,
          borderBottomColor: theme.border,
        }}
      >
        <View
          style={{
            maxWidth: 760,
            alignSelf: "center",
            width: "100%",
            paddingHorizontal: 10,
            paddingVertical: compact ? 2 : 6,
            flexDirection: "row",
            gap: 4,
          }}
        >
          {compact && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Quay lại"
              disabled={write.busy}
              onPress={() => router.back()}
              style={{
                minWidth: 44,
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <ChevronLeft size={22} color={theme.text} accessible={false} />
            </Pressable>
          )}
          {draftSteps.map((name, index) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityLabel={`Bước ${index + 1}: ${name}`}
              accessibilityState={{ selected: index === step, disabled }}
              disabled={disabled}
              onPress={() => jump(index)}
              style={{
                flex: 1,
                minHeight: compact ? 44 : 54,
                flexDirection: compact ? "row" : "column",
                paddingHorizontal: 4,
                paddingVertical: 5,
                gap: 3,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 10,
                backgroundColor: index === step ? theme.tint : theme.surface,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "800",
                  color: index === step ? theme.primary : theme.muted,
                }}
              >
                {index + 1}
              </Text>
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: "600",
                  textAlign: "center",
                  color: index === step ? theme.primary : theme.muted,
                }}
              >
                {name}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 16,
          gap: 14,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
          paddingBottom: 24,
        }}
        footer={footerContent}
      >
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "800" }}>
            {step + 1}. {draftSteps[step]}
          </Text>
          {!compact && (
            <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
              {d.reservation
                ? "Khách cọc chưa thuê xe: bấm Thêm mới và chỉ cần họ tên. Tiền giữ xe được trừ vào tiền thuê."
                : "Lưu nháp giữ thông tin đang nhập trên hệ thống, kể cả khi chưa điền đủ. Ngày giờ sử dụng giờ Việt Nam."}
            </Text>
          )}
        </View>

        {!!Object.keys(errors).length && (
          <Card
            style={{
              gap: 8,
              borderColor: theme.danger,
              backgroundColor: theme.dangerBackground,
              padding: 12,
            }}
          >
            <Text style={{ color: theme.danger, fontSize: 13.5, fontWeight: "800" }}>
              Cần kiểm tra các mục sau (chạm để chuyển tới bước tương ứng):
            </Text>
            {Object.entries(errors)
              .filter(([, msg]) => Boolean(msg))
              .map(([fieldKey, msg]) => {
                const targetStep = errorDraftStep({ [fieldKey]: msg });
                return (
                  <Pressable
                    key={fieldKey}
                    accessibilityRole="button"
                    onPress={() => jump(targetStep)}
                    style={({ pressed }) => ({
                      paddingVertical: 6,
                      paddingHorizontal: 10,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: theme.danger,
                      backgroundColor: pressed ? theme.tint : theme.surface,
                    })}
                  >
                    <Text style={{ color: theme.danger, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>
                      Bước {targetStep + 1} ({draftSteps[targetStep]}): {msg}
                    </Text>
                  </Pressable>
                );
              })}
          </Card>
        )}
        {!!localError && <InlineError message={localError} />}
        {!!write.error && (
          <View style={{ gap: 10 }}>
            <InlineError message={write.error} />
            <Button
              size="sm"
              secondary
              label="Kiểm tra lần lưu trước"
              loading={write.checking}
              onPress={() => {
                void write.checkPrevious();
              }}
            />
            {id && write.code === "DRAFT_CONFLICT" && (
              <Button
                size="sm"
                secondary
                label="Tải bản nháp mới"
                onPress={write.askReload}
              />
            )}
          </View>
        )}
        {write.receipt && (
          <Card style={{ gap: 12, borderColor: theme.primary }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>
              Lần lưu trước đã thành công
            </Text>
            <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
              Mở hồ sơ đã lưu để kiểm tra và tiếp tục bản nháp.
            </Text>
            <Button
              label={
                photos.photos.some((row) => row.savedTo !== write.receipt?.id) ||
                  photos.videos.some((row) => row.savedTo !== write.receipt?.id)
                  ? "Hoàn tất ảnh & video bản nháp đã lưu"
                  : d.customer_id
                    ? "Hoàn tất giấy tờ bản nháp đã lưu"
                    : "Xem bản nháp đã lưu"
              }
              loading={write.checking}
              onPress={() => {
                void write.openReceipt();
              }}
            />
            {id === null && !work && !photos.photos.length && !photos.videos.length && !d.customer_id && (
              <Button
                secondary
                label="Tạo bản nháp mới"
                loading={write.checking}
                onPress={() => {
                  void write.startAnother();
                }}
              />
            )}
          </Card>
        )}

        {/* STEP 1: Thông tin hợp đồng & Pháp lý */}
        {step === 0 && (
          <>
            {d.backfill && (
              <Card style={{ gap: 12, borderColor: theme.warning }}>
                <Text style={{ color: theme.warning, fontSize: 13.5, lineHeight: 20, fontWeight: "600" }}>
                  Nhập đúng ngày ký, giờ thuê, hẹn trả và các khoản thực tế đã nhận. Hợp đồng đã trả xe chỉ bổ sung lịch sử, không đổi trạng thái xe hiện tại.
                </Text>
                <ChoiceField
                  label="Tình trạng thực tế của hợp đồng"
                  value={d.backfill.returned_at === undefined ? "ongoing" : "returned"}
                  choices={[
                    { value: "ongoing", label: "Khách còn đang thuê" },
                    { value: "returned", label: "Khách đã trả xe từ trước" },
                  ]}
                  disabled={disabled}
                  onChange={(v) =>
                    set("backfill", {
                      note: d.backfill!.note,
                      ...(v === "returned" ? { returned_at: "" } : {}),
                    })
                  }
                />
                {d.backfill.returned_at !== undefined && (
                  <RentalDateTime
                    label="thực tế trả xe"
                    value={d.backfill.returned_at}
                    disabled={disabled}
                    error={errors.backfill_returned_at}
                    onChange={(value) =>
                      set("backfill", { ...d.backfill!, returned_at: value })
                    }
                  />
                )}
                <FormField
                  label="Lý do nhập bổ sung"
                  value={d.backfill.note}
                  editable={!disabled}
                  maxLength={1000}
                  multiline
                  error={errors.backfill}
                  onChangeText={(value) => set("backfill", { ...d.backfill!, note: value })}
                />
              </Card>
            )}

            <DraftSection title="Thông tin hợp đồng & Pháp lý">
              {!d.backfill && (
                <ChoiceField
                  label="Hình thức lập hồ sơ"
                  value={d.reservation ? "reservation" : "rental"}
                  choices={[
                    { value: "rental", label: "Nhập hợp đồng thuê xe" },
                    { value: "reservation", label: "Nhận cọc giữ xe (chưa giao xe)" },
                  ]}
                  disabled={disabled}
                  onChange={(value) => {
                    const nextReservation = value === "reservation";
                    if (nextReservation && !d.reservation) {
                      const nextStart = addRentalDuration(d.start_date, 1, "day") || d.start_date;
                      const nextEnd = addRentalDuration(nextStart, 1, "day") || d.end_date;
                      change({
                        ...input,
                        draft: alignDraftWindow({
                          ...d,
                          reservation: true,
                          start_date: nextStart,
                          end_date: nextEnd,
                        }),
                      });
                    } else {
                      set("reservation", nextReservation);
                    }
                  }}
                />
              )}
              <ChoiceField
                label="Loại hợp đồng"
                value={d.contract_type_id || ""}
                choices={typeChoices}
                disabled={disabled}
                error={errors.contract_type_id}
                onChange={(value) => {
                  const type = options.types.find((row) => row.id === value);
                  if (type) change(chooseDraftType(input, type));
                }}
              />
              {session?.user.permissions.includes("settings.write") &&
                session.user.permissions.includes("finance.write") && (
                  <Button
                    size="sm"
                    secondary
                    icon={<Plus size={14} color={theme.text} />}
                    label="Thêm / quản lý loại hợp đồng"
                    disabled={disabled}
                    onPress={() => setTypeManager(true)}
                  />
                )}
              {needsApproval && (
                <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                  {canIssue
                    ? "Kiểm tra hồ sơ, chọn Duyệt hợp đồng rồi xác nhận các khoản tiền để phát hành."
                    : "Lưu nháp chờ quản lý duyệt. Hợp đồng chỉ chuyển sang Đang thuê sau khi quản lý xác nhận duyệt."}
                </Text>
              )}
              {isOwnership && (
                <ChoiceField
                  label="Phân loại thuê sở hữu"
                  value={d.ownership_term_months || "custom"}
                  disabled={disabled}
                  choices={[
                    { value: "custom", label: "Chưa phân loại" },
                    ...["6", "9", "12", "18", "24"].map((value) => ({
                      value,
                      label: `${value} tháng`,
                    })),
                  ]}
                  onChange={(value) =>
                    set(
                      "ownership_term_months",
                      value as MobileContractDraft["ownership_term_months"],
                    )
                  }
                />
              )}
              <FormField
                label="Mã hợp đồng / Số HĐ giấy"
                value={d.contract_number}
                editable={!disabled}
                maxLength={32}
                onChangeText={(value) => set("contract_number", value)}
                hint="Nhập đúng số HĐ giấy. Khi hoàn tất, hệ thống và Telegram dùng số này, giữ nguyên số 0 đầu. Để trống để cấp số tự động."
                error={errors.contract_number}
              />
              <DateField
                label={`Ngày ký hợp đồng${!d.reservation ? " *" : ""}`}
                value={d.signed_on}
                onChange={(value) => set("signed_on", value)}
                disabled={disabled}
                error={errors.signed_on}
              />
              <DateField
                label="Ngày tạo / nhập hợp đồng"
                value={d.created_on}
                onChange={(value) => set("created_on", value)}
                disabled={disabled}
                error={errors.created_on}
              />
              <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                Ngày nhập hồ sơ trên hệ thống. Gợi ý hôm nay, có thể chọn ngày khác.
              </Text>
              <ChoiceField
                label="Liên kết nguồn khách"
                value={d.store_id}
                choices={options.stores.map((row) => ({
                  value: String(row.id),
                  label: row.name,
                }))}
                disabled={disabled || (!session?.user.allStores && options.stores.length <= 1)}
                error={errors.store_id}
                onChange={(value) =>
                  change({
                    ...input,
                    draft: {
                      ...d,
                      store_id: value,
                      vehicle_store_id: d.vehicle_store_id || d.store_id || value,
                      customer_source_url:
                        options.stores.find((row) => String(row.id) === value)?.name ?? "",
                    },
                  })
                }
                searchable
              />
              <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                {isOwnership
                  ? "Gồm kho Thuê sở hữu và Trụ sở chính (cùng nguồn khách thuê sở hữu)."
                  : "Cơ sở ghi nhận doanh thu hợp đồng, gợi ý theo hồ sơ khách."}
              </Text>

              {staff.isError && (
                <View style={{ gap: 8 }}>
                  <InlineError message="Chưa tải được gợi ý nhân viên; vẫn có thể nhập thủ công." />
                  <Button
                    size="sm"
                    secondary
                    label="Tải lại nhân sự"
                    onPress={() => {
                      void staff.refetch();
                    }}
                  />
                </View>
              )}

              <DraftPeople
                input={input}
                change={change}
                disabled={disabled}
                staff={staff.data?.rows || []}
                stores={options.vehicleStores}
                representative={false}
              />
            </DraftSection>

            <DraftRequirements {...props} />

            <Card style={{ padding: 14 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ color: theme.muted, fontSize: 13.5, fontWeight: "600" }}>
                  Trạng thái hợp đồng
                </Text>
                <StatusBadge status="draft" label="Lưu nháp" />
              </View>
            </Card>
          </>
        )}

        {/* STEP 2: Thông tin khách hàng (Bên B) */}
        {step === 1 && (
          <>
            <DraftSection title="Thông tin khách hàng (Bên B)">
              <ChoiceField
                label="Cửa hàng xe *"
                value={d.vehicle_store_id || d.store_id}
                choices={effectiveVehicleStores.map((row) => ({
                  value: String(row.id),
                  label: row.name,
                }))}
                disabled={disabled}
                error={errors.vehicle_store_id}
                searchable
                onChange={(value) =>
                  change({
                    ...input,
                    draft: {
                      ...d,
                      vehicle_store_id: value,
                      ...(!d.store_id ? { store_id: value } : {}),
                    },
                  })
                }
              />
              {isOwnership && (
                <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                  Hợp đồng thuê sở hữu chỉ giao xe từ kho Thuê sở hữu.
                </Text>
              )}
              <DraftRepresentative
                input={input}
                change={change}
                disabled={disabled}
                staff={staff.data?.rows ?? []}
                error={errors.staff_id}
              />
              {staff.isError && (
                <Button
                  size="sm"
                  secondary
                  label="Tải lại gợi ý nhân sự"
                  onPress={() => {
                    void staff.refetch();
                  }}
                />
              )}
            </DraftSection>

            {canReadCustomers && (
              <DraftSection title="Tra cứu khách hàng">
                {hasCustomerPhotos && (
                  <Text style={{ color: theme.muted }}>Để đổi khách, hãy gỡ ảnh giấy tờ vừa chọn cho khách hiện tại trước.</Text>
                )}
                <FormField
                  label={
                    d.reservation
                      ? "Tra cứu nếu đã có CCCD / SĐT — hoặc Thêm mới chỉ với tên"
                      : "Tra cứu theo CCCD / hộ chiếu / SĐT / liên hệ *"
                  }
                  placeholder="CCCD, hộ chiếu, SĐT hoặc liên hệ"
                  value={lookup}
                  editable={!disabled && !lockCustomerSwitch}
                  maxLength={100}
                  autoCapitalize="none"
                  returnKeyType="search"
                  onChangeText={(value) => {
                    setLookup(value);
                    setSubmittedLookup("");
                    autoAppliedLookup.current = "";
                    if (d.customer_id) {
                      setSelectedCustomerInfo(null);
                      change(clearDraftCustomer(input, value));
                    }
                  }}
                  onSubmitEditing={() => {
                    Keyboard.dismiss();
                    if (lookup.trim()) setSubmittedLookup(lookup.trim());
                  }}
                />
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    icon={<Search size={15} color={theme.text} />}
                    label="Tra cứu"
                    loading={exactCustomer.isFetching}
                    disabled={disabled || lockCustomerSwitch || !lookup.trim()}
                    onPress={() => {
                      Keyboard.dismiss();
                      const value = lookup.trim();
                      if (value === activeLookup) void exactCustomer.refetch();
                      else setSubmittedLookup(value);
                    }}
                  />
                  {canWriteCustomers && (
                    <Button
                      size="sm"
                      equalWidth
                      secondary={!(activeLookup && exactCustomer.data?.rows.length === 0)}
                      icon={
                        <UserPlus
                          size={15}
                          color={
                            activeLookup && exactCustomer.data?.rows.length === 0
                              ? theme.primaryText
                              : theme.text
                          }
                        />
                      }
                      label="Thêm mới"
                      disabled={disabled || lockCustomerSwitch || (!d.store_id && !d.vehicle_store_id)}
                      onPress={() => {
                        Keyboard.dismiss();
                        setCustomerCreate(true);
                      }}
                    />
                  )}
                </View>
                <Button
                  size="sm"
                  secondary
                  label="Chọn từ danh sách khách hàng"
                  disabled={disabled || lockCustomerSwitch}
                  onPress={() => {
                    Keyboard.dismiss();
                    setCustomerPicker(true);
                  }}
                />
                {!!activeLookup && exactCustomer.isError && (
                  <InlineError message={exactCustomer.error.message} />
                )}
                {!!activeLookup && exactCustomer.data?.rows.length === 0 && (
                  <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 13.5 }}>
                    {canWriteCustomers
                      ? "Chưa tìm thấy hồ sơ. Kiểm tra thông tin hoặc bấm Thêm mới."
                      : "Chưa tìm thấy hồ sơ. Kiểm tra lại thông tin tra cứu."}
                  </Text>
                )}
                {!!activeLookup &&
                  exactCustomer.data &&
                  exactCustomer.data.rows.length > 0 &&
                  (exactCustomer.data.rows.length > 1 || d.customer_id !== exactCustomer.data.rows[0].id) &&
                  exactCustomer.data.rows.map((customer) => (
                    <Button
                      key={customer.id}
                      size="sm"
                      secondary
                      label={`${customer.details.name} · ${customer.details.phone || customer.details.id_card || customer.id}${customer.status === "blacklist" || customer.status === "bad_debt" ? " · [CẢNH BÁO NỢ XẤU]" : customer.status === "warning" ? " · [Cần lưu ý]" : ""}`}
                      disabled={disabled || lockCustomerSwitch}
                      onPress={() => {
                        setInput(chooseDraftCustomer(input, customer));
                        setSelectedCustomerInfo({
                          status: customer.status,
                          storeId: customer.storeId,
                          storeName: customer.storeName,
                        });
                        setPendingCustomer(null);
                        setSubmittedLookup("");
                        setErrors({});
                        write.clearError();
                      }}
                    />
                  ))}
                {d.customer_id && selectedCustomerInfo && (
                  <View
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor:
                        selectedCustomerInfo.status === "blacklist" ||
                          selectedCustomerInfo.status === "bad_debt"
                          ? theme.danger
                          : selectedCustomerInfo.status === "warning"
                            ? theme.warning
                            : theme.border,
                      backgroundColor: theme.background,
                      gap: 6,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: "700", flex: 1 }}>
                        Hồ sơ khách hàng #{d.customer_id}
                      </Text>
                      <StatusBadge
                        status={selectedCustomerInfo.status}
                        label={
                          selectedCustomerInfo.status === "blacklist" ||
                            selectedCustomerInfo.status === "bad_debt"
                            ? "Khách bị chặn / Nợ xấu"
                            : selectedCustomerInfo.status === "warning"
                              ? "Có cảnh báo"
                              : selectedCustomerInfo.status === "draft"
                                ? "Hồ sơ nháp"
                                : "Đang hoạt động"
                        }
                      />
                    </View>
                    {(selectedCustomerInfo.status === "blacklist" ||
                      selectedCustomerInfo.status === "bad_debt") && (
                        <InlineError message="Cảnh báo: khách hàng bị chặn / có nợ xấu. Kiểm tra kỹ lịch sử trước khi giao xe." />
                      )}
                    <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                      Cơ sở nguồn khách (hồ sơ): {selectedCustomerInfo.storeName || "Chưa xác định"}
                      {"\n"}
                      Cơ sở ghi nhận doanh thu HĐ: {branchName || "Chưa chọn"}
                      {selectedCustomerInfo.storeId &&
                        d.store_id &&
                        String(selectedCustomerInfo.storeId) !== d.store_id
                        ? "\nLưu ý: Khách thuộc cơ sở khác với cơ sở lập hợp đồng."
                        : ""}
                    </Text>
                  </View>
                )}
              </DraftSection>
            )}

            {pendingCustomer && (
              <Card style={{ gap: 12, borderColor: theme.warning }}>
                <Text style={{ color: theme.text, fontWeight: "700", fontSize: 17 }}>
                  Dùng hồ sơ {pendingCustomer.details.name}?
                </Text>
                <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                  Thông tin khách và người thân trên bản nháp sẽ được cập nhật.
                  {id ? " Khi lưu, giấy tờ gắn với khách cũ sẽ được gỡ khỏi hợp đồng." : ""}
                </Text>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    size="sm"
                    equalWidth
                    secondary
                    label="Giữ hiện tại"
                    onPress={() => setPendingCustomer(null)}
                  />
                  <Button
                    size="sm"
                    equalWidth
                    label="Dùng hồ sơ này"
                    onPress={() => {
                      setInput(chooseDraftCustomer(input, pendingCustomer));
                      setSelectedCustomerInfo({
                        status: pendingCustomer.status,
                        storeId: pendingCustomer.storeId,
                        storeName: pendingCustomer.storeName,
                      });
                      setPendingCustomer(null);
                      setErrors({});
                      write.clearError();
                    }}
                  />
                </View>
              </Card>
            )}

            {!d.customer_id && (
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                Ô tên / CCCD / địa chỉ bên dưới bị khóa cho đến khi Tra cứu thấy khách hoặc bấm Thêm mới để tạo hồ sơ.
              </Text>
            )}

            <DraftParty
              {...props}
              disabled={disabled || !d.customer_id}
              allowCustomerTypeEdit={!disabled}
              licensePhotos={
                d.customer_id ? (
                  <ContractPhotoFields
                    photos={photos}
                    vehicles={d.vehicles}
                    disabled={disabled}
                    customerId={d.customer_id}
                    mode="license"
                    canOcr={canWriteCustomers || Boolean(session?.user.permissions.includes("contracts.draft"))}
                  />
                ) : undefined
              }
              identityPhotos={
                d.customer_id ? (
                  <ContractPhotoFields
                    photos={photos}
                    vehicles={d.vehicles}
                    disabled={disabled}
                    customerId={d.customer_id}
                    mode="customer"
                    foreign={d.customer.customer_type === "foreign"}
                    canOcr={canWriteCustomers || Boolean(session?.user.permissions.includes("contracts.draft"))}
                  />
                ) : undefined
              }
            />
          </>
        )}

        {/* STEP 3: Thông tin phương tiện */}
        {step === 2 && (
          <>
            <DraftSection title="Thông tin phương tiện">
              <RentalDateTime
                label={d.reservation ? "dự kiến nhận xe" : "thuê lúc"}
                value={d.start_date}
                onChange={(value) => {
                  setDaysDraft(null);
                  change(shiftDraftStartDate(input, value));
                }}
                disabled={disabled}
                error={errors.start_date}
              />
              <RentalDateTime
                label="hẹn trả"
                value={d.end_date}
                onChange={(value) => {
                  setDaysDraft(null);
                  change(changeDraftTime(input, "end_date", value));
                }}
                disabled={disabled}
                error={errors.end_date}
              />
              <FormField
                label="Số ngày thuê"
                value={daysDraft ?? rentalDayCount(d.start_date, d.end_date)}
                keyboardType="number-pad"
                maxLength={4}
                editable={!disabled}
                error={
                  daysDraft !== null && daysDraft.trim() !== "" && !addRentalDays(d.start_date, daysDraft.trim())
                    ? "Nhập số ngày hợp lệ từ 1 trở lên."
                    : errors.rental_days
                }
                onChangeText={(value) => {
                  const cleaned = value.replace(/\D/g, "");
                  setDaysDraft(cleaned);
                  const nextEnd = addRentalDays(d.start_date, cleaned);
                  if (nextEnd) {
                    setDaysDraft(null);
                    change(changeDraftTime(input, "end_date", nextEnd));
                  }
                }}
                hint="Nhập số ngày để tự tính ngày trả, giữ cùng giờ thuê. Có thể sửa hẹn trả trực tiếp. Doanh thu ghi theo ngày thực thu."
              />
              <ChoiceField
                label="Cửa hàng xe"
                value={d.vehicle_store_id || d.store_id}
                choices={effectiveVehicleStores.map((row) => ({
                  value: String(row.id),
                  label: row.name,
                }))}
                disabled={disabled}
                searchable
                onChange={(value) => set("vehicle_store_id", value)}
              />
              <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                Thời gian thuê và hẹn trả áp dụng cho các xe trong hợp đồng.
              </Text>
            </DraftSection>

            <DraftVehicleLines
              {...props}
              branchName={branchName}
              onPickVehicle={(index) => {
                Keyboard.dismiss();
                setVehiclePickerIndex(index);
              }}
            />

            <Button
              size="sm"
              secondary
              icon={<Plus size={15} color={theme.text} />}
              label="Thêm xe"
              disabled={disabled || d.vehicles.length >= 50}
              onPress={() => {
                Keyboard.dismiss();
                change({
                  ...input,
                  draft: {
                    ...d,
                    vehicles: [
                      ...d.vehicles,
                      { ...emptyDraftVehicle(), rent_at: d.start_date, return_at: d.end_date },
                    ],
                  },
                });
              }}
            />

            <DraftSection title="Đối chiếu lịch xe">
              <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                {selected.length} xe đã chọn · {dateTime(d.start_date)} → {dateTime(d.end_date)}
              </Text>
              {draftWindowDifferences(d).length > 0 && (
                <View style={{ gap: 10 }}>
                  <InlineError message="Có dòng xe còn lưu thời gian khác với lịch hợp đồng. Đối chiếu và đồng bộ trước khi phát hành." />
                  <Button
                    size="sm"
                    secondary
                    label="Đồng bộ lịch các xe"
                    disabled={
                      disabled ||
                      !validDraftTime(d.start_date) ||
                      !validDraftTime(d.end_date) ||
                      d.end_date <= d.start_date
                    }
                    onPress={() => setAlignWindow(true)}
                  />
                </View>
              )}
              <Button
                size="sm"
                secondary
                label="Kiểm tra lịch thuê"
                disabled={disabled}
                loading={availability.isFetching && !!availabilityCurrent}
                onPress={check}
              />
              {availabilityRequest && !availabilityCurrent && (
                <Text accessibilityRole="alert" style={{ color: theme.warning, fontSize: 13.5, lineHeight: 20 }}>
                  Xe hoặc thời gian đã đổi. Kiểm tra lại lịch trước khi phát hành.
                </Text>
              )}
              {availabilityCurrent && availability.isError && (
                <InlineError message={availability.error.message} />
              )}
              {availabilityCurrent && availability.data && (
                <Availability
                  value={availability.data}
                  labels={Object.fromEntries(
                    d.vehicles.map((row) => [Number(row.id), `${row.license} · ${row.name}`]),
                  )}
                />
              )}
            </DraftSection>

            <ContractPhotoFields
              photos={photos}
              vehicles={d.vehicles}
              disabled={disabled}
              mode="plates"
              canOcr
            />

            <ContractPhotoFields
              photos={photos}
              vehicles={d.vehicles}
              disabled={disabled}
              mode="vehicle"
              canOcr={canWriteCustomers}
            />
          </>
        )}

        {/* STEP 4: Chi phí */}
        {step === 3 && (
          <DraftFees
            {...props}
            pickedVehiclePricing={pickedVehiclePricing}
            evidencePhotos={
              <ContractPhotoFields
                photos={photos}
                vehicles={d.vehicles}
                disabled={disabled}
                mode="evidence"
                canOcr={canWriteCustomers}
                hint="Chụp hợp đồng giấy đã ký và bill CK / tổng tiền mặt. Cùng các ô ở mục Ký kết; lưu với bản nháp, gửi Telegram khi bấm Gửi toàn bộ."
              />
            }
          />
        )}

        {/* STEP 5: Ký kết & Ghi chú */}
        {step === 4 && (
          <>
            <DraftSigning
              {...props}
              customerFound={Boolean(d.customer_id)}
              representativeName={resolvedRepName}
              evidencePhotos={
                <ContractPhotoFields
                  photos={photos}
                  vehicles={d.vehicles}
                  disabled={disabled}
                  mode="evidence"
                  canOcr={canWriteCustomers}
                  hint="Chụp hợp đồng giấy sau khi ký và bill CK nếu thu chuyển khoản. Ảnh giữ cùng bản nháp."
                />
              }
            />
            {id && (
              <InlineRecordMedia
                target={{ entity: "contracts", id: Number(id), kind: "rental", referenceId: Number(id) }}
                title="Ảnh & video đã lưu trong bản nháp"
                description="Xem, bổ sung hoặc xóa trực tiếp ảnh/video đã lưu trên hệ thống của bản nháp này."
                defaultCollapsed
                disabled={disabled}
              />
            )}
            <DraftSection title="Rà soát bản nháp">
              <Summary label="Loại hợp đồng" value={d.contract_type_name || "Chưa chọn"} />
              <Summary label="Cơ sở" value={branchName || "Chưa chọn"} />
              <Summary label="Khách thuê" value={d.customer.name || "Chưa điền"} />
              <Summary label="Xe đã chọn" value={`${selected.length} xe`} />
              <Summary label="Nhận xe" value={dateTime(d.start_date)} />
              <Summary label="Hẹn trả" value={dateTime(d.end_date)} />
            </DraftSection>
          </>
        )}
      </KeyboardFormScrollView>

      {!!printHtml && (
        <EditorSheet title="Xem mẫu in" onClose={() => setPrintHtml("")}>
          <View style={{ flex: 1 }}>
            <PrintPaper html={printHtml} />
          </View>
          {Platform.OS !== "web" && (
            <View
              style={{
                padding: 14,
                flexDirection: "row",
                gap: 10,
                borderTopWidth: 1,
                borderTopColor: theme.border,
                backgroundColor: theme.surface,
              }}
            >
              <Button
                size="sm"
                equalWidth
                label="Mở hộp thoại in"
                onPress={() => {
                  void (async () => {
                    try {
                      const Print = await import("expo-print");
                      await Print.printAsync({
                        html: printHtml,
                        width: 841.89,
                        height: 595.28,
                        orientation: Print.Orientation.landscape,
                      });
                    } catch (e) {
                      setLocalError((e as Error).message);
                    }
                  })();
                }}
              />
              <Button
                size="sm"
                equalWidth
                secondary
                label="Chia sẻ PDF"
                onPress={() => {
                  void (async () => {
                    try {
                      const Print = await import("expo-print");
                      const Sharing = await import("expo-sharing");
                      const generated = await Print.printToFileAsync({
                        html: printHtml,
                        width: 841.89,
                        height: 595.28,
                        margins: { top: 0, left: 0, right: 0, bottom: 0 },
                      });
                      if (await Sharing.isAvailableAsync()) {
                        await Sharing.shareAsync(generated.uri, {
                          mimeType: "application/pdf",
                          UTI: "com.adobe.pdf",
                          dialogTitle: "Himoto · Mẫu in hợp đồng",
                        });
                      }
                    } catch (e) {
                      setLocalError((e as Error).message);
                    }
                  })();
                }}
              />
            </View>
          )}
        </EditorSheet>
      )}

      {customerCreate && (
        <CustomerCreateSheet
          storeId={Number(d.store_id) || session?.user.storeId || null}
          idCard={
            /^\d{9}$|^\d{12}$/.test(lookup.replace(/\s/g, ""))
              ? lookup.replace(/\s/g, "")
              : d.customer.customer_type === "foreign"
                ? lookup.trim()
                : ""
          }
          foreign={d.customer.customer_type === "foreign"}
          startDraft={Boolean(d.reservation)}
          onClose={() => setCustomerCreate(false)}
          onPick={(row) => {
            setInput((current) => chooseDraftCustomer(current, row));
            setSelectedCustomerInfo({
              status: row.status,
              storeId: row.storeId,
              storeName: row.storeName,
            });
            setCustomerCreate(false);
            setErrors({});
            write.clearError();
            scroll.current?.scrollTo({ y: 0, animated: false });
          }}
        />
      )}

      {typeManager && (
        <ContractTypeManager
          onClose={() => setTypeManager(false)}
          onCreated={(type) => {
            change(
              chooseDraftType(inputRef.current, {
                id: type.id,
                label: type.label,
                rentalType: type.rental_type,
                termMonths: type.term_months,
                active: type.active,
              }),
            );
            setTypeManager(false);
          }}
        />
      )}

      {customerPicker && (
        <DraftCustomerPicker
          onClose={() => setCustomerPicker(false)}
          onPick={(row) => {
            setCustomerPicker(false);
            change(chooseDraftCustomer(input, row));
            setSelectedCustomerInfo({
              status: row.status,
              storeId: row.storeId,
              storeName: row.storeName,
            });
            setPendingCustomer(null);
            setErrors({});
            write.clearError();
            scroll.current?.scrollTo({ y: 0, animated: false });
          }}
        />
      )}

      {vehiclePickerIndex !== null && (
        <DraftVehiclePicker
          stores={effectiveVehicleStores}
          initialStore={d.vehicle_store_id || d.store_id}
          rentalWindow={{ startsAt: d.start_date, endsAt: d.end_date, ...(id ? { draftId: Number(id) } : {}) }}
          ownershipStoreIds={
            isOwnership && ownershipVehicleStores.length > 0
              ? ownershipVehicleStores.map((s) => s.id)
              : undefined
          }
          historical={Boolean(d.backfill?.returned_at)}
          monthly={d.package_name === "Theo tháng"}
          selectedIds={d.vehicles
            .filter((_, i) => i !== vehiclePickerIndex)
            .map((row) => row.id)}
          onClose={() => setVehiclePickerIndex(null)}
          onPick={(row, meta) => {
            try {
              const targetIdx = vehiclePickerIndex;
              const prevRow = d.vehicles[targetIdx] ?? emptyDraftVehicle();
              const mergedLine = addDraftVehicle(
                { ...input, draft: { ...d, vehicles: [{ ...prevRow, id: "" }] } },
                row,
              ).draft.vehicles[0];
              let next: MobileDraftInput = {
                ...input,
                draft: {
                  ...d,
                  ...(targetIdx === 0 && meta?.storeId
                    ? { vehicle_store_id: String(meta.storeId) }
                    : {}),
                  vehicles: d.vehicles.map((v, i) => (i === targetIdx ? mergedLine : v)),
                },
              };
              const pickedRate = targetIdx === 0 ? updateVehiclePricing(d.package_name, meta) : null;
              if (pickedRate) next = { ...next, draft: { ...next.draft, unit_price: String(pickedRate) } };
              change(next);
              setVehiclePickerIndex(null);
            } catch (failure) {
              setLocalError((failure as Error).message);
              setVehiclePickerIndex(null);
            }
          }}
        />
      )}

      {alignWindow && (
        <ConfirmEdit
          title="Đồng bộ lịch các xe?"
          message="Thời gian lưu trên các dòng xe sẽ đổi theo ngày nhận và hẹn trả chung của hợp đồng. Kiểm tra rồi lưu nháp để giữ thay đổi."
          confirmLabel="Áp dụng lịch hợp đồng"
          onCancel={() => setAlignWindow(false)}
          onConfirm={() => {
            change({ ...input, draft: alignDraftWindow(d) });
            setAlignWindow(false);
            setAvailabilityRequest(null);
          }}
        />
      )}

      {photoStage && write.receipt && (
        <ContractPhotoSave
          contractId={write.receipt.id}
          revision={write.receipt.revision}
          copyAfter={!!d.customer_id}
          documents={photos}
          vehicles={d.vehicles}
          onClose={() => setPhotoStage(false)}
          onComplete={async () => {
            await write.completePhotos();
          }}
        />
      )}

      {copyStage && write.receipt && (
        <CustomerPhotoCopyStage
          id={write.receipt.id}
          revision={write.receipt.revision}
          work={work}
          onClose={() => setCopyStage(false)}
          onComplete={async () => {
            await write.completePhotos();
          }}
        />
      )}

      {(write.exit || write.reload) && (
        <ConfirmEdit
          title={
            write.busy
              ? "Đang lưu bản nháp"
              : write.reload
                ? "Tải bản nháp mới?"
                : "Rời bản nháp?"
          }
          message={
            write.busy
              ? "Chờ máy chủ xác nhận kết quả lưu."
              : write.reload
                ? "Thông tin đang nhập sẽ được thay bằng bản mới từ máy chủ."
                : work
                  ? "Bản đang soạn và ảnh sẽ được giữ trên thiết bị. Mở lại bằng tài khoản này để tiếp tục."
                  : "Thông tin chưa lưu sẽ mất. Nếu vừa gửi lưu, có thể kiểm tra kết quả khi mở lại bản nháp."
          }
          busy={write.busy}
          onCancel={write.dismissPrompt}
          onConfirm={
            write.reload
              ? () => {
                void write.loadLatest();
              }
              : write.leave
          }
          confirmLabel={write.reload ? "Tải bản nháp mới" : "Rời bản nháp"}
        />
      )}
    </SafeAreaView>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ color: theme.muted, fontSize: 12.5 }}>{label}</Text>
      <Text style={{ color: theme.text, fontSize: 15, fontWeight: "600" }}>{value}</Text>
    </View>
  );
}

function Availability({
  value,
  labels,
}: {
  value: MobileVehicleAvailability;
  labels: Record<number, string>;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
        Đã kiểm tra lúc {dateTime(value.checkedAt)}. Lịch được kiểm tra lại khi phát hành.
      </Text>
      {value.vehicles.map((row) => (
        <View key={row.id} style={{ gap: 6 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 15.5, fontWeight: "700" }}>
            {labels[row.id] || "Xe đã chọn"}
          </Text>
          <StatusBadge status={row.status} />
          <Text
            style={{
              fontSize: 13.5,
              lineHeight: 20,
              color: row.hasHardBlocker
                ? theme.danger
                : row.reservationOverlap
                  ? theme.warning
                  : theme.success,
            }}
          >
            {row.hasHardBlocker
              ? "Có hợp đồng chưa đóng"
              : row.reservationOverlap
                ? "Chồng lịch xe đã cọc"
                : "Chưa thấy hợp đồng cản lịch trong lần kiểm tra này"}
          </Text>
          {row.blockers.map((blocker, index) => (
            <Text
              key={index}
              style={{
                color: blocker.severity === "hard" ? theme.danger : theme.warning,
                fontSize: 12.5,
                lineHeight: 19,
              }}
            >
              {blocker.code} · {blocker.storeName}
              {blocker.startsAt ? ` · ${dateTime(blocker.startsAt)}` : ""}
            </Text>
          ))}
          {row.blockersTotal > row.blockers.length && (
            <Text style={{ color: theme.muted, fontSize: 12.5 }}>
              Hiển thị {row.blockers.length}/{row.blockersTotal} lịch cản.
            </Text>
          )}
          {row.draftsTotal > 0 && (
            <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 19 }}>
              Còn {row.draftsTotal} bản nháp có chọn xe này.
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}
