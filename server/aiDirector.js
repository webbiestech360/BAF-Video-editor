import { GoogleGenAI } from "@google/genai";
import ffmpegPath from "ffmpeg-static";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const FFMPEG_BIN = ffmpegPath || "ffmpeg";

const execFileAsync = promisify(execFile);

const AVAILABLE_SFX_IDS = [
  "vine_boom", "sub_drop", "phonk_bass_hit", "heavy_slam", "punch_impact",
  "deep_thud", "aura_drop", "metal_clang", "chest_thump", "cinematic_boom",
  "fast_whoosh", "deep_swoosh", "whip_pan", "air_swipe", "reverse_whoosh",
  "glitch_swipe", "wind_gust", "spin_whoosh", "laser_whoosh", "paper_flip",
  "digital_glitch", "static_burst", "error_buzz", "data_blip", "cyberpunk_zap",
  "tv_turn_off", "vhs_rewind", "matrix_ping", "bitcrush_hit", "power_down",
  "short_riser", "phonk_riser", "tension_sweep", "heartbeat", "clock_tick",
  "siren_pulse", "white_noise_swell", "pitch_up", "suspense_hum", "alarm_ping",
  "pop_bubble", "crisp_click", "bell_ding", "cash_register", "coin_collect",
  "notification", "typewriter_key", "camera_shutter", "record_scratch", "sparkle_chime",
  "airhorn", "bruh_sub", "dramatic_chord", "thunder_crack", "sword_slash",
  "fire_burst", "crowd_gasp", "whistle", "glass_shatter", "victory_fanfare"
];

const AVAILABLE_BGM_IDS = [];

/**
 * Detect scene changes & audio peaks locally via FFmpeg so Auto-Edit works
 * even without a Gemini API key.
 */
async function detectLocalBeats(videoPath, duration) {
  const peaks = [];
  try {
    const { stderr } = await execFileAsync(FFMPEG_BIN, [
      "-i", videoPath,
      "-vf", "select='gt(scene,0.28)',showinfo",
      "-f", "null", "-"
    ], { maxBuffer: 10 * 1024 * 1024 });

    const regex = /pts_time:([0-9.]+)/g;
    let match;
    while ((match = regex.exec(stderr)) !== null) {
      const t = parseFloat(match[1]);
      if (t > 0.4 && t < duration - 0.3) {
        if (peaks.length === 0 || t - peaks[peaks.length - 1] > 1.2) {
          peaks.push(Number(t.toFixed(2)));
        }
      }
    }
  } catch {
    // fallback rhythmic grid
  }

  if (peaks.length < 2) {
    const step = Math.max(1.8, duration / 6);
    for (let t = 1.2; t < duration - 0.5; t += step) {
      peaks.push(Number(t.toFixed(2)));
    }
  }
  return peaks.slice(0, 12);
}

export async function analyzeLocally(videoPath, duration, presetStyle = "aura_edit") {
  const beats = await detectLocalBeats(videoPath, duration);
  const isAura = presetStyle === "aura_edit";

  // Auto-cut into tight viral segments (skip slow middle/end gaps if long)
  const segments =
    duration > 10
      ? [
          { start: 0, end: Number((duration * 0.36).toFixed(2)) },
          { start: Number((duration * 0.42).toFixed(2)), end: Number((duration * 0.72).toFixed(2)) },
          { start: Number((duration * 0.76).toFixed(2)), end: Number(duration.toFixed(2)) }
        ]
      : [{ start: 0, end: Number(duration.toFixed(2)) }];

  const hookEnd = Math.min(2.8, duration * 0.35);
  const hook = {
    text: isAura ? "*MAIN CHARACTER AURA*" : "WAIT FOR THE END",
    highlightWords: isAura ? ["MAIN", "AURA"] : ["WAIT", "END"],
    start: 0.1,
    end: Number(hookEnd.toFixed(2)),
    textStyleId: isAura ? "aura_red_yellow" : "hormozi_pop"
  };

  const samplePhrases = isAura
    ? [
        { text: "NO WAY BRO", hl: ["NO", "BRO"] },
        { text: "GAINED BACK HIS AURA", hl: ["AURA"] },
        { text: "COLDEST MOMENT", hl: ["COLDEST"] },
        { text: "NOT EVEN CLOSE", hl: ["CLOSE"] },
        { text: "RESPECT +1000", hl: ["+1000"] },
        { text: "PURE CINEMA", hl: ["CINEMA"] }
      ]
    : [
        { text: "WATCH THIS PART", hl: ["WATCH"] },
        { text: "INSANE TIMING", hl: ["INSANE"] },
        { text: "UNREAL EDIT", hl: ["UNREAL"] },
        { text: "PURE ENERGY", hl: ["ENERGY"] }
      ];

  const captions = [];
  const effects = [
    { id: "fx_hook_zoom", type: "zoom_punch", start: 0.0, end: 0.45, intensity: 0.9 },
    { id: "fx_hook_flash", type: "flash", start: 0.05, end: 0.28, intensity: 0.8 },
    { id: "fx_hook_rgb", type: "rgb_split", start: 0.25, end: 0.55, intensity: 0.75 }
  ];
  const sfx = [
    { id: "sfx_open", sfxId: isAura ? "aura_drop" : "fast_whoosh", time: 0.05, volume: 0.9 },
    { id: "sfx_hook_hit", sfxId: "vine_boom", time: 0.2, volume: 0.85 }
  ];

  // Continuous subtitles covering the entire video after the hook
  let curT = Number(hookEnd.toFixed(2));
  let capIdx = 0;
  while (curT < duration - 0.3) {
    const nextT = Number(Math.min(duration, curT + 1.45).toFixed(2));
    const phrase = samplePhrases[capIdx % samplePhrases.length];
    captions.push({
      id: `cap_${capIdx}`,
      text: phrase.text,
      highlightWords: phrase.hl,
      important: capIdx % 2 === 0,
      start: curT,
      end: nextT
    });
    curT = nextT;
    capIdx++;
  }

  beats.forEach((t, idx) => {
    const fxTypes = ["zoom_punch", "shake", "flash", "rgb_split", "glitch", "smooth_zoom"];
    const fxType = fxTypes[idx % fxTypes.length];
    effects.push({
      id: `fx_beat_${idx}`,
      type: fxType,
      start: t,
      end: Number(Math.min(duration, t + 0.45).toFixed(2)),
      intensity: 0.85
    });
    // Layer secondary flash/zoom on major beats
    if (idx % 2 === 0) {
      effects.push({
        id: `fx_beat_sub_${idx}`,
        type: fxType === "flash" ? "zoom_punch" : "flash",
        start: t,
        end: Number(Math.min(duration, t + 0.25).toFixed(2)),
        intensity: 0.75
      });
    }

    const sfxPool = isAura
      ? ["phonk_bass_hit", "vine_boom", "whip_pan", "punch_impact", "sub_drop", "digital_glitch", "cinematic_boom", "sword_slash"]
      : ["fast_whoosh", "pop_bubble", "heavy_slam", "air_swipe", "camera_shutter", "bell_ding"];
    sfx.push({
      id: `sfx_beat_${idx}`,
      sfxId: sfxPool[idx % sfxPool.length],
      time: t,
      volume: 0.85
    });
  });

  // Seamless pro transitions at every cut seam so joins feel invisible
  if (segments.length > 1) {
    const seamFx = ["zoom_punch", "rgb_split", "glitch", "shake"];
    const seamSfx = ["whip_pan", "glitch_swipe", "fast_whoosh", "phonk_bass_hit"];
    segments.slice(0, -1).forEach((seg, idx) => {
      const cutT = seg.end;
      effects.push(
        {
          id: `fx_seam_${idx}`,
          type: seamFx[idx % seamFx.length],
          start: Number(Math.max(0, cutT - 0.15).toFixed(2)),
          end: Number(Math.min(duration, cutT + 0.2).toFixed(2)),
          intensity: 0.95
        },
        {
          id: `fx_seam_flash_${idx}`,
          type: "flash",
          start: Number(Math.max(0, cutT - 0.06).toFixed(2)),
          end: Number(Math.min(duration, cutT + 0.14).toFixed(2)),
          intensity: 0.8
        }
      );
      sfx.push({
        id: `sfx_seam_${idx}`,
        sfxId: seamSfx[idx % seamSfx.length],
        time: Number(Math.max(0, cutT - 0.08).toFixed(2)),
        volume: 0.9
      });
    });
  }

  return {
    source: "local-smart-director",
    colorPreset: isAura ? "hdr_4k_aura" : "vibrant_pop",
    textStyleId: isAura ? "aura_red_yellow" : "hormozi_pop",
    segments,
    hook,
    captions,
    effects,
    sfx
  };
}

export async function analyzeWithGemini({
  videoPath,
  duration,
  apiKey,
  model = "gemini-3.5-flash-lite",
  presetStyle = "aura_edit",
  customPrompt = "",
  customBgmIds = []
}) {
  if (!apiKey || !apiKey.trim()) {
    return analyzeLocally(videoPath, duration, presetStyle);
  }

  const ai = new GoogleGenAI({ apiKey: apiKey.trim() });
  let uploadedFile = null;

  try {
    const fileSize = fs.statSync(videoPath).size;
    let contentParts = [];

    if (fileSize < 18 * 1024 * 1024) {
      const b64 = fs.readFileSync(videoPath).toString("base64");
      const ext = path.extname(videoPath).toLowerCase();
      const mime = ext === ".mov" ? "video/quicktime" : ext === ".webm" ? "video/webm" : "video/mp4";
      contentParts.push({ inlineData: { data: b64, mimeType: mime } });
    } else {
      uploadedFile = await ai.files.upload({
        file: videoPath,
        mimeType: "video/mp4"
      });
      // Poll until active
      let fileInfo = await ai.files.get({ name: uploadedFile.name });
      let tries = 0;
      while (fileInfo.state === "PROCESSING" && tries < 25) {
        await new Promise((r) => setTimeout(r, 2000));
        fileInfo = await ai.files.get({ name: uploadedFile.name });
        tries++;
      }
      contentParts.push({
        fileData: {
          fileUri: fileInfo.uri || uploadedFile.uri,
          mimeType: fileInfo.mimeType || "video/mp4"
        }
      });
    }

    const prompt = `You are an elite viral short-form video editor (TikTok/Reels/Shorts, 10M+ views style).
Analyze this ${duration.toFixed(1)}s video and output a complete JSON auto-edit plan so the user has to do ZERO manual editing.
${customPrompt ? `User instructions: ${customPrompt}` : ""}

Return ONLY valid JSON (no markdown fences) with this exact shape:
{
  "colorPreset": "hdr_4k_aura" | "dark_aura" | "cold_phonk" | "neon_cyber" | "warm_cinematic" | "vibrant_pop" | "vintage_vhs",
  "textStyleId": "aura_red_yellow" | "hormozi_pop" | "style_1_0" | "style_4_2" | "style_4_6" | "style_7_0" | "style_10_1",
  "segments": [
    { "start": 0.0, "end": 4.2 },
    { "start": 5.5, "end": 12.8 }
  ],
  "hook": {
    "text": "STRONG CURIOSITY VIRAL HOOK IN CAPS (3-6 words)",
    "highlightWords": ["WORD1", "WORD2"],
    "start": 0.1,
    "end": 2.6
  },
  "captions": [
    { "text": "CAPTION PHRASE", "highlightWords": ["PHRASE"], "important": true, "start": 2.6, "end": 4.0 }
  ],
  "effects": [
    { "type": "zoom_punch" | "smooth_zoom" | "shake" | "flash" | "glitch" | "rgb_split", "start": 0.0, "end": 0.4, "intensity": 0.9 }
  ],
  "sfx": [
    { "sfxId": "one of: ${AVAILABLE_SFX_IDS.join(", ")}", "time": 0.1, "volume": 0.9 }
  ]
}

Rules for PRO VIRAL AUTO-EDITING:
- "hook": Write an ultra-strong, high-retention viral hook (curiosity gap, aura/shock/respect framing, max 5 words) that stops scrolling in 0.5s!
- "segments": Auto-cut boring pauses/dead air and keep only the best high-energy clips in chronological order (2 to 5 segments). All timestamps between 0 and ${duration.toFixed(2)}.
- SEAMLESS CUT TRANSITIONS: At EVERY cut boundary (where one segment ends and the next begins), ALWAYS place a zoom_punch / glitch / rgb_split + flash effect AND a whip_pan / glitch_swipe / fast_whoosh SFX so the cut feels like a pro montage with zero jarring jump!
- "textStyleId" & "colorPreset": Auto-pick the best pro text design (e.g. "aura_red_yellow" for hype/aura, "hormozi_pop" for talking/story, "style_1_0" for heavy impact, "style_4_2" for gaming/cyber, "style_7_0" for glitch/phonk) and best color grade (prefer "hdr_4k_aura" for crisp 4K HDR aura edits).
- "captions": Listen strictly to the spoken audio and align every caption's "start" and "end" to the EXACT tenth-of-a-second when those words are spoken (1 to 4 words each).
- "effects": Place 10 to 18 advanced viral effects synced to cuts, reactions, and emphasis moments!
- "sfx": Place 10 to 18 punchy SFX synced to every cut, hook, and effect!`;

    contentParts.push({ text: prompt });

    const tryModels = [
      model || "gemini-3.5-flash-lite",
      "gemini-3.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.6-flash"
    ];

    let response = null;
    let usedModel = tryModels[0];
    let lastErr = null;
    for (let i = 0; i < tryModels.length; i++) {
      const m = tryModels[i];
      try {
        response = await ai.models.generateContent({
          model: m,
          contents: [{ role: "user", parts: contentParts }],
          config: { responseMimeType: "application/json" }
        });
        usedModel = m;
        break;
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || "");
        if (!msg.includes("503") && !msg.includes("UNAVAILABLE") && !msg.includes("429")) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
    if (!response) throw lastErr;

    const rawText = (response.text || "{}").replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(rawText);

    // Sanitize SFX IDs and timestamps
    const validSfx = (parsed.sfx || [])
      .filter((s) => AVAILABLE_SFX_IDS.includes(s.sfxId))
      .map((s, i) => ({
        id: `ai_sfx_${i}`,
        sfxId: s.sfxId,
        time: Math.max(0, Math.min(duration - 0.1, Number(s.time) || 0)),
        volume: Math.max(0.2, Math.min(1.0, Number(s.volume) || 0.85))
      }));

    const validEffects = (parsed.effects || []).map((e, i) => ({
      id: `ai_fx_${i}`,
      type: e.type || "zoom_punch",
      start: Math.max(0, Math.min(duration - 0.1, Number(e.start) || 0)),
      end: Math.max(0.1, Math.min(duration, Number(e.end) || 0.5)),
      intensity: Math.max(0.2, Math.min(1.0, Number(e.intensity) || 0.8))
    }));

    const validCaptions = (parsed.captions || []).map((c, i) => ({
      id: `ai_cap_${i}`,
      text: String(c.text || "").toUpperCase(),
      highlightWords: Array.isArray(c.highlightWords) ? c.highlightWords : [],
      important: Boolean(c.important),
      start: Math.max(0, Math.min(duration - 0.2, Number(c.start) || 0)),
      end: Math.max(0.2, Math.min(duration, Number(c.end) || 1.5))
    }));

    const validSegments = Array.isArray(parsed.segments) && parsed.segments.length > 0
      ? parsed.segments
          .map((s) => ({
            start: Math.max(0, Math.min(duration - 0.3, Number(s.start) || 0)),
            end: Math.max(0.3, Math.min(duration, Number(s.end) || duration))
          }))
          .filter((s) => s.end - s.start >= 0.4)
      : [{ start: 0, end: Number(duration.toFixed(2)) }];

    return {
      source: `gemini:${usedModel}`,
      colorPreset: parsed.colorPreset || "hdr_4k_aura",
      textStyleId: parsed.textStyleId || "aura_red_yellow",
      segments: validSegments.length ? validSegments : [{ start: 0, end: Number(duration.toFixed(2)) }],
      hook: parsed.hook || { text: "*VIRAL HOOK*", highlightWords: ["VIRAL"], start: 0.1, end: 2.5 },
      captions: validCaptions,
      effects: validEffects,
      sfx: validSfx
    };
  } finally {
    if (uploadedFile?.name) {
      ai.files.delete({ name: uploadedFile.name }).catch(() => {});
    }
  }
}
