import { useEffect, useRef, useState } from 'react';
import { uuid } from 'expo';
import type { MobileContractDraft, MobileDraftInventory } from '@himoto/mobile-contract';
import { useSession } from '@/providers/session';
import { selectRecordMediaPhotos, type RecordMediaPhoto } from '@/lib/record-media-photo';
import { selectRecordVideo } from '@/lib/record-video';
import { nextPhotoInGroup, photoBaseSlot } from '../../../shared/photo-slot-groups';
import { nextSignedContractPhotoSlot } from '../../../shared/contract-photos';
import type { WorkLocalVideo } from '@/lib/draft-work-videos';
import type { DraftWorkController, WorkLocalPhoto } from '@/lib/draft-work-controller';
import { prepareDraftWorkTransition } from '@/lib/draft-work-transition';
import { plateKey } from '../../../shared/mobile-plate-ocr';
import type { CustomerOcrFields, CustomerOcrKind } from '../../../shared/mobile-customer-ocr';

import { slowUplink } from '../../../shared/photo-transfer';

export interface ContractPendingPhoto {
  id: string;
  slot: string;
  photo: RecordMediaPhoto;
  savedTo?: number;
  durable?: boolean;
}

export type ContractPendingVideo = WorkLocalVideo;

type PickingStage = {phase:'local'|'check'|'library'|'prepare';label:string;done:number;total:number};
export function useContractPhotos({
  getVehicleIds,
  onVehicle,
  getCustomer,
  onCustomerOcr,
  work = null,
  initialPhotos = [],
  initialVideos = [],
  draftId,
}: {
  work?: DraftWorkController | null;
  initialPhotos?: WorkLocalPhoto[];
  initialVideos?: WorkLocalVideo[];
  draftId?: number;
  getVehicleIds: () => string[];
  onVehicle: (vehicle: MobileDraftInventory['rows'][number], before: string[], scan: boolean) => void;
  getCustomer?: () => MobileContractDraft['customer'];
  onCustomerOcr?: (
    fields: CustomerOcrFields,
    before: MobileContractDraft['customer'],
    previous: CustomerOcrFields,
  ) => CustomerOcrFields;
}) {
  const { api, session } = useSession();
  const [photos, setPhotos] = useState<ContractPendingPhoto[]>(initialPhotos);
  const [videos, setVideos] = useState<ContractPendingVideo[]>(initialVideos);
  const [pickStage,setPickStage]=useState<PickingStage>({phase:'local',label:'Đang giữ bản nháp trên máy…',done:0,total:0});
  const [picking, setPicking] = useState(false);
  const [pickingVideo, setPickingVideo] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const persisting = useRef<Promise<void> | null>(null);
  const current = useRef<ContractPendingPhoto[]>(initialPhotos);
  const currentVideos = useRef<ContractPendingVideo[]>(initialVideos);
  const get = useRef(getVehicleIds);
  const apply = useRef(onVehicle);
  const getCust = useRef(getCustomer);
  const applyCust = useRef(onCustomerOcr);
  const previousCustAi = useRef<CustomerOcrFields>({});
  const alive = useRef(true);
  const token = useRef(session?.token);
  const busy = useRef(false);
  const videoBusy = useRef(false);
  const epoch = useRef(0);
  const picker = useRef<AbortController | null>(null);
  const videoPicker = useRef<AbortController | null>(null);
  const reader = useRef<AbortController | null>(null);

  useEffect(() => {
    get.current = getVehicleIds;
    apply.current = onVehicle;
    getCust.current = getCustomer;
    applyCust.current = onCustomerOcr;
    token.current = session?.token;
  }, [getVehicleIds, onVehicle, getCustomer, onCustomerOcr, session?.token]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      picker.current?.abort();
      videoPicker.current?.abort();
      reader.current?.abort();
      current.current.filter((r) => !work || r.durable).forEach((r) => r.photo.dispose());
      currentVideos.current.forEach((v) => v.video.dispose());
    };
  }, [work]);

  function replace(rows: ContractPendingPhoto[]) {
    current.current = rows;
    setPhotos(rows);
  }

  function replaceVideos(rows: ContractPendingVideo[]) {
    currentVideos.current = rows;
    setVideos(rows);
  }

  function skip() {
    epoch.current++;
    reader.current?.abort();
    reader.current = null;
    setReading(false);
    setNotice('Đã bỏ qua AI. Ảnh được giữ để kiểm tra và nhập bằng tay.');
  }

  async function readCustomerPhoto(row: ContractPendingPhoto) {
    if (
      !api ||
      !session ||
      (!session.user.permissions.includes('customers.write') &&
        !session.user.permissions.includes('contracts.draft')) ||
      !getCust.current ||
      !applyCust.current
    ) {
      return;
    }
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    const at = ++epoch.current;
    const atToken = session.token;
    const before = { ...getCust.current() };
    const base = photoBaseSlot(row.slot);
    const kind: CustomerOcrKind =
      base === 'driver-license' || base === 'customer-driver-license'
        ? 'driver_license'
        : before.customer_type === 'foreign'
          ? 'passport'
          : base === 'customer-id-front'
            ? 'customer_documents'
            : 'cccd_back';
    setReading(true);
    setError('');
    setNotice('Đang đọc giấy tờ bằng AI… Anh/chị vẫn có thể nhập thông tin.');
    try {
      const expected =
        kind === 'cccd_back' && /^[A-Z0-9-]{3,100}$/i.test(before.id_card)
          ? before.id_card
          : '';
      const bytes = await row.photo.bytes();
      const result = await api.customerOcr(
        kind,
        bytes,
        uuid.v4().toLowerCase(),
        expected,
        controller.signal,
      );
      if (controller.signal.aborted || !alive.current || token.current !== atToken || at !== epoch.current) {
        return;
      }
      const applied = applyCust.current(result.fields, before, previousCustAi.current);
      previousCustAi.current = { ...previousCustAi.current, ...applied };
      setNotice(
        [
          Object.keys(applied).length
            ? 'Đã điền thông tin từ giấy tờ. Kiểm tra lại trước khi lưu.'
            : 'Đã đọc ảnh; giữ nguyên các thông tin anh/chị đã nhập.',
          ...result.warnings,
        ].join('\n'),
      );
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && token.current === atToken && at === epoch.current) {
        setError((cause as Error).message);
        setNotice('Ảnh được giữ. Có thể đọc lại hoặc nhập bằng tay.');
      }
    } finally {
      if (alive.current && at === epoch.current) setReading(false);
    }
  }

  async function read(row: ContractPendingPhoto) {
    const base = photoBaseSlot(row.slot);
    if (
      base === 'driver-license' ||
      base === 'customer-id-front' ||
      base === 'customer-id-back' ||
      base === 'customer-driver-license'
    ) {
      await readCustomerPhoto(row);
      return;
    }
    if (
      !api ||
      !session ||
      (!session.user.permissions.includes('contracts.draft') &&
        !session.user.permissions.includes('customers.write'))
    ) {
      return;
    }
    reader.current?.abort();
    const controller = new AbortController();
    reader.current = controller;
    const at = ++epoch.current;
    const atToken = session.token;
    const before = [...get.current()];
    setReading(true);
    setError('');
    setNotice('Đang đọc và đối chiếu biển số với kho xe.');
    try {
      const result = await api.plateOcr(
        await row.photo.bytes(),
        uuid.v4().toLowerCase(),
        controller.signal,
      );
      const license = result.fields.license || '';
      if (controller.signal.aborted || !alive.current || token.current !== atToken || at !== epoch.current) {
        return;
      }
      if (!plateKey(license)) throw Error('Chưa đọc được biển số. Giữ ảnh và chọn xe bằng tay.');
      const match = await api.plateLookup(license, controller.signal);
      if (controller.signal.aborted || !alive.current || token.current !== atToken || at !== epoch.current) {
        return;
      }
      if (match.match !== 'unique' || !match.vehicle) {
        throw Error(
          `Đọc được biển số ${license}, ${
            match.match === 'ambiguous'
              ? 'có nhiều xe trùng biển số'
              : 'chưa tìm thấy xe trong kho'
          }. Kiểm tra và chọn xe thủ công.`,
        );
      }
      const vehicle = match.vehicle.vehicle;
      if (base !== 'scan_plate' && base !== `plate-${vehicle.id}`) {
        throw Error(`Ảnh có biển số ${license}, không khớp xe đang chọn. Kiểm tra lại ảnh.`);
      }
      apply.current(match.vehicle, before, base === 'scan_plate');
      if (base === 'scan_plate') {
        const next = current.current.filter((p) => p.id !== row.id);
        next.push({
          ...row,
          slot: nextPhotoInGroup(
            `plate-${vehicle.id}`,
            next.map((p) => p.slot),
          ),
        });
        if (work) {
          for (const pending of next.filter((p) =>
            current.current.some((old) => old.id === p.id && old.slot !== p.slot),
          )) {
            await work.bindPhoto(pending.id, pending.slot);
          }
        }
        if (controller.signal.aborted || !alive.current || token.current !== atToken || at !== epoch.current) {
          return;
        }
        replace(next);
      }
      setNotice(
        `Đã đọc biển số ${vehicle.license} và đối chiếu xe ${vehicle.name}. ${result.warnings.join(' ')}`,
      );
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && token.current === atToken && at === epoch.current) {
        setError((cause as Error).message);
        setNotice('Ảnh được giữ. Đọc lại hoặc rà soát và chọn xe bằng tay.');
      }
    } finally {
      if (alive.current && at === epoch.current) setReading(false);
    }
  }

  async function savedSlots(signal: AbortSignal) {
    if (!api || !draftId) return [];
    const target = { entity: 'contracts' as const, id: draftId, kind: 'rental' as const, referenceId: draftId };
    const slots: string[] = [];
    for (let page = 1; ; page++) {
      const result = await api.recordMedia(target, page, signal);
      slots.push(...result.rows.map(row => row.slot));
      if (!result.hasMore) return slots;
    }
  }

  async function pick(base: string, camera = false) {
    const vehicleOnly=/^rental-\d+$/.test(base);
    if (busy.current) return;
    busy.current = true;
    setPickStage({phase:'local',label:'Đang giữ bản nháp trên máy…',done:0,total:0});
    setPicking(true);
    setError('');
    reader.current?.abort();
    epoch.current++;
    setReading(false);
    const controller = new AbortController();
    picker.current = controller;
    const at = token.current;
    try {
      await prepareTransition();
      if (controller.signal.aborted || !alive.current || at !== token.current) return;
      setPickStage({phase:'check',label:'Đang đối chiếu ảnh đã lưu…',done:0,total:0});
      const occupied = await savedSlots(controller.signal);
      if(controller.signal.aborted || !alive.current || at!==token.current)return;
      setPickStage({phase:'library',label:camera?'Đang chờ máy ảnh…':'Đang lấy ảnh từ thư viện…',done:0,total:0});
      const added: ContractPendingPhoto[] = [];
      await selectRecordMediaPhotos(camera, controller.signal, async (photo, index, total) => {
        if (!alive.current || at !== token.current) {
          photo.dispose();
          return;
        }
        const keys = [...occupied, ...current.current.map((p) => p.slot)];
        const slot =
          base === 'rental-document-1'
            ? nextSignedContractPhotoSlot(keys)
            : nextPhotoInGroup(base, keys);
        const row: ContractPendingPhoto = { id: uuid.v4().toLowerCase(), slot, photo };
        replace([...current.current, row]);
        added.push(row);
        setNotice(`Đang giữ ảnh ${index + 1}/${total} trên thiết bị…`);
        await ensurePersistent();
        if(alive.current&&at===token.current)setPickStage({phase:'prepare',label:`Đã xử lý ${index+1}/${total} ảnh`,done:index+1,total});
      }, {
        limit:100,budget:vehicleOnly ? (slowUplink()?280:400)*1024 : 2*1024*1024,
        preparing:(index,total)=>{
          if(alive.current&&at===token.current)setPickStage({phase:'prepare',label:`Đang xử lý ảnh ${index+1}/${total}`,done:index,total});
        },
      });
      if (!alive.current || at !== token.current) return;
      if (added.length) {
        setNotice(`Đã chọn ${added.length} ảnh. Có thể chọn thêm hoặc bỏ từng ảnh trước khi lưu.`);
      }
      if (base === 'scan_plate') {
        for (const row of added) {
          if (!alive.current || at !== token.current) return;
          await read(current.current.find((p) => p.id === row.id) ?? row);
        }
      } else if (
        (base.startsWith('plate-') ||
          base === 'driver-license' ||
          base === 'customer-id-front' ||
          base === 'customer-id-back') &&
        added[0]
      ) {
        void read(added[0]);
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && at === token.current) {
        setError((cause as Error).message);
      }
    } finally {
      busy.current = false;
      if (alive.current) setPicking(false);
    }
  }

  async function pickMany(slotKeys: string[], camera = false) {
    const vehicleOnly=slotKeys.every(slot=>/^rental-\d+$/.test(slot));
    if (busy.current || !slotKeys.length) return;
    busy.current = true;
    setPickStage({phase:'local',label:'Đang giữ bản nháp trên máy…',done:0,total:0});
    setPicking(true);
    setError('');
    reader.current?.abort();
    epoch.current++;
    setReading(false);
    const controller = new AbortController();
    picker.current = controller;
    const at = token.current;
    try {
      await prepareTransition();
      if (controller.signal.aborted || !alive.current || at !== token.current) return;
      setPickStage({phase:'check',label:'Đang đối chiếu ảnh đã lưu…',done:0,total:0});
      const occupied = await savedSlots(controller.signal);
      if(controller.signal.aborted || !alive.current || at!==token.current)return;
      setPickStage({phase:'library',label:camera?'Đang chờ máy ảnh…':'Đang lấy ảnh từ thư viện…',done:0,total:0});
      const added: ContractPendingPhoto[] = [];
      await selectRecordMediaPhotos(camera, controller.signal, async (photo, index, total) => {
        if (!alive.current || at !== token.current) {
          photo.dispose();
          return;
        }
        const keys = [...occupied, ...current.current.map((p) => p.slot)];
        const emptySlot = slotKeys.find((k) => !keys.includes(k));
        const base = emptySlot ?? slotKeys[slotKeys.length - 1];
        const slot =
          base === 'rental-document-1'
            ? nextSignedContractPhotoSlot(keys)
            : nextPhotoInGroup(base, keys);
        const row: ContractPendingPhoto = { id: uuid.v4().toLowerCase(), slot, photo };
        replace([...current.current, row]);
        added.push(row);
        setNotice(`Đang giữ ảnh ${index + 1}/${total} trên thiết bị…`);
        await ensurePersistent();
        if(alive.current&&at===token.current)setPickStage({phase:'prepare',label:`Đã xử lý ${index+1}/${total} ảnh`,done:index+1,total});
      }, {
        limit:100,budget:vehicleOnly ? (slowUplink()?280:400)*1024 : 2*1024*1024,
        preparing:(index,total)=>{
          if(alive.current&&at===token.current)setPickStage({phase:'prepare',label:`Đang xử lý ảnh ${index+1}/${total}`,done:index,total});
        },
      });
      if (!alive.current || at !== token.current) return;
      if (added.length) {
        setNotice(`Đã chọn ${added.length} ảnh. Có thể chọn thêm hoặc bỏ từng ảnh trước khi lưu.`);
      }
      const ocrRows = added.filter((row) =>
        ['customer-id-front', 'customer-id-back', 'driver-license'].includes(photoBaseSlot(row.slot)),
      );
      for (const ocrRow of ocrRows) {
        if (!alive.current || at !== token.current) break;
        await read(ocrRow);
      }
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && at === token.current) {
        setError((cause as Error).message);
      }
    } finally {
      busy.current = false;
      if (alive.current) setPicking(false);
    }
  }

  async function pickVideo(preferredSlot?: string, camera = false) {
    if (videoBusy.current) return;
    const allSlots = ['rental-video-1', 'rental-video-2', 'rental-video-3'];
    videoBusy.current = true;
    setPickingVideo(true);
    setError('');
    const controller = new AbortController();
    videoPicker.current = controller;
    const at = token.current;
    try {
      const usedSlots = [...await savedSlots(controller.signal), ...currentVideos.current.map((v) => v.slot)];
      const targetSlot = preferredSlot && !usedSlots.includes(preferredSlot)
        ? preferredSlot
        : allSlots.find(slot => !usedSlots.includes(slot));
      if (!targetSlot) throw Error('Đã đạt tối đa 3 video cho hợp đồng này.');
      const video = await selectRecordVideo(camera, controller.signal, 60);
      if (!video || !alive.current || at !== token.current) {
        video?.dispose();
        return;
      }
      let row: ContractPendingVideo = { id: uuid.v4().toLowerCase(), slot: targetSlot, video };
      if (work) {
        try { row = await work.importVideo(row); }
        finally { video.dispose(); }
      }
      if (!alive.current || at !== token.current) { row.video.dispose(); return; }
      replaceVideos([...currentVideos.current, row]);
      setNotice('Đã giữ video trong bản nháp. Video sẽ được tải lên khi lưu hợp đồng.');
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && at === token.current) {
        setError((cause as Error).message);
      }
    } finally {
      videoBusy.current = false;
      if (alive.current) setPickingVideo(false);
    }
  }

  async function removeVideo(id: string) {
    if (videoBusy.current) return;
    videoBusy.current = true;
    setPickingVideo(true);
    try {
      if (work) await work.removeVideo(id);
      const old = currentVideos.current.find(row => row.id === id);
      if (alive.current) replaceVideos(currentVideos.current.filter(row => row.id !== id));
      old?.video.dispose();
    } catch (cause) { if (alive.current) setError((cause as Error).message); }
    finally { videoBusy.current = false; if (alive.current) setPickingVideo(false); }
  }

  async function markVideoSaved(id: string, contractId: number) {
    if (work) await work.removeVideo(id, contractId);
    const old = currentVideos.current.find(row => row.id === id);
    // The saved file is available through the receipt, so drop its local association.
    if (alive.current) replaceVideos(currentVideos.current.filter(row => row.id !== id));
    old?.video.dispose();
  }

  async function ensurePersistent() {
    if (!work) return;
    if (persisting.current) return persisting.current;
    const at = token.current;
    const check = () => {
      if (!alive.current || at !== token.current) {
        throw Error('Phiên hoặc bản đang soạn đã thay đổi. Ảnh gốc được giữ.');
      }
    };
    const task = (async () => {
      check();
      let row: ContractPendingPhoto | undefined;
      while ((row = current.current.find((p) => !p.durable))) {
        check();
        const held = await work.importPhoto(row);
        check();
        const next = current.current.map((p) => (p.id === held.id ? held : p));
        current.current = next;
        setPhotos(next);
      }
    })();
    persisting.current = task;
    try {
      await task;
    } finally {
      if (persisting.current === task) persisting.current = null;
    }
  }

  async function prepareTransition() {
    if (!work) return;
    const at = token.current;
    await prepareDraftWorkTransition({
      isCurrent: () => alive.current && at === token.current,
      ensurePhotos: ensurePersistent,
      flush: () => work.flush(),
      hasChanges: () => work.hasLocalChanges(),
    });
  }

  async function bind(id: string, vehicleId: string) {
    skip();
    const old = current.current.find((p) => p.id === id);
    if (!old) return;
    const remaining = current.current.filter((p) => p.id !== id);
    const slot = nextPhotoInGroup(
      `plate-${vehicleId}`,
      remaining.map((p) => p.slot),
    );
    const at = token.current;
    setPickStage({phase:'local',label:'Đang giữ bản nháp trên máy…',done:0,total:0});
    setPicking(true);
    try {
      await ensurePersistent();
      if (work) await work.bindPhoto(id, slot);
      if (!alive.current || at !== token.current) return;
      replace(current.current.map((p) => (p.id === id ? { ...p, slot } : p)));
      setError('');
      setNotice('Đã gắn ảnh vào xe đã chọn. Kiểm tra lại ảnh và biển số trước khi lưu.');
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (alive.current) setPicking(false);
    }
  }

  async function remove(id: string) {
    skip();
    const old = current.current.find((p) => p.id === id);
    const at = token.current;
    setPickStage({phase:'local',label:'Đang giữ bản nháp trên máy…',done:0,total:0});
    setPicking(true);
    try {
      if (work && old?.durable) await work.removePhoto(id);
      if (!alive.current || at !== token.current) return;
      replace(current.current.filter((p) => p.id !== id));
      old?.photo.dispose();
      setError('');
      setNotice('Đã bỏ ảnh khỏi bản nháp. Ảnh gốc trên thiết bị được giữ.');
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (alive.current) setPicking(false);
    }
  }

  async function clear(contractId?: number) {
    skip();
    if (work) {
      await work.discardUnsentPhotos();
      for (const video of currentVideos.current) await work.removeVideo(video.id, contractId);
    }
    const old = current.current;
    replace([]);
    old.forEach((p) => p.photo.dispose());
    const oldVids = currentVideos.current;
    replaceVideos([]);
    oldVids.forEach((v) => v.video.dispose());
    setError('');
    setNotice('');
  }

  function markSaved(id: string, contractId: number) {
    replace(current.current.map((p) => (p.id === id ? { ...p, savedTo: contractId } : p)));
  }

  return {
    work,
    photos,
    videos,
    ensurePersistent,
    prepareTransition,
    getPhotos: () => current.current,
    getVideos: () => currentVideos.current,
    picking,
    pickStage,
    stopWaiting:()=>{if(pickStage.phase==='library'||pickStage.phase==='check')picker.current?.abort();},
    pickingVideo,
    reading,
    error,
    notice,
    pick,
    pickMany,
    pickVideo,
    removeVideo,
    markVideoSaved,
    read,
    skip,
    bind,
    remove,
    clear,
    markSaved,
  };
}
