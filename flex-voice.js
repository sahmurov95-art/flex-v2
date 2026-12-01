/*!
 * Flex Voice — real-time voice calls with a Flex assistant (e.g. "Vi" on viviinn.com).
 * Load:   <script src="https://<flex-host>/flex-voice.js"></script>
 * Use:
 *   const { token, url } = await fetch("/your-backend/vi-voice-token", { method: "POST" }).then(r => r.json());
 *   const call = FlexVoice.start({ token, url,
 *     onState: (s) => {},              // "connecting" | "listening" | "speaking" | "error" | "closed"
 *     onTranscript: (who, text) => {}, // who: "user" | "assistant" (partial text chunks)
 *     onLevel: (v) => {},              // 0..1 volume, for an animation
 *     onError: (message) => {} });
 *   call.mute(true|false);  call.stop();
 * The token comes from POST /v1/voice/token, called by YOUR server with the Flex API key (never put the key in a browser).
 */
(function () {
  "use strict";

  var WORKLET =
    "class C extends AudioWorkletProcessor{process(i){var c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}" +
    "registerProcessor('flex-voice-capture',C);";

  function downsample(input, from) {
    var ratio = from / 16000;
    var out = new Int16Array(Math.floor(input.length / ratio));
    for (var i = 0; i < out.length; i++) {
      var s = Math.floor(i * ratio), e = Math.min(input.length, Math.floor((i + 1) * ratio)), sum = 0;
      for (var j = s; j < e; j++) sum += input[j];
      var v = Math.max(-1, Math.min(1, sum / Math.max(1, e - s)));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return out;
  }

  function toBase64(buf) {
    var bytes = new Uint8Array(buf), s = "";
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function start(opts) {
    var noop = function () {};
    var onState = opts.onState || noop, onTranscript = opts.onTranscript || noop;
    var onLevel = opts.onLevel || noop, onError = opts.onError || noop;
    var ws = null, ctx = null, stream = null, node = null;
    var pending = [], pendingLen = 0, playhead = 0, sources = new Set();
    var ready = false, muted = false, stopped = false;

    function stopPlayback() {
      sources.forEach(function (s) { try { s.stop(); } catch (e) {} });
      sources.clear();
      playhead = 0;
    }

    function play(b64) {
      if (!ctx) return;
      var bin = atob(b64), pcm = new Int16Array(bin.length / 2);
      for (var i = 0; i < pcm.length; i++) {
        var v = (bin.charCodeAt(i * 2 + 1) << 8) | bin.charCodeAt(i * 2);
        pcm[i] = v >= 0x8000 ? v - 0x10000 : v;
      }
      var buffer = ctx.createBuffer(1, pcm.length, 24000), data = buffer.getChannelData(0), peak = 0;
      for (var k = 0; k < pcm.length; k++) {
        data[k] = pcm[k] / 0x8000;
        if (k % 16 === 0) peak = Math.max(peak, Math.abs(data[k]));
      }
      var src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      playhead = Math.max(playhead, ctx.currentTime + 0.02);
      src.start(playhead);
      playhead += buffer.duration;
      sources.add(src);
      onState("speaking");
      onLevel(peak);
      src.onended = function () {
        sources.delete(src);
        if (!sources.size && !stopped) onState("listening");
      };
    }

    function onFrame(frame) {
      var peak = 0;
      for (var i = 0; i < frame.length; i += 8) peak = Math.max(peak, Math.abs(frame[i]));
      if (!sources.size) onLevel(muted ? 0 : peak);
      if (!ready || muted || !ctx) return;
      var pcm = downsample(frame, ctx.sampleRate);
      pending.push(pcm);
      pendingLen += pcm.length;
      if (pendingLen >= 1600) {
        var merged = new Int16Array(pendingLen), o = 0;
        pending.forEach(function (p) { merged.set(p, o); o += p.length; });
        pending = [];
        pendingLen = 0;
        if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "audio", data: toBase64(merged.buffer) }));
      }
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      var w = ws;
      ws = null;
      if (w) w.close();
      stopPlayback();
      if (node) node.disconnect();
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      if (ctx) ctx.close().catch(noop);
      onState("closed");
    }

    (async function () {
      onState("connecting");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (e) {
        onError("Mikrofona icazə verilmədi.");
        onState("error");
        return;
      }
      if (stopped) return stop();
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      await ctx.resume();
      var url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      var source = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, "flex-voice-capture");
      source.connect(node);
      node.port.onmessage = function (e) { onFrame(e.data); };

      ws = new WebSocket(opts.url);
      ws.onopen = function () { ws.send(JSON.stringify({ type: "setup", voiceToken: opts.token, language: opts.language || "" })); };
      ws.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.type === "ready") { ready = true; onState("listening"); }
        else if (m.type === "audio" && m.data) play(m.data);
        else if (m.type === "interrupted") { stopPlayback(); onState("listening"); }
        else if (m.type === "inputTranscript" && m.text) onTranscript("user", m.text);
        else if (m.type === "outputTranscript" && m.text) onTranscript("assistant", m.text);
        else if (m.type === "error") { onError(m.error || "Xəta baş verdi."); }
      };
      ws.onclose = function () { if (!stopped) stop(); };
      ws.onerror = function () { onError("Bağlantı xətası."); };
    })().catch(function (e) {
      onError(String((e && e.message) || e));
      onState("error");
      stop();
    });

    return { stop: stop, mute: function (m) { muted = !!m; } };
  }

  window.FlexVoice = { start: start };
})();
