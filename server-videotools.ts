/**
 * ffmpeg helpers for "extend a video" (owner 2026-12-22 'videonun arxasına əlavə eləmək'): read a clip's length /
 * size / audio, take its last frame (the start of the continuation) and join two clips into one MP4.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function run(cmd: string, args: string[], timeout = 120_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
      err ? reject(new Error(`${cmd}: ${String(stderr || err.message).slice(-300)}`)) : resolve(String(stdout))
    )
  );
}

async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "flexvid-"));
  try {
    return await fn(dir);
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface ClipInfo {
  duration: number;
  width: number;
  height: number;
  audio: boolean;
  fps: number;
}

async function probeFile(file: string): Promise<ClipInfo> {
  const out = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate", "-of", "json", file], 20_000);
  const j = JSON.parse(out) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string }> };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const [fn, fd] = String(v?.r_frame_rate ?? "24/1").split("/").map(Number);
  const fps = fn > 0 && fd > 0 ? Math.min(60, Math.max(12, Math.round((fn / fd) * 100) / 100)) : 24;
  return {
    fps,
    duration: Number(j.format?.duration) || 0,
    width: v?.width ?? 1280,
    height: v?.height ?? 720,
    audio: Boolean(j.streams?.some((s) => s.codec_type === "audio")),
  };
}

export const probeClip = (clip: Buffer) =>
  withDir(async (dir) => {
    const f = path.join(dir, "in.mp4");
    await fs.writeFile(f, clip);
    return probeFile(f);
  });

/** PNG of the clip's last frame (where the continuation starts). */
export const lastFrame = (clip: Buffer) =>
  withDir(async (dir) => {
    const f = path.join(dir, "in.mp4");
    const out = path.join(dir, "last.png");
    await fs.writeFile(f, clip);
    await run("ffmpeg", ["-v", "error", "-sseof", "-0.2", "-i", f, "-frames:v", "1", "-update", "1", "-y", out], 30_000);
    return fs.readFile(out);
  });

/** a + b as one MP4 in a's size (b is fitted, never stretched); a silent track is added for a clip without sound. */
export const concatClips = (a: Buffer, b: Buffer) =>
  withDir(async (dir) => {
    const fa = path.join(dir, "a.mp4");
    const fb = path.join(dir, "b.mp4");
    const out = path.join(dir, "out.mp4");
    await fs.writeFile(fa, a);
    await fs.writeFile(fb, b);
    const [ia, ib] = await Promise.all([probeFile(fa), probeFile(fb)]);
    const W = Math.max(2, Math.round(ia.width / 2) * 2);
    const H = Math.max(2, Math.round(ia.height / 2) * 2);
    const args = ["-v", "error", "-i", fa, "-i", fb];
    let next = 2;
    const silent = (info: ClipInfo) => {
      args.push("-f", "lavfi", "-t", String(Math.max(0.1, info.duration)), "-i", "anullsrc=r=48000:cl=stereo");
      return next++;
    };
    const aIdx = ia.audio ? "0:a" : `${silent(ia)}:a`;
    const bIdx = ib.audio ? "1:a" : `${silent(ib)}:a`;
    // keep the clip's own frame rate (Muse = 24 fps) — forcing 30 repeated every 4th frame = a visible stutter
    const fit = (i: number) =>
      `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${ia.fps},format=yuv420p[v${i}]`;
    const au = (src: string, n: number) => `[${src}]aresample=48000,aformat=channel_layouts=stereo[a${n}]`;
    const filter = [fit(0), fit(1), au(aIdx, 0), au(bIdx, 1), "[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]"].join(";");
    args.push("-filter_complex", filter, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-y", out);
    await run("ffmpeg", args, 180_000);
    return fs.readFile(out);
  });

/**
 * True when an MP4's index ('moov') sits after the picture data ('mdat'): then a phone must download the WHOLE file
 * before it can show the first frame (owner 2026-12-22 'videolar çox gec açılır'). Only top-level boxes are read.
 */
export function needsFaststart(buf: Buffer): boolean {
  let off = 0;
  let sawMdat = false;
  while (off + 8 <= buf.length) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    if (size === 1 && off + 16 <= buf.length) size = Number(buf.readBigUInt64BE(off + 8));
    else if (size === 0) size = buf.length - off;
    if (type === "moov") return sawMdat;
    if (type === "mdat") sawMdat = true;
    if (size < 8) return false;
    off += size;
  }
  return false;
}

/** Same video with the index moved to the front (no re-encode — a copy, takes well under a second). */
export const faststart = (clip: Buffer) =>
  withDir(async (dir) => {
    const f = path.join(dir, "in.mp4");
    const out = path.join(dir, "out.mp4");
    await fs.writeFile(f, clip);
    await run("ffmpeg", ["-v", "error", "-i", f, "-map", "0", "-c", "copy", "-movflags", "+faststart", "-y", out], 60_000);
    return fs.readFile(out);
  });

/** A few small JPEG stills spread over the clip (feed moderation looks at these, not the whole video). */
export const stills = (clip: Buffer, fractions = [0.1, 0.5, 0.9]) =>
  withDir(async (dir) => {
    const f = path.join(dir, "in.mp4");
    await fs.writeFile(f, clip);
    const { duration } = await probeFile(f);
    const out: Buffer[] = [];
    for (const [i, fr] of fractions.entries()) {
      const o = path.join(dir, `s${i}.jpg`);
      await run("ffmpeg", ["-y", "-v", "error", "-ss", String(Math.max(0, duration * fr)), "-i", f, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", o], 30_000);
      out.push(await fs.readFile(o));
    }
    return out;
  });

/**
 * Voice comment clean-up (owner 2026-12-23 'boşluqları kəs, ancaq səs qalsın'): cut the silence before and after the
 * speech, shorten long pauses in the middle to ~0.3 s, even out the loudness, and turn the recording into MP3 —
 * every phone plays it and Gemini reads it (it does not accept iPhone's audio/mp4 for transcription).
 * Returns null when nothing but silence is left.
 */
export const cleanVoice = (audio: Buffer, inExt = "m4a") =>
  withDir(async (dir) => {
    const f = path.join(dir, `in.${inExt}`);
    const out = path.join(dir, "out.mp3");
    await fs.writeFile(f, audio);
    const af =
      "highpass=f=80," +
      // leading silence + every pause longer than 0.25 s → ~0.45 s
      "silenceremove=start_periods=1:start_threshold=-40dB:start_silence=0.12:stop_periods=-1:stop_duration=0.25:stop_threshold=-40dB:stop_silence=0.2," +
      // trailing silence (reverse, trim the start, reverse back)
      "areverse,silenceremove=start_periods=1:start_threshold=-40dB:start_silence=0.15,areverse," +
      "dynaudnorm=f=150:g=15";
    await run("ffmpeg", ["-v", "error", "-i", f, "-af", af, "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "64k", "-y", out], 60_000);
    const buf = await fs.readFile(out);
    if (buf.length < 2000) return null; // nothing but silence
    const dur = Number((await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], 15_000).catch(() => "0")).trim()) || 0;
    return dur < 0.4 ? null : { buf, secs: dur };
  });

/**
 * Light feed copy (owner 2026-12-23 'Reels axıcı getsin, donmasın'): generated clips come out at a high bitrate that
 * is far more than a phone needs to stream. The Lent plays a copy capped at ~2 Mbit/s (720p, H.264 high, keyframe every
 * 1 s so a swipe can start at once, AAC 96k, faststart) — typically 3–5× smaller, so the next clips are ready sooner.
 * Returns null when the original is already light (≤ 2.6 Mbit/s and ≤ 720p) — then the original is used as is.
 */
export const liteClip = (clip: Buffer, smooth?: Buffer | null) =>
  withDir(async (dir) => {
    const f = path.join(dir, "in.mp4");
    const out = path.join(dir, "lite.mp4");
    await fs.writeFile(f, clip);
    const j = JSON.parse(
      await run("ffprobe", ["-v", "error", "-show_entries", "format=bit_rate,duration:stream=codec_type,width,height", "-of", "json", f], 20_000)
    ) as { format?: { bit_rate?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number }> };
    const v = j.streams?.find((s) => s.codec_type === "video");
    const rate = Number(j.format?.bit_rate) || 0;
    const short = Math.min(v?.width ?? 0, v?.height ?? 0);
    const hasAudio = Boolean(j.streams?.some((s) => s.codec_type === "audio"));
    const scaleF = short > 720 ? ((v?.width ?? 0) < (v?.height ?? 0) ? "scale=720:-2" : "scale=-2:720") : "";
    if (smooth) {
      // SMOOTH (owner 2026-12-23 'videonu pik həddə axıcı et'): the AI-interpolated 120 fps picture → exactly every 2nd
      // frame = 60 fps (even on 60 Hz and 120 Hz iPhone screens; 24 fps shows each frame 2–3 refreshes = judder),
      // the ORIGINAL sound (interpolation drops it), same size, keyframe every 1 s.
      const fs2 = path.join(dir, "smooth.mp4");
      await fs.writeFile(fs2, smooth);
      const vf = ["fps=60", ...(scaleF ? [scaleF] : []), "format=yuv420p"].join(",");
      await run(
        "ffmpeg",
        ["-v", "error", "-i", fs2, "-i", f, "-map", "0:v:0", ...(hasAudio ? ["-map", "1:a:0"] : []), "-vf", vf,
          "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-crf", "25", "-maxrate", "3000k", "-bufsize", "6000k",
          "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", ...(hasAudio ? ["-c:a", "aac", "-b:a", "96k"] : ["-an"]),
          "-shortest", "-movflags", "+faststart", "-y", out],
        240_000
      );
      return fs.readFile(out);
    }
    if (rate > 0 && rate <= 2_600_000 && short <= 720 && !needsFaststart(clip)) return null;
    const scale = scaleF ? ["-vf", scaleF] : [];
    await run(
      "ffmpeg",
      ["-v", "error", "-i", f, ...scale, "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-crf", "26", "-maxrate", "2000k", "-bufsize", "4000k", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0",
        ...(hasAudio ? ["-c:a", "aac", "-b:a", "96k"] : ["-an"]), "-movflags", "+faststart", "-y", out],
      180_000
    );
    const buf = await fs.readFile(out);
    return buf.length < clip.length * 0.9 ? buf : null; // not worth it → keep the original
  });

/** Short subtitle lines (≤ ~70 chars) at sentence, then comma, then space boundaries. */
export function subtitleLines(text: string, max = 70): string[] {
  const out: string[] = [];
  for (let s of text.replace(/\s+/g, " ").trim().split(/(?<=[.!?…])\s+/)) {
    while (s.length > max) {
      const cut = Math.max(s.lastIndexOf(", ", max), s.lastIndexOf(" ", max));
      const at = cut > max * 0.4 ? cut + 1 : max;
      out.push(s.slice(0, at).trim());
      s = s.slice(at).trim();
    }
    if (s.trim()) out.push(s.trim());
  }
  return out;
}

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
};

/**
 * NARRATOR + SUBTITLES (owner 2026-12-24 'diktor səsi, altyazı — problemsiz, universal'): the spoken voice (16-bit mono
 * PCM) is laid over the clip 0.3 s in; the clip's own sound stays underneath at ~25 % (or is replaced); white bold
 * subtitles with a black outline (Liberation Sans — has ə ş ğ ı ö ü ç and Cyrillic) are burned in, timed per line. A voice
 * longer than the clip holds the last frame until it finishes. Same size and frame rate as the original.
 */
export const voiceOver = (
  clip: Buffer,
  voice: { pcm: Buffer; rate: number; cues: Array<{ start: number; end: number; text: string }> },
  opts: { subtitles: boolean; keepAudio: boolean; fontsDir: string }
) =>
  withDir(async (dir) => {
    const fin = path.join(dir, "in.mp4");
    const fvo = path.join(dir, "voice.pcm");
    const fass = path.join(dir, "subs.ass");
    const out = path.join(dir, "out.mp4");
    await fs.writeFile(fin, clip);
    await fs.writeFile(fvo, voice.pcm);
    const info = await probeFile(fin);
    const lead = 0.3;
    const voiceLen = voice.pcm.length / 2 / voice.rate;
    const total = Math.max(info.duration, lead + voiceLen + 0.5);
    const hold = Math.max(0, total - info.duration);
    const vf: string[] = [];
    if (hold > 0.05) vf.push(`tpad=stop_mode=clone:stop_duration=${hold.toFixed(2)}`);
    if (opts.subtitles && voice.cues.length) {
      const W = info.width, H = info.height;
      const size = Math.round(Math.min(W, H) * 0.065);
      const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\n/g, " ");
      const ass =
        `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n` +
        `[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n` +
        `Style: Flex,Liberation Sans,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(size / 11))},1,2,${Math.round(W * 0.07)},${Math.round(W * 0.07)},${Math.round(H * 0.09)},1\n\n` +
        `[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
        voice.cues.map((c) => `Dialogue: 0,${assTime(c.start + lead)},${assTime(c.end + lead + 0.15)},Flex,,0,0,0,,${esc(c.text)}`).join("\n") + "\n";
      await fs.writeFile(fass, ass);
      vf.push(`subtitles=${fass}:fontsdir=${opts.fontsDir}`);
    }
    const delayMs = Math.round(lead * 1000);
    const af = opts.keepAudio && info.audio
      ? `[0:a]volume=0.25,apad[a0];[1:a]adelay=${delayMs}:all=1,volume=1.15,apad[a1];[a0][a1]amix=inputs=2:duration=longest:normalize=0[ax]`
      : `[1:a]adelay=${delayMs}:all=1,apad[ax]`;
    const filter = (vf.length ? `[0:v]${vf.join(",")}[vx];` : `[0:v]null[vx];`) + af;
    await run(
      "ffmpeg",
      [
        "-v", "error", "-i", fin, "-f", "s16le", "-ar", String(voice.rate), "-ac", "1", "-i", fvo,
        "-filter_complex", filter, "-map", "[vx]", "-map", "[ax]", "-t", total.toFixed(2),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-movflags", "+faststart", "-y", out,
      ],
      240_000
    );
    return { data: await fs.readFile(out), duration: total, width: info.width, height: info.height };
  });
