// Real-time voice: mic -> 16 kHz PCM16 -> server WebSocket -> Gemini Live -> 24 kHz PCM16 -> speakers.

export type VoiceState = "connecting" | "listening" | "speaking" | "error" | "closed";

export interface VoiceHandlers {
  onState: (s: VoiceState) => void;
  onTranscript: (who: "user" | "flex", text: string) => void;
  onLevel: (level: number) => void;
  onError: (message: string) => void;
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
  private sources = new Set<AudioBufferSourceNode>();
  private ready = false;
  muted = false;

  constructor(private h: VoiceHandlers) {}

  async start(token: string, language: string) {
    this.h.onState("connecting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      this.h.onError("Mikrofona icazə verilmədi.");
      this.h.onState("error");
      return;
    }

    this.ctx = new AudioContext();
    await this.ctx.resume();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);

    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "flex-capture");
    src.connect(this.node);
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onFrame(e.data);

    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.ws = new WebSocket(`${proto}://${location.host}/api/live`);
    this.ws.onopen = () => this.ws?.send(JSON.stringify({ type: "setup", token, language }));
    this.ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    this.ws.onclose = () => {
      if (this.ws) this.h.onState("closed");
    };
    this.ws.onerror = () => this.h.onError("Bağlantı xətası.");
  }

  private onFrame(frame: Float32Array) {
    let peak = 0;
    for (let i = 0; i < frame.length; i += 8) peak = Math.max(peak, Math.abs(frame[i]));
    if (!this.sources.size) this.h.onLevel(this.muted ? 0 : peak);
    if (!this.ready || this.muted || !this.ctx) return;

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

  private onMessage(msg: { type: string; data?: string; text?: string; error?: string }) {
    switch (msg.type) {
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
        this.h.onError(msg.error || "Xəta baş verdi.");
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
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      data[i] = pcm[i] / 0x8000;
      if (i % 16 === 0) peak = Math.max(peak, Math.abs(data[i]));
    }
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.ctx.destination);
    this.playhead = Math.max(this.playhead, this.ctx.currentTime + 0.02);
    node.start(this.playhead);
    this.playhead += buffer.duration;
    this.sources.add(node);
    this.h.onState("speaking");
    this.h.onLevel(peak);
    node.onended = () => {
      this.sources.delete(node);
      if (!this.sources.size) this.h.onState("listening");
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
  }

  setMuted(m: boolean) {
    this.muted = m;
  }

  stop() {
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.stopPlayback();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.h.onState("closed");
  }
}
