import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { uuid } from 'expo';

import type { MobileDraftVehicle } from '@himoto/mobile-contract';
import { videoOperation, type MobileVideoCloudReceipt } from '../../../shared/mobile-video';
import type { MobileVideoBrowserReceipt } from '../../../shared/mobile-video-upload';
import { mediaMutationOperations } from '../../../shared/mobile-media-delete';
import { DRAFT_PHOTO_REVIEW_LIMIT, type MobileMediaReceipt, type MobileMediaSlotInfo } from '../../../shared/mobile-record-media';
import { pendingContractPhotoLabel } from '@/lib/contract-photo-label';
import type { useContractPhotos } from '@/hooks/use-contract-photos';
import { useSession } from '@/providers/session';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { uploadSignedRecordVideo } from '@/lib/record-video';
import { isDirectVideoCandidate, putDirectRecordVideo } from '@/lib/direct-record-video';
import { PhotoProgress } from './photo-progress';
import type { TransferSample } from '../../../shared/photo-transfer';
import { initialPhotoWindow, prepareDirectPhotos, stagePhotoWindow, temporaryPhotoError } from '@/lib/contract-photo-upload';
import { offlineStatus } from '@/lib/offline-status';
import { ApiError } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { BillPhoto, PhotoGrid, PhotoGridCell } from './bill-photo';
import { toast } from './toast';
import { CustomerPhotoCopy } from './customer-photo-copy';
import { ConfirmEdit } from './editor-sheet';
import { pendingWrites } from '@/lib/pending-writes';
import { orderContractPhotoUploads } from '../../../shared/mobile-contract-photo-order';

/**
 * Auto-uploads all contract photos & videos immediately (matching Web ContractComposer),
 * keeps the original write receipts and continues directly
 * to the next step without blocking behind a giant slideshow or extra ConfirmEdit popup.
 * Only pauses with a compact 3-column thumbnail grid of remaining files if an error occurs.
 */
export function ContractPhotoSave({
  contractId,
  revision,
  copyAfter,
  documents,
  vehicles,
  onClose,
  onComplete,
}: {
  contractId: number;
  revision?: string;
  copyAfter: boolean;
  documents: ReturnType<typeof useContractPhotos>;
  vehicles: MobileDraftVehicle[];
  onClose: () => void;
  onComplete: () => Promise<void>;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const alive = useRef(true);
  const running = useRef(false);
  const started = useRef(false);
  const transfer = useRef<AbortController | null>(null);
  const retryCount = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingForConnection = useRef(false);
  const useProxy = useRef(false);
  const token = useRef(session?.token);
  const docs = useRef(documents);
  const completeRef = useRef(onComplete);
  const attempt = useRef<{ key: string; photoId: string } | null>(null);
  const videoAttempt = useRef<{ key: string; videoId: string } | null>(null);
  const copyCanClose = useRef(false);
  const approvedReplacement = useRef<{ photoId: string; revision: string } | null>(null);
  useEffect(() => {
    token.current = session?.token;
    docs.current = documents;
    completeRef.current = onComplete;
  }, [session?.token, documents, onComplete]);

  const target = useMemo(
    () => (slot: string) => {
      const plate = /^plate-([1-9]\d*)(?:-extra-\d+)?$/.exec(slot);
      return {
        entity: 'contracts' as const,
        id: contractId,
        kind: plate ? ('plate' as const) : ('rental' as const),
        referenceId: plate ? Number(plate[1]) : contractId,
      };
    },
    [contractId],
  );

  const photoPlan = useMemo(() => {
    try {
      return {
        rows: orderContractPhotoUploads(
          documents.photos,
          contractId,
          vehicles.map((v) => v.id),
        ),
        error: '',
      };
    } catch (cause) {
      return { rows: [], error: (cause as Error).message };
    }
  }, [documents.photos, contractId, vehicles]);

  const remaining = photoPlan.rows;
  const remainingVideos = documents.videos.filter((v) => v.savedTo !== contractId);

  const [busy, setBusy] = useState(true);
  const [meter,setMeter]=useState<{done:number;total:number;transfer?:TransferSample;bytePercent?:number}>({done:0,total:0});
  const [progress, setProgress] = useState('Đang lưu ảnh & video vào hợp đồng…');
  const [error, setError] = useState('');
  const [retryNotice,setRetryNotice]=useState('');
  const [copying, setCopying] = useState(false);
  const [replacement, setReplacement] = useState<{ photoId: string; revision: string; label: string } | null>(null);

  async function runUpload(automatic=false) {
    if (!api || !session || running.current) return;
    if(retryTimer.current)clearTimeout(retryTimer.current);
    retryTimer.current=null;
    waitingForConnection.current=false;
    if(!automatic)retryCount.current=0;
    setRetryNotice('');
    if (photoPlan.error) {
      setBusy(false);
      setError(photoPlan.error);
      return;
    }
    const at = token.current;
    const controller=new AbortController();
    transfer.current=controller;
    const current = () => alive.current && token.current === at && !controller.signal.aborted;
    let uploadingPhotos=true;
    const scope = { origin: api.origin, userId: session.user.id, storeId: session.user.allStores ? null : session.user.storeId, allStores: session.user.allStores };
    const operation = `media.contract:${contractId}`;
    const conflicts = mediaMutationOperations('contracts', contractId);
    const work = docs.current.work;
    running.current = true;
    setMeter({done:0,total:0});
    setBusy(true);
    setError('');
    try {
      const acceptPhoto = async (proof: MobileMediaReceipt, key: string) => {
        if (proof.requestId !== key || proof.id !== contractId || proof.actorId !== scope.userId)
          throw Error('Phiếu ảnh không khớp hồ sơ hoặc người lưu.');
        if (!proof.photoCurrent) throw Error('Ảnh đã lưu đã thay đổi. Mở hồ sơ gốc để đối chiếu ảnh hiện tại.');
        const photoId = work ? await work.settlePhoto(key, proof) : attempt.current?.photoId;
        if (!work) await pendingWrites.complete(scope, operation, key);
        if (current() && photoId) docs.current.markSaved(photoId, contractId);
        attempt.current = null;
      };
      const pendingKey = work?.pending('photo') ?? await pendingWrites.lookup(scope, operation);
      if (!current()) return;
      if (pendingKey) {
        if (work ? !work.owns(pendingKey) : attempt.current?.key !== pendingKey)
          throw Error('Có lượt lưu ảnh đang chờ đối chiếu. Mở Tài khoản để kiểm tra.');
        let found = (await api.mediaReceipt(pendingKey)).receipt;
        if (!current()) return;
        if (!found) {
          const resolution = await api.resolveWrite(pendingKey, operation);
          if (!current()) return;
          if (resolution.status === 'committed') {
            found = (await api.mediaReceipt(pendingKey)).receipt;
            if (!found) throw Error('Chưa đọc được phiếu của ảnh đã lưu. Thử lại để đối chiếu.');
          } else {
            if (work) await work.cancel(pendingKey);
            else await pendingWrites.complete(scope, operation, pendingKey);
            attempt.current = null;
          }
        }
        if (!current()) return;
        if (found) await acceptPhoto(found, pendingKey);
      }
      const pendingPhotos = orderContractPhotoUploads(
        docs.current.getPhotos(),
        contractId,
        vehicles.map((v) => v.id),
      );
      const pendingVideos = docs.current.getVideos().filter((v) => v.savedTo !== contractId);
      const totalFiles = pendingPhotos.length + pendingVideos.length;
      let doneCount = 0;
      let concurrency=initialPhotoWindow(pendingPhotos[0]?.photo.size || 0);
      const totalBytes=pendingPhotos.reduce((sum,row)=>sum+row.photo.size,0);
      let storedBytes=0;
      const report=(sample?:TransferSample)=>{
        const bytes=storedBytes+(sample?.loaded??0);
        if(current())setMeter({done:doneCount,total:pendingPhotos.length,transfer:sample,
          bytePercent:totalBytes>0 ? Math.min(100,Math.floor(100*bytes/totalBytes)) : undefined});
      };
      const deferred:string[]=[];
      const showProgress=(active:number)=>{
        if(!current())return;
        const waiting=Math.max(0,pendingPhotos.length-doneCount-active-deferred.length);
        if(!active)report();
        setProgress(`Đã lưu ${doneCount}/${pendingPhotos.length} ảnh${active ? ` · Đang tải ${active}` : ''}${waiting ? ` · Chờ ${waiting}` : ''}${deferred.length?` · Thử lại ${deferred.length}`:''}`);
      };
      showProgress(0);
      let lastFailure:unknown;
      const defer=(id:string,cause:unknown)=>{deferred.push(id);lastFailure=cause;};

      for (let offset = 0; offset < pendingPhotos.length; offset += DRAFT_PHOTO_REVIEW_LIMIT) {
        const batch = pendingPhotos.slice(offset, offset + DRAFT_PHOTO_REVIEW_LIMIT);
        let reviews: { review: MobileMediaSlotInfo; receipt: MobileMediaReceipt | null }[];
        try {
          reviews = await api.draftPhotoReview(contractId, batch.map(row => row.slot));
        } catch (cause) {
          if (!(cause instanceof ApiError && (cause.status === 404 || cause.status === 405))) throw cause;
          reviews = [];
          for (const row of batch) {
            if (!current()) return;
            reviews.push({ review: await api.mediaSlotInfo(target(row.slot), row.slot), receipt: null });
          }
        }
        if(!current())return;
        let direct:Awaited<ReturnType<typeof prepareDirectPhotos>>=new Map();
        if(work&&!useProxy.current){
          try {
            direct=await prepareDirectPhotos(api,work,contractId,scope.userId,batch,reviews,controller.signal);
          }catch(cause){
            if(cause instanceof ApiError&&[401,403].includes(cause.status))throw cause;
            // Older server, provider disabled or a failed signing request. The
            // conditional writer still checks the same slot and revision.
            useProxy.current=true;
          }
        }
        for(let index=0;index<batch.length;){
          if(!current())return;
          const row=batch[index];
          const {review:info,receipt}=reviews[index];
          if(info.target.canWrite===false)throw Error('Tài khoản hiện tại không có quyền gắn ảnh vào cơ sở của hợp đồng này.');
          const local=work?.getHead()?.work.photos.find(photo=>photo.id===row.id);
          if(work&&local&&receipt?.current&&receipt.sha256===local.sha256&&receipt.bytes===local.bytes){
            await work.recoverPhoto(row.id,info,receipt,deferred);
            if(current())docs.current.markSaved(row.id,contractId);
            storedBytes+=row.photo.size;index++;doneCount++;showProgress(0);
            continue;
          }
          if(info.photo&&(approvedReplacement.current?.photoId!==row.id||approvedReplacement.current.revision!==info.photo.revision)){
            setReplacement({photoId:row.id,revision:info.photo.revision,label:info.label});
            return;
          }

          if(work&&direct.has(row.id)){
            const group=[];
            for(let i=index;i<Math.min(batch.length,index+concurrency);i++){
              const file=direct.get(batch[i].id);
              if(!file)break;
              group.push({row:batch[i],review:reviews[i].review,...file});
            }
            const staged=await stagePhotoWindow(group,scope.userId,controller.signal,active=>{if(active)showProgress(active);},undefined,report);
            if(!current())return;
            concurrency=staged.window;
            // On a failed PUT, still commit successful neighbours. Put the
            // missing slot through the original API on the next pass.
            if(staged.sent.some(ok=>!ok))useProxy.current=true;
            if(!staged.sent.some(Boolean)){
              // A provider outage should cost one window, not two timeouts per photo.
              direct.clear();
              if(!offlineStatus.get().connected)throw new ApiError('Mất kết nối. Đã giữ bản gốc trên máy.',0,'NETWORK');
              continue;
            }
            let cursor=0;
            while(cursor<group.length){
              if(!current())return;
              if(!staged.sent[cursor]){
                defer(group[cursor++].row.id,new ApiError('Chưa chuyển được một số ảnh. Đã giữ bản gốc trên máy.',0,'NETWORK'));
                continue;
              }
              const first=cursor;
              while(cursor<group.length&&staged.sent[cursor])cursor++;
              const part=group.slice(first,cursor);
              setProgress(`Đã lưu ${doneCount}/${pendingPhotos.length} ảnh · Đang xác nhận ${part.length} ảnh`);
              const reserved=await work.reservePhoto(part[0].row.id,part[0].review,deferred);
              if(!current())return;
              if(!reserved.created)throw Error('Có lượt lưu ảnh đang chờ đối chiếu. Thử lại để đọc phiếu.');
              attempt.current={key:reserved.key,photoId:part[0].row.id};
              let proofs:MobileMediaReceipt[];
              try{
                proofs=await api.commitDraftPhotos(contractId,scope.userId,part.map(p=>p.file),reserved.key,controller.signal);
              }catch(cause){
                useProxy.current=true;
                if(cause instanceof ApiError&&([404,405,415,422].includes(cause.status)||['DIRECT_PHOTOS_DISABLED','PHOTO_MISMATCH'].includes(cause.code)))
                  throw new ApiError('Đang chuyển sang đường tải dự phòng.',503,'DIRECT_PHOTOS_DISABLED');
                throw cause;
              }
              if(!current())return;
              await work.settlePhotoGroup(reserved.key,part.map((p,i)=>({photoId:p.row.id,review:p.review,receipt:proofs[i]})),deferred);
              if(!current())return;
              for(const entry of part)docs.current.markSaved(entry.row.id,contractId);
              attempt.current=null;
              storedBytes+=part.reduce((sum,item)=>sum+item.file.bytes,0);
              doneCount+=part.length;
              showProgress(0);
            }
            index+=group.length;
            continue;
          }

          showProgress(1);
          let bytes:ArrayBuffer;
          try{bytes=await row.photo.bytes();}
          catch(cause){defer(row.id,cause);index++;continue;}
          if(!current())return;
          const reserved=work?await work.reservePhoto(row.id,info,deferred)
            :await pendingWrites.reserveExclusive(scope,operation,conflicts,()=>uuid.v4().toLowerCase());
          if(!current())return;
          if(!reserved.created)throw Error('Có lượt lưu ảnh đang chờ đối chiếu. Thử lại để đọc phiếu.');
          attempt.current={key:reserved.key,photoId:row.id};
          let proof:MobileMediaReceipt;
          try {
            proof=await api.uploadRecordMedia(info.target,info.slot,info.photo?.revision??null,bytes,reserved.key,report);
          }catch(cause){
            if(!current())return;
            if(!temporaryPhotoError(cause)&&!(cause instanceof ApiError&&[413,415,422].includes(cause.status)))throw cause;
            // Resolve under the original request key before proceeding. Never
            // start another write while this outcome is unknown.
            const decision=await api.resolveWrite(reserved.key,operation);
            if(!current())return;
            if(decision.status!=='committed'){
              if(work)await work.cancel(reserved.key);
              else await pendingWrites.complete(scope,operation,reserved.key);
              attempt.current=null;
              defer(row.id,cause);index++;continue;
            }
            const found=(await api.mediaReceipt(reserved.key)).receipt;
            if(!found)throw cause;
            proof=found;
          }
          if(!current())return;
          await acceptPhoto(proof,reserved.key);
          approvedReplacement.current=null;
          storedBytes+=row.photo.size;doneCount++;index++;showProgress(0);
        }
      }
      if(deferred.length)throw lastFailure;
      uploadingPhotos=false;
      setMeter({done:0,total:0});

      for (const item of pendingVideos) {
        if (!alive.current || token.current !== at) return;
        doneCount += 1;
        setMeter({done:doneCount-1,total:totalFiles});
        setProgress(`Đang lưu video ${doneCount}/${totalFiles}…`);
        const vidTarget = {
          entity: 'contracts' as const,
          id: contractId,
          kind: 'rental' as const,
          referenceId: contractId,
        };
        const info = await api.mediaSlotInfo(vidTarget, item.slot);
        if (!alive.current || token.current !== at) return;
        if (info.target.canWrite === false) {
          throw Error('Tài khoản hiện tại không có quyền gắn video vào hợp đồng này.');
        }
        const vidOperation = videoOperation(contractId);
        const pendingVideo = await pendingWrites.lookup(scope, vidOperation);
        if (!current()) return;
        if (pendingVideo) {
          if (videoAttempt.current?.key !== pendingVideo || videoAttempt.current.videoId !== item.id)
            throw Error('Có lượt lưu video đang chờ đối chiếu. Mở Tài khoản để kiểm tra.');
          let found = (await api.videoReceipt(pendingVideo)).receipt;
          if (!current()) return;
          if (!found) {
            const result = await api.resolveWrite(pendingVideo, vidOperation);
            if (result.status === 'committed') {
              found = (await api.videoReceipt(pendingVideo)).receipt;
              if (!found) throw Error('Chưa đọc được phiếu của video đã lưu.');
            }
          }
          if (!current()) return;
          if (found) {
            if (found.actorId !== scope.userId || found.id !== contractId || found.slot !== item.slot)
              throw Error('Phiếu video không khớp hợp đồng.');
            await docs.current.markVideoSaved(item.id, contractId);
          }
          await pendingWrites.complete(scope, vidOperation, pendingVideo);
          videoAttempt.current = null;
          if (found) continue;
        }
        if (info.photo) throw Error('Ô video đã có tệp. Kiểm tra video đã lưu trước khi tiếp tục.');
        const reserved = await pendingWrites.reserveExclusive(scope, vidOperation, conflicts, () => uuid.v4().toLowerCase());
        if (!current()) return;
        if (!reserved.created) throw Error('Có lượt video đang chờ đối chiếu.');
        const key = reserved.key;
        videoAttempt.current = { key, videoId: item.id };
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 240_000);
        try {
          const config = await api.videoUploadConfig(info, key, controller.signal);
          if (!alive.current || token.current !== at) return;
          let cloud: MobileVideoCloudReceipt | MobileVideoBrowserReceipt | undefined;
          if (config.direct && (await isDirectVideoCandidate(item.video))) {
            const sha256 = await item.video.sha256();
            if (!alive.current || token.current !== at) return;
            const direct = await api.signDirectVideo(
              info,
              key,
              session.user.id,
              item.video.size,
              sha256,
              controller.signal,
            );
            if (!alive.current || token.current !== at) return;
            if ('receipt' in direct) {
              cloud = direct.receipt;
            } else {
              await putDirectRecordVideo(
                item.video,
                direct,
                session.user.id,
                key,
                sha256,
                controller.signal,
              );
              if (!alive.current || token.current !== at) return;
              try {
                cloud = (await api.verifyDirectVideo(info, key, direct.ticket, controller.signal)).receipt;
              } catch (verifyCause) {
                if (!(verifyCause instanceof ApiError && verifyCause.code === 'VIDEO_CONVERSION_REQUIRED')) {
                  throw verifyCause;
                }
              }
            }
          }
          if (!cloud) {
            const signed = await api.signRecordVideo(info, key);
            if (!alive.current || token.current !== at) return;
            cloud = await uploadSignedRecordVideo(item.video, signed, session.user.id, key, controller.signal);
          }
          if (!alive.current || token.current !== at) return;
          await api.saveRecordVideo(info, cloud, key);
          if (!alive.current || token.current !== at) return;
          await docs.current.markVideoSaved(item.id, contractId);
          await pendingWrites.complete(scope, vidOperation, key);
          videoAttempt.current = null;
        } finally {
          clearTimeout(timeout);
        }
      }

      if (!alive.current || token.current !== at) return;
      if (totalFiles > 0) {
        haptics.success();
        toast.success(`Đã lưu ${totalFiles} tệp vào hợp đồng #${contractId}.`);
      }
      if (copyAfter && !work?.getHead()?.work.attempts.some(row => row.kind === 'copy' && row.state === 'committed' && row.acknowledged))
        setCopying(true);
      else await completeRef.current();
    } catch (cause) {
      if (current()) {
        const retry=uploadingPhotos&&temporaryPhotoError(cause);
        waitingForConnection.current=retry && !offlineStatus.get().connected;
        const message=(cause as Error).message || 'Chưa tải hết ảnh/video. Bấm thử lại để đối chiếu.';
        // A timeout can set connected=false even while Wi-Fi is still up.
        // Keep probing on a bounded schedule as well as listening for reconnect.
        if(retry&&retryCount.current<3){
          const delay=[2,5,12][retryCount.current++];
          setRetryNotice(`Đã giữ ảnh trên máy. Tự kiểm tra phần còn thiếu sau ${delay} giây. Không cần chọn lại ảnh.`);
          retryTimer.current=setTimeout(()=>{if(current())void runUploadRef.current(true);},delay*1000);
        }else if(waitingForConnection.current){
          setRetryNotice('Đã giữ ảnh trên máy. App sẽ tiếp tục khi có mạng lại.');
        }else setError(message);
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const runUploadRef = useRef(runUpload);
  useEffect(() => {
    runUploadRef.current = runUpload;
  });

  useEffect(() => {
    alive.current = true;
    if (!started.current) {
      started.current = true;
      void runUploadRef.current();
    }
    const unsubscribe=offlineStatus.subscribe(()=>{
      if(waitingForConnection.current && offlineStatus.get().connected && alive.current && !running.current){
        waitingForConnection.current=false;
        void runUploadRef.current(true);
      }
    });
    return () => {
      unsubscribe();
      alive.current=false;
      transfer.current?.abort();
      if(retryTimer.current)clearTimeout(retryTimer.current);
    };
  }, []);

  const hasRemaining = remaining.length > 0 || remainingVideos.length > 0;

  if (copying) return <Modal animationType={reduced ? 'none' : 'fade'} accessibilityViewIsModal onRequestClose={() => { if (copyCanClose.current) onClose(); }}>
    <CustomerPhotoCopy id={contractId} expectedRevision={revision} work={documents.work} autoStart
      onComplete={() => completeRef.current()} onClose={onClose} onCloseAvailabilityChange={allowed => { copyCanClose.current = allowed; }}/>
  </Modal>;

  return (
    <Modal animationType={reduced ? 'none' : 'fade'} onRequestClose={() => { if (!busy) onClose(); }} accessibilityViewIsModal>
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
        <ScrollView contentContainerStyle={{ padding: 18, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
          <Card style={{ gap: 10 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800' }}>
              {busy ? `Đang lưu tệp · Hợp đồng #${contractId}` : retryNotice ? `Đang chờ tải tiếp · #${contractId}` : error || hasRemaining ? `Cần đối chiếu hồ sơ · #${contractId}` : `Đã lưu tệp · #${contractId}`}
            </Text>
            {busy && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
                <ActivityIndicator size="small" color={theme.primary} />
                <View style={{flex:1}}><PhotoProgress {...meter} label={progress} phase={meter.transfer?undefined:'check'}/></View>
              </View>
            )}
            {!!retryNotice && <Text accessibilityLiveRegion="polite" style={{color:theme.muted,fontSize:14,lineHeight:21}}>{retryNotice}</Text>}
            {!!error && <InlineError message={error} />}
          </Card>

          {!busy && !retryNotice && remaining.length > 0 && (
            <Card style={{ gap: 10 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                Còn {remaining.length} ảnh chưa tải lên
              </Text>
              <PhotoGrid>
                {remaining.map((row, idx) => (
                  <PhotoGridCell key={row.id}>
                    <BillPhoto
                      compact
                      context="hợp đồng"
                      source={{ uri: row.photo.uri }}
                      label={pendingContractPhotoLabel(row.slot, vehicles)}
                      caption={`Ảnh ${idx + 1}`}
                    />
                  </PhotoGridCell>
                ))}
              </PhotoGrid>
            </Card>
          )}

          {!busy && !retryNotice && remainingVideos.length > 0 && (
            <Card style={{ gap: 6 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '700' }}>
                Còn {remainingVideos.length} video chưa tải lên
              </Text>
              {remainingVideos.map((item) => (
                <Text key={item.id} style={{ color: theme.muted, fontSize: 13 }}>
                  • {item.video.name} ({(item.video.size / (1024 * 1024)).toFixed(1)} MB)
                </Text>
              ))}
            </Card>
          )}

          {!busy && (
            <View style={{ gap: 10 }}>
              <Button
                label={retryNotice ? 'Thử lại ngay' : hasRemaining ? 'Đối chiếu và tải phần còn thiếu' : 'Tiếp tục với hợp đồng'}
                onPress={() => { void runUpload(); }}
              />
              <Button secondary label="Quay lại bản nháp" onPress={onClose} />
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
      {!!replacement && <ConfirmEdit title="Thay ảnh đã lưu?"
        message={`Ô "${replacement.label}" đã có ảnh. Xác nhận nếu muốn dùng ảnh vừa chọn cho ô này.`}
        confirmLabel="Thay ảnh" onCancel={() => setReplacement(null)}
        onConfirm={() => {
          approvedReplacement.current = replacement;
          setReplacement(null);
          void runUpload();
        }}/>}
    </Modal>
  );
}
