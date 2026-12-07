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

      for (let i = 0; i < 20; i++) {
        const chk = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey.trim())}`
        ).then((r) => r.json());
        if (chk.state === "ACTIVE") break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      mediaPart = { fileData: { fileUri, mimeType: file.type || "video/mp4" } };
    }

    const prompt = `You are an elite viral short-form video editor (TikTok/Reels/Shorts, 10M+ views style).
Analyze this ${duration.toFixed(1)}s video and output a complete JSON auto-edit plan so the user has to do ZERO manual editing.
${customPrompt ? `User instructions: ${customPrompt}` : ""}

Return ONLY valid JSON:
{
  "colorPreset": "hdr_4k_aura" | "dark_aura" | "cold_phonk" | "neon_cyber" | "warm_cinematic" | "vibrant_pop" | "vintage_vhs",
  "textStyleId": "aura_red_yellow" | "hormozi_pop" | "style_1_0" | "style_4_2" | "style_4_6" | "style_7_0" | "style_10_1",
  "segments": [{ "start": 0.0, "end": ${duration.toFixed(2)} }],
  "hook": { "text": "STRONG CURIOSITY VIRAL HOOK (3-5 words)", "highlightWords": ["VIRAL"], "start": 0.1, "end": 2.5 },
  "captions": [{ "text": "SPOKEN PHRASE", "highlightWords": ["PHRASE"], "important": true, "start": 2.5, "end": 4.0 }],
  "effects": [{ "type": "zoom_punch" | "smooth_zoom" | "shake" | "flash" | "glitch" | "rgb_split", "start": 0.0, "end": 0.4, "intensity": 0.9 }],
  "sfx": [{ "sfxId": "one of: ${AVAILABLE_SFX_IDS.join(", ")}", "time": 0.1, "volume": 0.9 }]
}
Rules:
- "hook": Write an ultra-strong, high-retention curiosity-gap viral hook (max 5 words) that stops scrolling in 0.5s!
- "segments": Auto-cut boring pauses/dead air and keep only the best high-energy clips (2 to 5 segments).
- SEAMLESS CUT TRANSITIONS: At EVERY cut boundary, place zoom_punch/rgb_split/glitch + flash + whip_pan/glitch_swipe SFX so cuts feel seamless!
- "captions": Align strictly to exact spoken audio onset timestamps (1-4 words each).
- "effects" & "sfx": Place 10-16 advanced viral effects & 10-16 punchy SFX!`;

    const tryModels = [
      model || "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.6-flash"
    ];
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
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (!parsed) throw new Error("Gemini models busy");

    return {
      source: `gemini-browser:${usedModel}`,
      colorPreset: parsed.colorPreset || "hdr_4k_aura",
      textStyleId: parsed.textStyleId || "aura_red_yellow",
      segments: parsed.segments?.length ? parsed.segments : [{ start: 0, end: duration }],
      hook: parsed.hook || { text: "*WAIT FOR HIS AURA*", highlightWords: ["AURA"], start: 0.1, end: 2.5 },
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
    duration > 8
      ? [
          { start: 0, end: Number((duration * 0.36).toFixed(2)) },
          { start: Number((duration * 0.43).toFixed(2)), end: Number((duration * 0.72).toFixed(2)) },
          { start: Number((duration * 0.77).toFixed(2)), end: Number(duration.toFixed(2)) }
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

  const phrases = [
    { text: "WAIT FOR THIS", hl: ["WAIT"] },
    { text: "NO WAY BRO", hl: ["NO", "BRO"] },
    { text: "GAINED +10000 AURA", hl: ["+10000", "AURA"] },
    { text: "COLDEST MOMENT EVER", hl: ["COLDEST"] },
    { text: "PURE CINEMA", hl: ["CINEMA"] }
  ];
  const captions = [];
  let curT = Number(hookEnd.toFixed(2));
  let idx = 0;
  while (curT < duration - 0.3) {
    const nextT = Number(Math.min(duration, curT + 1.5).toFixed(2));
    const p = phrases[idx % phrases.length];
    captions.push({ id: `cap_${idx}`, text: p.text, highlightWords: p.hl, start: curT, end: nextT });
    curT = nextT;
    idx++;
  }

  const step = Math.max(1.6, duration / 7);
  const fxPool = ["zoom_punch", "shake", "flash", "rgb_split", "glitch"];
  const sfxPool = ["phonk_bass_hit", "vine_boom", "whip_pan", "glitch_swipe"];
  for (let i = 0, t = 1.6; t < duration - 0.4; i++, t += step) {
    const st = Number(t.toFixed(2));
    effects.push({ id: `fx_b_${i}`, type: fxPool[i % fxPool.length], start: st, end: Math.min(duration, st + 0.4), intensity: 0.85 });
    sfx.push({ id: `sfx_b_${i}`, sfxId: sfxPool[i % sfxPool.length], time: st, volume: 0.85 });
  }

  if (segments.length > 1) {
    segments.slice(0, -1).forEach((seg, i) => {
      effects.push(
        { id: `fx_seam_${i}`, type: i % 2 === 0 ? "zoom_punch" : "rgb_split", start: Math.max(0, seg.end - 0.14), end: Math.min(duration, seg.end + 0.2), intensity: 0.95 },
        { id: `fx_seam_fl_${i}`, type: "flash", start: Math.max(0, seg.end - 0.06), end: Math.min(duration, seg.end + 0.14), intensity: 0.8 }
      );
      sfx.push({ id: `sfx_seam_${i}`, sfxId: i % 2 === 0 ? "whip_pan" : "glitch_swipe", time: Math.max(0, seg.end - 0.05), volume: 0.9 });
    });
  }

  return {
    source: "browser-smart-director",
    colorPreset: isAura ? "hdr_4k_aura" : "vibrant_pop",
    textStyleId: isAura ? "aura_red_yellow" : "hormozi_pop",
    segments,
    hook: { text: isAura ? "*HE GAINED +10000 AURA*" : "WAIT FOR THE END", highlightWords: ["+10000", "AURA", "END"], start: 0.1, end: hookEnd },
    captions,
    effects,
    sfx
  };
}

function seekVideo(vid, time) {
  return new Promise((resolve) => {
    const onSeeked = () => {
      vid.removeEventListener("seeked", onSeeked);
      resolve();
    };
    vid.addEventListener("seeked", onSeeked);
    vid.currentTime = time;
  });
}

function drawMultiColorCaption(ctx, cap, st, dims, t) {
  const textLen = String(cap.text || "").length;
  // Dynamic font size: scale down for long text, up for short text
  // Base: 5.2% of canvas height, adjusted by text length
  const baseFontSize = dims.h * 0.052;
  const lenFactor = Math.max(0.45, Math.min(1.15, 28 / Math.max(textLen, 1)));
  const fontSize = Math.round(baseFontSize * lenFactor);
  const rawFont = (st.fontFamily || "Montserrat, sans-serif").split(",")[0].replace(/['"]/g, "").trim();
  ctx.font = `${st.italic ? "italic " : ""}900 ${fontSize}px "${rawFont}", Impact, Arial Black, sans-serif`;
  ctx.textBaseline = "middle";

  // Pop-up spring scale (0.76 -> 1.04 -> 1.0)
  const age = Math.max(0, t - (cap.start || 0));
  const popScale = age < 0.09 ? 0.76 + (age / 0.09) * 0.28 : age < 0.17 ? 1.04 - ((age - 0.09) / 0.08) * 0.04 : 1.0;

  const words = String(cap.text || "").split(/\s+/).filter(Boolean);
  const hlSet = new Set((cap.highlightWords || []).map((w) => w.toUpperCase()));
  const spaceW = ctx.measureText(" ").width;

  // Wrap into max 2 lines with overflow protection
  const maxLineW = dims.w * 0.90;
  const lines = [[]];
  let curW = 0;
  words.forEach((word) => {
    const w = ctx.measureText(word).width;
    // If a single word is too long, force split it or allow overflow
    if (lines[lines.length - 1].length > 0 && curW + spaceW + w > maxLineW) {
      lines.push([word]);
      curW = w;
    } else {
      lines[lines.length - 1].push(word);
      curW += (lines[lines.length - 1].length > 1 ? spaceW : 0) + w;
    }
  });

  // If text still too wide after wrapping, progressively reduce font size
  let maxLineWidth = 0;
  lines.forEach((lineWords) => {
    const totalW = lineWords.reduce((acc, w) => acc + ctx.measureText(w).width, 0) +
      Math.max(0, lineWords.length - 1) * spaceW;
    maxLineWidth = Math.max(maxLineWidth, totalW);
  });

  // If the widest line exceeds bounds, shrink font and recalculate
  if (maxLineWidth > maxLineW && fontSize > 20) {
    const shrinkFactor = maxLineW / maxLineWidth;
    const newFontSize = Math.round(fontSize * shrinkFactor * 0.95);
    ctx.font = `${st.italic ? "italic " : ""}900 ${newFontSize}px "${rawFont}", Impact, Arial Black, sans-serif`;
    // Recalculate measurements with new font size
    const spaceW2 = ctx.measureText(" ").width;
    const lines2 = [[]];
    let curW2 = 0;
    words.forEach((word) => {
      const w = ctx.measureText(word).width;
      if (lines2[lines2.length - 1].length > 0 && curW2 + spaceW2 + w > maxLineW) {
        lines2.push([word]);
        curW2 = w;
      } else {
        lines2[lines2.length - 1].push(word);
        curW2 += (lines2[lines2.length - 1].length > 1 ? spaceW2 : 0) + w;
      }
    });
    // Use the recalculated lines and font size
    const lineH2 = newFontSize * 1.18;
    const baseY2 = st.position === "top" ? dims.h * 0.15 : st.position === "bottom" ? dims.h * 0.83 : dims.h * 0.5;
    const startY2 = baseY2 - ((lines2.length - 1) * lineH2) / 2;

    ctx.save();
    ctx.translate(dims.w / 2, baseY2);
    ctx.scale(popScale, popScale);
    ctx.translate(-dims.w / 2, -baseY2);

    let hlIdx2 = 0;
    lines2.forEach((lineWords, li) => {
      const totalW2 = lineWords.reduce((acc, w) => acc + ctx.measureText(w).width, 0) +
        Math.max(0, lineWords.length - 1) * spaceW2;
      let x = (dims.w - totalW2) / 2;
      const y = startY2 + li * lineH2;

      lineWords.forEach((word) => {
        const ww = ctx.measureText(word).width;
        const clean = word.replace(/[^A-Za-z0-9+]/g, "").toUpperCase();
        const isHl = hlSet.has(clean) || hlSet.has(word.toUpperCase());
        const fill = isHl
          ? hlIdx2++ % 2 === 0
            ? st.highlightColor || "#FF1E1E"
            : st.secondaryColor || "#FFE600"
          : st.primaryColor || "#FFFFFF";
        const glow = isHl ? fill : st.glowColor || "#FF1E1E";

        ctx.textAlign = "left";
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(4, newFontSize * 0.14);
        ctx.strokeStyle = st.strokeColor || "#000000";
        ctx.shadowColor = glow;
        ctx.shadowBlur = isHl ? 24 : 14;
        ctx.strokeText(word, x, y);
        ctx.fillStyle = fill;
        ctx.fillText(word, x, y);
        ctx.shadowBlur = 0;

        x += ww + spaceW2;
      });
    });
    ctx.restore();
    return;
  }

  const baseY = st.position === "top" ? dims.h * 0.15 : st.position === "bottom" ? dims.h * 0.83 : dims.h * 0.5;
  const lineH = fontSize * 1.18;
  const startY = baseY - ((lines.length - 1) * lineH) / 2;

  ctx.save();
  ctx.translate(dims.w / 2, baseY);
  ctx.scale(popScale, popScale);
  ctx.translate(-dims.w / 2, -baseY);

  let hlIdx = 0;
  lines.forEach((lineWords, li) => {
    const totalW =
      lineWords.reduce((acc, w) => acc + ctx.measureText(w).width, 0) +
      Math.max(0, lineWords.length - 1) * spaceW;
    let x = (dims.w - totalW) / 2;
    const y = startY + li * lineH;

    lineWords.forEach((word) => {
      const ww = ctx.measureText(word).width;
      const clean = word.replace(/[^A-Za-z0-9+]/g, "").toUpperCase();
      const isHl = hlSet.has(clean) || hlSet.has(word.toUpperCase());
      const fill = isHl
        ? hlIdx++ % 2 === 0
          ? st.highlightColor || "#FF1E1E"
          : st.secondaryColor || "#FFE600"
        : st.primaryColor || "#FFFFFF";
      const glow = isHl ? fill : st.glowColor || "#FF1E1E";

      ctx.textAlign = "left";
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(4, fontSize * 0.14);
      ctx.strokeStyle = st.strokeColor || "#000000";
      ctx.shadowColor = glow;
      ctx.shadowBlur = isHl ? 24 : 14;
      ctx.strokeText(word, x, y);
      ctx.fillStyle = fill;
      ctx.fillText(word, x, y);
      ctx.shadowBlur = 0;

      x += ww + spaceW;
    });
  });
  ctx.restore();
}

/**
 * Pure browser-side VIP Video Exporter (Canvas + WebAudio + MediaRecorder)
 * Works 100% on Vercel with zero backend!
 */
export async function exportInBrowser({ videoUrl, timeline, colorCss }) {
  const dims =
    timeline.exportQuality === "4k" || timeline.exportQuality === "1080p"
      ? { w: 1080, h: 1920 }
      : { w: 720, h: 1280 };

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

  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 7_500_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const segments =
    Array.isArray(timeline.segments) && timeline.segments.length > 0
      ? timeline.segments.filter((s) => s.end > s.start + 0.2)
      : [{ start: 0, end: vid.duration || 10 }];

  // Auto-inject seamless cut transitions at segment seams
  const allEffects = [...(timeline.effects || [])];
  if (segments.length > 1) {
    segments.slice(0, -1).forEach((seg, i) => {
      allEffects.push(
        { type: i % 2 === 0 ? "zoom_punch" : "rgb_split", start: Math.max(0, seg.end - 0.14), end: seg.end + 0.15 },
        { type: "flash", start: Math.max(0, seg.end - 0.06), end: seg.end + 0.08 }
      );
    });
  }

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
    await seekVideo(vid, seg.start);
    await vid.play();
    await new Promise((resolve) => {
      let resolved = false;
      let rafId;

      const draw = () => {
        if (resolved) return;
        const t = vid.currentTime;
        if (t >= seg.end || vid.ended) {
          resolved = true;
          cancelAnimationFrame(rafId);
          vid.pause();
          resolve();
          return;
        }

        for (const s of timeline.sfx || []) {
          if (Math.abs(t - s.time) < 0.09 && !triggeredSfx.has(s.id)) {
            triggeredSfx.add(s.id);
            playClientSfx(s.sfxId, s.volume);
          }
        }

        const act = allEffects.filter((e) => t >= e.start && t <= e.end);
        const isZoom = act.some((e) => e.type === "zoom_punch" || e.type === "smooth_zoom");
        const isShake = act.some((e) => e.type === "shake");
        const isFlash = act.some((e) => e.type === "flash");
        const isRgb = act.some((e) => e.type === "rgb_split" || e.type === "glitch");

        ctx.save();
        ctx.filter = colorCss && colorCss !== "none" ? colorCss : "none";
        const scale = isZoom ? 1.15 : 1;
        const dx = isShake ? (Math.random() - 0.5) * 16 : 0;
        const dy = isShake ? (Math.random() - 0.5) * 16 : 0;

        const vr = (vid.videoWidth || 720) / (vid.videoHeight || 960);
        const cr = dims.w / dims.h;
        let dw = dims.w * scale;
        let dh = dims.h * scale;
        if (vr > cr) dw = dh * vr;
        else dh = dw / vr;
        ctx.drawImage(vid, (dims.w - dw) / 2 + dx, (dims.h - dh) / 2 + dy, dw, dh);
        ctx.restore();

        if (isRgb) {
          ctx.save();
          ctx.globalAlpha = 0.28;
          ctx.globalCompositeOperation = "screen";
          ctx.fillStyle = "#ff003c";
          ctx.fillRect(0, 0, 14, dims.h);
          ctx.fillStyle = "#00f0ff";
          ctx.fillRect(dims.w - 14, 0, 14, dims.h);
          ctx.restore();
        }

        if (timeline.vignette) {
          const grad = ctx.createRadialGradient(
            dims.w / 2, dims.h / 2, dims.w * 0.25,
            dims.w / 2, dims.h / 2, dims.w * 0.78
          );
          grad.addColorStop(0, "rgba(0,0,0,0)");
          grad.addColorStop(1, "rgba(0,0,0,0.68)");
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, dims.w, dims.h);
        }

        if (isFlash) {
          ctx.fillStyle = "rgba(255,255,255,0.58)";
          ctx.fillRect(0, 0, dims.w, dims.h);
        }

        const cap =
          timeline.hook?.text && t >= timeline.hook.start && t <= timeline.hook.end
            ? timeline.hook
            : (timeline.captions || []).find((c) => t >= c.start && t <= c.end);

        if (cap?.text) {
          drawMultiColorCaption(ctx, cap, timeline.textStyle || {}, dims, t);
        }

        if (timeline.watermark?.trim()) {
          ctx.font = `800 ${Math.round(dims.h * 0.023)}px Poppins, sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = "rgba(255,255,255,0.85)";
          ctx.shadowColor = "rgba(0,0,0,0.9)";
          ctx.shadowBlur = 6;
          ctx.fillText(timeline.watermark, dims.w / 2, dims.h * 0.95);
          ctx.shadowBlur = 0;
        }

        rafId = requestAnimationFrame(draw);
      };
      rafId = requestAnimationFrame(draw);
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
