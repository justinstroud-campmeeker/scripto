"""Placeholder dialogue audio: a quiet murmur as long as the line. Pure Python (stdlib only).

Each character gets their own pitch, and the volume pulses at about syllable rate, so
scrubbing the sequence you can hear who is talking and for how long.
"""

import math
import os
import struct
import wave

SAMPLE_RATE = 22050
VOLUME = 0.12  # quiet: it's a guide track


def pitch_for(index):
    """A different pitch for each character, from a pleasant-ish set (Hz)."""
    notes = [196.0, 247.0, 165.0, 294.0, 220.0, 131.0, 262.0, 185.0]
    return notes[index % len(notes)]


def write_placeholder(path, seconds, pitch=220.0, rate=SAMPLE_RATE):
    """Write a mono 16-bit WAV of exactly `seconds` (rounded to the sample)."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    total = max(1, int(round(seconds * rate)))
    fade = min(int(0.03 * rate), total // 2)
    frames = bytearray()
    for i in range(total):
        t = i / rate
        # Syllable-ish pulse, 4.5 Hz, never fully silent.
        pulse = 0.55 + 0.45 * math.sin(2 * math.pi * 4.5 * t) ** 2
        env = 1.0
        if i < fade:
            env = i / fade
        elif i >= total - fade:
            env = (total - 1 - i) / fade
        v = math.sin(2 * math.pi * pitch * t) + 0.3 * math.sin(2 * math.pi * pitch * 2 * t)
        sample = int(max(-1.0, min(1.0, v * VOLUME * pulse * env)) * 32767)
        frames += struct.pack("<h", sample)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(frames))
    return total / rate
