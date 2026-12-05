import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  Film,
  Layers,
  Music,
  Pause,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Volume2,
  Wand2
} from "lucide-react";
import {
  BUILTIN_FORMATS,
  COLOR_PRESETS,
  SFX_CATALOG,
  TEXT_STYLES,
  VIDEO_EFFECT_TYPES
} from "./data/catalog.js";
import {
  analyzeInBrowser,
  exportInBrowser,
  probeVideoInBrowser
} from "./utils/clientEngine.js";

const DEFAULT_TIMELINE = {
  aspectRatio: "9:16",
  exportQuality: "4k",
  colorPreset: "hdr_4k_aura",
  brightness: 0,
  contrast: 1,
  saturation: 1,
  vignette: true,
  sharpen: true,
  textStyle: { ...TEXT_STYLES[0] },
  hook: {
    text: "*MAIN CHARACTER AURA*",
    highlightWords: ["MAIN", "AURA"],
    start: 0.1,
    end: 2.6
  },
  captions: [],
  effects: [],
  sfx: [],
  segments: [],
  watermark: "@AURAEDITS",
  speed: 1,
  trimStart: 0,
  trimEnd: 0
};

export default function App() {
  const [video, setVideo] = useState(null);
  const [timeline, setTimeline] = useState(DEFAULT_TIMELINE);
  const [activeTab, setActiveTab] = useState("formats");
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Filters & search
  const [textSearch, setTextSearch] = useState("");
  const [textCategory, setTextCategory] = useState("All");
  const [sfxSearch, setSfxSearch] = useState("");
  const [sfxCategory, setSfxCategory] = useState("All");

  // AI settings
  const [apiKey, setApiKey] = useState(
    () => localStorage.getItem("aura_gemini_key") || import.meta.env.VITE_GEMINI_API_KEY || ""
  );
  const [aiModel, setAiModel] = useState("gemini-3.5-flash-lite");
  const [aiPrompt, setAiPrompt] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [aiStatus, setAiStatus] = useState("");

  // Saved Custom Formats
  const [savedFormats, setSavedFormats] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("aura_saved_formats") || "[]");
    } catch {
      return [];
    }
  });
  const [activeFormatId, setActiveFormatId] = useState("aura_edit");
  const [newFormatName, setNewFormatName] = useState("");

  // Export state
  const [isUploading, setIsUploading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportResult, setExportResult] = useState(null);

  const videoRef = useRef(null);
  const fileInputRef = useRef(null);
  const triggeredSfxRef = useRef(new Set());

  useEffect(() => {
    localStorage.setItem("aura_gemini_key", apiKey);
  }, [apiKey]);

  useEffect(() => {
    localStorage.setItem("aura_saved_formats", JSON.stringify(savedFormats));
  }, [savedFormats]);

  const playSfxAudio = (sfxId, volume = 0.85) => {
    const audio = new Audio(`/sfx/${sfxId}.wav`);
    audio.volume = Math.max(0.05, Math.min(1, volume));
    audio.play().catch(() => {});
  };

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = timeline.speed || 1;
    }
  }, [timeline.speed, video]);

  // 60fps playhead sync + auto-skip cut-out dead parts when segments exist
  useEffect(() => {
    if (!isPlaying) return;
    let rafId;
    const tick = () => {
      if (videoRef.current) {
        let t = videoRef.current.currentTime;
        const segs = timeline.segments;
        if (Array.isArray(segs) && segs.length > 0) {
          const inSeg = segs.find((s) => t >= s.start - 0.05 && t <= s.end);
          if (!inSeg) {
            const nextSeg = segs.find((s) => s.start > t);
            if (nextSeg) {
              videoRef.current.currentTime = nextSeg.start;
              t = nextSeg.start;
            } else {
              videoRef.current.pause();
            }
          }
        }
        setCurrentTime(t);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, timeline.segments]);

  // Keyboard shortcuts: Space (play/pause), Z (zoom punch), F (flash)
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (!video) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (videoRef.current?.paused) videoRef.current.play();
        else videoRef.current?.pause();
      } else if (e.key.toLowerCase() === "z") {
        addEffectAtPlayhead("zoom_punch");
      } else if (e.key.toLowerCase() === "f") {
        addEffectAtPlayhead("flash");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Sync live SFX triggers during playback
  useEffect(() => {
    if (!isPlaying) {
      triggeredSfxRef.current.clear();
      return;
    }
    for (const item of timeline.sfx) {
      const key = `${item.id}_${Math.floor(item.time * 10)}`;
      if (Math.abs(currentTime - item.time) < 0.12 && !triggeredSfxRef.current.has(key)) {
        triggeredSfxRef.current.add(key);
        playSfxAudio(item.sfxId, item.volume ?? 0.85);
      }
    }
  }, [currentTime, isPlaying, timeline.sfx]);

  const handleUpload = async (file) => {
    if (!file) return;
    setIsUploading(true);
    setExportResult(null);
    setAiStatus("");
    try {
      let data = null;
      try {
        const form = new FormData();
        form.append("video", file);
        const res = await fetch("/api/upload", { method: "POST", body: form });
        if (res.ok) {
          data = await res.json();
        }
      } catch {
        // No backend (e.g. Vercel static deploy) -> use browser mode
      }
      if (!data) {
        data = await probeVideoInBrowser(file);
      }
      setVideo(data);
      setCurrentTime(0);
      setIsPlaying(false);
    } catch (err) {
      alert(err.message);
    } finally {
      setIsUploading(false);
    }
  };

  const applyFormatPreset = (fmt) => {
    setActiveFormatId(fmt.id);
    const chosenStyle = TEXT_STYLES.find((s) => s.id === fmt.textStyleId) || fmt.textStyle || TEXT_STYLES[0];
    setTimeline((prev) => ({
      ...prev,
      aspectRatio: "9:16",
      colorPreset: fmt.colorPreset || prev.colorPreset,
      vignette: fmt.vignette ?? prev.vignette,
      sharpen: fmt.sharpen ?? prev.sharpen,
      textStyle: { ...chosenStyle },
      // If format has saved effects/sfx template, apply them scaled to video duration
      ...(fmt.templateEffects ? { effects: fmt.templateEffects } : {}),
      ...(fmt.templateSfx ? { sfx: fmt.templateSfx } : {})
    }));
  };

  const saveCurrentAsFormat = () => {
    const name = newFormatName.trim() || `Custom Format #${savedFormats.length + 1}`;
    const custom = {
      id: `custom_${Date.now()}`,
      name,
      description: `${timeline.aspectRatio} · ${timeline.colorPreset} · ${timeline.textStyle.name}`,
      aspectRatio: timeline.aspectRatio,
      colorPreset: timeline.colorPreset,
      vignette: timeline.vignette,
      sharpen: timeline.sharpen,
      textStyleId: timeline.textStyle.id,
      textStyle: { ...timeline.textStyle },
      templateEffects: timeline.effects,
      templateSfx: timeline.sfx
    };
    setSavedFormats((prev) => [custom, ...prev]);
    setActiveFormatId(custom.id);
    setNewFormatName("");
  };

  const runAiAutoEdit = async () => {
    if (!video) return alert("Please upload a video first!");
    setIsAnalyzing(true);
    setAiStatus("Analyzing video hooks, beats, and viral moments...");
    try {
      let plan;
      if (video.isLocalBrowser) {
        plan = await analyzeInBrowser({
          file: video.file,
          duration: video.duration,
          apiKey,
          model: aiModel,
          presetStyle: activeFormatId,
          customPrompt: aiPrompt
        });
      } else {
        const res = await fetch("/api/ai-analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId: video.id,
            apiKey,
            model: aiModel,
            presetStyle: activeFormatId,
            customPrompt: aiPrompt
          })
        });
        plan = await res.json();
        if (!res.ok) throw new Error(plan.error || "AI analysis failed");
      }

      const chosenTextStyle =
        TEXT_STYLES.find((s) => s.id === plan.textStyleId) || timeline.textStyle;

      setTimeline((prev) => ({
        ...prev,
        colorPreset: plan.colorPreset || prev.colorPreset,
        textStyle: chosenTextStyle,
        segments: Array.isArray(plan.segments) ? plan.segments : [],
        hook: plan.hook || prev.hook,
        captions: plan.captions || [],
        effects: plan.effects || [],
        sfx: plan.sfx || []
      }));
      setAiStatus(
        plan.warning
          ? `Auto-edited (Smart Local fallback): ${plan.warning}`
          : `Auto-edited via ${plan.source} (${(plan.segments || []).length} Clips, ${(plan.effects || []).length} FX, ${(plan.sfx || []).length} SFX)`
      );
    } catch (err) {
      setAiStatus(`Error: ${err.message}`);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleExport = async () => {
    if (!video) return alert("Please upload a video first!");
    setIsExporting(true);
    setExportProgress(0);
    setExportResult(null);
    try {
      let data;
      if (video.isLocalBrowser) {
        data = await exportInBrowser({
          videoUrl: video.url,
          timeline,
          colorCss: activeColorPreset.css,
          onProgress: (pct) => setExportProgress(pct)
        });
      } else {
        const res = await fetch("/api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ videoId: video.id, timeline })
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || "Export failed");
      }
      setExportResult(data);
    } catch (err) {
      alert(`Export error: ${err.message}`);
    } finally {
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  const addEffectAtPlayhead = (type) => {
    const start = Number(currentTime.toFixed(2));
    const end = Number(Math.min(video?.duration || 30, start + 0.45).toFixed(2));
    setTimeline((prev) => ({
      ...prev,
      effects: [...prev.effects, { id: `fx_${Date.now()}`, type, start, end, intensity: 0.85 }]
    }));
  };

  const addSfxAtPlayhead = (sfxId) => {
    const time = Number(currentTime.toFixed(2));
    setTimeline((prev) => ({
      ...prev,
      sfx: [...prev.sfx, { id: `sfx_${Date.now()}`, sfxId, time, volume: 0.85 }]
    }));
    playSfxAudio(sfxId, 0.85);
  };

  const addCaptionAtPlayhead = () => {
    const start = Number(currentTime.toFixed(2));
    const end = Number(Math.min(video?.duration || 30, start + 1.5).toFixed(2));
    setTimeline((prev) => ({
      ...prev,
      captions: [
        ...prev.captions,
        { id: `cap_${Date.now()}`, text: "NEW CAPTION", highlightWords: ["CAPTION"], start, end }
      ]
    }));
  };

  const autoSyncBeats = () => {
    if (!video) return;
    const dur = video.duration || 15;
    const fx = [];
    const sfx = [];
    const step = Math.max(1.5, dur / 7);
    const fxPool = ["zoom_punch", "flash", "shake", "rgb_split"];
    const sfxPool = ["phonk_bass_hit", "vine_boom", "whip_pan", "punch_impact"];
    for (let i = 0, t = 0.2; t < dur - 0.5; i++, t += step) {
      const st = Number(t.toFixed(2));
      fx.push({
        id: `beat_fx_${i}_${Date.now()}`,
        type: fxPool[i % fxPool.length],
        start: st,
        end: Number(Math.min(dur, st + 0.4).toFixed(2)),
        intensity: 0.85
      });
      sfx.push({
        id: `beat_sfx_${i}_${Date.now()}`,
        sfxId: sfxPool[i % sfxPool.length],
        time: st,
        volume: 0.85
      });
    }
    setTimeline((p) => ({ ...p, effects: fx, sfx }));
  };

  const seekOnTimeline = (e) => {
    if (!videoRef.current || !video) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const target = ratio * (video.duration || 10);
    setCurrentTime(target);
    videoRef.current.currentTime = target;
  };

  // Filtered lists
  const textCategories = useMemo(
    () => ["All", ...Array.from(new Set(TEXT_STYLES.map((s) => s.category)))],
    []
  );
  const filteredTextStyles = useMemo(() => {
    return TEXT_STYLES.filter((s) => {
      const catOk = textCategory === "All" || s.category === textCategory;
      const qOk = !textSearch.trim() || s.name.toLowerCase().includes(textSearch.toLowerCase());
      return catOk && qOk;
    });
  }, [textCategory, textSearch]);

  const sfxCategories = useMemo(
    () => ["All", ...Array.from(new Set(SFX_CATALOG.map((s) => s.category)))],
    []
  );
  const filteredSfx = useMemo(() => {
    return SFX_CATALOG.filter((s) => {
      const catOk = sfxCategory === "All" || s.category === sfxCategory;
      const qOk = !sfxSearch.trim() || s.name.toLowerCase().includes(sfxSearch.toLowerCase());
      return catOk && qOk;
    });
  }, [sfxCategory, sfxSearch]);

  // Active live effects at currentTime
  const activeEffects = timeline.effects.filter(
    (e) => currentTime >= e.start && currentTime <= e.end
  );
  const isZoom = activeEffects.some((e) => e.type === "zoom_punch" || e.type === "smooth_zoom");
  const isShake = activeEffects.some((e) => e.type === "shake");
  const isFlash = activeEffects.some((e) => e.type === "flash");
  const isRgb = activeEffects.some((e) => e.type === "rgb_split" || e.type === "glitch");

  const activeColorPreset = COLOR_PRESETS.find((c) => c.id === timeline.colorPreset) || COLOR_PRESETS[0];

  // Active caption / hook at currentTime
  const activeCaption = useMemo(() => {
    if (
      timeline.hook?.text &&
      currentTime >= timeline.hook.start &&
      currentTime <= timeline.hook.end
    ) {
      return timeline.hook;
    }
    return timeline.captions.find((c) => currentTime >= c.start && currentTime <= c.end) || null;
  }, [currentTime, timeline.hook, timeline.captions]);

  const stageAspectStyle = useMemo(() => {
    return {
      aspectRatio: "9 / 16",
      height: "calc(100% - 54px)",
      width: "auto",
      maxWidth: "100%"
    };
  }, []);

  const duration = video?.duration || 10;

  const renderStyledCaption = (cap) => {
    if (!cap?.text) return null;
    const st = timeline.textStyle;
    const hlSet = new Set((cap.highlightWords || []).map((w) => w.toUpperCase()));
    const words = cap.text.split(/\s+/).filter(Boolean);
    let hlCount = 0;

    const posStyle =
      st.position === "top"
        ? { top: "10%" }
        : st.position === "bottom"
          ? { bottom: "12%" }
          : { top: "46%", transform: "translateY(-50%)" };

    const len = cap.text.length;
    // Auto font size using vw units (more widely supported than cqw)
    // Scales down for long text, up for short text, with min/max bounds
    const autoSize =
      len > 30 ? "clamp(14px, 4.2vw, 20px)" :
      len > 22 ? "clamp(16px, 5.2vw, 24px)" :
      len > 14 ? "clamp(18px, 6.2vw, 28px)" :
                 "clamp(20px, 7.2vw, 32px)";

    return (
      <div
        key={`${cap.id || "hook"}_${cap.text}_${st.id}`}
        className={`caption-overlay anim-${st.animation || "pop"}`}
        style={{
          ...posStyle,
          fontFamily: st.fontFamily,
          fontStyle: st.italic ? "italic" : "normal",
          fontSize: autoSize,
          wordBreak: "break-word",
          WebkitTextStroke: `1.5px ${st.strokeColor || "#000"}`
        }}
      >
        {words.map((word, idx) => {
          const clean = word.replace(/[^A-Za-z0-9+]/g, "").toUpperCase();
          const isHl = hlSet.has(clean) || hlSet.has(word.toUpperCase());
          const color = isHl
            ? hlCount++ % 2 === 0
              ? st.highlightColor
              : st.secondaryColor
            : st.primaryColor;
          const glow = isHl ? color : st.glowColor;
          return (
            <span
              key={idx}
              style={{
                color,
                textShadow: isHl
                  ? `0 0 20px ${glow}, 0 0 8px ${glow}, 0 3px 6px rgba(0,0,0,0.98)`
                  : `0 0 12px ${glow}, 0 3px 6px rgba(0,0,0,0.95)`,
                marginRight: "6px",
                display: "inline-block"
              }}
            >
              {word}
            </span>
          );
        })}
      </div>
    );
  };

  return (
    <div className="studio-shell">
      {/* TOPBAR */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-badge">BAF</span>
          <span>BAF Shorts Editor</span>
          <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 500 }}>
            {TEXT_STYLES.length} Text Designs · {SFX_CATALOG.length} SFX
          </span>
        </div>

        <div className="topbar-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            hidden
            onChange={(e) => handleUpload(e.target.files?.[0])}
          />
          <button
            className="btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={isUploading}
          >
            <Upload size={14} />
            {isUploading ? "Uploading..." : video ? "Change Video" : "Upload Video"}
          </button>

          <button
            className="btn btn-ai"
            onClick={runAiAutoEdit}
            disabled={!video || isAnalyzing}
          >
            <Sparkles size={14} />
            {isAnalyzing ? "AI Directing..." : "AI Auto-Edit"}
          </button>

          <select
            className="select"
            style={{ width: "auto", padding: "6px 10px" }}
            value={timeline.exportQuality || "4k"}
            onChange={(e) => setTimeline((p) => ({ ...p, exportQuality: e.target.value }))}
            title="Export Resolution"
          >
            <option value="4k">💎 4K Ultra HDR</option>
            <option value="1080p">🎬 1080p HD</option>
            <option value="720p">⚡ 720p Fast</option>
          </select>

          <button
            className="btn btn-primary"
            onClick={handleExport}
            disabled={!video || isExporting}
          >
            <Download size={14} />
            {isExporting
              ? exportProgress > 0
                ? `Rendering ${exportProgress}%...`
                : "Rendering Video..."
              : "Export Video"}
          </button>

          {exportResult?.exportUrl && (
            <a
              className="btn btn-gold"
              href={exportResult.exportUrl}
              download={exportResult.filename}
            >
              <Download size={14} />
              Download Ready!
            </a>
          )}
        </div>
      </header>

      {/* WORKSPACE */}
      <div className="workspace">
        {/* LEFT PANEL */}
        <aside className="panel">
          <div className="tabs">
            <button
              className={`tab-btn ${activeTab === "formats" ? "active" : ""}`}
              onClick={() => setActiveTab("formats")}
            >
              <Layers size={15} />
              Formats
            </button>
            <button
              className={`tab-btn ${activeTab === "text" ? "active" : ""}`}
              onClick={() => setActiveTab("text")}
            >
              <Type size={15} />
              114+ Text
            </button>
            <button
              className={`tab-btn ${activeTab === "sfx" ? "active" : ""}`}
              onClick={() => setActiveTab("sfx")}
            >
              <Music size={15} />
              60+ SFX
            </button>
            <button
              className={`tab-btn ${activeTab === "effects" ? "active" : ""}`}
              onClick={() => setActiveTab("effects")}
            >
              <Wand2 size={15} />
              Effects
            </button>
          </div>

          <div className="panel-body">
            {activeTab === "formats" && (
              <>
                <div className="section-title">One-Click Saved Formats</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {[...savedFormats, ...BUILTIN_FORMATS].map((fmt) => (
                    <button
                      key={fmt.id}
                      className={`preset-card ${activeFormatId === fmt.id ? "active" : ""}`}
                      onClick={() => applyFormatPreset(fmt)}
                    >
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{fmt.name}</div>
                      <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 3 }}>
                        {fmt.description}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="section-title" style={{ marginTop: 16 }}>
                  Save Current Style as Format
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    className="input"
                    placeholder="Format name (e.g. My Aura)"
                    value={newFormatName}
                    onChange={(e) => setNewFormatName(e.target.value)}
                  />
                  <button className="btn btn-primary" onClick={saveCurrentAsFormat}>
                    <Save size={14} />
                  </button>
                </div>

                <div className="section-title" style={{ marginTop: 16 }}>
                  Format Size
                </div>
                <div className="preset-card active">
                  <div style={{ fontWeight: 700, fontSize: 12.5 }}>📱 9:16 Vertical Shorts (Only)</div>
                  <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
                    YouTube Shorts · Reels · TikTok
                  </div>
                </div>
              </>
            )}

            {activeTab === "text" && (
              <>
                <input
                  className="input"
                  placeholder="Search 114+ text & font designs..."
                  value={textSearch}
                  onChange={(e) => setTextSearch(e.target.value)}
                  style={{ marginBottom: 8 }}
                />
                <select
                  className="select"
                  value={textCategory}
                  onChange={(e) => setTextCategory(e.target.value)}
                  style={{ marginBottom: 10 }}
                >
                  {textCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>

                <div className="section-title">Custom Colors & Position</div>
                <div className="card-grid-2" style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: 11 }}>
                    Primary
                    <input
                      type="color"
                      value={timeline.textStyle.primaryColor}
                      onChange={(e) =>
                        setTimeline((p) => ({
                          ...p,
                          textStyle: { ...p.textStyle, primaryColor: e.target.value }
                        }))
                      }
                      style={{ width: "100%", height: 28, background: "none", border: "none" }}
                    />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    Highlight 1
                    <input
                      type="color"
                      value={timeline.textStyle.highlightColor}
                      onChange={(e) =>
                        setTimeline((p) => ({
                          ...p,
                          textStyle: { ...p.textStyle, highlightColor: e.target.value }
                        }))
                      }
                      style={{ width: "100%", height: 28, background: "none", border: "none" }}
                    />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    Highlight 2
                    <input
                      type="color"
                      value={timeline.textStyle.secondaryColor}
                      onChange={(e) =>
                        setTimeline((p) => ({
                          ...p,
                          textStyle: { ...p.textStyle, secondaryColor: e.target.value }
                        }))
                      }
                      style={{ width: "100%", height: 28, background: "none", border: "none" }}
                    />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    Position
                    <select
                      className="select"
                      value={timeline.textStyle.position}
                      onChange={(e) =>
                        setTimeline((p) => ({
                          ...p,
                          textStyle: { ...p.textStyle, position: e.target.value }
                        }))
                      }
                    >
                      <option value="center">Center</option>
                      <option value="bottom">Bottom</option>
                      <option value="top">Top</option>
                    </select>
                  </label>
                </div>

                <div className="section-title">
                  Text Designs ({filteredTextStyles.length})
                </div>
                <div className="card-grid-2">
                  {filteredTextStyles.map((st) => (
                    <button
                      key={st.id}
                      className={`style-chip ${timeline.textStyle.id === st.id ? "active" : ""}`}
                      onClick={() => setTimeline((p) => ({ ...p, textStyle: { ...st } }))}
                    >
                      <div
                        style={{
                          fontFamily: st.fontFamily,
                          fontStyle: st.italic ? "italic" : "normal",
                          fontSize: 15,
                          fontWeight: 900,
                          color: st.primaryColor,
                          textShadow: `0 0 10px ${st.glowColor}`
                        }}
                      >
                        <span style={{ color: st.highlightColor }}>AURA</span> EDIT
                      </div>
                      <div style={{ fontSize: 10, color: "var(--muted)", marginTop: 4 }}>
                        {st.name}
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}

            {activeTab === "sfx" && (
              <>
                <input
                  className="input"
                  placeholder="Search 60+ sound effects..."
                  value={sfxSearch}
                  onChange={(e) => setSfxSearch(e.target.value)}
                  style={{ marginBottom: 8 }}
                />
                <select
                  className="select"
                  value={sfxCategory}
                  onChange={(e) => setSfxCategory(e.target.value)}
                  style={{ marginBottom: 10 }}
                >
                  {sfxCategories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>

                <div className="section-title">
                  Sound Effects ({filteredSfx.length})
                </div>
                {filteredSfx.map((s) => (
                  <div key={s.id} className="sfx-row">
                    <div>
                      <div style={{ fontWeight: 600 }}>{s.name}</div>
                      <div style={{ fontSize: 10, color: "var(--muted)" }}>
                        {s.category} · {s.duration}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className="btn"
                        style={{ padding: "5px 8px" }}
                        onClick={() => playSfxAudio(s.id)}
                        title="Preview SFX"
                      >
                        <Volume2 size={13} />
                      </button>
                      <button
                        className="btn btn-primary"
                        style={{ padding: "5px 8px" }}
                        onClick={() => addSfxAtPlayhead(s.id)}
                        title="Add at Playhead"
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {activeTab === "effects" && (
              <>
                <div className="section-title">Add Video Effect at Playhead</div>
                <div className="card-grid-2">
                  {VIDEO_EFFECT_TYPES.map((fx) => (
                    <button
                      key={fx.id}
                      className="preset-card"
                      onClick={() => addEffectAtPlayhead(fx.id)}
                    >
                      <div style={{ fontSize: 16 }}>{fx.icon}</div>
                      <div style={{ fontWeight: 700, fontSize: 12, marginTop: 3 }}>
                        + {fx.name}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="section-title" style={{ marginTop: 14 }}>
                  Color Grading LUTs
                </div>
                <div className="card-grid-2">
                  {COLOR_PRESETS.map((cp) => (
                    <button
                      key={cp.id}
                      className={`preset-card ${timeline.colorPreset === cp.id ? "active" : ""}`}
                      onClick={() => setTimeline((p) => ({ ...p, colorPreset: cp.id }))}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: 99,
                            background: cp.badge
                          }}
                        />
                        <span style={{ fontWeight: 700, fontSize: 11.5 }}>{cp.name}</span>
                      </div>
                    </button>
                  ))}
                </div>

                <div className="section-title" style={{ marginTop: 14 }}>
                  Speed & Beat Sync
                </div>
                <div className="card-grid-2" style={{ marginBottom: 8 }}>
                  {[0.75, 1, 1.25, 1.5].map((sp) => (
                    <button
                      key={sp}
                      className={`preset-card ${(timeline.speed || 1) === sp ? "active" : ""}`}
                      onClick={() => setTimeline((p) => ({ ...p, speed: sp }))}
                    >
                      <div style={{ fontWeight: 700, fontSize: 12 }}>{sp}x Speed</div>
                    </button>
                  ))}
                </div>
                <button
                  className="btn btn-gold"
                  style={{ width: "100%", justifyContent: "center", marginBottom: 10 }}
                  onClick={autoSyncBeats}
                  disabled={!video}
                >
                  ⚡ Auto-Sync Beats (FX + SFX)
                </button>

                <div className="section-title" style={{ marginTop: 14 }}>
                  Adjustments
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginBottom: 6 }}>
                  <input
                    type="checkbox"
                    checked={timeline.vignette}
                    onChange={(e) => setTimeline((p) => ({ ...p, vignette: e.target.checked }))}
                  />
                  Dark Vignette
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={timeline.sharpen}
                    onChange={(e) => setTimeline((p) => ({ ...p, sharpen: e.target.checked }))}
                  />
                  Crisp Aura Sharpen
                </label>
              </>
            )}
          </div>
        </aside>

        {/* CENTER STAGE */}
        <main
          className="stage"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleUpload(e.dataTransfer.files?.[0]);
          }}
        >
          <div className="video-frame" style={stageAspectStyle}>
            {video ? (
              <>
                <video
                  ref={videoRef}
                  src={video.url}
                  className="video-el"
                  style={{
                    filter: activeColorPreset.css,
                    transform: `${isZoom ? "scale(1.14)" : "scale(1)"} ${
                      isShake ? "translate(4px, -3px)" : ""
                    }`,
                    boxShadow: isRgb ? "inset 4px 0 0 rgba(255,0,0,0.45), inset -4px 0 0 rgba(0,255,255,0.45)" : "none"
                  }}
                  onTimeUpdate={(e) => setCurrentTime(e.target.currentTime)}
                  onPlay={() => setIsPlaying(true)}
                  onPause={() => setIsPlaying(false)}
                  onEnded={() => setIsPlaying(false)}
                />
                {timeline.vignette && <div className="vignette-overlay" />}
                {isFlash && <div className="flash-overlay" />}
                {renderStyledCaption(activeCaption)}
                {timeline.watermark?.trim() && (
                  <div className="watermark-overlay">{timeline.watermark}</div>
                )}
              </>
            ) : (
              <div
                style={{
                  textAlign: "center",
                  padding: 28,
                  color: "var(--muted)",
                  cursor: "pointer"
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <Film size={42} style={{ marginBottom: 10, color: "var(--accent)" }} />
                <div style={{ fontWeight: 700, color: "#fff", fontSize: 15 }}>
                  Upload or Drop Your Video
                </div>
                <div style={{ fontSize: 12, marginTop: 6 }}>
                  Click "AI Auto-Edit" or pick "🗿 Aura Edit" for instant viral hooks, zooms & SFX
                </div>
              </div>
            )}
          </div>

          <div className="transport-bar">
            <button
              className="btn btn-primary"
              style={{ borderRadius: 99, padding: "6px 14px" }}
              disabled={!video}
              onClick={() => {
                if (!videoRef.current) return;
                if (videoRef.current.paused) videoRef.current.play();
                else videoRef.current.pause();
              }}
            >
              {isPlaying ? <Pause size={14} /> : <Play size={14} />}
              {isPlaying ? "Pause" : "Play"}
            </button>

            <input
              type="range"
              min={0}
              max={duration}
              step={0.05}
              value={currentTime}
              disabled={!video}
              onChange={(e) => {
                const t = parseFloat(e.target.value);
                setCurrentTime(t);
                if (videoRef.current) videoRef.current.currentTime = t;
              }}
              style={{ width: 200, accentColor: "#ff2a4b" }}
            />
            <span style={{ fontSize: 12, fontFamily: "monospace" }}>
              {currentTime.toFixed(1)}s / {duration.toFixed(1)}s
            </span>
          </div>
        </main>

        {/* RIGHT PANEL: AI DIRECTOR & CAPTION INSPECTOR */}
        <aside className="panel panel-right">
          <div className="panel-body">
            <div className="section-title">Gemini AI Auto-Director</div>
            <input
              type="password"
              className="input"
              placeholder="Gemini API Key (Auto-Configured)"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              style={{ marginBottom: 6 }}
            />
            <select
              className="select"
              value={aiModel}
              onChange={(e) => setAiModel(e.target.value)}
              style={{ marginBottom: 6 }}
            >
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Default · 500 RPD)</option>
              <option value="gemini-3.5-flash">gemini-3.5-flash</option>
              <option value="gemini-3.6-flash">gemini-3.6-flash</option>
              <option value="gemini-2.5-flash">gemini-2.5-flash</option>
            </select>
            <input
              className="input"
              placeholder="AI instruction (e.g. Aura hook + bass drops)"
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              style={{ marginBottom: 8 }}
            />
            <button
              className="btn btn-ai"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={runAiAutoEdit}
              disabled={!video || isAnalyzing}
            >
              <Sparkles size={14} />
              {isAnalyzing ? "Generating Edit Plan..." : "Run AI Auto-Edit"}
            </button>
            {aiStatus && (
              <div style={{ fontSize: 11, color: "#c4b5fd", marginTop: 6 }}>{aiStatus}</div>
            )}

            <div className="section-title" style={{ marginTop: 14 }}>
              Watermark / @Handle
            </div>
            <input
              className="input"
              placeholder="@YOURHANDLE (optional)"
              value={timeline.watermark || ""}
              onChange={(e) => setTimeline((p) => ({ ...p, watermark: e.target.value }))}
            />

            <div className="section-title" style={{ marginTop: 14 }}>
              Viral Hook (Opening)
            </div>
            <input
              className="input"
              value={timeline.hook.text}
              onChange={(e) =>
                setTimeline((p) => ({ ...p, hook: { ...p.hook, text: e.target.value } }))
              }
              style={{ marginBottom: 6 }}
            />
            <input
              className="input"
              placeholder="Highlight words (comma separated)"
              value={(timeline.hook.highlightWords || []).join(", ")}
              onChange={(e) =>
                setTimeline((p) => ({
                  ...p,
                  hook: {
                    ...p.hook,
                    highlightWords: e.target.value
                      .split(",")
                      .map((w) => w.trim())
                      .filter(Boolean)
                  }
                }))
              }
            />

            <div
              className="section-title"
              style={{ marginTop: 16, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}
            >
              <span>Pop-Up Subtitles ({timeline.captions.length})</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  className="btn"
                  style={{ padding: "3px 6px", fontSize: 10 }}
                  onClick={() =>
                    setTimeline((p) => ({
                      ...p,
                      captions: p.captions.map((c) => ({
                        ...c,
                        start: Math.max(0, Number((c.start - 0.15).toFixed(2))),
                        end: Math.max(0.2, Number((c.end - 0.15).toFixed(2)))
                      }))
                    }))
                  }
                  title="Shift all subtitles 0.15s earlier"
                >
                  -0.15s
                </button>
                <button
                  className="btn"
                  style={{ padding: "3px 6px", fontSize: 10 }}
                  onClick={() =>
                    setTimeline((p) => ({
                      ...p,
                      captions: p.captions.map((c) => ({
                        ...c,
                        start: Number((c.start + 0.15).toFixed(2)),
                        end: Number((c.end + 0.15).toFixed(2))
                      }))
                    }))
                  }
                  title="Shift all subtitles 0.15s later"
                >
                  +0.15s
                </button>
                <button
                  className="btn btn-ai"
                  style={{ padding: "3px 8px", fontSize: 11 }}
                  onClick={runAiAutoEdit}
                  disabled={!video || isAnalyzing}
                  title="Auto-transcribe speech into pop-up subtitles using Gemini 3.5 Flash Lite"
                >
                  <Sparkles size={11} /> Auto Sub
                </button>
                <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={addCaptionAtPlayhead}>
                  <Plus size={12} /> Add
                </button>
              </div>
            </div>
            {timeline.captions.map((c, idx) => (
              <div key={c.id} className="sfx-row" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
                <div style={{ display: "flex", gap: 4 }}>
                  <input
                    className="input"
                    value={c.text}
                    onChange={(e) => {
                      const next = [...timeline.captions];
                      next[idx] = { ...c, text: e.target.value };
                      setTimeline((p) => ({ ...p, captions: next }));
                    }}
                  />
                  <button
                    className="btn"
                    style={{ padding: "4px 6px" }}
                    onClick={() =>
                      setTimeline((p) => ({
                        ...p,
                        captions: p.captions.filter((x) => x.id !== c.id)
                      }))
                    }
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                <div style={{ fontSize: 10, color: "var(--muted)" }}>
                  {c.start}s – {c.end}s
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>

      {/* TIMELINE DOCK */}
      <footer className="timeline-dock">
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--muted)" }}>
          <span>Timeline · Click bar to seek · Click clip to delete · Shortcuts: Space / Z / F</span>
          <span>
            {timeline.segments?.length || 1} Clips · {timeline.effects.length} Effects · {timeline.sfx.length} SFX · {timeline.captions.length + 1} Captions
          </span>
        </div>

        {/* Track 0: Auto-Cut & Joined Clips */}
        {timeline.segments?.length > 0 && (
          <div className="timeline-track" onClick={seekOnTimeline}>
            <span className="track-label">CLIPS</span>
            <div
              className="playhead-line"
              style={{ left: `${(currentTime / duration) * 100}%` }}
            />
            {timeline.segments.map((seg, i) => (
              <div
                key={i}
                className="track-clip"
                style={{
                  left: `${(seg.start / duration) * 100}%`,
                  width: `${Math.max(3, ((seg.end - seg.start) / duration) * 100)}%`,
                  background: "#059669"
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  setTimeline((p) => ({
                    ...p,
                    segments: p.segments.filter((_, idx) => idx !== i)
                  }));
                }}
                title={`Clip ${i + 1}: ${seg.start}s–${seg.end}s (Click to remove)`}
              >
                ✂️ Clip {i + 1} ({(seg.end - seg.start).toFixed(1)}s)
              </div>
            ))}
          </div>
        )}

        {/* Track 1: Captions */}
        <div className="timeline-track" onClick={seekOnTimeline}>
          <span className="track-label">TEXT</span>
          <div
            className="playhead-line"
            style={{ left: `${(currentTime / duration) * 100}%` }}
          />
          {timeline.hook?.text && (
            <div
              className="track-clip"
              style={{
                left: `${(timeline.hook.start / duration) * 100}%`,
                width: `${Math.max(4, ((timeline.hook.end - timeline.hook.start) / duration) * 100)}%`,
                background: "#dc2626"
              }}
            >
              HOOK: {timeline.hook.text}
            </div>
          )}
          {timeline.captions.map((c) => (
            <div
              key={c.id}
              className="track-clip"
              style={{
                left: `${(c.start / duration) * 100}%`,
                width: `${Math.max(4, ((c.end - c.start) / duration) * 100)}%`,
                background: "#d97706"
              }}
              onClick={() =>
                setTimeline((p) => ({
                  ...p,
                  captions: p.captions.filter((x) => x.id !== c.id)
                }))
              }
            >
              {c.text}
            </div>
          ))}
        </div>

        {/* Track 2: Video Effects */}
        <div className="timeline-track" onClick={seekOnTimeline}>
          <span className="track-label">FX</span>
          <div
            className="playhead-line"
            style={{ left: `${(currentTime / duration) * 100}%` }}
          />
          {timeline.effects.map((fx) => (
            <div
              key={fx.id}
              className="track-clip"
              style={{
                left: `${(fx.start / duration) * 100}%`,
                width: `${Math.max(3, ((fx.end - fx.start) / duration) * 100)}%`,
                background: "#7c3aed"
              }}
              onClick={() =>
                setTimeline((p) => ({
                  ...p,
                  effects: p.effects.filter((x) => x.id !== fx.id)
                }))
              }
            >
              {fx.type}
            </div>
          ))}
        </div>

        {/* Track 3: Sound Effects */}
        <div className="timeline-track" onClick={seekOnTimeline}>
          <span className="track-label">SFX</span>
          <div
            className="playhead-line"
            style={{ left: `${(currentTime / duration) * 100}%` }}
          />
          {timeline.sfx.map((s) => (
            <div
              key={s.id}
              className="track-clip"
              style={{
                left: `${(s.time / duration) * 100}%`,
                width: "6%",
                background: "#0284c7"
              }}
              onClick={() =>
                setTimeline((p) => ({
                  ...p,
                  sfx: p.sfx.filter((x) => x.id !== s.id)
                }))
              }
            >
              🔊 {s.sfxId}
            </div>
          ))}
        </div>
      </footer>

      {exportResult?.exportUrl && (
        <div className="export-modal-backdrop" onClick={() => setExportResult(null)}>
          <div className="export-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <span style={{ fontWeight: 800, fontSize: 15 }}>🎬 Exported Video Ready!</span>
              <button className="btn" onClick={() => setExportResult(null)}>Close</button>
            </div>
            <video
              controls
              autoPlay
              src={exportResult.exportUrl}
              style={{ width: "100%", maxHeight: 360, borderRadius: 10, background: "#000" }}
            />
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <a
                className="btn btn-primary"
                style={{ flex: 1, justifyContent: "center", textDecoration: "none" }}
                href={exportResult.exportUrl}
                download={exportResult.filename}
              >
                <Download size={14} />
                Download MP4 ({exportResult.filename})
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
