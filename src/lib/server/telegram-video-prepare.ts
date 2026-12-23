import 'server-only';
import { after } from 'next/server';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { inspectBrowserMp4 } from './browser-videos';
import { readObjectVideo, type SavedVideo } from './cloudfly-videos';
import { compactVideoEnabled, preparedVideoUrl, pruneTelegramVideos, smallerVideo, storeTelegramVideo, worthwhileVideo } from './telegram-video-cache';

const run = promisify(execFile);
const canReduce = (bytes: number, duration: number) =>
  worthwhileVideo(bytes) && duration > 0 && duration <= 60 && bytes * 8 / duration >= 950_000;
let encoder: Promise<string> | undefined;
async function extractEncoder() {
  if (process.platform !== 'linux') return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const dir = await mkdtemp(join(tmpdir(), 'himoto-encoder-'));
  const binary = join(dir, 'ffmpeg');
  try {
    await pipeline(createReadStream(join(process.cwd(), 'server-assets', 'telegram-ffmpeg.gz')),
      createGunzip(), createWriteStream(binary, { flags: 'wx', mode: 0o700 }));
    await chmod(binary, 0o700);
    return binary;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

// File names are private and generated locally. Decode a bounded, verified MP4 only.
export async function encodeTelegramVideo(source: Buffer) {
  const input = await inspectBrowserMp4(source, 60);
  if (!canReduce(source.length, Number(input.duration))) return null;
  const binary = await (encoder ??= extractEncoder().catch(error => { encoder = undefined; throw error; }));
  const dir = await mkdtemp(join(tmpdir(), 'himoto-telegram-'));
  try {
    const output = join(dir, 'copy.mp4');
    await writeFile(join(dir, 'source.mp4'), source, { flag: 'wx', mode: 0o600 });
    const scale = "scale=w='min(iw,if(gt(iw,ih),854,480))':h='min(ih,if(gt(iw,ih),480,854))':force_original_aspect_ratio=decrease:force_divisible_by=2";
    await run(binary, [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-protocol_whitelist', 'file',
      '-f', 'mov', '-enable_drefs', '0', '-threads', '2', '-i', 'source.mp4',
      '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
      '-vf', scale, '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-b:v', '720k', '-maxrate', '850k', '-bufsize', '1440k', '-fpsmax', '30',
      '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', '-fs', '12582912', 'copy.mp4',
    ], {
      cwd: dir, timeout: 75_000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 128 * 1024,
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: dir },
    });
    if (!smallerVideo((await stat(output)).size, source.length)) return null;
    const data = await readFile(output);
    const result = await inspectBrowserMp4(data, 61);
    if (result.audio !== input.audio || Math.abs(Number(input.duration) - Number(result.duration)) > 0.15) return null;
    return data;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A contract can attach three videos together. Serialize memory-intensive work
// per worker and keep the queue bounded. Delivery never waits for this queue.
let tail = Promise.resolve();
let pending = 0;
export function prepareTelegramVideo(saved: SavedVideo) {
  if (!compactVideoEnabled() || !canReduce(saved.bytes, saved.duration) || pending >= 3) return Promise.resolve();
  const queuedAt = Date.now();
  pending++;
  const job = tail.then(async () => {
    if (Date.now() - queuedAt > 60_000) return;
    if (await preparedVideoUrl(saved, saved.bytes).catch(() => null)) return;
    const source = await readObjectVideo(saved);
    if (source.length !== saved.bytes) return;
    const copy = await encodeTelegramVideo(source);
    if (copy && await storeTelegramVideo(saved, source.length, copy)) {
      console.info(JSON.stringify({ event: 'telegram_video_prepared', source_bytes: source.length, copy_bytes: copy.length }));
    }
  }).finally(async () => {
    pending--;
    if (!pending) await pruneTelegramVideos().catch(() => console.warn('Telegram video cache sweep unavailable'));
  });
  // A failed source must not cancel the next video.
  tail = job.catch(() => {});
  return job;
}

// Only called after the attachment transaction commits. An unavailable encoder,
// full cache or request cancellation cannot change the result of a save.
export function scheduleTelegramVideo(saved?: SavedVideo) {
  if (!saved || !compactVideoEnabled() || !canReduce(saved.bytes, saved.duration)) return;
  try {
    after(() => prepareTelegramVideo(saved).catch(() => console.warn('Telegram video copy unavailable')));
  } catch {
    console.warn('Telegram video preparation deferred to original');
  }
}
