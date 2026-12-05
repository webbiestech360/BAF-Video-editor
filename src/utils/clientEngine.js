import { SFX_CATALOG } from "../data/catalog.js";

const AVAILABLE_SFX_IDS = SFX_CATALOG.map((s) => s.id);

export function probeVideoInBrowser(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata";
    v.src = url;
    v.onloadedmetadata = () => {
      resolve({
        id: `local_${Date.now()}`,
        filename: file.name,
        originalName: file.name,
        url,
        file,
        duration: v.duration || 10,
        width: v.videoWidth || 720,
        height: v.videoHeight || 960,
        hasAudio: true,
        isLocalBrowser: true
      });
    };
    v.onerror = () => reject(new Error("Could not read video file in browser"));
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      resolve(res.split(",")[1] || "");
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export async function analyzeInBrowser({ file, duration, apiKey, model, presetStyle, customPrompt }) {
  const isAura = presetStyle === "aura_edit";

  if (!apiKey || !apiKey.trim()) {
    const fb = buildLocalFallbackPlan(duration, isAura);
    fb.warning = "No Gemini API Key found — paste your key in the Right Panel (or add VITE_GEMINI_API_KEY in Vercel)";
    return fb;
  }

  try {
    let mediaPart;
    if (file.size < 16 * 1024 * 1024) {
      const b64 = await fileToBase64(file);
      mediaPart = { inlineData: { data: b64, mimeType: file.type || "video/mp4" } };
    } else {
      // Upload via Gemini Files REST API directly from browser
      const startRes = await fetch(
        `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey.trim())}`,
        {
          method: "POST",
          headers: {
            "X-Goog-Upload-Protocol": "resumable",
            "X-Goog-Upload-Command": "start",
            "X-Goog-Upload-Header-Content-Length": String(file.size),
            "X-Goog-Upload-Header-Content-Type": file.type || "video/mp4",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ file: { display_name: file.name } })
        }
      );
      const uploadUrl = startRes.headers.get("x-goog-upload-url");
      if (!uploadUrl) throw new Error("Gemini file upload init failed");
      const upRes = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          "Content-Length": String(file.size),
          "X-Goog-Upload-Offset": "0",
          "X-Goog-Upload-Command": "upload, finalize"
        },
        body: file
      });
      const upJson = await upRes.json();
      const fileUri = upJson.file?.uri;
      const fileName = upJson.file?.name;
      if (!fileUri) throw new Error("Gemini file URI missing");

      // Poll until ACTIVE
      for (let i = 0; i < 20; i++) {
        const chk = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey.trim())}`
        ).then((r) => r.json());
        if (chk.state === "ACTIVE") break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      mediaPart = { fileData: { fileUri, mimeType: file.type || "video/mp4" } };
    }

    const prompt = `You are an elite viral short-form video editor (TikTok/Reels/Shorts).
Analyze this ${duration.toFixed(1)}s video and output a complete JSON auto-edit plan.
${customPrompt ? `User instructions: ${customPrompt}` : ""}

Return ONLY valid JSON:
{
  "colorPreset": "hdr_4k_aura" | "dark_aura" | "cold_phonk" | "neon_cyber" | "warm_cinematic" | "vibrant_pop" | "vintage_vhs",
  "textStyleId": "aura_red_yellow" | "hormozi_pop" | "style_1_0" | "style_4_2" | "style_4_6" | "style_7_0" | "style_10_1",
  "segments": [{ "start": 0.0, "end": ${duration.toFixed(2)} }],
  "hook": { "text": "STRONG VIRAL HOOK", "highlightWords": ["VIRAL"], "start": 0.1, "end": 2.5 },
  "captions": [{ "text": "SPOKEN PHRASE", "highlightWords": ["PHRASE"], "important": true, "start": 2.5, "end": 4.0 }],
  "effects": [{ "type": "zoom_punch" | "smooth_zoom" | "shake" | "flash" | "glitch" | "rgb_split", "start": 0.0, "end": 0.4, "intensity": 0.9 }],
  "sfx": [{ "sfxId": "one of: ${AVAILABLE_SFX_IDS.join(", ")}", "time": 0.1, "volume": 0.9 }]
}
Rules:
- Auto-cut dead air into 2-5 high-energy segments, and place zoom_punch/rgb_split/glitch + flash + whip_pan/glitch_swipe SFX at every cut seam!
- Align captions strictly to exact spoken audio onset timestamps (1-4 words each).`;

    const tryModels = [model || "gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash"];
    let parsed = null;
    let usedModel = tryModels[0];
    for (const m of tryModels) {
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [mediaPart, { text: prompt }] }],
            generationConfig: { responseMimeType: "application/json" }
          })
        }
      );
      if (resp.ok) {
        const json = await resp.json();
        const raw = json.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
        const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
        parsed = JSON.parse(cleaned);
        usedModel = m;
        break;
      }
      if (resp.status !== 503 && resp.status !== 429) {
        const err = await resp.text();
        throw new Error(err);
      }
    }
    if (!parsed) throw new Error("Gemini models busy");

    return {
      source: `gemini-browser:${usedModel}`,
      colorPreset: parsed.colorPreset || "hdr_4k_aura",
      textStyleId: parsed.textStyleId || "aura_red_yellow",
      segments: parsed.segments?.length ? parsed.segments : [{ start: 0, end: duration }],
      hook: parsed.hook || { text: "*MAIN CHARACTER AURA*", highlightWords: ["AURA"], start: 0.1, end: 2.5 },
      captions: (parsed.captions || []).map((c, i) => ({ ...c, id: `ai_cap_${i}`, text: String(c.text || "").toUpperCase() })),
      effects: (parsed.effects || []).map((e, i) => ({ ...e, id: `ai_fx_${i}` })),
      sfx: (parsed.sfx || []).filter((s) => AVAILABLE_SFX_IDS.includes(s.sfxId)).map((s, i) => ({ ...s, id: `ai_sfx_${i}` }))
    };
  } catch (err) {
    const fb = buildLocalFallbackPlan(duration, isAura);
    fb.warning = err.message;
    return fb;
  }
}

function buildLocalFallbackPlan(duration, isAura) {
  const segments =
    duration > 10
      ? [
          { start: 0, end: Number((duration * 0.36).toFixed(2)) },
          { start: Number((duration * 0.42).toFixed(2)), end: Number((duration * 0.72).toFixed(2)) },
          { start: Number((duration * 0.76).toFixed(2)), end: Number(duration.toFixed(2)) }
        ]
      : [{ start: 0, end: Number(duration.toFixed(2)) }];

  const hookEnd = Math.min(2.6, duration * 0.3);
  const effects = [
    { id: "fx_0", type: "zoom_punch", start: 0, end: 0.45, intensity: 0.9 },
    { id: "fx_1", type: "flash", start: 0.05, end: 0.25, intensity: 0.8 }
  ];
  const sfx = [
    { id: "sfx_0", sfxId: isAura ? "aura_drop" : "fast_whoosh", time: 0.05, volume: 0.9 },
    { id: "sfx_1", sfxId: "vine_boom", time: 0.2, volume: 0.85 }
  ];

  const step = Math.max(1.8, duration / 6);
  const fxPool = ["zoom_punch", "shake", "flash", "rgb_split", "glitch"];
  const sfxPool = ["phonk_bass_hit", "vine_boom", "whip_pan", "glitch_swipe"];
  for (let i = 0, t = 1.8; t < duration - 0.5; i++, t += step) {
    const st = Number(t.toFixed(2));
    effects.push({ id: `fx_b_${i}`, type: fxPool[i % fxPool.length], start: st, end: Math.min(duration, st + 0.4), intensity: 0.85 });
    sfx.push({ id: `sfx_b_${i}`, sfxId: sfxPool[i % sfxPool.length], time: st, volume: 0.85 });
  }

  return {
    source: "browser-smart-director",
    colorPreset: isAura ? "hdr_4k_aura" : "vibrant_pop",
    textStyleId: isAura ? "aura_red_yellow" : "hormozi_pop",
    segments,
    hook: { text: isAura ? "*MAIN CHARACTER AURA*" : "WAIT FOR THE END", highlightWords: ["AURA", "END"], start: 0.1, end: hookEnd },
    captions: [
      { id: "cap_0", text: "NO WAY BRO", highlightWords: ["NO"], start: hookEnd, end: Math.min(duration, hookEnd + 1.5) },
      { id: "cap_1", text: "PURE CINEMA", highlightWords: ["CINEMA"], start: Math.min(duration, hookEnd + 1.5), end: Math.min(duration, hookEnd + 3.2) }
    ],
    effects,
    sfx
  };
}

/**
 * Pure browser-side Video Exporter (Canvas + WebAudio + MediaRecorder)
 * Works 100% on Vercel with zero backend!
 */
export async function exportInBrowser({ videoUrl, timeline, colorCss }) {
  const dims =
    timeline.aspectRatio === "9:16"
      ? { w: 720, h: 1280 }
      : timeline.aspectRatio === "16:9"
        ? { w: 1280, h: 720 }
        : timeline.aspectRatio === "1:1"
          ? { w: 720, h: 720 }
          : { w: 720, h: 960 };

  const canvas = document.createElement("canvas");
  canvas.width = dims.w;
  canvas.height = dims.h;
  const ctx = canvas.getContext("2d");

  const vid = document.createElement("video");
  vid.src = videoUrl;
  vid.crossOrigin = "anonymous";
  vid.muted = false;
  await new Promise((res, rej) => {
    vid.onloadedmetadata = res;
    vid.onerror = rej;
  });

  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const dest = audioCtx.createMediaStreamDestination();
  try {
    const srcNode = audioCtx.createMediaElementSource(vid);
    srcNode.connect(dest);
  } catch {
    // ignore if no audio track
  }

  const stream = canvas.captureStream(30);
  dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));

  const mimeType = MediaRecorder.isTypeSupported("video/mp4;codecs=avc1")
    ? "video/mp4;codecs=avc1"
    : MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
      ? "video/webm;codecs=vp9,opus"
      : "video/webm";

  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const segments =
    Array.isArray(timeline.segments) && timeline.segments.length > 0
      ? timeline.segments
      : [{ start: 0, end: vid.duration || 10 }];

  const triggeredSfx = new Set();
  const playClientSfx = async (sfxId, vol) => {
    try {
      const r = await fetch(`/sfx/${sfxId}.wav`);
      const arr = await r.arrayBuffer();
      const buf = await audioCtx.decodeAudioData(arr);
      const s = audioCtx.createBufferSource();
      const g = audioCtx.createGain();
      g.gain.value = vol ?? 0.85;
      s.buffer = buf;
      s.connect(g);
      g.connect(dest);
      s.start();
    } catch {
      // ignore
    }
  };

  recorder.start(200);
  vid.playbackRate = timeline.speed || 1;

  for (const seg of segments) {
    vid.currentTime = seg.start;
    await vid.play();
    await new Promise((resolve) => {
      const draw = () => {
        const t = vid.currentTime;
        if (t >= seg.end || vid.ended) {
          vid.pause();
          resolve();
          return;
        }

        // Trigger SFX
        for (const s of timeline.sfx || []) {
          if (Math.abs(t - s.time) < 0.08 && !triggeredSfx.has(s.id)) {
            triggeredSfx.add(s.id);
            playClientSfx(s.sfxId, s.volume);
          }
        }

        // Active FX
        const act = (timeline.effects || []).filter((e) => t >= e.start && t <= e.end);
        const isZoom = act.some((e) => e.type === "zoom_punch" || e.type === "smooth_zoom");
        const isShake = act.some((e) => e.type === "shake");
        const isFlash = act.some((e) => e.type === "flash");

        ctx.save();
        ctx.filter = colorCss && colorCss !== "none" ? colorCss : "none";
        const scale = isZoom ? 1.14 : 1;
        const dx = isShake ? (Math.random() - 0.5) * 14 : 0;
        const dy = isShake ? (Math.random() - 0.5) * 14 : 0;

        // Cover crop
        const vr = vid.videoWidth / vid.videoHeight;
        const cr = dims.w / dims.h;
        let dw = dims.w * scale;
        let dh = dims.h * scale;
        if (vr > cr) dw = dh * vr;
        else dh = dw / vr;
        ctx.drawImage(vid, (dims.w - dw) / 2 + dx, (dims.h - dh) / 2 + dy, dw, dh);
        ctx.restore();

        if (isFlash) {
          ctx.fillStyle = "rgba(255,255,255,0.55)";
          ctx.fillRect(0, 0, dims.w, dims.h);
        }

        // Draw Hook / Caption
        const cap =
          timeline.hook?.text && t >= timeline.hook.start && t <= timeline.hook.end
            ? timeline.hook
            : (timeline.captions || []).find((c) => t >= c.start && t <= c.end);

        if (cap?.text) {
          const st = timeline.textStyle || {};
          const fontSize = Math.round(dims.h * 0.052);
          ctx.font = `${st.italic ? "italic " : ""}900 ${fontSize}px ${st.fontFamily || "Montserrat, sans-serif"}`;
          ctx.textAlign = "center";
          ctx.lineWidth = 6;
          ctx.strokeStyle = st.strokeColor || "#000000";
          const y = st.position === "top" ? dims.h * 0.14 : st.position === "bottom" ? dims.h * 0.85 : dims.h * 0.5;
          ctx.shadowColor = st.glowColor || "#FF1E1E";
          ctx.shadowBlur = 18;
          ctx.strokeText(cap.text, dims.w / 2, y);
          ctx.fillStyle = st.primaryColor || "#FFFFFF";
          ctx.fillText(cap.text, dims.w / 2, y);
          ctx.shadowBlur = 0;
        }

        if (timeline.watermark?.trim()) {
          ctx.font = `700 ${Math.round(dims.h * 0.022)}px Poppins, sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(255,255,255,0.8)";
          ctx.fillText(timeline.watermark, dims.w / 2, dims.h * 0.95);
        }

        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    });
  }

  const donePromise = new Promise((resolve) => {
    recorder.onstop = () => {
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(chunks, { type: mimeType });
      const exportUrl = URL.createObjectURL(blob);
      audioCtx.close().catch(() => {});
      resolve({ ok: true, filename: `baf_shorts_export.${ext}`, exportUrl });
    };
  });
  recorder.stop();
  return donePromise;
}
