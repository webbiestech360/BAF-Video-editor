import math
import os
import random
import struct
import wave

SR = 22050
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "public", "bgm")
os.makedirs(OUT_DIR, exist_ok=True)


def write_wav(filename, samples):
    path = os.path.join(OUT_DIR, f"{filename}.wav")
    peak = max((abs(s) for s in samples), default=1.0)
    scale = 0.85 / peak if peak > 0.85 else 1.0
    with wave.open(path, "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        buf = bytearray()
        for s in samples:
            v = max(-1.0, min(1.0, s * scale))
            buf.extend(struct.pack("<h", int(v * 32767)))
        wf.writeframes(bytes(buf))


def midi_to_hz(m):
    return 440.0 * (2.0 ** ((m - 69) / 12.0))


def synth_loop(
    bpm,
    bars,
    root_midi,
    scale_intervals,
    chord_prog,
    style="phonk",
    seed=0,
):
    rng = random.Random(seed)
    beat_dur = 60.0 / bpm
    total_beats = bars * 4
    dur = total_beats * beat_dur
    n_samples = int(SR * dur)
    out = [0.0] * n_samples

    steps_per_beat = 4  # 16th notes
    total_steps = total_beats * steps_per_beat
    step_samples = int(SR * (beat_dur / steps_per_beat))

    # Build melody pattern
    mel_notes = []
    for s in range(total_steps):
        if style == "phonk":
            play = s % 2 == 0 and rng.random() < 0.72
        elif style in ("sad", "lofi"):
            play = s % 4 == 0 or (s % 4 == 2 and rng.random() < 0.4)
        else:
            play = s % 2 == 0 and rng.random() < 0.65
        if play:
            deg = rng.choice(scale_intervals)
            octv = 12 if style in ("phonk", "hyperpop", "synthwave") else 0
            mel_notes.append(root_midi + 12 + octv + deg)
        else:
            mel_notes.append(None)

    # Render step-by-step
    for step in range(total_steps):
        start = step * step_samples
        if start >= n_samples:
            break
        bar_idx = (step // (steps_per_beat * 4)) % len(chord_prog)
        chord_root = root_midi + chord_prog[bar_idx]

        # 1. Kick on 0, 6, 8, 10 (or 4-on-floor)
        step_in_bar = step % 16
        has_kick = (
            step_in_bar in (0, 8)
            or (style in ("phonk", "trap", "desi") and step_in_bar in (6, 14) and rng.random() < 0.6)
            or (style in ("synthwave", "hyperpop") and step_in_bar in (0, 4, 8, 12))
            or (style == "afro" and step_in_bar in (0, 3, 6, 10, 12))
        )
        if has_kick and style != "sad":
            k_len = min(int(SR * 0.22), n_samples - start)
            phase = 0.0
            for i in range(k_len):
                t = i / SR
                f = 42.0 + 95.0 * math.exp(-t * 28.0)
                phase += 2 * math.pi * f / SR
                amp = math.exp(-t * 11.0)
                val = math.tanh(1.8 * math.sin(phase)) * amp * 0.65
                out[start + i] += val

        # 2. Snare / Clap on 4 and 12
        if step_in_bar in (4, 12) and style != "sad":
            s_len = min(int(SR * 0.14), n_samples - start)
            for i in range(s_len):
                t = i / SR
                nz = rng.uniform(-1, 1) * math.exp(-t * 24.0) * 0.35
                body = math.sin(2 * math.pi * 190 * t) * math.exp(-t * 28.0) * 0.2
                out[start + i] += nz + body

        # 3. Hi-hat
        has_hat = (step % 2 == 0) or (style == "trap" and rng.random() < 0.5)
        if has_hat and style not in ("sad",):
            h_len = min(int(SR * 0.045), n_samples - start)
            for i in range(h_len):
                t = i / SR
                out[start + i] += rng.uniform(-1, 1) * math.exp(-t * 75.0) * 0.14

        # 4. 808 / Bassline
        if step_in_bar in (0, 6, 8, 12) or (style == "synthwave" and step % 2 == 0):
            b_hz = midi_to_hz(chord_root - 12)
            b_len = min(int(SR * (beat_dur * 0.9)), n_samples - start)
            for i in range(b_len):
                t = i / SR
                raw = math.sin(2 * math.pi * b_hz * t)
                if style in ("phonk", "trap", "hyperpop"):
                    raw = math.tanh(2.2 * raw)
                out[start + i] += raw * math.exp(-t * 4.5) * 0.38

        # 5. Pad / Chords on bar start
        if step_in_bar == 0:
            c_len = min(int(SR * beat_dur * 3.8), n_samples - start)
            freqs = [midi_to_hz(chord_root), midi_to_hz(chord_root + 3), midi_to_hz(chord_root + 7)]
            for i in range(c_len):
                t = i / SR
                env = min(1.0, t / 0.15) * math.exp(-t * (0.9 if style in ("sad", "lofi") else 1.8))
                pad = sum(math.sin(2 * math.pi * f * t) for f in freqs) / 3.0
                out[start + i] += pad * env * (0.35 if style in ("sad", "lofi") else 0.2)

        # 6. Lead / Cowbell / Pluck Melody
        note = mel_notes[step]
        if note is not None:
            m_hz = midi_to_hz(note)
            m_len = min(int(SR * (0.38 if style in ("sad", "lofi") else 0.22)), n_samples - start)
            for i in range(m_len):
                t = i / SR
                if style == "phonk":
                    # Iconic phonk cowbell FM tone
                    tone = math.sin(2 * math.pi * m_hz * t) + 0.5 * math.sin(2 * math.pi * m_hz * 1.48 * t)
                    tone = math.tanh(1.5 * tone)
                elif style in ("synthwave", "hyperpop"):
                    tone = 2.0 * ((m_hz * t) % 1.0) - 1.0  # saw
                    tone *= 0.6
                else:
                    tone = math.sin(2 * math.pi * m_hz * t) + 0.25 * math.sin(4 * math.pi * m_hz * t)
                env = min(1.0, t / 0.008) * math.exp(-t * (6.0 if style in ("sad", "lofi") else 11.0))
                out[start + i] += tone * env * 0.26

    return out


GENRES = [
    ("phonk", 130, 145, [0, 3, 5, 7, 10], [0, -2, -4, -5], [
        "Sigma Aura Phonk", "Metamorphosis Drift", "Brazil Phonk 808", "Dark Cowbell Run",
        "Midnight Tokyo Drift", "Shadow Aura Loop", "Neon Bass Phonk", "Speed Demon 808",
        "Overdrive Phonk", "GigaChad Bass", "Cold Blooded Phonk", "Rave Phonk Drop"
    ]),
    ("afro", 104, 118, [0, 2, 4, 7, 9], [0, 5, 7, 5], [
        "Lagos Sunset Groove", "Amapiano Log Drum", "Tropical Bounce", "Afro Vibe 108",
        "Golden Hour Afro", "Summer Heat Beat", "Dancehall Sway", "Midnight Afro",
        "Velvet Groove", "Island Pulse", "Afro Trap Beat", "Smooth Percussion"
    ]),
    ("trap", 136, 150, [0, 1, 3, 5, 7, 8], [0, 0, -4, -5], [
        "UK Drill 808", "Gym PR Trap", "Beast Mode Beat", "Street Anthem",
        "Hard 808 Glide", "Hustle Mode", "No Mercy Trap", "Dark Alley Drill",
        "Champion Walkout", "Adrenaline Rush", "Flex Season", "Boss Entry"
    ]),
    ("synthwave", 112, 128, [0, 2, 3, 7, 8, 10], [0, -4, -2, -5], [
        "Nightcall Synth", "Neon Highway", "Blade Runner Pulse", "Cyber City 2099",
        "Retro Arcade Drive", "Laser Grid", "Outrun Turbo", "Chrome Horizon",
        "Electric Dreams", "Dark Synth Bass", "Future Nostalgia", "Midnight Drive 84"
    ]),
    ("sad", 76, 92, [0, 2, 3, 5, 7, 8, 10], [0, -4, 3, -2], [
        "Interstellar Piano", "Sad Violin Drift", "Heartbreak Lo-Fi", "Rainy Window Keys",
        "Emotional Rise", "Cinematic Strings", "Alone At Night", "Nostalgia Tape",
        "Deep Reflection", "Broken Melody", "Moonlight Piano", "Storytime Ambient"
    ]),
    ("lofi", 78, 90, [0, 2, 4, 7, 9], [0, 5, 3, 7], [
        "Coffee Shop Study", "Tokyo Rain Lo-Fi", "Warm Vinyl Chill", "Late Night Drive",
        "Peach Sunset", "Cozy Bedroom Beat", "Dreamy Rhodes", "Soft Tape Hiss",
        "Chillhop Clouds", "Morning Matcha", "Aesthetic Vlog", "Slow Sunday"
    ]),
    ("hyperpop", 148, 168, [0, 2, 4, 7, 9, 11], [0, 7, 9, 5], [
        "Glitchcore Rush", "Montage 160BPM", "Speedrun Energy", "Pixel Party",
        "Anime Op Energy", "Neon Bounce", "Cyber Pop", "Arcade Fever",
        "Turbo Dash", "Hyper Bass", "Electro Jump", "Victory Lap"
    ]),
    ("motivational", 96, 114, [0, 2, 3, 5, 7, 10], [0, -2, 3, 5], [
        "Billionaire Mindset", "Luxury Penthouse", "Old Money Strings", "Success Story",
        "Gym Motivation", "Rise And Grind", "Alpha Focus", "Empire State",
        "Rolex Tick Beat", "Unstoppable", "Peak Performance", "Legacy Theme"
    ]),
    ("desi", 122, 140, [0, 1, 4, 5, 7, 8, 10], [0, 1, 0, -2], [
        "Desi Trap Dhol", "Punjabi 808 Bounce", "Sufi Ambient Drone", "Lahore Night Drive",
        "Bollywood Drill", "Tabla Trap Fusion", "Monsoon Lo-Fi", "Royal Darbar Bass",
        "Desi Phonk Remix", "Midnight Qawwali Pad", "Bhangra Sub Hit", "Karachi Neon"
    ]),
]


def main():
    count = 0
    for g_idx, (style, bpm_lo, bpm_hi, scale, prog, titles) in enumerate(GENRES):
        for t_idx, title in enumerate(titles):
            slug = title.lower().replace(" ", "_")
            bpm = bpm_lo + ((t_idx * 3) % max(1, bpm_hi - bpm_lo + 1))
            root = 45 + ((g_idx * 3 + t_idx) % 12)
            samples = synth_loop(
                bpm=bpm,
                bars=4,
                root_midi=root,
                scale_intervals=scale,
                chord_prog=prog,
                style=style,
                seed=g_idx * 100 + t_idx + 1,
            )
            write_wav(slug, samples)
            count += 1
    print(f"Generated {count} viral BG music tracks in {OUT_DIR}")


if __name__ == "__main__":
    main()
