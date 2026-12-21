import { applyShiftStore, headquartersText, headquartersTitle, HQ_SHIFT_TABS, HQ_STOCK_FIELDS } from "../../../shared/headquarters-shift";
import { SafeAreaView } from "react-native-safe-area-context";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, usePreventRemove } from "expo-router";
import { uuid } from "expo";
import { Pressable, ScrollView, Text, View, type ScrollViewInstance } from "react-native";
import { AlertCircle, CheckCircle2, RefreshCw, Save } from "lucide-react-native";
import {
  SHIFT_SUMMARY_GROUPS,
  shiftReportTypeLabel,
  emptyShiftSummary,
  parseShiftInput,
  shiftVehicleTotal,
  OWNERSHIP_REPORT_GROUPS,
  blankOwnershipReport,
  validateOwnershipSubmission,
  reconciliation,
  type ShiftInput,
  type ShiftMedia,
  type ShiftReport,
  type ShiftReportType,
  type MobileShiftOptions,
  type ShiftAutofillResult,
  type ShiftAutofillSection,
  type ShiftTransfer,
} from "../../../shared/mobile-shift-reports";
import { shiftTelegramText } from "../../../shared/shift-telegram-text";
import { isOwnershipEndShift, OWNERSHIP_END_SHIFT_FIELDS, OWNERSHIP_PHOTO_NOTICE } from "../../../shared/ownership-report";
import { OWNERSHIP_END_SHIFT_TABS, SHIFT_REPORT_TABS } from "../../../shared/shift-report-workflow";
import { MOBILE_SHIFT_VIDEO_SECONDS } from "../../../shared/mobile-video";
import { compareShiftStock, unexplainedShiftStock, isShiftStockDay } from "../../../shared/shift-stock-check";
import {
  blankEndShiftFields,
  restoreShiftDraft,
  selectShiftStore,
  serializeShiftDraft,
  shiftFormIssues,
  type ShiftFormIssue,
} from "../../../shared/shift-report-fields";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "@/components/toast";
import { pendingWrites } from "@/lib/pending-writes";
import { requireShiftPhotosSaved } from "@/lib/shift-photo-work";
import { ApiError } from "@/lib/api";
import { isDefiniteClientRejection } from "@/lib/write-error";
import { useTheme, money } from "@/theme";
import { CheckboxField, ChoiceField, FormField } from "./form-fields";
import { DateField } from "./date-field";
import { ShiftNumberField } from "./shift-number-field";
import { Button, Card, InfoBanner, InlineError } from "./ui";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import { ConfirmEdit } from "./editor-sheet";
import { ShiftGpsAlerts } from "./shift-gps-alerts";
import { ShiftStockPhotos } from "./shift-stock-photos";
import {
  ShiftInlineEvidence,
  disposePendingShiftMedia,
  uploadPendingShiftMediaItem,
  type PendingShiftMediaItem,
} from "./shift-inline-evidence";
import { FileExportButton } from "./file-export-button";

const INVENTORY_TABS = [
  ["vehicles", "Tổng kết xe"],
  ["batteries", "Pin cửa hàng"],
  ["transfers", "Xe điều chuyển"],
] as const;
type InventoryTab = (typeof INVENTORY_TABS)[number][0];

type SavePlan = {
  input: ShiftInput;
  submit: boolean;
  draftSaved: boolean;
  draftKey: string;
  draftRevision?: number;
  draftRecordId?: number;
  savedDraftId?: number;
  submitKey: string;
  submitRevision?: number;
};

const transferTime = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  hour: "2-digit",
  minute: "2-digit",
});
const transferResolvedTime = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
const transferStatuses: Record<ShiftTransfer["status"], string> = {
  pending: "Đã đi · Chưa nhận",
  received: "Đã nhận",
  rejected: "Đã từ chối",
  cancelled: "Đã hủy",
};

function blank(store: number, reportType: ShiftReportType, staffName: string): ShiftInput {
  return {
    report_type: reportType,
    store_id: store,
    date: new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10),
    staff: staffName,
    vehicles: 0,
    batteries: 0,
    charged: 0,
    rented_batteries: 0,
    transfers: 0,
    cash: 0,
    personal: 0,
    company: 0,
    electricity_off: false,
    notes: "",
    summary: emptyShiftSummary(),
    daily_vehicles: 0,
    monthly_vehicles: 0,
    other_vehicles: 0,
  };
}

export function ShiftEditor({
  record: initialRecord,
  options,
  initialStore,
  initialReportType = "end_shift",
}: {
  record: ShiftReport | null;
  options: MobileShiftOptions;
  initialStore?: string;
  initialReportType?: ShiftReportType;
}) {
  const { api, session } = useSession();
  const cache = useQueryClient();
  const theme = useTheme();

  const [record, setRecord] = useState<ShiftReport | null>(initialRecord);
  const [input, setInput] = useState<ShiftInput>(() => {
    if (initialRecord) {
      const restored = restoreShiftDraft({
        ...initialRecord.payload,
        summary: initialRecord.payload.summary || emptyShiftSummary(),
        rented_batteries: initialRecord.payload.rented_batteries ?? 0,
        daily_vehicles: initialRecord.payload.daily_vehicles ?? 0,
        monthly_vehicles: initialRecord.payload.monthly_vehicles ?? 0,
        other_vehicles: initialRecord.payload.other_vehicles ?? 0,
      });
      const storeKind = options.stores.find((s) => s.id === restored.store_id)?.kind;
      if (isOwnershipEndShift(restored, storeKind) && !restored.staff.trim()) {
        restored.staff = session?.user.name?.trim() || "";
      }
      return applyShiftStore(restored,options.stores.find(s=>s.id===restored.store_id)?.name??initialRecord.store_name);
    }
    const selected = Number(initialStore);
    const value = blank(
      options.stores.some((s) => s.id === selected) &&
        (session!.user.allStores || selected === session!.user.storeId)
        ? selected
        : session!.user.allStores
          ? 0
          : session!.user.storeId || 0,
      initialReportType,
      session?.user.name?.trim() || "",
    );
    if (options.stores.find((s) => s.id === value.store_id)?.kind === "lease_to_own") {
      value.ownership_report = blankOwnershipReport();
    }
    return applyShiftStore(initialReportType === "end_shift" ? blankEndShiftFields(value) : value,
      options.stores.find(s=>s.id===value.store_id)?.name);
  });

  const storeKind = options.stores.find((s) => s.id === input.store_id)?.kind;
  const compact = isOwnershipEndShift(input, storeKind);
  const hq = input.headquarters_inventory;
  const tabs = hq ? HQ_SHIFT_TABS : compact ? OWNERSHIP_END_SHIFT_TABS : SHIFT_REPORT_TABS;
  const [baseline, setBaseline] = useState(() => JSON.stringify(input));
  const [tab, setTab] = useState(hq ? "inventory" : compact ? "ownership" : "information");
  const [inventoryTab, setInventoryTab] = useState<InventoryTab>("vehicles");
  const [working, setWorking] = useState(false);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const busy = working || pickingPhoto;
  const [busyAction, setBusyAction] = useState<"draft" | "submit" | "delete" | null>(null);
  const [saveStatus, setSaveStatus] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [deletingMedia, setDeletingMedia] = useState<ShiftMedia | null>(null);
  const [exit, setExit] = useState<(() => void) | null>(null);
  const [filled, setFilled] = useState<Record<string, ShiftAutofillResult>>({});
  const [leaving, setLeaving] = useState(false);
  const [inventoryDetailOpen, setInventoryDetailOpen] = useState(false);
  const [issues, setIssues] = useState<ShiftFormIssue[]>([]);
  const [duplicate, setDuplicate] = useState(false);
  const [pendingMedia, setPendingMedia] = useState<PendingShiftMediaItem[]>([]);
  const [invalidVideoIds, setInvalidVideoIds] = useState<Record<string, boolean>>({});
  const [stockState, setStockState] = useState<{ hasPhoto: boolean; blocking: boolean }>({ hasPhoto: false, blocking: false });
  const pendingMediaRef = useRef<PendingShiftMediaItem[]>([]);
  const pendingPlanRef = useRef<SavePlan | null>(null);
  const deleteKeyRef = useRef<{ fileId: string; key: string } | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const [transferPreview, setTransferPreview] = useState<{
    key: string;
    rows?: ShiftTransfer[];
    error?: string;
  }>({ key: "" });

  const alive = useRef(true);
  const running = useRef(false);
  const started = useRef(new Set<string>());
  const loadingTransferRef = useRef("");

  useEffect(() => {
    pendingMediaRef.current = pendingMedia;
  }, [pendingMedia]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      disposePendingShiftMedia(pendingMediaRef.current);
    };
  }, []);

  // Load recent reports for this store to provide dynamic Web-parity suggestions in Safety tab.
  const storeHistoryQuery = useQuery({
    queryKey: ["shift-store-suggestions", session?.user.id, input.store_id, input.report_type ?? "end_shift"],
    queryFn: ({ signal }) =>
      api!.shifts(
        new URLSearchParams({
          store_id: String(input.store_id),
          report_type: input.report_type ?? "end_shift",
        }).toString(),
        signal,
      ),
    enabled: Boolean(!hq && api && input.store_id > 0),
    staleTime: 120_000,
    retry: false,
  });

  const historyRows = storeHistoryQuery.data?.rows ?? [];
  const deviceOptions = Array.from(
    new Set([
      "Đèn chiếu sáng, quạt, điều hòa, máy tính, bộ sạc pin",
      ...historyRows
        .map((row) => row.payload.electrical_devices?.trim())
        .filter((value): value is string => Boolean(value)),
    ]),
  ).slice(0, 6);
  const noteOptions = Array.from(
    new Set([
      "Không",
      ...historyRows.map((row) => row.payload.notes?.trim()).filter((value): value is string => Boolean(value)),
    ]),
  ).slice(0, 6);

  const dirty = JSON.stringify(input) !== baseline || pendingMedia.length > 0;
  const disablePrevention = usePreventRemove(!leaving && (dirty || busy || unconfirmed), ({ repeat }) => {
    if (!busy) setExit(() => repeat);
  });

  useEffect(() => {
    started.current.clear();
  }, [input.store_id, input.date]);

  const update = <K extends keyof ShiftInput>(key: K, value: ShiftInput[K]) => {
    setNotice("");
    if (key === "store_id" || key === "date") {
      setDuplicate(false);
    }
    if (key === "store_id") {
      const store=options.stores.find(s=>s.id===value);
      const next=selectShiftStore(input,Number(value),store);
      setIssues([]);setError("");setInput(next);
      if(next.headquarters_inventory)setTab("inventory");
      return;
    }
    setInput((previous) => ({
      ...previous,
      [key]: value,
      ...(key === "date"
        ? {
            summary: emptyShiftSummary(),
            ownership_report:
              previous.ownership_report
                ? blankOwnershipReport()
                : undefined,
          }
        : {}),
    }));
  };

  const refreshSavedRecord = useCallback(
    async (reportId: number) => {
      if (!api) return null;
      const latest = await api.shift(String(reportId));
      if (alive.current) {
        setRecord(latest);
        if (latest.stock_captures && !latest.payload.headquarters_inventory) {
          setInput((current) => ({ ...current, vehicles: latest.stock_captures!.length }));
        }
      }
      return latest;
    },
    [api],
  );

  async function fill(section: ShiftAutofillSection, silent = false) {
    if (!api || running.current || unconfirmed) return;
    if (!input.store_id || !input.date) {
      setTab("information");
      setError("Chọn PGD và ngày báo cáo ở tab Thông tin trước khi tự điền.");
      return;
    }
    running.current = true;
    setWorking(true);
    setError("");
    setNotice("");
    const store = input.store_id;
    const date = input.date;
    try {
      const result = await api.shiftAutofill(store, date, section);
      if (!alive.current) return;
      const inventory = section === "inventory" ? result.inventory : undefined;
      if (section === "inventory" && !inventory) {
        throw Error("DB chưa trả về số liệu kiểm kê xe. Vui lòng thử lại.");
      }
      const values: Partial<ShiftInput> = inventory
        ? {
            vehicles: inventory.stock_vehicles,
            daily_vehicles: inventory.daily_vehicles,
            monthly_vehicles: inventory.monthly_vehicles,
            other_vehicles: inventory.other_vehicles,
          }
        : result.values;
      setInput((previous) => {
        if (previous.store_id !== store || previous.date !== date) return previous;
        const ownership = result.values.ownership_report;
        if (ownership && previous.ownership_report) {
          for (const key of previous.ownership_report.manual) {
            ownership.values[key] = previous.ownership_report.values[key];
          }
          ownership.manual = [...previous.ownership_report.manual];
        }
        return { ...previous, ...values };
      });
      setFilled((previous) => ({ ...previous, [section]: result }));
      if (section === "inventory") setInventoryDetailOpen(false);
      if (!silent) {
        setNotice(
          Object.keys(values).length
            ? "Đã tự điền dữ liệu. Kiểm tra số liệu trước khi lưu báo cáo."
            : "Chưa có dữ liệu phù hợp để tự điền. Xem thông báo tại tab.",
        );
      }
    } catch (cause) {
      if (alive.current && !silent) setError((cause as Error).message);
    } finally {
      running.current = false;
      if (alive.current) setWorking(false);
    }
  }

  const fillRef = useRef(fill);
  useEffect(() => {
    fillRef.current = fill;
  });

  const hasOwnershipReport = Boolean(input.ownership_report);
  useEffect(() => {
    if (record || !input.store_id || !input.date || unconfirmed) return;
    const summaryStamp = `${input.store_id}:${input.date}:summary`;
    const ownershipStamp = `${input.store_id}:${input.date}:ownership`;
    const needSummary = !hq && !compact && !started.current.has(summaryStamp);
    const needOwnership = hasOwnershipReport && !started.current.has(ownershipStamp);
    if (!needSummary && !needOwnership) return;
    if (needSummary) started.current.add(summaryStamp);
    if (needOwnership) started.current.add(ownershipStamp);
    void (async () => {
      if (needSummary) await fillRef.current("summary", true);
      if (needOwnership) await fillRef.current("ownership", true);
    })();
  }, [record, input.store_id, input.date, hasOwnershipReport, compact, unconfirmed, hq]);

  const transferStamp = `${input.store_id}:${input.date}`;
  const autofilledTransfers =
    filled.transfers?.store_id === input.store_id && filled.transfers.date === input.date
      ? filled.transfers.transfers
      : undefined;

  useEffect(() => {
    const needsTransfers = !hq && tab === "inventory" && inventoryTab === "transfers" || tab === "ownership" && input.report_type !== "mid_shift";
    if (!api || !needsTransfers || !input.store_id || !input.date || autofilledTransfers) {
      return;
    }
    if (transferPreview.key === transferStamp) return;
    if (loadingTransferRef.current === transferStamp) return;
    const controller = new AbortController();
    loadingTransferRef.current = transferStamp;
    void api
      .shiftAutofill(input.store_id, input.date, "transfers", controller.signal)
      .then((result) => {
        if (!alive.current || controller.signal.aborted) return;
        loadingTransferRef.current = "";
        setTransferPreview({ key: transferStamp, rows: Array.isArray(result.transfers) ? result.transfers : [] });
      })
      .catch((cause) => {
        if (!alive.current || controller.signal.aborted) return;
        loadingTransferRef.current = "";
        setTransferPreview({
          key: transferStamp,
          error: cause instanceof Error ? cause.message : "Không tải được danh sách điều chuyển.",
        });
      });
    return () => {
      if (loadingTransferRef.current === transferStamp) loadingTransferRef.current = "";
      controller.abort();
    };
  }, [api, tab, inventoryTab, input.report_type, input.store_id, input.date, autofilledTransfers, transferStamp, transferPreview.key, hq]);

  const transfers = autofilledTransfers ?? (transferPreview.key === transferStamp ? transferPreview.rows : undefined);
  const outgoingTransfers = transfers ? transfers.filter((item) => item.direction === "out").length : 0;
  const uniqueTransferVehicles = transfers ? new Set(transfers.map((item) => item.vehicle_id)).size : 0;

  const endShift = (input.report_type ?? "end_shift") === "end_shift";
  const stockPhotosRequired =
    endShift && !hq && !compact && (isShiftStockDay(input.date) || record?.stock_captures !== undefined);
  const inventoryValues = stockPhotosRequired
    ? { ...input, vehicles: record?.stock_captures?.length ?? 0 }
    : input;

  function openIssue(issue: ShiftFormIssue) {
    setTab(issue.section);
    if (issue.inventory) setInventoryTab(issue.inventory);
    requestAnimationFrame(() => {
      scroll.current?.scrollTo({ y: 0, animated: true });
    });
  }

  async function openExisting() {
    if (!api || running.current) return;
    running.current = true;
    setWorking(true);
    setError("");
    try {
      const filters = new URLSearchParams({
        store_id: String(input.store_id),
        date: input.date,
        report_type: input.report_type ?? "end_shift",
      });
      const { rows } = await api.shifts(filters.toString());
      const existing = rows.find(
        (row) =>
          row.payload.store_id === input.store_id &&
          row.payload.date === input.date &&
          (row.payload.report_type ?? "end_shift") === (input.report_type ?? "end_shift"),
      );
      if (!existing) throw Error("Chưa tìm thấy báo cáo của PGD này trong ngày đã chọn.");
      if (alive.current) {
        setLeaving(true);
        disablePrevention();
        if (existing.status === "draft") {
          router.replace({ pathname: "/shift-editor/[id]", params: { id: String(existing.id) } });
        } else {
          router.replace({ pathname: "/shift/[id]", params: { id: String(existing.id) } });
        }
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      running.current = false;
      if (alive.current) setWorking(false);
    }
  }

  async function handleDeleteSavedMedia(file: ShiftMedia) {
    if (!api || !record || running.current) return;
    running.current = true;
    setWorking(true);
    setBusyAction("delete");
    setDeletingMedia(null);
    setError("");
    setNotice("");
    try {
      const key =
        deleteKeyRef.current?.fileId === file.id
          ? deleteKeyRef.current.key
          : uuid.v4().toLowerCase();
      deleteKeyRef.current = { fileId: file.id, key };
      const saved = await api.deleteShiftMedia(
        record.id,
        file.id,
        file.stage,
        file.category,
        record.revision,
        key,
      );
      deleteKeyRef.current = null;
      if (!alive.current) return;
      setRecord((current) => {
        if (!current) return current;
        const nextMedia = (current.media || []).filter((m) => m.id !== file.id);
        const remainingCategories = new Set(nextMedia.map((m) => m.category));
        return {
          ...current,
          revision: saved.revision,
          media: nextMedia,
          photos: (current.photos || []).filter((p) => p !== file.category || remainingCategories.has(p)),
        };
      });
      setNotice("Đã xóa minh chứng.");
      void cache.invalidateQueries({ queryKey: ["shifts"] });
      void cache.invalidateQueries({ queryKey: ["shift", session!.user.id, String(record.id)] });
    } catch (cause) {
      if (isDefiniteClientRejection(cause)) deleteKeyRef.current = null;
      if (alive.current) setError((cause as Error).message || "Chưa xóa được minh chứng.");
    } finally {
      running.current = false;
      if (alive.current) {
        setWorking(false);
        setBusyAction(null);
      }
    }
  }

  async function prepareAndSave(submit: boolean, skipSubmitConfirm = false) {
    if (!api || !session || running.current || pickingPhoto) return;
    if (stockState.hasPhoto || stockState.blocking) {
      setTab("inventory");
      setInventoryTab("vehicles");
      setError("Đang có ảnh biển số xe Lưu kho chưa gửi xong. Gửi hoặc hủy ảnh biển số trước khi lưu/chốt báo cáo.");
      requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: true }));
      return;
    }
    const invalidVideo = pendingMediaRef.current.find(
      (item) =>
        item.kind === "video" &&
        (invalidVideoIds[item.id] ||
          (typeof item.video?.duration === "number" && item.video.duration > MOBILE_SHIFT_VIDEO_SECONDS)),
    );
    if (invalidVideo) {
      setError(
        `Video minh chứng “${invalidVideo.filename}” vượt quá ${MOBILE_SHIFT_VIDEO_SECONDS} giây hoặc không đọc được thời lượng. Vui lòng bỏ video đó và quay lại trước khi lưu.`,
      );
      requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: true }));
      return;
    }
    setError("");
    setNotice("");
    setIssues([]);
    setDuplicate(false);

    if (!pendingPlanRef.current) {
      const missing: ShiftFormIssue[] = submit && endShift ? shiftFormIssues(input, stockPhotosRequired, compact) : [];

      if (submit && stockPhotosRequired) {
        const makeStockIssue = (message: string): ShiftFormIssue => ({
          message,
          section: "inventory",
          inventory: "vehicles",
        });
        if (!record) {
          missing.push(makeStockIssue("Lưu nháp để mở kiểm kê bằng ảnh xe Lưu kho."));
        } else {
          running.current = true;
          setWorking(true);
          setBusyAction("submit");
          setSaveStatus("Đang đối chiếu ảnh xe lưu kho…");
          try {
            const stock = await api.shiftStock(record.id);
            if (!alive.current) return;
            const comparison = compareShiftStock(stock.expected, stock.captures);
            const unexplained = unexplainedShiftStock(comparison.missing, input.external_vehicles);
            if (unexplained.length || comparison.unexpected.length) {
              const plates = unexplained.map((v) => v.license || v.name || `#${v.id}`);
              missing.push(
                makeStockIssue(
                  [
                    unexplained.length
                      ? `Thiếu ảnh ${unexplained.length} xe (${plates.slice(0, 6).join(", ")}${plates.length > 6 ? `, +${plates.length - 6} xe` : ""}). Bổ sung ảnh hoặc ghi biển số và lý do ở mục xe giữ bên ngoài.`
                      : "",
                    comparison.unexpected.length
                      ? `Có ${comparison.unexpected.length} ảnh lệch kho cần đối chiếu.`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" "),
                ),
              );
            }
          } catch (cause) {
            missing.push(makeStockIssue((cause as Error).message));
          } finally {
            running.current = false;
            if (alive.current) {
              setWorking(false);
              setBusyAction(null);
              setSaveStatus("");
            }
          }
        }
      }

      if (missing.length) {
        setIssues(missing);
        requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: true }));
        return;
      }

      let data: ShiftInput;
      try {
        data = parseShiftInput(
          endShift ? serializeShiftDraft(input, stockPhotosRequired, session.user.name || "", compact) : input,
        );
        if (submit && !endShift) {
          if (data.ownership_report) validateOwnershipSubmission(data.ownership_report);
          if (!data.electricity_off) {
            setTab("safety");
            throw new Error("Xác nhận đã tắt thiết bị điện trước khi chốt.");
          }
        }
      } catch (cause) {
        setError((cause as Error).message);
        requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: true }));
        return;
      }

      if (submit && !skipSubmitConfirm) {
        setConfirmSubmit(true);
        return;
      }

      pendingPlanRef.current = {
        input: data,
        submit,
        draftSaved: Boolean(submit && record && pendingMediaRef.current.length === 0),
        draftKey: uuid.v4().toLowerCase(),
        submitKey: uuid.v4().toLowerCase(),
      };
    }

    const plan = pendingPlanRef.current;
    const scope = {
      origin: api.origin,
      userId: session.user.id,
      storeId: session.user.allStores ? null : session.user.storeId,
      allStores: session.user.allStores,
    };

    running.current = true;
    setWorking(true);
    setBusyAction(plan.submit ? "submit" : "draft");
    setConfirmSubmit(false);
    setError("");
    setNotice("");

    let currentRecord = record;
    let activeOp: string | null = null;
    let activeKey: string | null = null;

    try {
      if (currentRecord && plan.submit) {
        await requireShiftPhotosSaved(scope, currentRecord.id, "pgd");
      }

      if (!plan.draftSaved) {
        setSaveStatus("Đang lưu bản nháp báo cáo…");
        if (currentRecord && plan.draftRevision === undefined) {
          const latest = await api.shift(String(currentRecord.id));
          if (latest.status !== "draft") {
            throw new ApiError("Báo cáo đã chốt. Mở lại báo cáo để kiểm tra.", 409, "CONFLICT");
          }
          plan.draftRevision = latest.revision;
          plan.draftRecordId = latest.id;
          currentRecord = latest;
        }
        const targetId = plan.draftRecordId ?? currentRecord?.id;
        const targetRevision = plan.draftRevision ?? currentRecord?.revision;
        activeOp = targetId ? `shift.update:${targetId}` : "shift.create";
        const reserved = await pendingWrites.reserve(scope, activeOp, () => plan.draftKey);
        if (reserved !== plan.draftKey) throw new ApiError('Còn bản nháp ca chờ đối chiếu. Mở Tài khoản để kiểm tra kết quả.', 409, 'REQUEST_KEY_REUSED');
        activeKey = reserved;
        const saved = await api.saveShift(
          {
            payload: plan.input,
            status: "draft",
            ...(targetId ? { id: targetId, revision: targetRevision } : {}),
          },
          plan.draftKey,
        );
        await pendingWrites.complete(scope, activeOp, reserved).catch(() => {});
        if (!alive.current) return;
        activeOp = null;
        activeKey = null;
        plan.draftSaved = true;
        plan.savedDraftId = saved.id;
      }
      if (plan.savedDraftId) {
        const refreshed = await api.shift(String(plan.savedDraftId));
        if (!alive.current) return;
        currentRecord = refreshed;
        setRecord(refreshed);
        plan.savedDraftId = undefined;
      }

      const queued = [...pendingMediaRef.current];
      const totalFiles = queued.length;
      if (totalFiles > 0 && currentRecord) {
        let rev = currentRecord.revision;
        for (let index = 0; index < queued.length; index++) {
          const item = queued[index];
          const prefix = `Tệp ${index + 1}/${totalFiles}: `;
          setSaveStatus(`${prefix}Đang chuẩn bị…`);
          const uploaded = await uploadPendingShiftMediaItem({
            api,
            actorId: session.user.id,
            reportId: currentRecord.id,
            revision: rev,
            stage: "pgd",
            item,
            onProgress: (msg) => {
              if (alive.current) setSaveStatus(`${prefix}${msg}`);
            },
          });
          rev = uploaded.revision;
          item.photo?.dispose();
          item.video?.dispose();
          if (!alive.current) return;
          setPendingMedia((prev) => prev.filter((row) => row.id !== item.id));
          currentRecord = {
            ...currentRecord,
            revision: rev,
            media: [...(currentRecord.media || []), uploaded.media],
          };
          setRecord(currentRecord);
        }
      }

      if (plan.submit && currentRecord) {
        setSaveStatus("Đang chốt và gửi báo cáo…");
        if (plan.submitRevision === undefined) {
          plan.submitRevision = currentRecord.revision;
        }
        activeOp = `shift.update:${currentRecord.id}`;
        const reserved = await pendingWrites.reserve(scope, activeOp, () => plan.submitKey);
        if (reserved !== plan.submitKey) throw new ApiError('Còn thao tác chốt ca chờ đối chiếu. Mở Tài khoản để kiểm tra kết quả.', 409, 'REQUEST_KEY_REUSED');
        activeKey = reserved;
        await api.saveShift(
          {
            payload: plan.input,
            status: "submitted",
            id: currentRecord.id,
            revision: plan.submitRevision,
          },
          plan.submitKey,
        );
        await pendingWrites.complete(scope, activeOp, reserved).catch(() => {});
        if (!alive.current) return;
        activeOp = null;
        activeKey = null;

        pendingPlanRef.current = null;
        setUnconfirmed(false);
        void cache.invalidateQueries({ queryKey: ["shifts"] });
        void cache.invalidateQueries({ queryKey: ["shift", session.user.id, String(currentRecord.id)] });
        setLeaving(true);
        disablePrevention();
        haptics.success();
        toast.success("Đã chốt báo cáo ca thành công.");
        router.replace({ pathname: "/shift/[id]", params: { id: String(currentRecord.id) } });
        return;
      }

      pendingPlanRef.current = null;
      setUnconfirmed(false);
      setBaseline(JSON.stringify(input));
      haptics.success();
      toast.success(totalFiles > 0 ? `Đã lưu nháp và ${totalFiles} tệp minh chứng.` : "Đã lưu bản nháp báo cáo.");
      setNotice(
        totalFiles > 0
          ? `Đã lưu bản nháp và ${totalFiles} tệp minh chứng.`
          : "Đã lưu bản nháp báo cáo. Có thể chụp ảnh xe / minh chứng và tiếp tục nhập.",
      );
      void cache.invalidateQueries({ queryKey: ["shifts"] });
      if (currentRecord) {
        void cache.invalidateQueries({ queryKey: ["shift", session.user.id, String(currentRecord.id)] });
      }
    } catch (cause) {
      if (activeOp && activeKey && isDefiniteClientRejection(cause)) {
        await pendingWrites.complete(scope, activeOp, activeKey).catch(() => {});
      }
      const uncertain = !isDefiniteClientRejection(cause);
      if (!uncertain) pendingPlanRef.current = null;
      if (alive.current) {
        haptics.error();
        setUnconfirmed(uncertain);
        const code = cause instanceof ApiError ? cause.code : undefined;
        if (code === "SHIFT_REPORT_EXISTS") setDuplicate(true);
        if (code === "SHIFT_STOCK_INCOMPLETE") {
          setIssues([
            {
              message: (cause as Error).message,
              section: "inventory",
              inventory: "vehicles",
            },
          ]);
        } else {
          setError(
            (cause as Error).message +
              (uncertain
                ? " Bấm “Thử lại thao tác lưu” bên dưới để tiếp tục. Dữ liệu và ảnh đang được giữ nguyên."
                : ""),
          );
        }
        requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: true }));
      }
    } finally {
      running.current = false;
      if (alive.current) {
        setWorking(false);
        setBusyAction(null);
        setSaveStatus("");
      }
    }
  }

  const n = (key: keyof ShiftInput, label: string) => {
    const optional = ["daily_vehicles", "monthly_vehicles", "other_vehicles"].includes(key);
    const value = input[key];
    return (
      <ShiftNumberField
        key={key}
        label={label}
        nullable={endShift || optional}
        value={(endShift || optional) && value === undefined ? null : Number(value ?? 0)}
        disabled={busy || unconfirmed}
        onChange={(v) => update(key, (v === null ? (endShift ? NaN : undefined) : v) as never)}
      />
    );
  };

  function renderAutofill(section: ShiftAutofillSection) {
    const result = filled[section];
    const visible = result?.store_id === input.store_id && result.date === input.date;
    return (
      <View style={{ gap: 8 }}>
        <Button
          size="sm"
          secondary
          icon={<RefreshCw size={14} color={theme.text} />}
          label={section === "inventory" || compact && section === "ownership" ? "Lấy số liệu xe" : "Tự điền từ DB"}
          loading={working && !busyAction}
          disabled={busy || unconfirmed || !input.store_id || !input.date}
          onPress={() => {
            void fill(section);
          }}
        />
        {visible && section === "inventory" && result.inventory && (
          <Text style={{ color: theme.primary, fontSize: 13, lineHeight: 19 }}>
            {Object.keys(result.values).length
              ? "Đã điền số xe vào các ô kiểm kê."
              : "Đã điền theo hiện trạng xe lúc tải. Kiểm tra lại số liệu thực tế của ngày báo cáo trước khi lưu."}
          </Text>
        )}
        {visible && section !== "inventory" && !compact && (
          <View
            style={{
              padding: 10,
              borderRadius: 10,
              backgroundColor: theme.background,
              borderWidth: 1,
              borderColor: theme.border,
              gap: 4,
            }}
          >
            {!!result.read_at && (
              <Text style={{ color: theme.muted, fontSize: 12 }}>
                Cập nhật{" "}
                {new Date(result.read_at).toLocaleTimeString("vi-VN", {
                  timeZone: "Asia/Ho_Chi_Minh",
                  hour12: false,
                })}
              </Text>
            )}
            {[...result.sources, ...result.notices].map((text, index) => (
              <Text key={index} style={{ color: theme.muted, fontSize: 12.5, lineHeight: 19 }}>
                {text}
              </Text>
            ))}
          </View>
        )}
      </View>
    );
  }

  const renderInlineEvidence = (slots: readonly ("vehicles" | "batteries" | "cash" | "personal" | "company" | "door")[], balancePhoto = false) => (
    <ShiftInlineEvidence
      slots={slots}
      balancePhoto={balancePhoto}
      onPickingChange={balancePhoto ? setPickingPhoto : undefined}
      reportId={record?.id ?? null}
      reportRevision={record?.revision ?? null}
      stage="pgd"
      savedMedia={record?.media ?? []}
      legacyPhotos={record?.legacy_photos ?? []}
      pendingItems={pendingMedia}
      disabled={busy || unconfirmed}
      onAddItem={(item) => {
        setNotice("");
        setPendingMedia((prev) => [...prev, item]);
      }}
      onRemovePending={(itemId) => {
        setInvalidVideoIds((prev) => {
          if (!prev[itemId]) return prev;
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        setPendingMedia((prev) => {
          const target = prev.find((row) => row.id === itemId);
          target?.photo?.dispose();
          target?.video?.dispose();
          return prev.filter((row) => row.id !== itemId);
        });
      }}
      onDeleteSaved={(file) => setDeletingMedia(file)}
      onVideoInvalidChange={(itemId, invalid) => {
        setInvalidVideoIds((prev) => {
          if (Boolean(prev[itemId]) === invalid) return prev;
          const next = { ...prev };
          if (invalid) next[itemId] = true;
          else delete next[itemId];
          return next;
        });
      }}
    />
  );

  const inventoryFilled =
    filled.inventory?.store_id === input.store_id && filled.inventory.date === input.date
      ? filled.inventory
      : undefined;
  const typeLabel = shiftReportTypeLabel(input.report_type);

  return (
    <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: theme.background }}>
      <KeyboardFormScrollView
        ref={scroll}
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 36,
          gap: 14,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
        }}
      >
        <ShiftGpsAlerts alerts={record?.gps_alerts} />
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
            {hq ? headquartersTitle(input.date) : `BÁO CÁO ${typeLabel.toUpperCase()}${input.date ? " - NGÀY " + input.date.split("-").reverse().join("/") : ""}`}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 20 }}>
            {hq ? "Bản nháp · Ảnh minh chứng không bắt buộc" : compact ? "Thuê sở hữu · Bản nháp" : `Loại báo cáo: ${typeLabel} · Bản nháp · ${stockPhotosRequired
              ? "Xe thiếu ảnh cần ghi biển số và lý do ở mục xe giữ bên ngoài"
              : "Ảnh đính kèm không bắt buộc"}`}
          </Text>
        </View>

        {!!issues.length && (
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={{
              backgroundColor: theme.warningBackground,
              borderColor: theme.warning,
              borderWidth: 1,
              borderRadius: 12,
              padding: 12,
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <AlertCircle size={18} color={theme.warning} accessible={false} />
              <Text style={{ color: theme.warning, fontSize: 15, fontWeight: "800", flex: 1 }}>
                Mục cần bổ sung trước khi chốt ({issues.length})
              </Text>
            </View>
            <View style={{ gap: 6 }}>
              {issues.map((issue) => (
                <Pressable
                  key={issue.message}
                  accessibilityRole="button"
                  disabled={busy || unconfirmed}
                  onPress={() => openIssue(issue)}
                  style={({ pressed }) => ({
                    backgroundColor: theme.surface,
                    borderColor: theme.controlBorder,
                    borderWidth: 1,
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    opacity: pressed ? 0.78 : 1,
                  })}
                >
                  <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 20, fontWeight: "600" }}>
                    • {issue.message}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}

        {!!notice && <InfoBanner tone="success" message={notice} />}
        {!!error && <InlineError message={error} />}
        {duplicate && (
          <Button
            secondary
            label="Mở báo cáo đã có"
            loading={busy}
            onPress={() => {
              void openExisting();
            }}
          />
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {tabs.map(([value, label]) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: tab === value, disabled: busy || unconfirmed }}
              disabled={busy || unconfirmed}
              onPress={() => setTab(value)}
              style={{
                minHeight: 44,
                paddingHorizontal: 14,
                justifyContent: "center",
                borderWidth: 1,
                borderRadius: 10,
                borderColor: tab === value ? theme.primary : theme.controlBorder,
                backgroundColor: tab === value ? theme.tint : theme.surface,
              }}
            >
              <Text style={{ color: tab === value ? theme.primary : theme.text, fontWeight: "700", fontSize: 13.5 }}>
                {label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        {!hq && tab === "inventory" && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {INVENTORY_TABS.map(([key, label]) => {
              const active = inventoryTab === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: active, disabled: busy || unconfirmed }}
                  disabled={busy || unconfirmed}
                  onPress={() => setInventoryTab(key)}
                  style={{
                    minHeight: 40,
                    paddingHorizontal: 13,
                    justifyContent: "center",
                    borderWidth: 1,
                    borderRadius: 10,
                    borderColor: active ? theme.primary : theme.border,
                    backgroundColor: active ? theme.surface : theme.background,
                  }}
                >
                  <Text style={{ color: active ? theme.primary : theme.muted, fontWeight: active ? "700" : "600", fontSize: 13 }}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {tab === "information" && (
          <Card style={{ gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Thông tin chung
            </Text>
            {!hq && !compact && <>{renderAutofill("information")}
            <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
              PGD, ngày báo cáo và nhân sự trực ca dùng chung cho tất cả các tab báo cáo.
            </Text></>}
            <FormField label="Loại báo cáo" value={typeLabel} editable={false} />
            {!hq && <ChoiceField
              label="Mẫu báo cáo"
              value={input.ownership_report ? "ownership" : "pgd"}
              choices={[
                { value: "pgd", label: "Kiểm kê PGD" },
                { value: "ownership", label: "Thuê sở hữu · Tự thống kê và gửi Telegram khi chốt" },
              ]}
              disabled={busy || unconfirmed}
              onChange={(v) => update("ownership_report", v === "ownership" ? blankOwnershipReport() : undefined)}
            />}
            <ChoiceField
              label="PGD"
              placeholder="Chọn PGD"
              value={String(input.store_id || "")}
              disabled={busy || unconfirmed || !!record}
              searchable
              choices={options.stores
                .filter((s) => session!.user.allStores || s.id === session!.user.storeId)
                .map((s) => ({ value: String(s.id), label: s.name }))}
              onChange={(v) => update("store_id", Number(v))}
            />
            <DateField
              label="Ngày báo cáo"
              value={input.date}
              disabled={busy || unconfirmed || !!record}
              onChange={(v) => update("date", v)}
            />
            <FormField
              label="Nhân sự trực ca"
              placeholder="Nhập họ tên các nhân sự trực ca"
              value={input.staff}
              onChangeText={(v) => update("staff", v)}
              editable={!busy && !unconfirmed}
              multiline
              maxLength={1000}
            />
          </Card>
        )}

        {hq && tab === "inventory" && (
          <Card style={{gap:16}}>
            {n("vehicles","1. Xe lưu kho thực tế")}
            {n("transfers","2. Xe điều chuyển")}
            <FormField label="Ghi chú" value={input.notes} multiline maxLength={3000}
              editable={!busy && !unconfirmed} onChangeText={v=>update("notes",v)}/>
            {HQ_STOCK_FIELDS.map(([key,label])=>(
              <ShiftNumberField key={key} label={label} nullable value={hq[key]} disabled={busy||unconfirmed}
                onChange={v=>update("headquarters_inventory",{...hq,[key]:v})}/>
            ))}
            {renderInlineEvidence(["vehicles","batteries"])}
          </Card>
        )}

        {!hq && tab === "inventory" && inventoryTab === "vehicles" && (
          <Card style={{ gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Kiểm kê xe
            </Text>
            {renderAutofill("inventory")}

            {(stockPhotosRequired || record?.stock_captures) && (
              <View style={{ gap: 10 }}>
                {!record ? (
                  <Card style={{ gap: 10, backgroundColor: theme.background }}>
                    <Text style={{ color: theme.text, fontWeight: "700", fontSize: 15 }}>
                      Kiểm kê xe bằng ảnh
                    </Text>
                    <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                      Chọn PGD và lưu nháp để mở camera chụp biển số từng xe Lưu kho ngay tại đây.
                    </Text>
                    <Button
                      icon={<Save size={15} color={theme.primaryText} />}
                      label="Lưu nháp để bắt đầu chụp"
                      loading={busy && busyAction === "draft"}
                      disabled={busy || unconfirmed || !input.store_id || !input.date}
                      onPress={() => {
                        void prepareAndSave(false);
                      }}
                    />
                  </Card>
                ) : (
                  <ShiftStockPhotos
                    key={String(record.id)}
                    report={record}
                    writable={record.status === "draft"}
                    onStateChange={setStockState}
                    onChanged={() => {
                      void refreshSavedRecord(record.id);
                    }}
                  />
                )}
              </View>
            )}

            {n("daily_vehicles", "Đang thuê ngày")}
            {n("monthly_vehicles", "Đang thuê tháng")}
            {stockPhotosRequired ? (
              <FormField
                label="Lưu kho đã chụp"
                value={String(inventoryValues.vehicles)}
                editable={false}
                hint="Số xe Lưu kho được xác nhận tự động theo từng ảnh biển số khớp kho."
              />
            ) : (
              n("vehicles", "Lưu kho thực tế")
            )}
            {n("other_vehicles", "Xe khác / thuê sở hữu")}

            <Text style={{ color: theme.text, fontWeight: "700", fontSize: 16 }}>
              Tổng số xe: {shiftVehicleTotal(inventoryValues) ?? "Chưa đủ số liệu"}{" "}
              <Text style={{ color: theme.muted, fontWeight: "400", fontSize: 13 }}>(gồm cả xe giữ bên ngoài)</Text>
            </Text>

            {inventoryFilled?.inventory && (
              <View style={{ gap: 10 }}>
                <Button
                  size="sm"
                  secondary
                  label={inventoryDetailOpen ? "Ẩn chi tiết đối chiếu xe" : "Chi tiết đối chiếu xe"}
                  onPress={() => setInventoryDetailOpen((open) => !open)}
                />
                {inventoryDetailOpen && (
                  <Card style={{ gap: 8 }}>
                    <Text style={{ color: theme.text, fontWeight: "700" }}>Đối chiếu hợp đồng và xe</Text>
                    {!!inventoryFilled.read_at && (
                      <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                        Đọc DB lúc:{" "}
                        {new Date(inventoryFilled.read_at).toLocaleString("vi-VN", {
                          timeZone: "Asia/Ho_Chi_Minh",
                        })}
                      </Text>
                    )}
                    <Text style={{ color: theme.text, lineHeight: 22 }}>
                      Thuê ngày: {inventoryFilled.inventory.daily_vehicles} · Thuê tháng:{" "}
                      {inventoryFilled.inventory.monthly_vehicles} · Xe khác/sở hữu:{" "}
                      {inventoryFilled.inventory.other_vehicles}
                    </Text>
                    <Text style={{ color: theme.text, lineHeight: 22 }}>
                      Xe đang thuê: {inventoryFilled.inventory.active_vehicles} · HĐ đang thuê:{" "}
                      {inventoryFilled.inventory.active_contracts}
                    </Text>
                    <Text style={{ color: theme.text, lineHeight: 22 }}>
                      HĐ mở trong ngày: {inventoryFilled.inventory.started_contracts} · Xe trong HĐ mở:{" "}
                      {inventoryFilled.inventory.started_vehicles}
                    </Text>
                    <Text style={{ color: theme.text, lineHeight: 22 }}>
                      Xe lưu kho gợi ý: {inventoryFilled.inventory.stock_vehicles} (thô:{" "}
                      {inventoryFilled.inventory.ready_vehicles_raw} · xung đột:{" "}
                      {inventoryFilled.inventory.ready_conflicts}) · Dòng thiếu xe:{" "}
                      {inventoryFilled.inventory.missing_vehicle_lines} · Xe trùng HĐ:{" "}
                      {inventoryFilled.inventory.duplicate_vehicles}
                    </Text>
                    {!!inventoryFilled.inventory.issues?.length && (
                      <View style={{ gap: 6, paddingTop: 4 }}>
                        <Text style={{ color: theme.warning, fontWeight: "700" }}>
                          Cảnh báo lệch xe / hợp đồng ({inventoryFilled.inventory.issues.length}):
                        </Text>
                        {inventoryFilled.inventory.issues.map((iss, idx) => (
                          <View
                            key={`${iss.order_id}:${iss.vehicle_id || idx}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              flexWrap: "wrap",
                            }}
                          >
                            <Text style={{ color: theme.text, fontSize: 13, flex: 1 }}>
                              • {iss.code} · {iss.license || "Chưa gán biển số"} (
                              {iss.kind === "ready_rental"
                                ? "Xe đang Lưu kho nhưng có HĐ mở"
                                : iss.kind === "missing_vehicle"
                                  ? "HĐ thiếu dòng xe"
                                  : "Xe trùng nhiều HĐ mở"}
                              )
                            </Text>
                            <Button
                              size="sm"
                              secondary
                              label={`Mở ${iss.code}`}
                              onPress={() =>
                                router.push({
                                  pathname: "/record/[kind]/[id]",
                                  params: { kind: "contracts", id: String(iss.order_id) },
                                })
                              }
                            />
                          </View>
                        ))}
                      </View>
                    )}
                    {[...inventoryFilled.sources, ...inventoryFilled.notices].map((text, index) => (
                      <Text key={index} style={{ color: theme.muted, lineHeight: 22 }}>
                        {text}
                      </Text>
                    ))}
                  </Card>
                )}
              </View>
            )}

            <View style={{ gap: 10 }}>
              <Text style={{ color: theme.text, fontWeight: "700", fontSize: 15 }}>
                Xe giữ bên ngoài (CA giữ, sửa chữa…)
              </Text>
              <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                Tách khỏi số xe có mặt tại PGD và cộng vào tổng tài sản xe.
              </Text>
              {(input.external_vehicles || []).map((row, index) => (
                <Card key={index} style={{ gap: 10 }}>
                  <FormField
                    label={`Biển số xe bên ngoài ${index + 1}`}
                    placeholder="Biển số"
                    value={row.plate}
                    editable={!busy && !unconfirmed}
                    maxLength={30}
                    autoCapitalize="characters"
                    onChangeText={(v) =>
                      update(
                        "external_vehicles",
                        input.external_vehicles!.map((r, i) => (i === index ? { ...r, plate: v } : r)),
                      )
                    }
                  />
                  <FormField
                    label={`Lý do xe bên ngoài ${index + 1}`}
                    placeholder="Lý do / nơi giữ"
                    value={row.reason}
                    editable={!busy && !unconfirmed}
                    maxLength={500}
                    onChangeText={(v) =>
                      update(
                        "external_vehicles",
                        input.external_vehicles!.map((r, i) => (i === index ? { ...r, reason: v } : r)),
                      )
                    }
                  />
                  <Button
                    size="sm"
                    secondary
                    danger
                    label="Bỏ dòng"
                    disabled={busy || unconfirmed}
                    onPress={() =>
                      update(
                        "external_vehicles",
                        input.external_vehicles!.filter((_, i) => i !== index),
                      )
                    }
                  />
                </Card>
              ))}
              <Button
                size="sm"
                secondary
                label="Thêm xe giữ bên ngoài"
                disabled={busy || unconfirmed || (input.external_vehicles?.length || 0) >= 100}
                onPress={() =>
                  update("external_vehicles", [...(input.external_vehicles || []), { plate: "", reason: "" }])
                }
              />
            </View>

            {(!stockPhotosRequired ||
              record?.photos?.includes("vehicles") ||
              record?.media?.some((item) => item.category === "vehicles") ||
              pendingMedia.some((item) => item.category === "vehicles")) &&
              renderInlineEvidence(["vehicles"])}
          </Card>
        )}

        {!hq && tab === "inventory" && inventoryTab === "batteries" && (
          <Card style={{ gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Pin cửa hàng
            </Text>
            {renderAutofill("batteries")}
            {n("batteries", "Tổng số pin (pin)")}
            {n("charged", "Trong đó pin đầy (pin)")}
            {n("rented_batteries", "Pin đã cho thuê (pin)")}
            {renderInlineEvidence(["batteries"])}
          </Card>
        )}

        {!hq && tab === "inventory" && inventoryTab === "transfers" && (
          <Card style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Xe điều chuyển
            </Text>
            {renderAutofill("transfers")}
            {n("transfers", "Số xe điều chuyển trong ngày")}
            <View style={{ gap: 8, paddingTop: 4 }}>
              <Text style={{ color: theme.text, fontWeight: "700", fontSize: 16 }}>Danh sách xe điều chuyển</Text>
              {!input.store_id || !input.date ? (
                <Text style={{ color: theme.muted }}>
                  Chọn PGD và ngày báo cáo để xem danh sách xe điều chuyển.
                </Text>
              ) : transferPreview.key === transferStamp && transferPreview.error && !transfers ? (
                <InlineError message={transferPreview.error} />
              ) : !transfers ? (
                <Text style={{ color: theme.muted }}>Đang tải xe điều chuyển…</Text>
              ) : (
                <>
                  <Text style={{ color: theme.muted }}>
                    {uniqueTransferVehicles} xe · {outgoingTransfers} lượt đi · {transfers.length - outgoingTransfers}{" "}
                    lượt đến
                  </Text>
                  {!!api && (
                    <FileExportButton
                      label="Tải Excel danh sách xe điều chuyển"
                      disabled={!transfers.length}
                      load={(signal) =>
                        api.exportWorkbook(
                          {
                            filename: `himoto-xe-dieu-chuyen-${input.store_id}-${input.date}`,
                            headers: ["Biển số", "Chiều", "Cơ sở đi", "Cơ sở đến", "Giờ chuyển", "Trạng thái", "Giờ xác nhận"],
                            rows: transfers.map((item) => [
                              item.plate || "",
                              item.direction === "out" ? "Đi" : "Đến",
                              item.from || "",
                              item.to || "",
                              transferTime.format(new Date(item.at)),
                              transferStatuses[item.status],
                              item.resolved_at ? transferResolvedTime.format(new Date(item.resolved_at)) : null,
                            ]),
                          },
                          signal,
                        )
                      }
                    />
                  )}
                  {transfers.map((item) => (
                    <Card key={item.id} style={{ gap: 4, padding: 12 }}>
                      <Text style={{ color: theme.text, fontWeight: "700" }}>
                        {item.plate || "—"} · {item.direction === "out" ? "Đi" : "Đến"} ·{" "}
                        {transferTime.format(new Date(item.at))}
                      </Text>
                      <Text style={{ color: theme.muted }}>
                        {item.from || "—"} → {item.to || "—"}
                      </Text>
                      <Text
                        style={{
                          color:
                            item.status === "received"
                              ? theme.success
                              : item.status === "pending"
                                ? theme.primary
                                : theme.muted,
                          fontWeight: "600",
                        }}
                      >
                        {transferStatuses[item.status]}
                        {item.resolved_at ? ` · ${transferResolvedTime.format(new Date(item.resolved_at))}` : ""}
                      </Text>
                    </Card>
                  ))}
                </>
              )}
            </View>
          </Card>
        )}

        {tab === "summary" && (
          <View style={{ gap: 14 }}>
            <Card style={{ gap: 10 }}>
              <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
                Thống kê hợp đồng và thu chi trong ngày
              </Text>
              {renderAutofill("summary")}
              <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                Tự điền theo PGD và ngày báo cáo từ phiếu đã duyệt, sau đó kiểm tra và bổ sung số liệu thực tế.
              </Text>
            </Card>
            {SHIFT_SUMMARY_GROUPS.map((section) => (
              <Card key={section.title} style={{ gap: 14 }}>
                <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}>
                  {section.title}
                </Text>
                {section.fields.map(([key, label, currency]) => (
                  <View key={key} style={{ gap: 5 }}>
                    <ShiftNumberField
                      label={`${label}${currency ? " (đồng)" : ""}`}
                      nullable={endShift}
                      value={input.summary?.[key] ?? 0}
                      disabled={busy || unconfirmed}
                      onChange={(value) =>
                        update("summary", { ...(input.summary || emptyShiftSummary()), [key]: value ?? NaN })
                      }
                    />
                    {currency && Number.isFinite(input.summary?.[key] ?? 0) && (
                      <Text style={{ color: theme.muted, fontSize: 13 }}>{money(input.summary?.[key] ?? 0)}</Text>
                    )}
                  </View>
                ))}
              </Card>
            ))}
          </View>
        )}

        {tab === "accounts" && (
          <Card style={{ gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Tiền các tài khoản
            </Text>
            {renderAutofill("accounts")}
            <View style={{ gap: 6 }}>
              {n("cash", "Tiền mặt thực tế (đồng)")}
              {Number.isFinite(input.cash) && (
                <Text style={{ color: theme.muted, fontSize: 13 }}>{money(input.cash)}</Text>
              )}
            </View>
            <View style={{ gap: 6 }}>
              {n("personal", "TK cá nhân được phân công (đồng)")}
              {Number.isFinite(input.personal) && (
                <Text style={{ color: theme.muted, fontSize: 13 }}>{money(input.personal)}</Text>
              )}
            </View>
            <View style={{ gap: 6 }}>
              {n("company", "TK Công ty (đồng)")}
              {Number.isFinite(input.company) && (
                <Text style={{ color: theme.muted, fontSize: 13 }}>{money(input.company)}</Text>
              )}
            </View>
            {renderInlineEvidence(["cash", "personal", "company"])}
          </Card>
        )}

        {tab === "safety" && (
          <Card style={{ gap: 16 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              An toàn cuối ca
            </Text>
            {renderAutofill("safety")}
            <CheckboxField
              label="Xác nhận đã tắt các thiết bị điện"
              checked={input.electricity_off}
              disabled={busy || unconfirmed}
              onChange={(v) => update("electricity_off", v)}
            />
            <FormField
              label="Thiết bị điện đã tắt gồm"
              placeholder="Chọn danh sách cũ hoặc nhập thiết bị thực tế"
              hint="Ví dụ: đèn, quạt, điều hòa, máy tính, bộ sạc pin. Chọn đúng các thiết bị thực tế đã tắt."
              value={input.electrical_devices || ""}
              onChangeText={(v) => update("electrical_devices", v)}
              editable={!busy && !unconfirmed}
              maxLength={1000}
              multiline
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>Gợi ý nhanh:</Text>
              {deviceOptions.map((preset) => (
                <Pressable
                  key={preset}
                  accessibilityRole="button"
                  disabled={busy || unconfirmed}
                  onPress={() => update("electrical_devices", preset)}
                  style={({ pressed }) => ({
                    borderWidth: 1,
                    borderColor: theme.controlBorder,
                    backgroundColor: theme.background,
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    opacity: busy || unconfirmed ? 0.5 : pressed ? 0.78 : 1,
                  })}
                >
                  <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }}>+ {preset}</Text>
                </Pressable>
              ))}
            </View>
            <FormField
              label="Bất thường / chênh lệch (nếu có)"
              placeholder="Chọn nội dung cũ hoặc gõ nội dung mới"
              hint="Gợi ý từ các báo cáo đã tải của PGD đang chọn. Nội dung mới được lưu khi lưu báo cáo."
              value={input.notes}
              onChangeText={(v) => update("notes", v)}
              editable={!busy && !unconfirmed}
              maxLength={5000}
              multiline
            />
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: "600" }}>Gợi ý nhanh:</Text>
              {noteOptions.map((preset) => (
                <Pressable
                  key={preset}
                  accessibilityRole="button"
                  disabled={busy || unconfirmed}
                  onPress={() => update("notes", preset)}
                  style={({ pressed }) => ({
                    borderWidth: 1,
                    borderColor: theme.controlBorder,
                    backgroundColor: theme.background,
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    opacity: busy || unconfirmed ? 0.5 : pressed ? 0.78 : 1,
                  })}
                >
                  <Text style={{ color: theme.text, fontSize: 13.5, lineHeight: 19 }}>{preset}</Text>
                </Pressable>
              ))}
            </View>
            {renderInlineEvidence(["door"])}
          </Card>
        )}

        {tab === "ownership" && (
          <View style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: "800" }}>
              Báo cáo cuối ngày thuê sở hữu
            </Text>
            {!input.ownership_report ? (
              <Text style={{ color: theme.muted, lineHeight: 22 }}>
                Chọn mẫu Thuê sở hữu trong tab Thông tin để lập báo cáo theo mẫu và gửi Telegram khi chốt.
              </Text>
            ) : (
              <>
                {renderAutofill("ownership")}
                {compact ? (
                  <Card style={{ gap: 14 }}>
                    {OWNERSHIP_END_SHIFT_FIELDS.map(([key, label, , slot]) => (
                      <View key={key} style={{ gap: 4 }}>
                        <ShiftNumberField
                          label={label}
                          nullable
                          value={input.ownership_report!.values[key]}
                          disabled={busy || unconfirmed}
                          onChange={(value) => update("ownership_report", {
                            ...input.ownership_report!,
                            values: { ...input.ownership_report!.values, [key]: value },
                            manual: [...new Set([...input.ownership_report!.manual, key])],
                          })}
                        />
                        {key === "running" && (
                          <Text style={{ color: theme.muted, fontSize: 13 }}>
                            Đang cho thuê app: {input.ownership_report!.app.running?.toLocaleString("vi-VN") ?? "Chưa có nguồn"}
                          </Text>
                        )}
                        {slot && renderInlineEvidence([slot], true)}
                      </View>
                    ))}
                    <Text style={{ color: theme.muted, fontSize: 13 }}>{OWNERSHIP_PHOTO_NOTICE}</Text>
                    <Text style={{ color: theme.muted, fontSize: 13 }}>
                      Xe điều chuyển được lấy tự động theo PGD và ngày báo cáo.
                    </Text>
                  </Card>
                ) : <><Card style={{ gap: 8 }}>
                  <Text style={{ color: theme.text, fontWeight: "700", fontSize: 16 }}>
                    Đối chiếu tài khoản & sổ thuê sở hữu
                  </Text>
                  <Text style={{ color: theme.text, lineHeight: 21 }}>
                    TK THU trên App:{" "}
                    {input.ownership_report.thu_balance === null
                      ? "Chưa có tài khoản được phân công"
                      : money(input.ownership_report.thu_balance)}{" "}
                    · Đối chiếu:{" "}
                    {reconciliation(
                      input.ownership_report.values.thu_actual,
                      input.ownership_report.thu_balance,
                    )}
                  </Text>
                  <Text style={{ color: theme.text, lineHeight: 21 }}>
                    TK CTY trên App:{" "}
                    {input.ownership_report.company_balance === null
                      ? "Chưa có tài khoản được phân công"
                      : money(input.ownership_report.company_balance)}{" "}
                    · Đối chiếu:{" "}
                    {reconciliation(
                      input.ownership_report.values.company_actual,
                      input.ownership_report.company_balance,
                    )}
                  </Text>
                  <Text style={{ color: theme.text, lineHeight: 21 }}>
                    Tổng thu ngày trên App: {money(input.ownership_report.app.income_day)} · Đối chiếu sổ:{" "}
                    {reconciliation(
                      input.ownership_report.values.book_income,
                      input.ownership_report.app.income_day,
                    )}
                  </Text>
                  {!!input.ownership_report.read_at && (
                    <Text style={{ color: theme.muted, fontSize: 13 }}>
                      Đọc số liệu App lúc:{" "}
                      {new Date(input.ownership_report.read_at).toLocaleString("vi-VN", {
                        timeZone: "Asia/Ho_Chi_Minh",
                      })}
                    </Text>
                  )}
                  {input.ownership_report.sources.map((src, idx) => (
                    <Text key={idx} style={{ color: theme.muted, fontSize: 12.5 }}>
                      {src}
                    </Text>
                  ))}
                </Card>
                {OWNERSHIP_REPORT_GROUPS.map((group, groupIndex) => {
                  const isMoneyGroup = groupIndex > 0;
                  return (
                    <Card key={group.title} style={{ gap: 15 }}>
                      <Text style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>{group.title}</Text>
                      {group.fields.map(([key, label]) => (
                        <View key={key} style={{ gap: 5 }}>
                          <ShiftNumberField
                            label={isMoneyGroup ? `${label} (đồng)` : label}
                            nullable
                            signed={isMoneyGroup}
                            value={input.ownership_report!.values[key]}
                            disabled={busy || unconfirmed}
                            onChange={(v) =>
                              update("ownership_report", {
                                ...input.ownership_report!,
                                values: { ...input.ownership_report!.values, [key]: v },
                                manual: [...new Set([...input.ownership_report!.manual, key])],
                              })
                            }
                          />
                          <Text style={{ color: theme.muted, fontSize: 13 }}>
                            App:{" "}
                            {input.ownership_report!.app[key] === null
                              ? "Chưa có nguồn"
                              : isMoneyGroup
                                ? money(input.ownership_report!.app[key])
                                : input.ownership_report!.app[key]?.toLocaleString("vi-VN")}
                            {input.ownership_report!.manual.includes(key) ? " · Đã nhập tay" : " · Tự động từ App"}
                          </Text>
                        </View>
                      ))}
                    </Card>
                  );
                })}</>}
                <Card style={{ gap: 8 }}>
                  <Text style={{ color: theme.text, fontWeight: "700", fontSize: 16 }}>
                    Xem trước tin báo cáo Telegram
                  </Text>
                  {endShift && !!input.store_id && !!input.date && !transfers && (
                    <Text accessibilityLiveRegion="polite" style={{ color: theme.muted }}>
                      {transferPreview.key === transferStamp && transferPreview.error ? transferPreview.error : "Đang tải chi tiết điều chuyển…"}
                    </Text>
                  )}
                  {compact && !transfers && transferPreview.key === transferStamp && !!transferPreview.error && (
                    <Button size="sm" secondary label="Tải lại xe điều chuyển" onPress={() => setTransferPreview({ key: "" })} />
                  )}
                  {(!compact || transfers) && <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 21 }}>
                    {shiftTelegramText(input, transfers)}
                  </Text>}
                  <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 19 }}>
                    Chốt báo cáo sẽ tự gửi một lần vào nhóm Báo cáo thuê sở hữu (Thuê sở hữu · Gia hạn) đang cấu hình.
                    Kiểm tra nội dung trước khi chốt.
                  </Text>
                </Card>
              </>
            )}
          </View>
        )}

        {busy && !!saveStatus && (
          <InfoBanner tone="info" message={saveStatus} />
        )}

        {unconfirmed ? (
          <Button
            icon={<RefreshCw size={16} color={theme.primaryText} />}
            label={busy ? "Đang xác nhận…" : "Thử lại thao tác lưu"}
            loading={busy}
            onPress={() => {
              void prepareAndSave(pendingPlanRef.current?.submit ?? false, true);
            }}
          />
        ) : (
          <View style={{ flexDirection: "row", gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Button
                secondary
                icon={<Save size={15} color={theme.text} />}
                label={busy && busyAction === "draft" ? "Đang lưu…" : "Lưu nháp"}
                loading={busy && busyAction === "draft"}
                disabled={busy && busyAction !== "draft"}
                onPress={() => {
                  void prepareAndSave(false);
                }}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                icon={<CheckCircle2 size={15} color={theme.primaryText} />}
                label={busy && busyAction === "submit" ? "Đang chốt…" : "Chốt báo cáo"}
                loading={busy && busyAction === "submit"}
                disabled={busy && busyAction !== "submit"}
                onPress={() => {
                  void prepareAndSave(true);
                }}
              />
            </View>
          </View>
        )}

        {confirmSubmit && (
          <ConfirmEdit
            title={`Chốt báo cáo ${typeLabel.toLowerCase()}?`}
            message={hq ? headquartersText(input)+"\n\nChốt và gửi báo cáo vào nhóm Telegram của Trụ sở chính?" : compact
              ? "Chốt và gửi báo cáo thuê sở hữu cùng các ảnh minh chứng vào nhóm Telegram? Báo cáo và ảnh sẽ được khóa."
              : `${input.date.split("-").reverse().join("/")} · ${options.stores.find((s) => s.id === input.store_id)?.name || ""}\nLoại báo cáo: ${typeLabel}\nNhân sự: ${input.staff}\nTổng số xe: ${shiftVehicleTotal(inventoryValues) ?? "Chưa đủ"}\nTiền mặt: ${money(input.cash)}${pendingMedia.length ? `\nTệp minh chứng chờ tải: ${pendingMedia.length} tệp` : ""}\n${input.ownership_report ? "Chốt và gửi báo cáo thuê sở hữu qua Telegram? Báo cáo và ảnh sẽ được khóa." : "Báo cáo và ảnh sẽ được khóa sau khi chốt để KTNB đối soát."}`}
            confirmLabel="Xác nhận chốt báo cáo ca"
            onCancel={() => setConfirmSubmit(false)}
            onConfirm={() => {
              void prepareAndSave(true, true);
            }}
          />
        )}

        {deletingMedia && (
          <ConfirmEdit
            title="Xóa minh chứng kiểm kê?"
            message={`Xóa tệp “${deletingMedia.filename}”?`}
            confirmLabel="Xóa minh chứng"
            onCancel={() => setDeletingMedia(null)}
            onConfirm={() => {
              void handleDeleteSavedMedia(deletingMedia);
            }}
          />
        )}

        {exit && (
          <ConfirmEdit
            title="Bỏ thay đổi chưa lưu?"
            message="Báo cáo có dữ liệu hoặc ảnh chưa lưu. Lưu nháp trước khi rời nếu cần giữ lại."
            confirmLabel="Rời báo cáo ca"
            onCancel={() => setExit(null)}
            onConfirm={() => {
              const repeat = exit;
              setExit(null);
              setLeaving(true);
              disablePrevention();
              repeat();
            }}
          />
        )}
      </KeyboardFormScrollView>
    </SafeAreaView>
  );
}
