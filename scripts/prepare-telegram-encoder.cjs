// Bundle a compressed binary only with the two routes that save contract videos.
const { execFileSync } = require('node:child_process');
const { mkdirSync, createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');
const path = require('node:path');
async function prepare() {
  if (process.platform !== 'linux' || process.env.HIMOTO_TELEGRAM_VIDEO_COPY === '0') return;
  const binary = path.resolve('node_modules/@seankit/ffmpeg-linux-x64/bin/ffmpeg');
  // Verify the actual build image has a working encoder, including the AAC track.
  execFileSync(binary, ['-nostdin', '-loglevel','error','-f','lavfi','-i','color=size=854x480:duration=0.2',
    '-f','lavfi','-i','anullsrc=duration=0.2','-c:v','libx264','-threads','1','-c:a','aac',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'], {timeout:15000});
  mkdirSync('server-assets', {recursive:true});
  await pipeline(createReadStream(binary),createGzip({level: 3}),createWriteStream('server-assets/telegram-ffmpeg.gz'));
  console.log('Verified and packaged Telegram video encoder');
}
prepare().catch(error=>{console.error('Telegram encoder packaging failed',error.code || error.status);process.exitCode=1;});
