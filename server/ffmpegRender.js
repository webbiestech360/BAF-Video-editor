import ffmpegPath from "ffmpeg-static";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const FFMPEG_BIN = ffmpegPath || "ffmpeg";

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, args, { windowsHide: true });
    let tail = "";
    proc.stderr.on("data", (chunk) => {
      tail = (tail + chunk.toString()).slice(-3000);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else {
        const err = new Error(`FFmpeg exited with code ${code}`);
        err.stderr = tail;
        reject(err);
      }
    });
  });
}

function hexToAssColor(hex = "#ffffff", alpha = "00") {
  const clean = hex.replace("#", "").padEnd(6, "F");
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H${alpha}${b}${g}${r}`;
}

function formatAssTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.floor((rem - whole) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function buildAssSubtitles({ hook, captions, textStyle, watermark, width, height }) {
  const fontName = textStyle?.fontFamily?.split(",")[0]?.replace(/['"]/g, "") || "Impact";
  const primaryAss = hexToAssColor(textStyle?.primaryColor || "#FFFFFF");
  const highlightAss = hexToAssColor(textStyle?.highlightColor || "#FF1E1E");
  const secondaryAss = hexToAssColor(textStyle?.secondaryColor || "#FFE600");
  const outlineAss = hexToAssColor(textStyle?.strokeColor || "#000000");
  const glowAss = hexToAssColor(textStyle?.glowColor || textStyle?.highlightColor || "#FF1E1E", "55");
  const italic = textStyle?.italic ? -1 : 0;
  const fontSize = Math.round(width * 0.072);
  const align = textStyle?.position === "bottom" ? 2 : textStyle?.position === "top" ? 8 : 5;
  const marginV = textStyle?.position === "center" ? 0 : Math.round(height * 0.12);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${fontSize},${primaryAss},${secondaryAss},${outlineAss},${glowAss},-1,${italic},0,0,100,100,1,0,1,4,3,${align},60,60,${marginV},1
Style: Watermark,${fontName},${Math.round(height * 0.026)},&H33FFFFFF,&H33FFFFFF,&H55000000,&H00000000,-1,0,0,0,100,100,1,0,1,2,1,2,20,20,${Math.round(height * 0.04)},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const formatLineText = (text, highlightWords = []) => {
    const hlSet = new Set((highlightWords || []).map((w) => w.toUpperCase()));
    const words = String(text || "").split(/\s+/).filter(Boolean);
    let hlIdx = 0;
    return words
      .map((word) => {
        const stripped = word.replace(/[^A-Za-z0-9+]/g, "").toUpperCase();
        if (hlSet.has(stripped) || hlSet.has(word.toUpperCase())) {
          const color = hlIdx % 2 === 0 ? highlightAss : secondaryAss;
          hlIdx++;
          return `{\\c${color}\\3c${outlineAss}\\4c${color}}${word}{\\c${primaryAss}}`;
        }
        return word;
      })
      .join(" ");
  };

  const lines = [];
  if (hook && hook.text && hook.end > hook.start) {
    const t0 = formatAssTime(hook.start);
    const t1 = formatAssTime(hook.end);
    const styled = `{\\fad(60,60)\\fscx72\\fscy72\\t(0,95,\\fscx104\\fscy104)\\t(95,170,\\fscx100\\fscy100)}${formatLineText(hook.text, hook.highlightWords)}`;
    lines.push(`Dialogue: 1,${t0},${t1},Default,,0,0,0,,${styled}`);
  }

  for (const cap of captions || []) {
    if (!cap.text || cap.end <= cap.start) continue;
    const t0 = formatAssTime(cap.start);
    const t1 = formatAssTime(cap.end);
    const styled = `{\\fad(45,45)\\fscx72\\fscy72\\t(0,90,\\fscx104\\fscy104)\\t(90,160,\\fscx100\\fscy100)}${formatLineText(cap.text, cap.highlightWords)}`;
    lines.push(`Dialogue: 0,${t0},${t1},Default,,0,0,0,,${styled}`);
  }

  if (watermark && watermark.trim()) {
    lines.push(`Dialogue: 2,0:00:00.00,9:59:59.00,Watermark,,0,0,0,,${watermark.trim()}`);
  }

  return header + lines.join("\n") + "\n";
}

function getTargetDimensions(_aspectRatio, quality) {
  const is4k = quality === "4k";
  const is1080 = quality === "1080p";
  return is4k
    ? { width: 2160, height: 3840 }
    : is1080
      ? { width: 1080, height: 1920 }
      : { width: 720, height: 1280 };
}

function buildColorFilter(timeline) {
  const preset = timeline.colorPreset || "hdr_4k_aura";
  const b = Number(timeline.brightness ?? 0);
  const c = Number(timeline.contrast ?? 1);
  const s = Number(timeline.saturation ?? 1);

  const presetMap = {
    hdr_4k_aura: {
      eq: `brightness=${(b - 0.03).toFixed(2)}:contrast=${(c * 1.35).toFixed(2)}:saturation=${(s * 1.24).toFixed(2)}`,
      extra: "unsharp=5:5:1.65:5:5:0.0,curves=preset=increase_contrast,vignette=PI/4"
    },
    dark_aura: { eq: `brightness=${(b - 0.04).toFixed(2)}:contrast=${(c * 1.28).toFixed(2)}:saturation=${(s * 1.15).toFixed(2)}`, extra: "unsharp=5:5:1.1:5:5:0.0,vignette=PI/4" },
    cold_phonk: { eq: `brightness=${(b - 0.03).toFixed(2)}:contrast=${(c * 1.25).toFixed(2)}:saturation=${(s * 0.78).toFixed(2)}`, extra: "colorbalance=bs=0.12:bm=0.06,unsharp=5:5:0.9:5:5:0.0,vignette=PI/4" },
    neon_cyber: { eq: `brightness=${b.toFixed(2)}:contrast=${(c * 1.22).toFixed(2)}:saturation=${(s * 1.45).toFixed(2)}`, extra: "colorbalance=rs=0.08:bs=0.12" },
    warm_cinematic: { eq: `brightness=${b.toFixed(2)}:contrast=${(c * 1.15).toFixed(2)}:saturation=${(s * 1.1).toFixed(2)}`, extra: "colorbalance=rs=0.1:gs=0.04:bs=-0.08,vignette=PI/5" },
    vibrant_pop: { eq: `brightness=${(b + 0.03).toFixed(2)}:contrast=${(c * 1.14).toFixed(2)}:saturation=${(s * 1.38).toFixed(2)}`, extra: "unsharp=3:3:0.6:3:3:0.0" },
    vintage_vhs: { eq: `brightness=${b.toFixed(2)}:contrast=${(c * 0.95).toFixed(2)}:saturation=${(s * 0.72).toFixed(2)}`, extra: "noise=alls=14:allf=t+u,vignette=PI/3.5" },
    bw_noir: { eq: `brightness=${(b - 0.04).toFixed(2)}:contrast=${(c * 1.35).toFixed(2)}:saturation=0`, extra: "vignette=PI/3.5" },
    none: { eq: `brightness=${b.toFixed(2)}:contrast=${c.toFixed(2)}:saturation=${s.toFixed(2)}`, extra: "" }
  };

  const chosen = presetMap[preset] || presetMap.none;
  const parts = [`eq=${chosen.eq}`];
  if (chosen.extra) parts.push(chosen.extra);
  if (timeline.vignette && !chosen.extra.includes("vignette")) {
    parts.push("vignette=PI/4");
  }
  if (timeline.sharpen && !chosen.extra.includes("unsharp")) {
    parts.push("unsharp=5:5:1.0:5:5:0.0");
  }
  return parts.join(",");
}

function remapTimeToSegments(t, segments) {
  if (!segments || segments.length === 0) return t;
  let acc = 0;
  for (const seg of segments) {
    if (t <= seg.end) {
      return acc + Math.max(0, t - seg.start);
    }
    acc += seg.end - seg.start;
  }
  return acc;
}

function isTimeInSegments(t, segments) {
  if (!segments || segments.length === 0) return true;
  return segments.some((s) => t >= s.start - 0.15 && t <= s.end + 0.15);
}

export async function renderVideoWithFFmpeg({
  inputPath,
  outputPath,
  sfxDir,
  bgmDir,
  timeline,
  videoInfo
}) {
  const { width, height } = getTargetDimensions(
    timeline.aspectRatio || "3:4",
    timeline.exportQuality || "1080p",
    videoInfo.width || 720,
    videoInfo.height || 960
  );

  const segments =
    Array.isArray(timeline.segments) && timeline.segments.length > 0
      ? timeline.segments.filter((s) => s.end > s.start + 0.2)
      : null;

  const mapRange = (item) => ({
    ...item,
    start: remapTimeToSegments(item.start, segments),
    end: remapTimeToSegments(item.end, segments)
  });

  const mappedHook = timeline.hook ? mapRange(timeline.hook) : null;
  const mappedCaptions = (timeline.captions || [])
    .filter((c) => isTimeInSegments((c.start + c.end) / 2, segments))
    .map(mapRange);
  const mappedEffects = (timeline.effects || [])
    .filter((e) => isTimeInSegments(e.start, segments))
    .map(mapRange);

  // Inject seamless pro transitions (zoom_punch / flash / rgb_split / shake) at every cut seam
  if (segments && segments.length > 1) {
    let joinT = 0;
    const seamFx = ["zoom_punch", "rgb_split", "glitch", "shake"];
    for (let i = 0; i < segments.length - 1; i++) {
      joinT += segments[i].end - segments[i].start;
      const fxType = seamFx[i % seamFx.length];
      mappedEffects.push(
        { type: fxType, start: Math.max(0, joinT - 0.14), end: joinT + 0.24, intensity: 0.9 },
        { type: "flash", start: Math.max(0, joinT - 0.06), end: joinT + 0.14, intensity: 0.75 }
      );
    }
  }

  const mappedSfx = (timeline.sfx || [])
    .filter((s) => isTimeInSegments(s.time, segments))
    .map((s) => ({ ...s, time: remapTimeToSegments(s.time, segments) }));

  // 1. Write ASS subtitle file alongside output
  const assPath = outputPath.replace(/\.mp4$/i, ".ass");
  const assContent = buildAssSubtitles({
    hook: mappedHook,
    captions: mappedCaptions,
    textStyle: timeline.textStyle,
    watermark: timeline.watermark,
    width,
    height
  });
  fs.writeFileSync(assPath, assContent, "utf8");

  // Escape path for FFmpeg subtitles filter on Windows
  const escapedAss = assPath.replace(/\\/g, "/").replace(/:/g, "\\:");

  // 2. Build video filter chain
  const vFilters = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    "setsar=1"
  ];

  // Dynamic zoom/shake/flash/rgb_split effects (guard end > start + 0.02 so FFmpeg between() never fails)
  const effects = mappedEffects
    .map((e) => ({
      ...e,
      start: Math.max(0, Number(e.start) || 0),
      end: Math.max(0, Number(e.end) || 0)
    }))
    .filter((e) => e.end > e.start + 0.02);
  const zoomRanges = effects.filter((e) => e.type === "zoom_punch" || e.type === "smooth_zoom");
  if (zoomRanges.length > 0) {
    // Apply subtle dynamic crop-zoom during zoom intervals
    const betweenExpr = zoomRanges
      .map((e) => `between(t,${e.start.toFixed(2)},${e.end.toFixed(2)})`)
      .join("+");
    const zoomScale = 1.14;
    vFilters.push(
      `crop=w='if(${betweenExpr},iw/${zoomScale},iw)':h='if(${betweenExpr},ih/${zoomScale},ih)':x='(iw-out_w)/2':y='(ih-out_h)/2'`
    );
  }

  const shakeRanges = effects.filter((e) => e.type === "shake");
  if (shakeRanges.length > 0) {
    const shakeCond = shakeRanges
      .map((e) => `between(t,${e.start.toFixed(2)},${e.end.toFixed(2)})`)
      .join("+");
    vFilters.push(
      `crop=w=iw-16:h=ih-16:x='8+if(${shakeCond},8*sin(t*75),0)':y='8+if(${shakeCond},8*cos(t*63),0)'`
    );
  }
  if (zoomRanges.length > 0 || shakeRanges.length > 0) {
    vFilters.push(`scale=${width}:${height}`);
  }

  const flashRanges = effects.filter((e) => e.type === "flash");
  for (const fl of flashRanges.slice(0, 6)) {
    vFilters.push(
      `eq=brightness=0.35:enable='between(t,${fl.start.toFixed(2)},${fl.end.toFixed(2)})'`
    );
  }

  const rgbRanges = effects.filter((e) => e.type === "rgb_split" || e.type === "glitch");
  for (const rg of rgbRanges.slice(0, 6)) {
    vFilters.push(
      `rgbashift=rh=-8:bh=8:enable='between(t,${rg.start.toFixed(2)},${rg.end.toFixed(2)})'`
    );
  }

  const speed = Math.max(0.5, Math.min(2.0, Number(timeline.speed ?? 1)));
  if (speed !== 1) {
    vFilters.push(`setpts=PTS/${speed.toFixed(2)}`);
  }

  vFilters.push(buildColorFilter(timeline));
  vFilters.push(`ass='${escapedAss}'`);

  // 3. Build audio inputs & mix for SFX + looping BG Music
  const validSfx = mappedSfx.filter((s) =>
    fs.existsSync(path.join(sfxDir, `${s.sfxId}.wav`))
  );
  const bgmFile =
    timeline.bgm?.id && bgmDir && fs.existsSync(path.join(bgmDir, `${timeline.bgm.id}.wav`))
      ? path.join(bgmDir, `${timeline.bgm.id}.wav`)
      : null;

  const args = ["-y"];
  if (!segments) {
    const trimStart = Math.max(0, Number(timeline.trimStart ?? 0));
    const trimEnd = Number(timeline.trimEnd ?? 0);
    if (trimStart > 0) args.push("-ss", trimStart.toFixed(2));
    if (trimEnd > trimStart) args.push("-to", trimEnd.toFixed(2));
  }
  args.push("-i", inputPath);
  for (const s of validSfx) {
    args.push("-i", path.join(sfxDir, `${s.sfxId}.wav`));
  }
  const bgmInputIdx = validSfx.length + 1;
  if (bgmFile) {
    args.push("-stream_loop", "-1", "-i", bgmFile);
  }

  let filterParts = [];
  let vInputLabel = "[0:v]";
  let aInputLabel = "[0:a]";

  if (segments && segments.length > 0) {
    const concatInputs = [];
    segments.forEach((seg, i) => {
      filterParts.push(
        `[0:v]trim=start=${seg.start.toFixed(2)}:end=${seg.end.toFixed(2)},setpts=PTS-STARTPTS[vs${i}]`
      );
      if (videoInfo.hasAudio) {
        filterParts.push(
          `[0:a]atrim=start=${seg.start.toFixed(2)}:end=${seg.end.toFixed(2)},asetpts=PTS-STARTPTS[as${i}]`
        );
        concatInputs.push(`[vs${i}][as${i}]`);
      } else {
        concatInputs.push(`[vs${i}]`);
      }
    });
    if (videoInfo.hasAudio) {
      filterParts.push(`${concatInputs.join("")}concat=n=${segments.length}:v=1:a=1[vseg][aseg]`);
      vInputLabel = "[vseg]";
      aInputLabel = "[aseg]";
    } else {
      filterParts.push(`${concatInputs.join("")}concat=n=${segments.length}:v=1:a=0[vseg]`);
      vInputLabel = "[vseg]";
    }
  }

  filterParts.push(`${vInputLabel}${vFilters.join(",")}[vout]`);
  let audioMap = [];

  const audioLayers = [];
  if (videoInfo.hasAudio) {
    const origVol = Math.max(0, Math.min(1.5, Number(timeline.origVolume ?? 0.88)));
    const tempoFilter = speed !== 1 ? `,atempo=${speed.toFixed(2)}` : "";
    filterParts.push(`${aInputLabel}volume=${origVol}${tempoFilter}[basea]`);
    audioLayers.push("[basea]");
  }

  validSfx.forEach((s, idx) => {
    const inputIdx = idx + 1;
    const delayMs = Math.max(0, Math.round((Number(s.time) || 0) * 1000));
    const vol = Math.max(0.1, Math.min(1.5, Number(s.volume) || 0.85));
    const lbl = `sfx${idx}`;
    filterParts.push(`[${inputIdx}:a]adelay=${delayMs}|${delayMs},volume=${vol}[${lbl}]`);
    audioLayers.push(`[${lbl}]`);
  });

  if (bgmFile) {
    const bgmVol = Math.max(0.05, Math.min(1.2, Number(timeline.bgm?.volume ?? 0.35)));
    const vidDur = Math.max(1, Number(videoInfo.duration || 15));
    filterParts.push(`[${bgmInputIdx}:a]atrim=0:${vidDur.toFixed(2)},asetpts=PTS-STARTPTS,volume=${bgmVol}[bgma]`);
    audioLayers.push("[bgma]");
  }

  if (audioLayers.length > 1) {
    filterParts.push(`${audioLayers.join("")}amix=inputs=${audioLayers.length}:duration=first:dropout_transition=0:normalize=0[aout]`);
    audioMap = ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"];
  } else if (audioLayers.length === 1) {
    filterParts.push(`${audioLayers[0]}anull[aout]`);
    audioMap = ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"];
  }

  const filterComplex = filterParts.join(";");

  args.push(
    "-filter_complex", filterComplex,
    "-map", "[vout]",
    ...audioMap,
    "-c:v", "libx264",
    "-threads", "4",
    "-preset", timeline.exportQuality === "4k" ? "superfast" : "veryfast",
    "-crf", "20",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    outputPath
  );

  await runFfmpeg(args);

  // Clean up temporary ASS file
  fs.unlink(assPath, () => {});
  return outputPath;
}
