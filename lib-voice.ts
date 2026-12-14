import { localizeServer } from "./lib-i18n";
// Real-time voice: mic -> 16 kHz PCM16 -> server WebSocket -> Gemini Live -> 24 kHz PCM16 -> speakers.

export type VoiceState = "connecting" | "listening" | "speaking" | "error" | "closed";
export type VideoSource = "camera" | "screen";

/**
 * Screen sharing works in desktop browsers only. Phones/tablets (iOS Safari, Android Chrome) either lack
 * getDisplayMedia or expose it but always reject — sharing a phone screen needs a native app.
 */
export const canShareScreen = () => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) return false;
  const uaMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile;
  const touchMac = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1; // iPadOS
  return !(uaMobile || touchMac || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
};

export interface VoiceHandlers {
  onState: (s: VoiceState) => void;
  onTranscript: (who: "user" | "flex", text: string) => void;
  onLevel: (level: number) => void;
  onError: (message: string) => void;
  /** Flex points at something on the camera/screen frame (0–1000 coordinates). */
  onPoint?: (x: number, y: number, label: string) => void;
}

const WORKLET = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("flex-capture", Capture);
`;

function downsample(input: Float32Array, from: number, to = 16000): Int16Array {
  const ratio = from / to;
  const out = new Int16Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return out;
}

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

export class VoiceSession {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private pending: Int16Array[] = [];
  private pendingLen = 0;
  private playhead = 0;
  private inGain = 1; // automatic mic gain (see onFrame)
  private outGain = 1; // automatic level for Flex's voice (see play)
  /** Output chain: compressor → gain. Evens out loud/quiet parts and lifts quiet phones. */
  private out: AudioNode | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private playEndedAt = 0; // when Flex last stopped talking (echo tail)
  private loudMs = 0; // how long you've been clearly talking over Flex
  private bargeIn = false; // you interrupted → mic open until Flex stops
  // Speaker focus (see focusGate): background noise floor, the main speaker's level, and a short look-ahead
  // delay line so word beginnings aren't cut when the gate opens.
  private floor = 0.003;
  private smooth = 0; // ~30 ms smoothed level (single noisy frames don't open the gate)
  private voiceLvl = 0;
  private frameNo = 0;
  private lastVoiced = -1e9;
  private quietFrames = 0;
  private delay: { f: Float32Array; n: number; rms: number }[] = [];
  private ready = false;
  muted = false;
  private video: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private frameTimer: ReturnType<typeof setInterval> | undefined;
  private canvas: HTMLCanvasElement | null = null;
  videoSource: VideoSource | null = null;
  facing: "user" | "environment" = "environment";

  constructor(private h: VoiceHandlers) {}

  async start(token: string, language: string) {
    this.h.onState("connecting");
    // iPhone: our UI sounds set the page's audio session to "ambient" (quiet, muted by the silent switch,
    // ducked by other audio). A voice call needs the normal play-and-record route → let Safari choose ("auto").
    setAudioSession("auto");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        // voiceIsolation: browsers that support it (Chrome) keep the nearest voice and drop the rest; others ignore it.
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, voiceIsolation: true } as MediaTrackConstraints,
      });
    } catch {
      this.h.onError(localizeServer("Mikrofona icazə verilmədi."));
      this.h.onState("error");
      return;
    }

    this.ctx = new AudioContext();
    await this.ctx.resume();
    // Echo cancellation makes phones play the other side quieter and "pump" the volume; a gentle compressor
    // plus make-up gain keeps Flex's voice clear and steady on every phone.
    const comp = this.ctx.createDynamicsCompressor();
    // Slow, gentle levelling: a fast compressor made the voice audibly "breathe" (louder/quieter) between words.
    comp.threshold.value = -20;
    comp.knee.value = 12;
    comp.ratio.value = 2.5;
    comp.attack.value = 0.03;
    comp.release.value = 0.6;
    const gain = this.ctx.createGain();
    gain.gain.value = 2.6;
    // Brick-wall limiter at the end: loud, but never cracks or distorts on phone speakers.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;
    comp.connect(gain).connect(limiter).connect(this.ctx.destination);
    this.out = comp;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);

    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "flex-capture");
    // Voice band only (≈90 Hz – 7.5 kHz): cuts rumble, hum, wind and hiss before the speaker gate.
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 90;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 7500;
    src.connect(hp).connect(lp).connect(this.node);
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onFrame(e.data);

    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.ws = new WebSocket(`${proto}://${location.host}/api/live`);
    this.ws.onopen = () => this.ws?.send(JSON.stringify({ type: "setup", token, language, voice: getVoiceName() }));
    this.ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    this.ws.onclose = () => {
      if (this.ws) this.h.onState("closed");
    };
    this.ws.onerror = () => this.h.onError(localizeServer("Bağlantı xətası."));
  }

  private onFrame(frame: Float32Array) {
    let peak = 0;
    for (let i = 0; i < frame.length; i += 8) peak = Math.max(peak, Math.abs(frame[i]));
    if (!this.sources.size) this.h.onLevel(this.muted ? 0 : peak);
    if (!this.ready || this.muted || !this.ctx) return;

    // Gentle automatic mic gain: quiet or distant speech is lifted (up to 4×) so Flex hears clearly; silence and
    // background noise are not boosted. Soft clipping keeps loud speech clean.
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / Math.max(1, frame.length));
    // Echo guard (half-duplex). While Flex is talking — and ~0.4 s after — its own voice leaks from the speaker into
    // the mic. If that reaches the model it thinks you spoke: it stops mid-word ("comes and goes") or answers itself
    // ("salam, salam, salam"). So during playback the model gets SILENCE, unless you clearly talk over Flex for
    // ~0.25 s (louder than the echo) — then the mic opens (barge-in) until Flex stops.
    const frameMs = (frame.length / this.ctx.sampleRate) * 1000;
    const flexTalking = this.sources.size > 0 || performance.now() - this.playEndedAt < 400;
    let gated = false;
    if (flexTalking && !this.bargeIn) {
      this.loudMs = rms > 0.12 ? this.loudMs + frameMs : Math.max(0, this.loudMs - frameMs * 2);
      if (this.loudMs >= 250) this.bargeIn = true;
      else gated = true;
    }
    if (gated) frame = new Float32Array(frame.length); // silence keeps the stream (and the model's timing) steady
    this.focusGate(frame, gated ? 0 : rms);
  }

  /**
   * Speaker focus. Flex listens to the person talking TO it — the nearest, loudest voice — not the TV, music or
   * people talking in the background. It learns the room's background level (noise floor) and the main speaker's
   * level; frames well below the speaker (distant voices, background) reach the model as silence. So when YOU stop
   * talking the model hears silence even in a noisy room, notices the end of your turn and answers right away.
   * A ~150 ms look-ahead keeps the first syllable; a ~450 ms hangover keeps word endings and short pauses.
   */
  private focusGate(frame: Float32Array, rms: number) {
    const sr = this.ctx!.sampleRate;
    const per = frame.length / sr; // seconds per frame
    const LOOK = Math.ceil(0.15 / per);
    const HANG = Math.ceil(0.45 / per);
    const n = this.frameNo++;
    // Noise floor: follows quiet moments quickly, rises only slowly (speech can't drag it up).
    // The first ~1.5 s calibrate faster to the room.
    const sm = (this.smooth += (rms - this.smooth) * 0.12);
    if (rms > 0) this.floor += (sm - this.floor) * (sm < this.floor ? 0.05 : n * per < 1.5 ? 0.01 : 0.0006);
    this.floor = Math.max(0.0005, this.floor);
    const voiced = rms > 0 && sm > Math.max(0.006, this.floor * 3, this.voiceLvl * 0.35);
    if (voiced) {
      this.lastVoiced = n;
      this.quietFrames = 0;
      this.voiceLvl = this.voiceLvl ? this.voiceLvl + (sm - this.voiceLvl) * 0.02 : sm;
    } else if (++this.quietFrames * per > 4) {
      this.voiceLvl *= 0.9995; // nobody near for a while → slowly accept a new / farther speaker
    }
    this.delay.push({ f: frame, n, rms });
    while (this.delay.length > LOOK) {
      const head = this.delay.shift()!;
      const open = this.lastVoiced >= head.n - HANG; // a voiced frame within [head − hangover, head + look-ahead]
      this.emit(open ? head.f : new Float32Array(head.f.length), open ? head.rms : 0);
    }
  }

  /** Mic gain + 16 kHz PCM batches to the server. */
  private emit(frame: Float32Array, rms: number) {
    if (!this.ctx) return;
    if (rms === 0) this.inGain = 1;
    else if (rms > 0.004) {
      const want = Math.max(1, Math.min(4, 0.07 / rms));
      this.inGain += (want - this.inGain) * (want < this.inGain ? 0.3 : 0.04); // fast down, slow up
    } else if (this.inGain < 1) this.inGain = 1;
    if (this.inGain !== 1) {
      const g = this.inGain;
      const boosted = new Float32Array(frame.length);
      for (let i = 0; i < frame.length; i++) {
        const v = frame[i] * g;
        boosted[i] = v > 0.9 ? 0.9 + (v - 0.9) / (1 + (v - 0.9) * 8) : v < -0.9 ? -0.9 + (v + 0.9) / (1 - (v + 0.9) * 8) : v;
      }
      frame = boosted;
    }
    const pcm = downsample(frame, this.ctx.sampleRate);
    this.pending.push(pcm);
    this.pendingLen += pcm.length;
    if (this.pendingLen >= 1600) {
      // ~100 ms batches
      const merged = new Int16Array(this.pendingLen);
      let o = 0;
      for (const p of this.pending) {
        merged.set(p, o);
        o += p.length;
      }
      this.pending = [];
      this.pendingLen = 0;
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "audio", data: toBase64(merged.buffer) }));
    }
  }

  private onMessage(msg: { type: string; data?: string; text?: string; error?: string; x?: number; y?: number; label?: string; voice?: string }) {
    switch (msg.type) {
      case "point":
        if (typeof msg.x === "number" && typeof msg.y === "number") this.h.onPoint?.(msg.x, msg.y, msg.label || "");
        break;
      case "voice":
        // Flex changed its voice because the user asked by voice; remember it for next time and update the picker.
        if (msg.voice) {
          setVoiceName(msg.voice);
          window.dispatchEvent(new CustomEvent("flex:voice", { detail: msg.voice }));
        }
        break;
      case "ready":
        this.ready = true;
        this.h.onState("listening");
        break;
      case "audio":
        if (msg.data) this.play(msg.data);
        break;
      case "interrupted":
        this.stopPlayback();
        this.h.onState("listening");
        break;
      case "inputTranscript":
        if (msg.text) this.h.onTranscript("user", msg.text);
        break;
      case "outputTranscript":
        if (msg.text) this.h.onTranscript("flex", msg.text);
        break;
      case "error":
        this.h.onError(localizeServer(msg.error || "Xəta baş verdi."));
        break;
    }
  }

  private play(b64: string) {
    if (!this.ctx) return;
    const bin = atob(b64);
    const pcm = new Int16Array(bin.length / 2);
    for (let i = 0; i < pcm.length; i++) {
      const lo = bin.charCodeAt(i * 2);
      const hi = bin.charCodeAt(i * 2 + 1);
      const v = (hi << 8) | lo;
      pcm[i] = v >= 0x8000 ? v - 0x10000 : v;
    }
    const buffer = this.ctx.createBuffer(1, pcm.length, 24000);
    const data = buffer.getChannelData(0);
    // Steady loudness: measure each piece and slowly steer a gain so Flex never drifts quieter (or louder) mid-call.
    // The gain glides from the previous value across the piece, so there are no jumps.
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 0x8000) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, pcm.length));
    const from = this.outGain;
    if (rms > 0.01) {
      const want = Math.max(0.8, Math.min(3, 0.14 / rms));
      this.outGain += (want - this.outGain) * 0.25;
    }
    const to = this.outGain;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const g = from + ((to - from) * i) / pcm.length;
      data[i] = (pcm[i] / 0x8000) * g;
      if (i % 16 === 0) peak = Math.max(peak, Math.abs(data[i]));
    }
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.out ?? this.ctx.destination);
    // Start each reply ~180 ms ahead: a small cushion so network hiccups don't cut words (the "comes and goes" effect).
    // Pieces that arrive in time are joined seamlessly after that.
    if (this.playhead < this.ctx.currentTime + 0.03) this.playhead = this.ctx.currentTime + 0.18;
    node.start(this.playhead);
    this.playhead += buffer.duration;
    this.sources.add(node);
    this.h.onState("speaking");
    this.h.onLevel(peak);
    node.onended = () => {
      this.sources.delete(node);
      if (!this.sources.size) {
        this.playEndedAt = performance.now();
        this.bargeIn = false;
        this.loudMs = 0;
        this.h.onState("listening");
      }
    };
  }

  private stopPlayback() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
    this.playhead = 0;
    this.playEndedAt = performance.now();
    this.bargeIn = false;
    this.loudMs = 0;
  }

  setMuted(m: boolean) {
    this.muted = m;
  }

  /** Turns the camera or screen share on and streams ~1 frame/s (JPEG, ≤ 768 px) to Flex. Returns the stream for preview. */
  async startVideo(source: VideoSource, facing: "user" | "environment" = this.facing): Promise<MediaStream> {
    this.stopVideo();
    const stream =
      source === "screen"
        ? await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false })
        : await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    this.video = stream;
    this.videoSource = source;
    if (source === "camera") this.facing = facing;
    // The user can stop screen sharing from the browser's own bar.
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (this.video === stream) this.stopVideo();
      this.onVideoEnded?.();
    });

    const el = document.createElement("video");
    el.muted = true;
    el.playsInline = true;
    el.srcObject = stream;
    await el.play().catch(() => {});
    this.videoEl = el;
    this.canvas = document.createElement("canvas");
    this.frameTimer = setInterval(() => this.sendFrame(), 1000);
    setTimeout(() => this.sendFrame(), 300);
    return stream;
  }

  onVideoEnded?: () => void;

  /**
   * Sends one still picture (e.g. a screenshot of the phone) as a frame, so Flex can look at it
   * and point at things. Phones' browsers can't share their screen live; this is the closest thing.
   */
  async sendImage(file: Blob): Promise<{ url: string; aspect: number }> {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", 0.8).split(",")[1];
    if (data && this.ready && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "video", data }));
      // Nudge Flex to describe it, as a typed message from the user.
      this.ws.send(JSON.stringify({ type: "text", text: "(Ekranımın şəklini göndərdim — bax və kömək et.)" }));
    }
    return { url, aspect: img.naturalWidth / img.naturalHeight };
  }

  private sendFrame() {
    const el = this.videoEl;
    const c = this.canvas;
    if (!el || !c || !this.ready || !el.videoWidth || this.ws?.readyState !== WebSocket.OPEN) return;
    const scale = Math.min(1, 768 / Math.max(el.videoWidth, el.videoHeight));
    c.width = Math.round(el.videoWidth * scale);
    c.height = Math.round(el.videoHeight * scale);
    c.getContext("2d")?.drawImage(el, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", 0.7).split(",")[1];
    if (data) this.ws.send(JSON.stringify({ type: "video", data }));
  }

  stopVideo() {
    clearInterval(this.frameTimer);
    this.frameTimer = undefined;
    this.video?.getTracks().forEach((t) => t.stop());
    this.video = null;
    this.videoEl = null;
    this.videoSource = null;
  }

  stop() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.stopPlayback();
    this.stopVideo();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.out = null;
    setAudioSession("ambient"); // back to the quiet mode for UI sounds
    this.h.onState("closed");
  }
}

/** Flex's voice in voice mode. `id` is the provider voice (sent to the server); `name` is what people see. */
export const VOICES = [
  { id: "Zephyr", name: "Mia", gender: "f", az: "Parlaq, şən", en: "Bright" },
  { id: "Kore", name: "Nora", gender: "f", az: "Sakit, inamlı", en: "Calm, firm" },
  { id: "Aoede", name: "Lily", gender: "f", az: "Yüngül, axıcı", en: "Breezy" },
  { id: "Leda", name: "Ella", gender: "f", az: "Gənc, canlı", en: "Youthful" },
  { id: "Puck", name: "Leo", gender: "m", az: "Enerjili", en: "Upbeat" },
  { id: "Charon", name: "Adam", gender: "m", az: "Dərin, ciddi", en: "Deep, informative" },
  { id: "Fenrir", name: "Max", gender: "m", az: "Həyəcanlı", en: "Excitable" },
  { id: "Orus", name: "Noah", gender: "m", az: "Möhkəm, sakit", en: "Firm" },
] as const;
export function getVoiceName(): string {
  try {
    const v = localStorage.getItem("flex.voice");
    return VOICES.some((x) => x.id === v) ? (v as string) : "Zephyr";
  } catch {
    return "Zephyr";
  }
}
export function setVoiceName(v: string) {
  try {
    localStorage.setItem("flex.voice", v);
  } catch {
    /* ignore */
  }
}

/** Safari 17+ page audio session (no-op elsewhere). */
function setAudioSession(type: "auto" | "ambient") {
  try {
    const nav = navigator as unknown as { audioSession?: { type: string } };
    if (nav.audioSession) nav.audioSession.type = type;
  } catch {
    /* not supported */
  }
}
