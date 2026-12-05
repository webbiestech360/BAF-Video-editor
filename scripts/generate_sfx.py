import math
import os
import random
import struct
import wave

SAMPLE_RATE = 44100
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "public", "sfx")
os.makedirs(OUT_DIR, exist_ok=True)


def write_wav(filename, samples):
    path = os.path.join(OUT_DIR, f"{filename}.wav")
    peak = max((abs(s) for s in samples), default=1.0)
    scale = 0.9 / peak if peak > 0.9 else 1.0
    with wave.open(path, "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for s in samples:
            val = max(-1.0, min(1.0, s * scale))
            frames.extend(struct.pack("<h", int(val * 32767)))
        wf.writeframes(bytes(frames))


def env_exp(t, decay):
    return math.exp(-t * decay)


def env_ad(t, attack, dur):
    if t < attack:
        return t / max(attack, 1e-6)
    return max(0.0, 1.0 - (t - attack) / max(dur - attack, 1e-6))


def gen_sweep(dur, f0, f1, decay=4.0, wave_fn=math.sin, noise=0.0):
    n = int(SAMPLE_RATE * dur)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        prog = t / dur
        freq = f0 + (f1 - f0) * prog
        phase += 2 * math.pi * freq / SAMPLE_RATE
        val = wave_fn(phase)
        if noise:
            val = val * (1 - noise) + (random.uniform(-1, 1)) * noise
        out.append(val * env_exp(t, decay) * min(1.0, t / 0.008))
    return out


def gen_noise_burst(dur, attack=0.02, lp_alpha=0.2, decay=5.0, pitch_mod=0.0):
    n = int(SAMPLE_RATE * dur)
    out = []
    prev = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        raw = random.uniform(-1, 1)
        alpha = lp_alpha
        if pitch_mod:
            alpha = max(0.02, min(0.95, lp_alpha + pitch_mod * (t / dur)))
        prev = prev + alpha * (raw - prev)
        amp = env_ad(t, attack, dur) * env_exp(t, decay)
        out.append(prev * amp)
    return out


def gen_tone(dur, freqs, decay=6.0, attack=0.005, fm_depth=0.0, fm_freq=20.0):
    n = int(SAMPLE_RATE * dur)
    out = []
    for i in range(n):
        t = i / SAMPLE_RATE
        mod = fm_depth * math.sin(2 * math.pi * fm_freq * t) if fm_depth else 0.0
        val = sum(math.sin(2 * math.pi * f * t + mod) for f in freqs) / len(freqs)
        amp = min(1.0, t / max(attack, 1e-4)) * env_exp(t, decay)
        out.append(val * amp)
    return out


def gen_glitch(dur, steps=12):
    n = int(SAMPLE_RATE * dur)
    out = []
    step_len = max(1, n // steps)
    freq = 220
    for i in range(n):
        if i % step_len == 0:
            freq = random.choice([110, 180, 320, 540, 880, 1400, 2400])
        t = i / SAMPLE_RATE
        sq = 1.0 if math.sin(2 * math.pi * freq * t) >= 0 else -1.0
        if random.random() < 0.15:
            sq = random.uniform(-1, 1)
        out.append(sq * env_exp(t, 4.0) * 0.7)
    return out


def gen_riser(dur, f0=80, f1=1200, noise=0.25):
    n = int(SAMPLE_RATE * dur)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        prog = (t / dur) ** 1.7
        freq = f0 + (f1 - f0) * prog
        phase += 2 * math.pi * freq / SAMPLE_RATE
        tone = math.sin(phase) + 0.3 * math.sin(2 * phase)
        nz = random.uniform(-1, 1) * noise
        amp = (t / dur) ** 1.3
        if t > dur - 0.03:
            amp *= (dur - t) / 0.03
        out.append((tone * (1 - noise) + nz) * amp * 0.8)
    return out


def mix_layers(*layers):
    max_len = max(len(l) for l in layers)
    out = [0.0] * max_len
    for l in layers:
        for i, v in enumerate(l):
            out[i] += v
    return out


def main():
    random.seed(42)
    sfx_defs = {
        # 1. Impacts & Bass Drops (10)
        "vine_boom": lambda: mix_layers(gen_sweep(1.1, 110, 34, decay=3.2), gen_noise_burst(0.25, 0.005, 0.35, 14.0)),
        "sub_drop": lambda: gen_sweep(1.4, 95, 28, decay=2.2),
        "phonk_bass_hit": lambda: mix_layers(gen_sweep(0.7, 130, 42, decay=4.5, wave_fn=lambda p: math.tanh(2.5 * math.sin(p))), gen_tone(0.15, [60, 120], 18)),
        "heavy_slam": lambda: mix_layers(gen_sweep(0.55, 160, 38, decay=6.0), gen_noise_burst(0.4, 0.003, 0.5, 9.0)),
        "punch_impact": lambda: mix_layers(gen_sweep(0.25, 220, 55, decay=12.0), gen_noise_burst(0.18, 0.002, 0.65, 18.0)),
        "deep_thud": lambda: gen_sweep(0.45, 120, 40, decay=8.0),
        "aura_drop": lambda: mix_layers(gen_sweep(1.6, 140, 32, decay=2.0), gen_tone(1.4, [110, 165, 220], decay=2.5, attack=0.04)),
        "metal_clang": lambda: gen_tone(0.9, [420, 683, 1051, 1590, 2140], decay=4.5, fm_depth=2.0, fm_freq=95),
        "chest_thump": lambda: gen_sweep(0.3, 100, 48, decay=11.0),
        "cinematic_boom": lambda: mix_layers(gen_sweep(1.8, 90, 26, decay=1.8), gen_noise_burst(1.0, 0.01, 0.25, 3.5)),

        # 2. Whooshes & Transitions (10)
        "fast_whoosh": lambda: gen_noise_burst(0.35, 0.12, 0.45, 7.0, pitch_mod=0.35),
        "deep_swoosh": lambda: gen_noise_burst(0.6, 0.22, 0.18, 4.5, pitch_mod=0.25),
        "whip_pan": lambda: mix_layers(gen_noise_burst(0.22, 0.05, 0.7, 11.0), gen_sweep(0.2, 600, 180, decay=10.0)),
        "air_swipe": lambda: gen_noise_burst(0.28, 0.08, 0.55, 9.0),
        "reverse_whoosh": lambda: list(reversed(gen_noise_burst(0.5, 0.02, 0.4, 5.0))),
        "glitch_swipe": lambda: mix_layers(gen_noise_burst(0.25, 0.04, 0.6, 9.0), gen_glitch(0.22, 8)),
        "wind_gust": lambda: gen_noise_burst(0.9, 0.35, 0.15, 2.8),
        "spin_whoosh": lambda: mix_layers(gen_noise_burst(0.45, 0.15, 0.5, 5.0), gen_sweep(0.45, 300, 750, decay=5.0)),
        "laser_whoosh": lambda: gen_sweep(0.32, 1600, 180, decay=8.0, noise=0.15),
        "paper_flip": lambda: gen_noise_burst(0.16, 0.02, 0.85, 16.0),

        # 3. Glitch & Tech (10)
        "digital_glitch": lambda: gen_glitch(0.35, 14),
        "static_burst": lambda: gen_noise_burst(0.25, 0.005, 0.95, 10.0),
        "error_buzz": lambda: gen_tone(0.35, [150, 156, 300], decay=5.0, fm_depth=1.5, fm_freq=35),
        "data_blip": lambda: gen_sweep(0.12, 900, 1800, decay=18.0),
        "cyberpunk_zap": lambda: gen_sweep(0.28, 2200, 110, decay=9.0, wave_fn=lambda p: 1.0 if math.sin(p) > 0 else -1.0),
        "tv_turn_off": lambda: gen_sweep(0.35, 3200, 80, decay=7.5),
        "vhs_rewind": lambda: gen_glitch(0.55, 24),
        "matrix_ping": lambda: gen_tone(0.6, [1320, 2640], decay=6.5),
        "bitcrush_hit": lambda: mix_layers(gen_glitch(0.18, 6), gen_sweep(0.25, 180, 45, decay=10.0)),
        "power_down": lambda: gen_sweep(0.85, 700, 45, decay=3.0),

        # 4. Risers & Tension (10)
        "short_riser": lambda: gen_riser(1.0, 90, 1400, 0.25),
        "phonk_riser": lambda: gen_riser(1.4, 70, 950, 0.35),
        "tension_sweep": lambda: gen_riser(1.6, 120, 2200, 0.45),
        "heartbeat": lambda: mix_layers(gen_sweep(0.18, 80, 38, decay=12.0), [0.0] * int(0.22 * SAMPLE_RATE) + gen_sweep(0.18, 72, 35, decay=12.0)),
        "clock_tick": lambda: gen_noise_burst(0.06, 0.001, 0.9, 45.0),
        "siren_pulse": lambda: gen_sweep(0.7, 520, 980, decay=2.5),
        "white_noise_swell": lambda: list(reversed(gen_noise_burst(1.1, 0.02, 0.65, 2.5))),
        "pitch_up": lambda: gen_riser(0.65, 220, 1760, 0.1),
        "suspense_hum": lambda: gen_tone(1.5, [55, 56.5, 110], decay=1.4, attack=0.2),
        "alarm_ping": lambda: gen_tone(0.4, [880, 1760], decay=7.0),

        # 5. UI & Pop / Captions (10)
        "pop_bubble": lambda: gen_sweep(0.11, 320, 920, decay=22.0),
        "crisp_click": lambda: gen_noise_burst(0.04, 0.001, 0.92, 60.0),
        "bell_ding": lambda: gen_tone(0.9, [1046.5, 2093, 3136], decay=5.0),
        "cash_register": lambda: mix_layers(gen_tone(0.5, [2200, 3300], decay=7.0), [0.0] * int(0.08 * SAMPLE_RATE) + gen_tone(0.6, [2637, 3951], decay=5.0)),
        "coin_collect": lambda: gen_tone(0.35, [987.7, 1318.5], decay=9.0),
        "notification": lambda: gen_tone(0.45, [587.3, 880, 1174.6], decay=7.0),
        "typewriter_key": lambda: mix_layers(gen_noise_burst(0.04, 0.001, 0.85, 55.0), gen_tone(0.04, [420], decay=50.0)),
        "camera_shutter": lambda: mix_layers(gen_noise_burst(0.07, 0.002, 0.9, 35.0), [0.0] * int(0.07 * SAMPLE_RATE) + gen_noise_burst(0.06, 0.002, 0.8, 40.0)),
        "record_scratch": lambda: gen_sweep(0.28, 1200, 240, decay=8.0, noise=0.4),
        "sparkle_chime": lambda: gen_tone(0.8, [1567.9, 2093, 2637, 3135.9], decay=5.5),

        # 6. Meme & Viral (10)
        "airhorn": lambda: gen_tone(0.75, [370, 466, 554, 740], decay=2.2, fm_depth=0.4, fm_freq=18),
        "bruh_sub": lambda: gen_sweep(0.6, 150, 52, decay=4.5),
        "dramatic_chord": lambda: gen_tone(1.4, [130.8, 155.5, 196.0, 261.6], decay=2.0, attack=0.02),
        "thunder_crack": lambda: mix_layers(gen_noise_burst(1.5, 0.005, 0.35, 2.2), gen_sweep(0.6, 120, 32, decay=4.0)),
        "sword_slash": lambda: mix_layers(gen_noise_burst(0.25, 0.01, 0.8, 10.0), gen_tone(0.35, [1450, 2890], decay=9.0)),
        "fire_burst": lambda: gen_noise_burst(0.65, 0.02, 0.45, 4.5),
        "crowd_gasp": lambda: gen_noise_burst(0.7, 0.12, 0.6, 3.8),
        "whistle": lambda: gen_sweep(0.45, 1850, 2400, decay=4.0),
        "glass_shatter": lambda: mix_layers(gen_noise_burst(0.45, 0.002, 0.95, 7.0), gen_tone(0.4, [3100, 4200, 5300], decay=10.0)),
        "victory_fanfare": lambda: gen_tone(1.1, [523.2, 659.2, 783.9, 1046.5], decay=2.6, attack=0.01),
    }

    for name, fn in sfx_defs.items():
        write_wav(name, fn())
    print(f"Generated {len(sfx_defs)} SFX files in {OUT_DIR}")


if __name__ == "__main__":
    main()
