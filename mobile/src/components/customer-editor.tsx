import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Modal,
  Pressable,
  Text,
  View,
  type ScrollViewInstance,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, router, usePreventRemove } from "expo-router";
import { uuid } from "expo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react-native";
import type {
  MobileCustomerInput,
  MobileCustomerProfile,
  MobileDraftCustomer,
  MobileWriteReceipt,
} from "@himoto/mobile-contract";
import { useSession } from "@/providers/session";
import { useWorkspace } from "@/hooks/use-workspace";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import {
  customerErrors,
  customerInput,
  customerStatuses,
  emptyCustomer,
  type CustomerErrors,
} from "@/lib/customer-form";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { ApiError } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { useTheme } from "@/theme";
import { Button, Card, InlineError, StateView } from "./ui";
import { toast } from "./toast";
import { CheckboxField, ChoiceField, FormField } from "./form-fields";
import { DateField } from "./date-field";
import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import type { MobileCustomerMatch, MobileCustomerMatches as MatchResult, MobileCustomerMatchQuery } from "../../../shared/mobile-customer-matches";
import { CustomerMatches, CustomerMatchDetails } from "./customer-matches";
import {useCustomerDocuments} from '@/hooks/use-customer-documents';
import {CustomerDocumentFields} from './customer-document-fields';
import {CustomerDocumentSave} from './customer-document-save';
import {InlineRecordMedia} from './inline-record-media';
import {mergeCustomerOcr} from '../../../shared/mobile-customer-ocr';

type CreateCustomerFlow = {
  storeId: number | null;
  idCard?: string;
  foreign?: boolean;
  startDraft?: boolean;
  onClose: () => void;
  onPick: (customer: MobileDraftCustomer) => void;
};
type EditCustomerFlow = {
  onClose: () => void;
  onSaved: (receipt: MobileWriteReceipt) => Promise<void>;
};

export function CustomerCreateSheet(props: CreateCustomerFlow) {
  return <CustomerForm id={null} createFlow={props} />;
}

export function CustomerEditor({ id }: { id: string | null }) {
  const { api, session } = useSession();
  const allowed =
    !!session?.user.permissions.includes("customers.write") &&
    session.user.permissions.includes("customers.read");
  const valid = id === null || /^[1-9]\d{0,14}$/.test(id);
  const query = useQuery({
    queryKey: ["customer-edit", session?.user.id, id],
    queryFn: ({ signal }) => api!.customer(id!, signal),
    enabled: !!api && allowed && valid && id !== null,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  if (!allowed || !valid)
    return (
      <StateView
        title="Không mở được biểu mẫu"
        message="Kiểm tra liên kết và quyền chỉnh sửa khách hàng."
      />
    );
  if (id !== null && query.isPending)
    return <StateView title="Đang mở hồ sơ khách hàng" loading />;
  if (
    id !== null &&
    query.isError &&
    (!query.data ||
      (query.error instanceof ApiError &&
        [403, 404, 409].includes(query.error.status)))
  )
    return (
      <StateView
        title="Chưa mở được hồ sơ"
        message={query.error.message}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  return (
    <CustomerForm
      key={id || "new"}
      id={id}
      profile={id === null ? undefined : query.data}
    />
  );
}

function CustomerForm({
  id,
  profile,
  createFlow,
  editFlow,
  inline,
}: {
  id: string | null;
  profile?: MobileCustomerProfile;
  createFlow?: CreateCustomerFlow;
  editFlow?: EditCustomerFlow;
  inline?: boolean;
}) {
  const theme = useTheme(),
    reducedMotion = useReducedMotion(),
    queryClient = useQueryClient();
  const { api, session } = useSession();
  const workspace = useWorkspace();
  const [form, setForm] = useState(() => {
    if (profile) return customerInput(profile);
    const base = emptyCustomer(
      createFlow?.storeId ?? session?.user.storeId ?? null,
      Boolean(createFlow?.startDraft),
    );
    return {
      ...base,
      ...(createFlow?.idCard ? { id_card: createFlow.idCard } : {}),
      ...(createFlow?.foreign ? { customer_type: "foreign" as const } : {}),
    };
  });
  const [baseline, setBaseline] = useState(() => JSON.stringify(form));
  const formRef=useRef(form);formRef.current=form;
  const [revision, setRevision] = useState(profile?.revision);
  const [errors, setErrors] = useState<CustomerErrors>({});
  const [error, setError] = useState(""),
    [errorCode, setErrorCode] = useState("");
  const [busy, setBusy] = useState(false),
    [checking, setChecking] = useState(false),
    [saved, setSaved] = useState(false);
  const [receipt, setReceipt] = useState<MobileWriteReceipt | null>(null);
  const [matches, setMatches] = useState<MatchResult | null>(null);
  const [matchQuery, setMatchQuery] = useState<MobileCustomerMatchQuery | null>(null);
  const [viewingMatch, setViewingMatch] = useState<MobileCustomerMatch | null>(null);
  const [editingMatch, setEditingMatch] = useState<{ match: MobileCustomerMatch; profile: MobileCustomerProfile } | null>(null);
  const [usedExisting, setUsedExisting] = useState(false);
  const [documentStage,setDocumentStage]=useState<{customer:MobileDraftCustomer;complete:()=>Promise<void>;token:string}|null>(null);
  const [showDocumentSave,setShowDocumentSave]=useState(false);
  const [exitAction, setExitAction] = useState<(() => void) | null>(null),
    [reloadConfirm, setReloadConfirm] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null),
    saving = useRef(false),
    alive = useRef(true);
  const processingMatch = useRef(false);
  const currentUser = useRef(session?.user);
  currentUser.current = session?.user;
  const token = useRef(session?.token);
  useEffect(() => {
    token.current = session?.token;
  }, [session?.token]);
  const scope = useMemo(
    () =>
      api && session
        ? {
            origin: api.origin,
            userId: session.user.id,
            storeId: session.user.allStores ? null : session.user.storeId,
            allStores: session.user.allStores,
          }
        : null,
    [api, session],
  );
  const operation = id === null ? "customer.create" : `customer.update:${id}`;
  const photos=useCustomerDocuments(()=>formRef.current,(fields,before,previous)=>{
    const merged=mergeCustomerOcr(formRef.current,fields,before,previous);
    const next={...formRef.current,...merged.applied};formRef.current=next;setForm(next);
    setErrors(old=>Object.fromEntries(Object.entries(old).filter(([key])=>!Object.hasOwn(merged.applied,key))));
    if(merged.applied.id_card){setMatches(null);setMatchQuery(null);}
    return merged.applied;
  });
  const allowed = !!session?.user.permissions.includes("customers.write") &&
    session.user.permissions.includes("customers.read");
  const dirty = JSON.stringify(form) !== baseline||photos.photos.length>0;
  const disablePrevention = usePreventRemove(
    !createFlow && !editFlow && allowed && !saved && (dirty || busy || checking),
    ({ repeat }) => {
      if (viewingMatch && !busy && !checking) closeMatch();
      else setExitAction(() => repeat);
    },
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [pendingChecked, setPendingChecked] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function recover() {
      if (!scope || !api) return;
      try {
        const key = await pendingWrites.lookup(scope, operation);
        if (!key || cancelled) return;
        const found = await api.customerReceipt(key);
        if (cancelled) return;
        if (found.receipt && id === null) setReceipt(found.receipt);
        else if (found.receipt)
          await pendingWrites.complete(scope, operation, key);
      } catch {
        if (!cancelled)
          setError(
            "Chưa kiểm tra được lần lưu trước. Anh/chị có thể kiểm tra lại trước khi tiếp tục.",
          );
      } finally {
        if (!cancelled) setPendingChecked(true);
      }
    }
    void recover();
    return () => {
      cancelled = true;
    };
  }, [api, id, operation, scope]);

  function update<K extends keyof MobileCustomerInput>(
    key: K,
    value: MobileCustomerInput[K],
  ) {
    const next={...formRef.current,[key]:value};formRef.current=next;setForm(next);
    setErrors((current) => ({ ...current, [key]: undefined }));
    setError("");
    setErrorCode("");
    if (key === "id_card" || key === "phone") {
      setMatches(null);
      setMatchQuery(null);
    }
  }
  function closeMatch() {
    setViewingMatch(null);
    setError("");
    if (usedExisting) {
      disablePrevention();
      router.back();
    }
  }
  function requestClose() {
    Keyboard.dismiss();
    if (viewingMatch && !busy && !checking) { closeMatch(); return; }
    const flow = createFlow || editFlow;
    if (!flow) return;
    if (busy || checking) setExitAction(() => flow.onClose);
    else flow.onClose();
  }
  async function lookupMatches(query: MobileCustomerMatchQuery = { id_card: form.id_card, phone: form.phone }) {
    if (!api || !session) return;
    const user = session.user;
    setChecking(true);
    try {
      const result = await api.customerMatches(query);
      if (!alive.current || currentUser.current !== user) return;
      setMatches(result);
      setMatchQuery(query);
    } catch (failure) {
      if (alive.current && currentUser.current === user) {
        setError((failure as Error).message);
        scroll.current?.scrollTo({ y: 0, animated: !reducedMotion });
        AccessibilityInfo.announceForAccessibility((failure as Error).message);
      }
    } finally {
      if (alive.current) setChecking(false);
    }
  }
  async function settleCreateIntent() {
    if (!api || !scope) throw new Error("Chưa kiểm tra được lần tạo khách trước.");
    const user = currentUser.current;
    const key = await pendingWrites.lookup(scope, "customer.create");
    if (!alive.current || currentUser.current !== user) return false;
    if (!key) return true;
    const resolution = await api.resolveWrite(key, "customer.create");
    if (!alive.current || currentUser.current !== user) return false;
    if (resolution.status === "committed") {
      setReceipt(resolution.receipt);
      setMatches(null);
      setViewingMatch(null);
      setError("Lần tạo trước đã được lưu. Kiểm tra và dùng đúng kết quả đã lưu trước khi chọn hồ sơ khác.");
      return false;
    }
    await pendingWrites.complete(scope, "customer.create", key);
    return alive.current && currentUser.current === user;
  }
  function stageDocuments(customer:MobileDraftCustomer,complete:()=>Promise<void>){
    if(!photos.getPhotos().length||!session)return false;
    const next=emptyCustomer(customer.storeId);
    for(const key of Object.keys(next) as (keyof MobileCustomerInput)[]){
      if(typeof next[key]==='string'&&typeof customer.details[key as keyof typeof customer.details]==='string')
        (next as unknown as Record<string,unknown>)[key]=customer.details[key as keyof typeof customer.details];
    }
    next.customer_type=customer.details.customer_type==='foreign'?'foreign':'vietnam';
    next.status=customer.status==='draft'?'draft':customer.status==='blacklist'||customer.status==='bad_debt'?'blacklist':customer.status==='warning'?'warning':'active';
    next.relatives=customer.relatives;formRef.current=next;setForm(next);
    setMatches(null);setViewingMatch(null);setError('');setDocumentStage({customer,complete,token:session.token});setShowDocumentSave(true);
    scroll.current?.scrollTo({y:0,animated:false});return true;
  }
  async function afterDocuments(confirmed:MobileWriteReceipt,complete:()=>Promise<void>){
    if(photos.getPhotos().length){
      if(!api||!session)throw Error('Chưa có phiên để tải hồ sơ đã lưu.');
      const at=session.token;
      const found=await api.customerMatches({id:confirmed.id});
      if(!alive.current||token.current!==at)return;
      const selected=found.rows.find(row=>row.customer.id===confirmed.id);
      if(!selected)throw Error('Đã lưu khách; chưa tải được đúng hồ sơ để hoàn tất ảnh. Giữ kết quả và thử lại.');
      stageDocuments(selected.customer,complete);return;
    }
    await complete();
  }
  async function finishExisting(match: MobileCustomerMatch) {
    if(stageDocuments(match.customer,()=>finishExisting(match)))return;
    setSaved(true);
    disablePrevention();
    if (createFlow) createFlow.onPick(match.customer);
    else if (match.canEdit) router.dismissTo({ pathname: "/record/[kind]/[id]", params: { kind: "customers", id: String(match.customer.id) } });
    else { setUsedExisting(true); setViewingMatch(match); }
  }
  async function selectExisting(match: MobileCustomerMatch, edit = false) {
    if (!allowed || !api || !session || !matchQuery || processingMatch.current || busy || checking || receipt) return;
    processingMatch.current = true;
    setChecking(true);
    setError("");
    const user = session.user;
    try {
      if (!await settleCreateIntent()) return;
      if (!alive.current || currentUser.current !== user) return;
      const fresh = await api.customerMatches(matchQuery);
      if (!alive.current || currentUser.current !== user) return;
      setMatches(fresh);
      const selected = fresh.rows.find((row) => row.customer.id === match.customer.id);
      if (!selected) throw new Error("Hồ sơ đã thay đổi và không còn khớp thông tin tra cứu. Kiểm tra lại trước khi chọn.");
      if (edit) {
        setViewingMatch(selected);
        if (!selected.canEdit) throw new Error("Hồ sơ hiện chỉ được xem. Quyền sửa vẫn theo cơ sở được phân công.");
        const profile = await api.customer(String(selected.customer.id));
        if (!alive.current || currentUser.current !== user) return;
        setEditingMatch({ match: selected, profile });
      } else await finishExisting(selected);
    } catch (failure) {
      if (alive.current && currentUser.current === user) {
        setError((failure as Error).message);
        scroll.current?.scrollTo({ y: 0, animated: !reducedMotion });
        AccessibilityInfo.announceForAccessibility((failure as Error).message);
      }
    } finally {
      processingMatch.current = false;
      if (alive.current) setChecking(false);
    }
  }
  async function editedExisting(confirmed: MobileWriteReceipt) {
    if (!api || !session || !editingMatch || confirmed.id !== editingMatch.match.customer.id)
      throw new Error("Kết quả sửa không khớp hồ sơ khách đang mở.");
    const user = session.user;
    const fresh = await api.customerMatches({ id: confirmed.id });
    if (!alive.current || currentUser.current !== user) return;
    const selected = fresh.rows.find((row) => row.customer.id === confirmed.id);
    if (!selected || !selected.canEdit) throw new Error("Đã lưu thay đổi; chưa tải được hồ sơ trong phạm vi hiện tại. Kiểm tra lại kết quả đã lưu.");
    setEditingMatch(null);
    await finishExisting(selected);
  }
  async function selectSavedCustomer(confirmed: MobileWriteReceipt) {
    if (!api || !session || !scope || !createFlow) return;
    const submittedToken = session.token;
    const found = await api.draftCustomer({ id: confirmed.id });
    if (!alive.current || token.current !== submittedToken) return;
    const selected = found.rows.find((row) => row.id === confirmed.id);
    if (!selected || found.rows.length !== 1 || found.hasMore)
      throw new Error("Khách hàng đã được lưu. Chưa tải được hồ sơ để dùng cho hợp đồng; kiểm tra lại hồ sơ đã lưu.");
    if(stageDocuments(selected,()=>selectSavedCustomer(confirmed)))return;
    const key = await pendingWrites.lookup(scope, operation);
    if (key) await pendingWrites.complete(scope, operation, key);
    if (!alive.current || token.current !== submittedToken) return;
    setSaved(true);
    createFlow.onPick(selected);
  }
  async function checkPrevious() {
    if (!api || !scope || checking) return;
    setChecking(true);
    setError("");
    try {
      const key = await pendingWrites.lookup(scope, operation);
      const result = key ? await api.customerReceipt(key) : { receipt: null };
      if (!alive.current) return;
      if (result.receipt) setReceipt(result.receipt);
      else
        setError(
          "Chưa có kết quả lưu cho yêu cầu này. Anh/chị có thể sửa thông tin và thử lưu lại.",
        );
    } catch (failure) {
      if (alive.current) setError((failure as Error).message);
    } finally {
      if (alive.current) setChecking(false);
    }
  }
  async function submit() {
    if (!allowed || !api || !session || !scope || saving.current || checking || processingMatch.current || receipt || documentStage || photos.picking) return;
    if (photos.reading) photos.skip();
    const effectiveForm = { ...form, store_id: effectiveStoreId };
    const invalid = customerErrors(effectiveForm, id === null);
    setErrors(invalid);
    setError("");
    setErrorCode("");
    if (Object.keys(invalid).length) {
      scroll.current?.scrollTo({ y: 0, animated: !reducedMotion });
      AccessibilityInfo.announceForAccessibility(
        "Kiểm tra các mục được đánh dấu trong biểu mẫu.",
      );
      return;
    }
    Keyboard.dismiss();
    saving.current = true;
    setBusy(true);
    const submittedToken = session.token;
    const cleanedRelatives = effectiveForm.relatives.filter(
      (r) => r.name.trim() || r.relationship.trim() || r.phone.trim(),
    );
    const allowIncomplete = effectiveForm.status === "draft";
    let reservedKey = "";
    try {
      const key = await pendingWrites.reserve(scope, operation, () =>
        uuid.v4().toLowerCase(),
      );
      reservedKey = key;
      if (!alive.current || token.current !== submittedToken) return;
      const result = await api.saveCustomer(
        id,
        {
          ...effectiveForm,
          relatives: cleanedRelatives,
          allow_incomplete: allowIncomplete,
          ...(id ? { revision } : {}),
        },
        key,
      );
      if (photos.getPhotos().length) {
        if (!alive.current || token.current !== submittedToken) return;
        setReceipt(result);
        void queryClient.invalidateQueries({ queryKey: ['catalogue'] });
        await afterDocuments(result, () => openConfirmedReceipt(result));
        return;
      }
      if (editFlow) {
        if (!alive.current || token.current !== submittedToken) return;
        setReceipt(result);
        await pendingWrites.complete(scope, operation, key);
        void queryClient.invalidateQueries({ queryKey: ["catalogue"] });
        haptics.success();
        toast.success("Đã cập nhật hồ sơ khách hàng.");
        await editFlow.onSaved(result);
        return;
      }
      if (createFlow) {
        if (!alive.current || token.current !== submittedToken) return;
        setReceipt(result);
        void queryClient.invalidateQueries({ queryKey: ["catalogue"] });
        haptics.success();
        toast.success("Đã tạo hồ sơ khách hàng.");
        await selectSavedCustomer(result);
        return;
      }
      await pendingWrites.complete(scope, operation, key).catch(() => {}); // Receipt remains recoverable if secure cleanup fails.
      if (!alive.current || token.current !== submittedToken) return;
      haptics.success();
      toast.success(id ? "Đã lưu thay đổi khách hàng." : "Đã tạo hồ sơ khách hàng.");
      setSaved(true);
      disablePrevention();
      for (const queryKey of [
        ["catalogue"],
        ["overview"],
        ["record"],
        ["customer-edit"],
      ])
        void queryClient.invalidateQueries({ queryKey });
      router.dismissTo({
        pathname: "/record/[kind]/[id]",
        params: { kind: "customers", id: String(result.id) },
      });
    } catch (failure) {
      if (reservedKey) void releasePendingOnRejection(scope, operation, reservedKey, failure);
      if (!alive.current || token.current !== submittedToken) return;
      setError((failure as Error).message);
      setErrorCode(failure instanceof ApiError ? failure.code : "STORAGE");
      if (id === null && failure instanceof ApiError && failure.code === "CUSTOMER_EXISTS")
        await lookupMatches();
      scroll.current?.scrollTo({ y: 0, animated: !reducedMotion });
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function loadLatest() {
    if (!id || !api || busy) return;
    setReloadConfirm(false);
    setBusy(true);
    setError("");
    try {
      const latest = await api.customer(id);
      if (!alive.current) return;
      const fields = customerInput(latest);
      queryClient.setQueryData(["customer-edit", session?.user.id, id], latest);
      setForm(fields);
      setBaseline(JSON.stringify(fields));
      setRevision(latest.revision);
      setErrors({});
      setErrorCode("");
    } catch (failure) {
      if (alive.current) setError((failure as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function openReceipt() {
    if (!receipt || !scope || checking) return;
    if(documentStage){setShowDocumentSave(true);return;}
    setChecking(true);
    setError('');
    try{await openConfirmedReceipt(receipt);}
    catch(failure){if(alive.current)setError((failure as Error).message);}
    finally{if(alive.current)setChecking(false);}
  }
  async function openConfirmedReceipt(confirmed:MobileWriteReceipt){
    if(!scope)return;
    if(photos.getPhotos().length){await afterDocuments(confirmed,()=>openConfirmedReceipt(confirmed));return;}
    for(const queryKey of [['catalogue'],['overview'],['record'],['customer-edit']])void queryClient.invalidateQueries({queryKey});
    if (editFlow) {
      const key = await pendingWrites.lookup(scope, operation);
      if (key) await pendingWrites.complete(scope, operation, key);
      await editFlow.onSaved(confirmed);
      return;
    }
    if (createFlow) {
      await selectSavedCustomer(confirmed);
      return;
    }
    const key = await pendingWrites.lookup(scope, operation).catch(() => null);
    if (key)
      await pendingWrites.complete(scope, operation, key).catch(() => {});
    if (!alive.current) return;
    setSaved(true);
    disablePrevention();
    router.dismissTo({
      pathname: "/record/[kind]/[id]",
      params: { kind: "customers", id: String(confirmed.id) },
    });
  }
  async function startAnother() {
    if (!scope || checking) return;
    setChecking(true);
    try {
      const key = await pendingWrites.lookup(scope, operation);
      if (key) await pendingWrites.complete(scope, operation, key);
      const initial = emptyCustomer(createFlow?.storeId ?? session?.user.storeId ?? null);
      setForm(initial);
      setBaseline(JSON.stringify(initial));
      setReceipt(null);
      setErrors({});
      setError("");
      setErrorCode("");
    } catch {
      setError(
        "Chưa xóa được thông tin lần lưu trước trên thiết bị. Vui lòng thử lại.",
      );
    } finally {
      setChecking(false);
    }
  }
  const disabled = busy || checking || !!receipt || !!documentStage || !allowed;
  const stores = (workspace.data?.stores || []).filter(
    (store) => session?.user.allStores || (id !== null && session?.user.allStoreOperations) || store.id === session?.user.storeId || store.id === profile?.store_id,
  );
  const effectiveStoreId = id === null
    ? (stores.some((s) => s.id === form.store_id) ? form.store_id : (stores[0]?.id ?? 0))
    : (form.store_id || 0);
  const foreign = form.customer_type === "foreign";
  const incomplete = form.status === "draft";
  const identityLabel = foreign ? "Hộ chiếu / Giấy tờ quốc tế" : id === null ? "CCCD / CMND" : "Giấy tờ định danh";
  const identityField = (
    <FormField
      label={`${identityLabel}${id === null && !incomplete ? " *" : ""}`}
      hint={id === null ? undefined : "Có thể bổ sung sau đối với hồ sơ chưa hoàn tất."}
      value={form.id_card}
      onChangeText={(value) => update("id_card", value)}
      error={errors.id_card}
      editable={!disabled}
      maxLength={foreign ? 100 : 32}
      autoCapitalize="characters"
      keyboardType={foreign ? "default" : "number-pad"}
    />
  );
  const relativeSlots = [0, 1].map(
    (index) => form.relatives[index] ?? { name: "", relationship: "", phone: "" },
  );
  function updateRelative(
    index: number,
    key: "name" | "relationship" | "phone",
    value: string,
  ) {
    const next = [0, 1].map((slotIndex) => {
      const base = form.relatives[slotIndex] ?? {
        name: "",
        relationship: "",
        phone: "",
      };
      return slotIndex === index ? { ...base, [key]: value } : base;
    });
    const trimmed = next.filter(
      (item, itemIndex) =>
        itemIndex === 0 ||
        item.name.trim() ||
        item.relationship.trim() ||
        item.phone.trim(),
    );
    const nonEmpty = trimmed.some(
      (item) =>
        item.name.trim() || item.relationship.trim() || item.phone.trim(),
    );
    update("relatives", nonEmpty ? trimmed : []);
  }
  const content = (
    <SafeAreaView
      edges={createFlow || editFlow ? ["top", "bottom", "left", "right"] : ["bottom", "left", "right"]}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      {!createFlow && !editFlow && <Stack.Screen
        options={{ title: id ? "Sửa khách hàng" : "Thêm khách hàng" }}
      />}
      {(createFlow || editFlow) && (
        <View style={{ padding: 14, gap: 12, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: theme.border, backgroundColor: theme.surface }}>
          <Text accessibilityRole="header" style={{ flex: 1, color: theme.text, fontSize: 19, fontWeight: "800" }}>
            {editFlow ? "Sửa hồ sơ khách đã có" : "Thêm khách hàng tại chỗ"}
          </Text>
          <Button size="sm" secondary label="Đóng" onPress={requestClose} />
        </View>
      )}
      <KeyboardFormScrollView
        ref={scroll}
        inModal={!!(createFlow || editFlow)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 16,
          gap: 14,
          maxWidth: 760,
          width: "100%",
          alignSelf: "center",
        }}
        footer={
          <View
            style={{
              padding: 14,
              borderTopWidth: 1,
              borderTopColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            <View style={{ maxWidth: 724, width: "100%", alignSelf: "center", flexDirection: "row", gap: 10 }}>
              <Button
                equalWidth
                secondary
                label="Hủy"
                disabled={busy}
                onPress={() => {
                  if (createFlow || editFlow) requestClose();
                  else router.back();
                }}
              />
              <Button
                equalWidth
                icon={<Check size={16} color={theme.primaryText} />}
                label={id ? "Lưu thay đổi" : "Lưu khách hàng"}
                loading={busy}
                disabled={!pendingChecked || checking || !!receipt || !!documentStage || photos.picking || !allowed}
                onPress={() => {
                  void submit();
                }}
              />
            </View>
          </View>
        }
      >
        {incomplete && (
          <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
            Hồ sơ tạm cho khách cọc, chưa thuê xe: chỉ cần họ tên. CCCD, số điện thoại, địa chỉ và người thân bổ sung khi giao xe và lập hợp đồng.
          </Text>
        )}
        {!allowed && <InlineError message="Quyền chỉnh sửa hồ sơ đã thay đổi. Quay lại hợp đồng và kiểm tra quyền truy cập." />}
        {!!Object.keys(errors).filter(
          (key) => errors[key as keyof CustomerErrors],
        ).length && (
          <InlineError message="Kiểm tra các mục được đánh dấu bên dưới. Thông tin đang nhập vẫn được giữ lại." />
        )}
        {!!error && (
          <View style={{ gap: 10 }}>
            <InlineError message={error} />
            <Button
              size="sm"
              secondary
              label="Kiểm tra lần lưu trước"
              loading={checking}
              disabled={busy}
              onPress={() => {
                void checkPrevious();
              }}
            />
            {!!id && errorCode === "CUSTOMER_CONFLICT" && (
              <Button
                size="sm"
                secondary
                label="Tải bản mới"
                onPress={() => setReloadConfirm(true)}
              />
            )}
            {id === null && errorCode === "CUSTOMER_EXISTS" && (
              <Button
                size="sm"
                secondary
                label="Tìm lại hồ sơ trùng"
                loading={checking}
                disabled={busy}
                onPress={() => {
                  void lookupMatches();
                }}
              />
            )}
          </View>
        )}
        {matches && id === null && !receipt && (
          <CustomerMatches
            matches={matches}
            disabled={disabled}
            onView={(row) => {
              Keyboard.dismiss();
              setError("");
              setViewingMatch(row);
            }}
            onUse={(row) => {
              void selectExisting(row);
            }}
          />
        )}
        {documentStage && (
          <Card style={{ gap: 12, borderColor: theme.primary }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}>
              Hoàn tất ảnh vào khách #{documentStage.customer.id}
            </Text>
            <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
              {documentStage.customer.details.name} · {documentStage.customer.storeName}. Hồ sơ đã được chọn; hoàn tất phần ảnh trước khi tiếp tục.
            </Text>
            <Button label="Tiếp tục lưu ảnh khách hàng" onPress={() => setShowDocumentSave(true)} />
          </Card>
        )}
        {!!receipt && (
          <Card style={{ gap: 12, borderColor: theme.primary }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 17, fontWeight: "700" }}>
              Lần lưu trước đã thành công
            </Text>
            <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
              {createFlow ? "Dùng đúng hồ sơ đã lưu để tiếp tục hợp đồng; không tạo lại khách hàng." : "Mở hồ sơ đã lưu để kiểm tra và bổ sung thông tin."}
            </Text>
            <Button
              label={createFlow ? "Dùng khách hàng đã lưu" : "Xem hồ sơ đã lưu"}
              loading={checking}
              onPress={() => {
                void openReceipt();
              }}
            />
            {id === null && !createFlow && !documentStage && (
              <Button
                secondary
                label="Tạo hồ sơ mới"
                loading={checking}
                onPress={() => {
                  void startAnother();
                }}
              />
            )}
          </Card>
        )}

        <Card style={{ gap: 12 }}>
          <CheckboxField
            label="Khách nước ngoài"
            checked={foreign}
            disabled={disabled}
            onChange={(checked) => {
              update("customer_type", checked ? "foreign" : "vietnam");
              setErrors({});
            }}
          />
          {foreign && (
            <View style={{ gap: 12 }}>
              <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                Nhập hộ chiếu / giấy tờ quốc tế. Có thể dùng số quốc tế, WhatsApp hoặc Facebook; không bắt buộc số điện thoại Việt Nam.
              </Text>
              <FormField
                label="Quốc tịch"
                value={form.nationality}
                onChangeText={(value) => update("nationality", value)}
                editable={!disabled}
                maxLength={1000}
              />
              <FormField
                label="Kênh liên hệ"
                value={form.contact_channel}
                onChangeText={(value) => update("contact_channel", value)}
                editable={!disabled}
                placeholder="WhatsApp, Facebook, email…"
                maxLength={1000}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {["WhatsApp", "Facebook", "Email", "Điện thoại quốc tế"].map((channel) => (
                  <Pressable
                    key={channel}
                    disabled={disabled}
                    onPress={() => update("contact_channel", channel)}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: form.contact_channel === channel ? theme.primary : theme.border,
                      backgroundColor: form.contact_channel === channel ? theme.tint : theme.surface,
                    }}
                  >
                    <Text
                      style={{
                        color: form.contact_channel === channel ? theme.primary : theme.text,
                        fontSize: 12.5,
                        fontWeight: "600",
                      }}
                    >
                      {channel}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <FormField
                label={`Số / tài khoản / liên kết liên hệ${!form.phone.trim() ? " *" : ""}`}
                value={form.contact_detail}
                onChangeText={(value) => update("contact_detail", value)}
                error={errors.contact_detail}
                editable={!disabled}
                autoCapitalize="none"
                maxLength={1000}
              />
            </View>
          )}

          {id === null && identityField}
        </Card>

        {id === null && (
          <CustomerDocumentFields documents={photos} disabled={disabled} foreign={foreign} />
        )}

        <Card style={{ gap: 14 }}>
          <FormField
            label="Họ và tên *"
            value={form.name}
            onChangeText={(value) => update("name", value)}
            error={errors.name}
            editable={!disabled}
            maxLength={200}
            autoCapitalize="words"
            autoComplete="name"
          />
          <FormField
            label={foreign ? "Số điện thoại quốc tế (nếu có)" : `Số điện thoại${!incomplete ? " *" : ""}`}
            value={form.phone}
            onChangeText={(value) => update("phone", value)}
            error={errors.phone}
            editable={!disabled}
            maxLength={foreign ? 1000 : 30}
            keyboardType="phone-pad"
            autoComplete="tel"
          />
          {id !== null && identityField}
          <DateField
            label={foreign ? "Ngày cấp giấy tờ" : "Ngày cấp CCCD / CMND"}
            value={form.id_card_issued_on}
            onChange={(value) => update("id_card_issued_on", value)}
            error={errors.id_card_issued_on}
            disabled={disabled}
          />
          <FormField
            label={foreign ? "Nơi cấp giấy tờ" : "Nơi cấp CCCD / CMND"}
            value={form.id_card_issued_by}
            onChangeText={(value) => update("id_card_issued_by", value)}
            editable={!disabled}
            maxLength={255}
          />
          <FormField
            label={`Nơi ở hiện tại${!foreign && !incomplete && id === null ? " *" : ""}`}
            hint={id === null ? "Nhập nơi khách đang ở: số nhà, phường/xã, quận/huyện." : "Ghi số nhà, phường/xã, quận/huyện."}
            value={form.address}
            onChangeText={(value) => update("address", value)}
            error={errors.address}
            editable={!disabled}
            maxLength={2000}
            multiline
            autoComplete="street-address"
          />
          <FormField
            label="Số giấy phép lái xe"
            value={form.driver_license_number}
            onChangeText={(value) => update("driver_license_number", value)}
            editable={!disabled}
            maxLength={100}
            autoCapitalize="characters"
          />
          <DateField
            label="Ngày cấp GPLX"
            value={form.driver_license_issued_on}
            onChange={(value) => update("driver_license_issued_on", value)}
            error={errors.driver_license_issued_on}
            disabled={disabled}
          />
        </Card>

        {id === null && (
          <CustomerDocumentFields documents={photos} disabled={disabled} foreign={foreign} license />
        )}

        <Card style={{ gap: 14 }}>
          <ChoiceField
            label="Cơ sở nguồn khách *"
            value={String(effectiveStoreId)}
            choices={stores.map((store) => ({
              value: String(store.id),
              label: store.name,
            }))}
            searchable
            disabled={disabled || workspace.isPending}
            error={errors.store_id}
            onChange={(value) => update("store_id", Number(value))}
          />
          {workspace.isError && (
            <Button
              size="sm"
              secondary
              label="Tải lại cơ sở"
              onPress={() => {
                void workspace.refetch();
              }}
            />
          )}
          <ChoiceField
            label="Trạng thái hồ sơ *"
            value={form.status}
            choices={customerStatuses.filter((item) => item.value !== "draft" || Boolean(createFlow) || id === null || profile?.status === "draft")}
            disabled={disabled}
            onChange={(value) =>
              update("status", value as MobileCustomerInput["status"])
            }
          />
          <FormField
            label="Ghi chú / cảnh báo"
            value={form.warning_note}
            onChangeText={(value) => update("warning_note", value)}
            editable={!disabled}
            maxLength={2000}
            multiline
          />
        </Card>

        <Card style={{ gap: 14 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 16.5, fontWeight: "700" }}>
            Thông tin người thân
          </Text>
          {!!errors.relatives && <InlineError message={errors.relatives} />}
          {relativeSlots.map((relative, index) => (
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
              </Text>
              {(
                [
                  ["name", "Họ tên"],
                  ["relationship", "Quan hệ"],
                  ["phone", "SĐT"],
                ] as const
              ).map(([key, label]) => (
                <FormField
                  key={key}
                  label={label}
                  value={relative[key]}
                  editable={!disabled}
                  maxLength={key === "phone" ? 50 : 200}
                  keyboardType={key === "phone" ? "phone-pad" : "default"}
                  onChangeText={(value) => updateRelative(index, key, value)}
                />
              ))}
            </View>
          ))}
        </Card>
        {id !== null && (
          <InlineRecordMedia
            target={{ entity: "customers", id: Number(id), kind: "customer", referenceId: Number(id) }}
            title={foreign ? "Ảnh hộ chiếu / giấy tờ & GPLX đã lưu" : "Ảnh CCCD & GPLX đã lưu"}
            description="Chụp bổ sung hoặc thay từng mặt giấy tờ ngay tại đây. Ảnh cũ trên máy chủ được giữ nguyên."
            disabled={disabled}
          />
        )}
      </KeyboardFormScrollView>
      {(exitAction || reloadConfirm) && (() => {
        const dialogBox = (
          <View
            style={{
              flex: 1,
              backgroundColor: theme.scrim,
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
              ...(createFlow || editFlow
                ? { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 50 }
                : {}),
            }}
          >
            <Card style={{ gap: 16, maxWidth: 440, width: "100%" }}>
              <Text
                accessibilityRole="header"
                style={{ color: theme.text, fontSize: 22, fontWeight: "700" }}
              >
                {busy || checking
                  ? "Đang lưu hồ sơ"
                  : reloadConfirm
                    ? "Tải thông tin mới?"
                    : "Rời biểu mẫu?"}
              </Text>
              <Text
                style={{ color: theme.muted, fontSize: 15, lineHeight: 24 }}
              >
                {busy || checking
                  ? "Chờ máy chủ xác nhận kết quả lưu."
                  : reloadConfirm
                    ? "Thông tin đang nhập sẽ được thay bằng bản mới từ máy chủ."
                    : "Thông tin đang nhập sẽ mất. Nếu vừa gửi lưu, có thể kiểm tra kết quả khi mở lại."}
              </Text>
              <Button
                secondary
                label={busy || checking ? "Tiếp tục chờ" : "Tiếp tục chỉnh sửa"}
                onPress={() => {
                  setExitAction(null);
                  setReloadConfirm(false);
                }}
              />
              {!busy && !checking && (
                <Button
                  label={reloadConfirm ? "Tải bản mới" : "Rời biểu mẫu"}
                  onPress={() => {
                    if (reloadConfirm) void loadLatest();
                    else {
                      const repeat = exitAction;
                      setSaved(true);
                      disablePrevention();
                      setExitAction(null);
                      repeat?.();
                    }
                  }}
                />
              )}
            </Card>
          </View>
        );
        return createFlow || editFlow ? dialogBox : (
          <Modal
            transparent
            animationType={reducedMotion ? "none" : "fade"}
            onRequestClose={() => {
              setExitAction(null);
              setReloadConfirm(false);
            }}
          >
            {dialogBox}
          </Modal>
        );
      })()}
    </SafeAreaView>
  );
  const body = !allowed ? <SafeAreaView style={{ flex: 1, backgroundColor: theme.background, padding: 20, gap: 20 }}>
    <InlineError message="Quyền truy cập hồ sơ đã thay đổi. Quay lại và kiểm tra quyền trước khi tiếp tục." />
    <Button secondary label="Quay lại" onPress={() => { disablePrevention(); if (createFlow || editFlow) (createFlow || editFlow)!.onClose(); else router.back(); }} />
  </SafeAreaView> : documentStage && showDocumentSave ? (
    <CustomerDocumentSave key={documentStage.customer.id} customer={documentStage.customer} documents={photos}
      inline={Boolean(createFlow || editFlow)}
      onClose={()=>setShowDocumentSave(false)} onComplete={async()=>{
        const stage=documentStage;
        if(token.current!==stage.token)throw Error('Phiên làm việc đã thay đổi. Giữ kết quả và kiểm tra lại đúng tài khoản.');
        photos.clear();await stage.complete();
        if(alive.current){setDocumentStage(null);setShowDocumentSave(false);}
      }}/>
  ) : editingMatch ? (
    <CustomerForm key={editingMatch.match.customer.id} id={String(editingMatch.match.customer.id)} profile={editingMatch.profile}
      inline={Boolean(createFlow || editFlow)}
      editFlow={{ onClose: () => setEditingMatch(null), onSaved: editedExisting }} />
  ) : viewingMatch ? (
    <CustomerMatchDetails match={viewingMatch} busy={busy || checking} error={error} onClose={closeMatch}
      onUse={usedExisting ? undefined : () => { void selectExisting(viewingMatch); }}
      onEdit={usedExisting ? undefined : () => { void selectExisting(viewingMatch, true); }} />
  ) : content;
  return (createFlow || editFlow) && !inline ? (
    <Modal animationType={reducedMotion ? "none" : "slide"} onRequestClose={requestClose}>
      {body}
    </Modal>
  ) : body;
}
