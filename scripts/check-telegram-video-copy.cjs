// Offline. Requires local ffmpeg and ffprobe. No production objects or Telegram credentials.
require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const { load, root } = require('./lib/load-typescript.cjs');
const server = name => load(path.join(root, 'lib/server', name));
const cache = server('telegram-video-cache'), videos = server('cloudfly-videos');
const delivery = server('telegram-delivery'), prepare = server('telegram-video-prepare');
const ref = {object_bucket:'fixture-only',object_key:'himoto/videos/browser/3/00000000-0000-4000-8000-000000000001/v1.mp4',object_etag:'fixture'};
async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'himoto-codec-qa-'));
  const sourcePath=path.join(dir,'input.mp4'), resultPath=path.join(dir,'out.mp4');
  let original, small;
  try {
    for(const [resolution,audio] of [['1280x720',true],['720x1280',false]]) {
      execFileSync('ffmpeg',['-nostdin','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size='+resolution+':rate=25:duration=10',
        ...(audio?['-f','lavfi','-i','sine=frequency=440:duration=10','-c:a','aac']:[]),
        '-c:v','libx264','-preset','veryfast','-threads','2','-b:v','1800k','-pix_fmt','yuv420p',sourcePath],{windowsHide:true});
      original=fs.readFileSync(sourcePath);
      const start=Date.now();
      small=await prepare.encodeTelegramVideo(original);
      assert(small && small.length < original.length*0.85);
      assert.deepEqual(original,fs.readFileSync(sourcePath));
      fs.writeFileSync(resultPath,small);
      const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',resultPath],{windowsHide:true}));
      const v=info.streams[0];
      assert.equal(v.codec_name,'h264');assert.equal(Math.min(v.width,v.height),480);
      assert(Math.max(v.width,v.height)<=854);assert.equal(v.width>v.height,audio);
      assert(Math.abs(Number(v.duration)-10)<0.15);assert.equal(info.streams.length,audio?2:1);
      if(audio)assert.equal(info.streams[1].codec_name,'aac');
      console.log(resolution,{original:original.length,copy:small.length,width:v.width,height:v.height,elapsed:Date.now()-start});
      assert.equal(await prepare.encodeTelegramVideo(small),null);
    }
    await assert.rejects(prepare.encodeTelegramVideo(Buffer.alloc(28)));
    assert(!cache.smallerVideo(990,1000));assert(!cache.worthwhileVideo(160000));
    const {S3Client}=require('@aws-sdk/client-s3');
    const s3=new S3Client({region:'hn',endpoint:'https://fixture.invalid',forcePathStyle:true,
      credentials:{accessKeyId:'qa',secretAccessKey:'qa'}});let saved, removed=[],hits=0;
    const media={...ref,mime_type:'video/mp4',slot:'rental-video-1',telegram_cache_key:'qa-key'};
    const files=async (file=media,upload=false)=>{
      const batches=[];for await(const group of delivery.telegramMediaBatches([file],0,Date.now()+240000,upload,true))batches.push(group);
      return batches.flat();
    };
    videos.cloudflyVideoSettings=()=>({bucket:ref.object_bucket});
    videos.cloudflyVideoClient=()=>s3;
    videos.objectVideoByteLength=async()=>original.length;
    videos.objectVideoUrl=async()=>'https://fixture.invalid/original';
    videos.readObjectVideo=async()=>original;
    const old=new Date(Date.now()-26*3600000);
    s3.send=async cmd=>{
      hits++;const data=cmd.input;
      if(cmd.constructor.name==='HeadObjectCommand'){
        if(!saved||saved.Key!==data.Key)throw Error('cache miss');
        return {...saved,LastModified:saved.LastModified||new Date()};
      }
      if(cmd.constructor.name==='PutObjectCommand'){saved=data;return {};}
      if(cmd.constructor.name==='ListObjectsV2Command')return {Contents:[{Key:saved.Key,LastModified:saved.LastModified||new Date()},{Key:ref.object_key,LastModified:old},{Key:saved.Key+'x',LastModified:old}]};
      if(cmd.constructor.name==='DeleteObjectCommand'){removed.push(data.Key);return {};}
      throw Error('Unexpected request');
    };
    assert.equal((await files())[0].url,'https://fixture.invalid/original');
    const details={...ref,bytes:original.length,duration:10};
    assert(videos.isSavedVideo(details));assert(!videos.isSavedVideo({duration:10,bytes:original.length}));
    const initialRead=videos.readObjectVideo;
    let attempts=0;
    videos.readObjectVideo=async()=>{if(++attempts===1)throw Error('mock storage offline');return original;};
    const jobs=await Promise.allSettled([prepare.prepareTelegramVideo({...details,object_etag:'offline'}),
      prepare.prepareTelegramVideo(details),prepare.prepareTelegramVideo(details)]);
    assert.deepEqual(jobs.map(job=>job.status),['rejected','fulfilled','fulfilled']);
    assert.equal(attempts,2);
    videos.readObjectVideo=initialRead;
    assert(saved && saved.Body.length<original.length*0.85);
    assert.equal(saved.Body.length,saved.ContentLength);
    assert.deepEqual(removed,[]);
    const read=videos.readObjectVideo;
    let reads=0;
    videos.readObjectVideo=async()=>{reads++;return original;};
    await prepare.prepareTelegramVideo(details);
    await prepare.prepareTelegramVideo({...details,object_etag:'low-rate',duration:48});
    assert.equal(reads,0);
    videos.readObjectVideo=read;
    assert.equal(saved.ACL,'private');assert.notEqual(saved.Key,ref.object_key);
    const [ready]=await files();
    assert.equal(ready.compact_video,true);assert.equal(ready.url_bytes,saved.ContentLength);
    assert.equal(ready.source_bytes,original.length);assert.equal(ready.cache_key,'qa-key');
    assert(new URL(ready.url).pathname.endsWith(saved.Key));assert.equal(new URL(ready.url).searchParams.get('X-Amz-Expires'),'300');
    const before=hits;
    assert.equal((await files({...media,telegram_file_id:'known'}))[0].file_id,'known');assert.equal(hits,before);
    assert.deepEqual((await files(media,true))[0].data,original);
    assert.equal((await files({...media,object_etag:'different'}))[0].url,'https://fixture.invalid/original');
    const enabled=process.env.HIMOTO_TELEGRAM_VIDEO_COPY;
    try {
      process.env.HIMOTO_TELEGRAM_VIDEO_COPY='0';
      const last=hits;
      assert.equal((await files())[0].url,'https://fixture.invalid/original');
      await prepare.prepareTelegramVideo(details);
      assert.equal(hits,last);
    } finally {
      if(enabled===undefined)delete process.env.HIMOTO_TELEGRAM_VIDEO_COPY;
      else process.env.HIMOTO_TELEGRAM_VIDEO_COPY=enabled;
    }
    saved.LastModified=old;
    assert.equal((await files())[0].url,'https://fixture.invalid/original');
    await cache.pruneTelegramVideos();assert.deepEqual(removed,[saved.Key]);
    s3.destroy();
    console.log('PASS: private copy, exact version, expiry, cleanup, file_id reuse, original fallback and no external requests');
  } finally {
    for (const file of [sourcePath,resultPath]) fs.rmSync(file,{force:true});
    fs.rmdirSync(dir);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
