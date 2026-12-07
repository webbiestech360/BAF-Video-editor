import "dotenv/config";
import cors from "cors";
import express from "express";
import ffprobeStatic from "ffprobe-static";
import multer from "multer";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeLocally, analyzeWithGemini } from "./aiDirector.js";
import { renderVideoWithFFmpeg } from "./ffmpegRender.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.dirname(__dirname);

const UPLOADS_DIR = path.join(ROOT_DIR, "uploads");
const EXPORTS_DIR = path.join(ROOT_DIR, "exports");
const SFX_DIR = path.join(ROOT_DIR, "public", "sfx");
const BGM_DIR = path.join(ROOT_DIR, "public", "bgm");
const CUSTOM_BGM_DIR = path.join(ROOT_DIR, "public", "bgm", "custom");

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_DIR, { recursive: true });
fs.mkdirSync(BGM_DIR, { recursive: true });
fs.mkdirSync(CUSTOM_BGM_DIR, { recursive: true });

const app = express();
app.use(cors());
app.use(express.json({ limit: "20mb" }));

app.use("/sfx", express.static(SFX_DIR));
app.use("/bgm", express.static(BGM_DIR));
app.use("/uploads", express.static(UPLOADS_DIR));
app.use("/exports", express.static(EXPORTS_DIR));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    cb(null, `${Date.now()}_${safeName}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 300 * 1024 * 1024 } });

const videoRegistry = new Map();

const FFPROBE_BIN = ffprobeStatic?.path || "ffprobe";

async function probeVideo(filePath) {
  const { stdout } = await execFileAsync(FFPROBE_BIN, [
    "-v", "quiet",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    filePath
  ]);
  const data = JSON.parse(stdout);
  const vStream = (data.streams || []).find((s) => s.codec_type === "video") || {};
  const aStream = (data.streams || []).find((s) => s.codec_type === "audio");
  return {
    duration: parseFloat(data.format?.duration || vStream.duration || "10"),
    width: vStream.width || 720,
    height: vStream.height || 960,
    hasAudio: Boolean(aStream)
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, sfxCount: fs.readdirSync(SFX_DIR).filter((f) => f.endsWith(".wav")).length });
});

app.post("/api/upload", upload.single("video"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No video file uploaded" });
    }
    const info = await probeVideo(req.file.path);
    const id = path.basename(req.file.filename, path.extname(req.file.filename));
    const entry = {
      id,
      filename: req.file.filename,
      originalName: req.file.originalname,
      path: req.file.path,
      url: `/uploads/${req.file.filename}`,
      ...info
    };
    videoRegistry.set(id, entry);
    res.json(entry);
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to process uploaded video" });
  }
});

app.get("/api/custom-bgm", (_req, res) => {
  const files = fs
    .readdirSync(CUSTOM_BGM_DIR)
    .filter((f) => f.endsWith(".wav"))
    .map((f) => {
      const id = `custom/${path.basename(f, ".wav")}`;
      const name = path.basename(f, ".wav").replace(/^\d+_/, "").replace(/_/g, " ");
      return { id, name, genre: "My Viral Songs", bpm: "Custom" };
    });
  res.json(files);
});

app.post("/api/upload-bgm", upload.single("audio"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No audio/video file uploaded" });
    }
    const base = path.basename(req.file.filename, path.extname(req.file.filename));
    const outWav = path.join(CUSTOM_BGM_DIR, `${base}.wav`);
    // Extract / normalize audio from MP3, M4A, WAV, or even an MP4 Reel!
    await execFileAsync("ffmpeg", [
      "-y",
      "-i", req.file.path,
      "-vn",
      "-acodec", "pcm_s16le",
      "-ar", "44100",
      "-ac", "2",
      outWav
    ]);
    fs.unlink(req.file.path, () => {});
    const id = `custom/${base}`;
    const name = req.file.originalname.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
    res.json({ id, name, genre: "My Viral Songs", bpm: "Custom" });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to extract audio for BG music" });
  }
});

app.post("/api/import-bgm-url", async (req, res) => {
  try {
    const { url, name } = req.body;
    if (!url || !/^https?:\/\//i.test(url.trim())) {
      return res.status(400).json({ error: "Please enter a valid http/https audio URL" });
    }
    const resp = await fetch(url.trim());
    if (!resp.ok) {
      return res.status(400).json({ error: `Failed to download audio (${resp.status})` });
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const ts = Date.now();
    const safeLabel = (name || "sigma_beat").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
    const tmpFile = path.join(UPLOADS_DIR, `${ts}_${safeLabel}.bin`);
    const outWav = path.join(CUSTOM_BGM_DIR, `${ts}_${safeLabel}.wav`);
    fs.writeFileSync(tmpFile, buf);
    await execFileAsync("ffmpeg", [
      "-y",
      "-i", tmpFile,
      "-vn",
      "-acodec", "pcm_s16le",
      "-ar", "44100",
      "-ac", "2",
      outWav
    ]);
    fs.unlink(tmpFile, () => {});
    const id = `custom/${ts}_${safeLabel}`;
    res.json({ id, name: (name || safeLabel).replace(/[_-]+/g, " "), genre: "My Sigma Songs", bpm: "Real Audio" });
  } catch (err) {
    res.status(500).json({ error: err.message || "Could not import audio from URL" });
  }
});

app.delete("/api/custom-bgm/:filename", (req, res) => {
  const safe = path.basename(req.params.filename);
  const target = path.join(CUSTOM_BGM_DIR, `${safe}.wav`);
  if (fs.existsSync(target)) fs.unlinkSync(target);
  res.json({ ok: true });
});

app.post("/api/ai-analyze", async (req, res) => {
  try {
    const { videoId, apiKey, model, presetStyle, customPrompt } = req.body;
    const entry = videoRegistry.get(videoId);
    if (!entry || !fs.existsSync(entry.path)) {
      return res.status(404).json({ error: "Uploaded video not found. Please upload again." });
    }

    const effectiveKey = apiKey?.trim() || process.env.GEMINI_API_KEY || "";
    const effectiveModel = model || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

    const customBgmIds = fs
      .readdirSync(CUSTOM_BGM_DIR)
      .filter((f) => f.endsWith(".wav"))
      .map((f) => `custom/${path.basename(f, ".wav")}`);

    const plan = effectiveKey
      ? await analyzeWithGemini({
          videoPath: entry.path,
          duration: entry.duration,
          apiKey: effectiveKey,
          model: effectiveModel,
          presetStyle: presetStyle || "aura_edit",
          customPrompt,
          customBgmIds
        })
      : await analyzeLocally(entry.path, entry.duration, presetStyle || "aura_edit");

    res.json(plan);
  } catch (err) {
    // Fallback to local analyzer if Gemini errors out, returning warning
    try {
      const entry = videoRegistry.get(req.body.videoId);
      if (entry) {
        const fallback = await analyzeLocally(entry.path, entry.duration, req.body.presetStyle || "aura_edit");
        return res.json({ ...fallback, warning: `Gemini fallback used: ${err.message}` });
      }
    } catch {
      // ignore
    }
    res.status(500).json({ error: err.message || "AI analysis failed" });
  }
});

app.post("/api/export", async (req, res) => {
  try {
    const { videoId, timeline } = req.body;
    const entry = videoRegistry.get(videoId);
    if (!entry || !fs.existsSync(entry.path)) {
      return res.status(404).json({ error: "Uploaded video not found. Please upload again." });
    }

    const outName = `aura_export_${Date.now()}.mp4`;
    const outPath = path.join(EXPORTS_DIR, outName);

    await renderVideoWithFFmpeg({
      inputPath: entry.path,
      outputPath: outPath,
      sfxDir: SFX_DIR,
      bgmDir: BGM_DIR,
      timeline,
      videoInfo: entry
    });

    res.json({
      ok: true,
      filename: outName,
      exportUrl: `/exports/${outName}`
    });
  } catch (err) {
    const detail = err.stderr ? err.stderr.split("\n").slice(-8).join(" | ") : err.message;
    res.status(500).json({ error: detail || "FFmpeg export failed" });
  }
});

const PORT = process.env.PORT || 3030;

async function startServer() {
  const distDir = path.join(ROOT_DIR, "dist");
  const isProd = process.env.NODE_ENV === "production" || Boolean(process.env.PORT);
  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
  } else {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, () => {
    console.log(`Aura AI Video Editor running at http://localhost:${PORT}`);
  });
}

startServer();
