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
 * iPhone/Safari: sound only plays from an audio context unlocked by a tap. Call FlexVoice.prepare() FIRST THING in
 * your click handler (before any await, e.g. before fetching the token); start() then reuses that unlocked context.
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

  // One audio context, created and unlocked inside the user's tap (iOS keeps contexts made later silent).
  var shared = null;
  function prepare() {
    try {
      var nav = navigator;
      if (nav.audioSession) nav.audioSession.type = "auto"; // not "ambient": that is quiet and muted by the silent switch
    } catch (e) {}
    if (!shared || shared.state === "closed") shared = new (window.AudioContext || window.webkitAudioContext)();
    if (shared.state !== "running") shared.resume().catch(function () {});
    try {
      // A tiny silent buffer played inside the tap fully unlocks output on older iOS.
      var b = shared.createBuffer(1, 1, 22050), s = shared.createBufferSource();
      s.buffer = b; s.connect(shared.destination); s.start(0);
    } catch (e) {}
    return shared;
  }
  // Every tap on the page (captured before the page's own click handler, so also the tap on the Vi button)
  // prepares an unlocked context — the page doesn't need to call prepare() itself.
  function unlockOnTap() {
    if (!shared || shared.state !== "running") { try { prepare(); } catch (e) {} }
  }
  ["touchend", "pointerup", "click", "keydown"].forEach(function (ev) { window.addEventListener(ev, unlockOnTap, true); });

  function start(opts) {
    var noop = function () {};
    var onState = opts.onState || noop, onTranscript = opts.onTranscript || noop;
    var onLevel = opts.onLevel || noop, onError = opts.onError || noop;
    var ws = null, ctx = null, micCtx = null, stream = null, node = null;
    var pending = [], pendingLen = 0, playhead = 0, sources = new Set();
    var ready = false, muted = false, stopped = false, out = null, outGain = 1;
    var playEndedAt = 0, loudMs = 0, bargeIn = false; // echo guard state (see onFrame)
    // Created synchronously: if start() is called inside the tap this already unlocks the sound.
    try { ctx = prepare(); } catch (e) {}

    function stopPlayback() {
      sources.forEach(function (s) { try { s.stop(); } catch (e) {} });
      sources.clear();
      playhead = 0;
      playEndedAt = performance.now(); bargeIn = false; loudMs = 0;
    }

    function play(b64) {
      if (!ctx) return;
      var bin = atob(b64), pcm = new Int16Array(bin.length / 2);
      for (var i = 0; i < pcm.length; i++) {
        var v = (bin.charCodeAt(i * 2 + 1) << 8) | bin.charCodeAt(i * 2);
        pcm[i] = v >= 0x8000 ? v - 0x10000 : v;
      }
      if (ctx.state !== "running") ctx.resume().catch(noop);
      var buffer = ctx.createBuffer(1, pcm.length, 24000), data = buffer.getChannelData(0), peak = 0;
      // Steady loudness: slowly steer a gain so the voice never drifts quieter mid-call (glides, no jumps).
      var sum = 0;
      for (var q = 0; q < pcm.length; q++) sum += (pcm[q] / 0x8000) * (pcm[q] / 0x8000);
      var rms = Math.sqrt(sum / Math.max(1, pcm.length)), from = outGain;
      if (rms > 0.01) outGain += (Math.max(0.8, Math.min(3, 0.14 / rms)) - outGain) * 0.25;
      var to = outGain;
      for (var k = 0; k < pcm.length; k++) {
        data[k] = (pcm[k] / 0x8000) * (from + ((to - from) * k) / pcm.length);
        if (k % 16 === 0) peak = Math.max(peak, Math.abs(data[k]));
      }
      var src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(out || ctx.destination);
      // ~180 ms cushion at the start of each reply so network hiccups don't cut words.
      if (playhead < ctx.currentTime + 0.03) playhead = ctx.currentTime + 0.18;
      src.start(playhead);
      playhead += buffer.duration;
      sources.add(src);
      onState("speaking");
      onLevel(peak);
      src.onended = function () {
        sources.delete(src);
        if (!sources.size) { playEndedAt = performance.now(); bargeIn = false; loudMs = 0; }
        if (!sources.size && !stopped) onState("listening");
      };
    }

    function onFrame(frame) {
      var peak = 0;
      for (var i = 0; i < frame.length; i += 8) peak = Math.max(peak, Math.abs(frame[i]));
      if (!sources.size) onLevel(muted ? 0 : peak);
      if (!ready || muted || !micCtx) return;
      // Echo guard (half-duplex): while Vi talks (and 0.4 s after) its own voice leaks into the mic; if the model
      // hears it, Vi cuts itself off or answers itself ("salam, salam…"). So it gets silence then — unless the
      // user clearly talks over Vi for ~0.25 s, which opens the mic (barge-in) until Vi stops.
      var talking = sources.size > 0 || performance.now() - playEndedAt < 400;
      if (talking && !bargeIn) {
        var sq = 0;
        for (var j = 0; j < frame.length; j++) sq += frame[j] * frame[j];
        var rms = Math.sqrt(sq / Math.max(1, frame.length)), ms = (frame.length / micCtx.sampleRate) * 1000;
        loudMs = rms > 0.12 ? loudMs + ms : Math.max(0, loudMs - ms * 2);
        if (loudMs >= 250) bargeIn = true;
        else frame = new Float32Array(frame.length);
      }
      var pcm = downsample(frame, micCtx.sampleRate);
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
      if (micCtx) micCtx.close().catch(noop);
      if (ctx) ctx.close().catch(noop);
      if (ctx === shared) shared = null;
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
      if (!ctx || ctx.state === "closed") ctx = prepare();
      try { await ctx.resume(); } catch (e) {}
      // Echo cancellation makes phones play the other side quieter: gentle compressor + make-up gain + limiter.
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -20; comp.knee.value = 12; comp.ratio.value = 2.5; comp.attack.value = 0.03; comp.release.value = 0.6;
      var gain = ctx.createGain();
      gain.gain.value = 2.6;
      var lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
      comp.connect(gain).connect(lim).connect(ctx.destination);
      out = comp;
      var url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      // Microphone gets its OWN context made after getUserMedia: on iPhone a context created before the mic
      // was opened hears only silence. The tap-unlocked context above is used for playback only.
      micCtx = new (window.AudioContext || window.webkitAudioContext)();
      try { await micCtx.resume(); } catch (e) {}
      await micCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      var source = micCtx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(micCtx, "flex-voice-capture");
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

  window.FlexVoice = { start: start, prepare: prepare };
})();
