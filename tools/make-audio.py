#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
飞行棋音频素材生成器（纯 Python，无第三方依赖）

  python3 tools/make-audio.py

产出：
  minigame/audio/bgm.wav   欢快循环 BGM（16 小节 / 140BPM），随后转成 bgm.m4a
  minigame/audio/*.wav     6 个短音效（掷骰 / 走子 / 起飞 / 击落 / 胜利 / 点击）

设计要点：
  * BGM 用「环形缓冲」写入，超出结尾的余音回绕到开头，循环点无断层、无爆音
  * 音效保留原生 WAV（AAC 有编码前置延迟，会削掉打击瞬态）
  * 全部素材由代码生成，无版权风险，改风格只需改下面的参数
"""

import math
import os
import random
import struct
import subprocess
import wave

SR_BGM = 24000          # BGM 用它自己的一套参数：循环长，靠降采样率把体积压回包体预算内
SR_SFX = 32000          # 音效 32k 足够，体积减半
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'minigame', 'audio')

random.seed(20261125)


# ---------------------------------------------------------------- 基础工具

def midi(n):
    """MIDI 音高 → 频率"""
    return 440.0 * (2.0 ** ((n - 69) / 12.0))


def w_sine(t, f, ph=0.0):
    return math.sin(2 * math.pi * f * t + ph)


def w_tri(t, f):
    p = (t * f) % 1.0
    return 4.0 * abs(p - 0.5) - 1.0


def w_sq(t, f, duty=0.5):
    return 1.0 if ((t * f) % 1.0) < duty else -1.0


def w_saw(t, f):
    return 2.0 * ((t * f) % 1.0) - 1.0


def env_pluck(t, dur, attack=0.004, decay=0.09, sus=0.32, release=0.09):
    """拨弦/木琴式包络：快起、快落、短暂保持"""
    if t < attack:
        return t / attack
    t2 = t - attack
    if t2 < decay:
        return 1.0 - (1.0 - sus) * (t2 / decay)
    if t < dur - release:
        return sus
    return sus * max(0.0, (dur - t) / release)


def env_pad(t, dur, attack=0.03, release=0.10):
    a = min(1.0, t / attack)
    r = min(1.0, max(0.0, (dur - t) / release))
    return a * r


def add_wrap(buf, start, dur, gen, gain=1.0, wrap=True):
    """把一段合成音叠加到缓冲区；wrap=True 时余音回绕到开头（无缝循环）"""
    n = len(buf)
    i0 = int(round(start * SR_BGM))
    N = int(round(dur * SR_BGM))
    for k in range(N):
        idx = i0 + k
        if wrap:
            idx %= n
        elif idx >= n:
            break
        buf[idx] += gen(k / SR_BGM) * gain


# ---------------------------------------------------------------- 打击乐

def noise():
    return random.uniform(-1.0, 1.0)


def drum_kick(buf, start, amp=0.5):
    dur = 0.16
    n = len(buf)
    i0 = int(start * SR_BGM)
    N = int(dur * SR_BGM)
    for k in range(N):
        t = k / SR_BGM
        f = 118.0 * math.exp(-t * 26.0) + 46.0
        e = math.exp(-t * 17.0)
        buf[(i0 + k) % n] += math.sin(2 * math.pi * f * t) * e * amp


def drum_snare(buf, start, amp=0.2):
    dur = 0.13
    n = len(buf)
    i0 = int(start * SR_BGM)
    N = int(dur * SR_BGM)
    for k in range(N):
        t = k / SR_BGM
        e = math.exp(-t * 34.0)
        body = math.sin(2 * math.pi * 196.0 * t) * math.exp(-t * 46.0) * 0.45
        buf[(i0 + k) % n] += (noise() * 0.75 + body) * e * amp


def drum_hat(buf, start, amp=0.055, open_=False):
    dur = 0.13 if open_ else 0.045
    n = len(buf)
    i0 = int(start * SR_BGM)
    N = int(dur * SR_BGM)
    k_dec = 22.0 if open_ else 82.0
    for k in range(N):
        t = k / SR_BGM
        buf[(i0 + k) % n] += noise() * math.exp(-t * k_dec) * amp


def drum_shaker(buf, start, amp=0.03):
    dur = 0.05
    n = len(buf)
    i0 = int(start * SR_BGM)
    N = int(dur * SR_BGM)
    for k in range(N):
        t = k / SR_BGM
        buf[(i0 + k) % n] += noise() * math.exp(-t * 90.0) * amp


# ---------------------------------------------------------------- BGM
#
# 结构：32 小节 / 四段式，约 55 秒一圈。
# 原来 8 小节 13.7 秒，循环太短，连听几分钟就腻。加长不只是"多重复几遍"：
# 和弦走向分四组（C—Am—F—G / F—G—Em—Am / Am—F—C—G / 回到主题），
# 配器密度也跟着段落走（副歌满、桥段留白），这样长时间听不容易疲劳。

BPM = 140.0
BEAT = 60.0 / BPM
BAR = 4 * BEAT

# 和弦：(低音根音 MIDI, 三和弦音高)
CH = {
    'C':  (48, [60, 64, 67]),
    'Am': (45, [57, 60, 64]),
    'F':  (41, [53, 57, 60]),
    'G':  (43, [55, 59, 62]),
    'Em': (40, [52, 55, 59]),
}

# 旋律：(拍位, MIDI 音高, 时长/拍)，小节内 4 拍

# A：主题（配 C Am F G）
MA = [
    [(0.0, 76, 0.5), (0.5, 79, 0.5), (1.0, 84, 0.5), (1.5, 79, 0.5), (2.0, 76, 1.0), (3.0, 74, 0.9)],
    [(0.0, 72, 0.5), (0.5, 76, 0.5), (1.0, 81, 0.5), (1.5, 76, 0.5), (2.0, 72, 1.0), (3.0, 71, 0.9)],
    [(0.0, 69, 0.5), (0.5, 72, 0.5), (1.0, 77, 0.5), (1.5, 72, 0.5), (2.0, 69, 1.0), (3.0, 67, 0.9)],
    [(0.0, 71, 0.5), (0.5, 74, 0.5), (1.0, 79, 0.5), (1.5, 74, 0.5), (2.0, 71, 0.9), (3.0, 74, 0.9)],
]

# B：副歌（配 F G Em Am），音区拉高、节奏更切分
MB = [
    [(0.0, 81, 0.5), (0.5, 84, 0.5), (1.0, 81, 0.5), (1.5, 77, 0.5), (2.0, 81, 1.0), (3.0, 77, 0.9)],
    [(0.0, 83, 0.5), (0.5, 86, 0.5), (1.0, 83, 0.5), (1.5, 79, 0.5), (2.0, 83, 1.0), (3.0, 81, 0.9)],
    [(0.0, 79, 0.5), (0.5, 83, 0.5), (1.0, 79, 0.5), (1.5, 76, 0.5), (2.0, 79, 1.0), (3.0, 74, 0.9)],
    [(0.0, 81, 0.5), (0.5, 84, 0.5), (1.0, 88, 0.5), (1.5, 84, 0.5), (2.0, 81, 1.0), (3.0, 79, 0.9)],
]

# B'：副歌变奏（配 F G C C），改为下行模进后收束
MB2 = [
    [(0.0, 84, 0.5), (0.5, 81, 0.5), (1.0, 77, 0.5), (1.5, 81, 0.5), (2.0, 84, 1.0), (3.0, 81, 0.9)],
    [(0.0, 86, 0.5), (0.5, 83, 0.5), (1.0, 79, 0.5), (1.5, 83, 0.5), (2.0, 86, 1.0), (3.0, 83, 0.9)],
    [(0.0, 84, 0.9), (1.0, 79, 0.45), (1.5, 84, 0.45), (2.0, 88, 1.0), (3.0, 84, 0.9)],
    [(0.0, 83, 0.9), (1.0, 79, 0.45), (1.5, 83, 0.45), (2.0, 86, 0.9), (3.0, 84, 0.95)],
]

# C：桥段（配 Am F C G），长音为主，给整段留呼吸
MC = [
    [(0.0, 84, 0.9), (1.0, 81, 0.45), (1.5, 84, 0.45), (2.0, 88, 1.0), (3.0, 84, 0.95)],
    [(0.0, 81, 0.9), (1.0, 77, 0.45), (1.5, 81, 0.45), (2.0, 84, 1.0), (3.0, 81, 0.95)],
    [(0.0, 79, 0.9), (1.0, 76, 0.45), (1.5, 79, 0.45), (2.0, 84, 1.0), (3.0, 79, 0.95)],
    [(0.0, 74, 0.9), (1.0, 79, 0.45), (1.5, 83, 0.45), (2.0, 86, 1.0), (3.0, 83, 0.95)],
]

# C'：桥段上行推进（配 Am F G G）
MC2 = [
    [(0.0, 81, 0.9), (1.0, 84, 0.45), (1.5, 88, 0.45), (2.0, 84, 1.0), (3.0, 81, 0.95)],
    [(0.0, 77, 0.9), (1.0, 81, 0.45), (1.5, 84, 0.45), (2.0, 81, 1.0), (3.0, 77, 0.95)],
    [(0.0, 79, 0.9), (1.0, 83, 0.45), (1.5, 86, 0.45), (2.0, 83, 1.0), (3.0, 79, 0.95)],
    [(0.0, 74, 1.0), (1.0, 79, 0.5), (1.5, 83, 0.5), (2.0, 86, 1.2), (3.0, 83, 0.95)],
]

# 收尾（配 F G C C）：最后一音落在 3.5 拍并延续过循环点，
# 回绕进开头与第一小节的 E5 成八度，接缝处听不出断点
MD = [
    [(0.0, 81, 0.5), (0.5, 84, 0.5), (1.0, 81, 0.5), (1.5, 84, 0.45), (2.0, 79, 1.0), (3.0, 77, 0.9)],
    [(0.0, 83, 0.5), (0.5, 86, 0.5), (1.0, 83, 0.5), (1.5, 86, 0.45), (2.0, 81, 1.0), (3.0, 79, 0.9)],
    [(0.0, 84, 0.5), (0.5, 88, 0.5), (1.0, 84, 0.5), (1.5, 88, 0.45), (2.0, 81, 1.0), (3.0, 84, 0.9)],
    [(0.0, 79, 0.9), (1.0, 76, 0.45), (1.5, 79, 0.45), (2.0, 84, 0.9), (3.0, 83, 0.7), (3.5, 88, 0.95)],
]


def sect(chords, mel, style):
    return [(c, mel[i], style) for i, c in enumerate(chords)]


SONG = []
SONG += sect(['C', 'Am', 'F', 'G'], MA, 'A')     # 1-4   主题
SONG += sect(['C', 'Am', 'F', 'G'], MA, 'A2')    # 5-8   主题（加花）
SONG += sect(['F', 'G', 'Em', 'Am'], MB, 'B')    # 9-12  副歌
SONG += sect(['F', 'G', 'C', 'C'], MB2, 'B')     # 13-16 副歌变奏
SONG += sect(['Am', 'F', 'C', 'G'], MC, 'C')     # 17-20 桥段
SONG += sect(['Am', 'F', 'G', 'G'], MC2, 'C')    # 21-24 桥段推进
SONG += sect(['C', 'Am', 'F', 'G'], MA, 'A2')    # 25-28 主题再现
SONG += sect(['F', 'G', 'C', 'C'], MD, 'D')      # 29-32 收尾

BARS = len(SONG)
TOTAL = BARS * BAR
NSAMP = int(round(TOTAL * SR_BGM))
buf = [0.0] * NSAMP


def lead(t, f, dur):
    """主旋律音色：方波 + 三角波，带轻微颤音"""
    vib = 1.0 + 0.004 * math.sin(2 * math.pi * 5.5 * t)
    v = w_sq(t, f * vib, 0.28) * 0.55 + w_tri(t, f * vib) * 0.45
    return v * env_pluck(t, dur, attack=0.006, decay=0.11, sus=0.34, release=0.10)


def bell(t, f, dur):
    """和弦短音：柔和铃音"""
    v = w_sine(t, f) * 0.7 + w_sine(t, f * 2.0) * 0.18 + w_tri(t, f) * 0.25
    return v * env_pluck(t, dur, attack=0.005, decay=0.06, sus=0.24, release=0.06)


def bass(t, f, dur):
    v = w_tri(t, f) * 0.8 + w_sine(t, f) * 0.3
    return v * env_pluck(t, dur, attack=0.006, decay=0.10, sus=0.45, release=0.07)


def pluck_arp(t, f, dur):
    v = w_sq(t, f, 0.5) * 0.4 + w_tri(t, f) * 0.6
    return v * env_pluck(t, dur, attack=0.003, decay=0.05, sus=0.12, release=0.04)


def pad(t, f, dur):
    """桥段铺底：慢起慢落的正弦叠音，只留一点点"""
    v = w_sine(t, f) * 0.55 + w_sine(t, f * 2.0) * 0.14
    return v * env_pad(t, dur, attack=0.22, release=0.35)


for bar, (chord_name, melody, style) in enumerate(SONG):
    t0 = bar * BAR
    root, chord = CH[chord_name]

    # ---- 低音
    if style == 'C':
        for b in (0.0, 1.5, 2.0, 3.5):
            add_wrap(buf, t0 + b * BEAT, BEAT * 0.44,
                     lambda tt, f=midi(root): bass(tt, f, BEAT * 0.44), 0.24)
    elif style in ('B', 'D') and bar % 4 in (2, 3):
        for i in range(8):
            b = i * 0.5
            note = root if i % 2 == 0 else root + 7
            add_wrap(buf, t0 + b * BEAT, BEAT * 0.24,
                     lambda tt, f=midi(note): bass(tt, f, BEAT * 0.24), 0.20)
    else:
        for b in (0.0, 2.0):
            add_wrap(buf, t0 + b * BEAT, BEAT * 0.52,
                     lambda tt, f=midi(root): bass(tt, f, BEAT * 0.52), 0.30)

    # ---- 和弦：桥段用长铺底，其余用"恰"的短音
    if style == 'C':
        for note in chord:
            add_wrap(buf, t0, BAR * 0.96,
                     lambda tt, f=midi(note + 12): pad(tt, f, BAR * 0.96), 0.045)
    else:
        for b in (1.0, 3.0):
            for note in chord:
                add_wrap(buf, t0 + b * BEAT, BEAT * 0.30,
                         lambda tt, f=midi(note + 12): bell(tt, f, BEAT * 0.30), 0.075)

    # ---- 琶音点缀（桥段留白，不加）
    if style != 'C':
        for i in range(4):
            b = i + 0.5
            if style in ('B',) and i == 3 and bar % 4 == 3:
                continue
            note = chord[i % 3]
            add_wrap(buf, t0 + b * BEAT, BEAT * 0.22,
                     lambda tt, f=midi(note + 24): pluck_arp(tt, f, BEAT * 0.22), 0.030)

    # ---- 主旋律
    for (b, note, dur) in melody:
        add_wrap(buf, t0 + b * BEAT, dur * BEAT,
                 lambda tt, f=midi(note), d=dur * BEAT: lead(tt, f, d), 0.155)

    # ---- 鼓组
    if style == 'C':
        drum_kick(buf, t0, 0.30)
        drum_kick(buf, t0 + 2.5 * BEAT, 0.22)
        drum_hat(buf, t0 + 1 * BEAT, 0.030, open_=True)
        drum_hat(buf, t0 + 3 * BEAT, 0.030, open_=True)
    else:
        drum_kick(buf, t0 + 0 * BEAT, 0.42)
        drum_kick(buf, t0 + 2 * BEAT, 0.36)
        if bar % 4 == 3:
            drum_kick(buf, t0 + 3.5 * BEAT, 0.22)

        drum_snare(buf, t0 + 1 * BEAT, 0.16)
        drum_snare(buf, t0 + 3 * BEAT, 0.18)

        hat_step = 0.5 if style == 'B' else 1.0
        n_hat = int(4 / hat_step)
        for i in range(n_hat):
            b = i * hat_step
            accent = 1.0 if (i % 2 == 1) else 0.6
            drum_hat(buf, t0 + b * BEAT, 0.048 * accent, open_=(i == n_hat - 1 and bar % 2 == 1))
            if style == 'B' and i % 2 == 1:
                drum_shaker(buf, t0 + b * BEAT, 0.022)

        # 每 4 小节末尾一个小过门
        if bar % 4 == 3:
            for i in range(4):
                drum_snare(buf, t0 + (3.0 + i * 0.25) * BEAT, 0.09 + i * 0.03)
            add_wrap(buf, t0 + 3.0 * BEAT, BEAT * 0.95,
                     lambda tt, f=midi(root): bass(tt, f, BEAT * 0.95), 0.24)

    # 全曲最后一小节：把 3.75 拍之后填满，避免循环点前出现空档
    # 用打击乐填充而不是长音铺底——鼓的尾音会自然衰减到接近 0，
    # 这样文件末采样不会停在峰值上，接缝处不会产生阶跃（爆音）
    if bar == BARS - 1:
        drum_snare(buf, t0 + 3.75 * BEAT, 0.15)
        drum_snare(buf, t0 + 3.875 * BEAT, 0.10)
        drum_hat(buf, t0 + 3.75 * BEAT, 0.055)
        drum_hat(buf, t0 + 3.875 * BEAT, 0.05)
        drum_hat(buf, t0 + 3.9375 * BEAT, 0.045)
        drum_shaker(buf, t0 + 3.8125 * BEAT, 0.03)
        drum_shaker(buf, t0 + 3.9375 * BEAT, 0.028)


def finish(samples, peak=0.86, fade=None):
    """软限幅 + 归一化"""
    out = []
    for v in samples:
        out.append(math.tanh(v * 1.15) * 0.93)
    mx = max(1e-9, max(abs(v) for v in out))
    g = peak / mx
    if fade:
        n = len(out)
        fin, fout = fade
        for i in range(min(fin, n)):
            out[i] *= i / fin
        for i in range(min(fout, n)):
            out[n - 1 - i] *= i / fout
    return [v * g for v in out]


def write_wav(path, samples, sr):
    frames = bytearray()
    for v in samples:
        s = int(max(-1.0, min(1.0, v)) * 32767)
        frames += struct.pack('<h', s)
    with wave.open(path, 'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sr)
        f.writeframes(bytes(frames))


# ---------------------------------------------------------------- 音效

def sfx_dice(dur=0.40):
    """掷骰：几颗骰子在桌面上滚动碰撞"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    clicks = [0.0, 0.055, 0.098, 0.152, 0.196, 0.255, 0.298, 0.344]
    for i, ct in enumerate(clicks):
        amp = 0.85 - i * 0.075
        f0 = 520 + random.uniform(-90, 90) + i * 30
        i0 = int(ct * SR_SFX)
        ln = int(0.075 * SR_SFX)
        for k in range(ln):
            idx = i0 + k
            if idx >= n:
                break
            t = k / SR_SFX
            e = math.exp(-t * 62.0)
            body = math.sin(2 * math.pi * f0 * t) * 0.55 + math.sin(2 * math.pi * f0 * 2.7 * t) * 0.2
            buf[idx] += (body + noise() * 0.5) * e * amp
    return finish(buf, 0.80, fade=(0, int(0.02 * SR_SFX)))


def sfx_step(dur=0.075):
    """走一格：轻脆的小跳声"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    for k in range(n):
        t = k / SR_SFX
        e = math.exp(-t * 55.0)
        v = math.sin(2 * math.pi * 780.0 * t) * 0.7 + noise() * 0.18
        buf[k] = v * e
    return finish(buf, 0.5, fade=(0, int(0.008 * SR_SFX)))


def sfx_takeoff(dur=0.52):
    """起飞：升调 whoosh + 尾音叮"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    for k in range(n):
        t = k / SR_SFX
        prog = min(1.0, t / 0.34)
        f = 240.0 * (2.0 ** (prog * 2.1))          # 240 → ~1030Hz
        env = min(1.0, t / 0.02) * (1.0 - 0.85 * max(0.0, (t - 0.34) / 0.18))
        v = math.sin(2 * math.pi * f * t) * 0.55 + w_tri(t, f * 0.5) * 0.3
        buf[k] += v * env * 0.8
        # 气流噪声，越到后面越弱
        buf[k] += noise() * 0.16 * env * (1.0 - prog * 0.5)
    # 结尾叮
    i0 = int(0.30 * SR_SFX)
    for k in range(int(0.20 * SR_SFX)):
        if i0 + k >= n:
            break
        t = k / SR_SFX
        buf[i0 + k] += (math.sin(2 * math.pi * 1046.5 * t) * 0.6 +
                        math.sin(2 * math.pi * 1568.0 * t) * 0.25) * math.exp(-t * 16.0) * 0.30
    return finish(buf, 0.72, fade=(0, int(0.03 * SR_SFX)))


def sfx_bump(dur=0.55):
    """击落：低频撞击 + 爆裂噪声 + 轻微下坠"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    for k in range(n):
        t = k / SR_SFX
        # 低频 punch
        f = 190.0 * math.exp(-t * 9.0) + 48.0
        body = math.sin(2 * math.pi * f * t) * math.exp(-t * 11.0) * 0.9
        # 噪声爆裂
        crack = noise() * math.exp(-t * 13.0) * 0.75
        # 下坠的哨音
        f2 = 900.0 * math.exp(-t * 3.2) + 120.0
        fall = math.sin(2 * math.pi * f2 * t) * math.exp(-t * 4.2) * 0.25
        buf[k] = body + crack + fall
    return finish(buf, 0.84, fade=(0, int(0.04 * SR_SFX)))


def sfx_arrive(dur=0.62):
    """一架飞机抵达终点：两声清亮的叮"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    for (st, note, amp) in [(0.00, 84, 0.42), (0.13, 91, 0.38)]:
        i0 = int(st * SR_SFX)
        f = midi(note)
        ln = int(0.42 * SR_SFX)
        for k in range(ln):
            idx = i0 + k
            if idx >= n:
                break
            t = k / SR_SFX
            e = math.exp(-t * 8.5) * min(1.0, t / 0.004)
            v = (math.sin(2 * math.pi * f * t) * 0.66 +
                 math.sin(2 * math.pi * f * 2.0 * t) * 0.24 +
                 math.sin(2 * math.pi * f * 3.01 * t) * 0.10)
            buf[idx] += v * e * amp
    return finish(buf, 0.72, fade=(0, int(0.05 * SR_SFX)))


def sfx_win(dur=1.35):
    """抵达终点/获胜：上行琶音 + 铃音余韵"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    notes = [(0.00, 72), (0.10, 76), (0.20, 79), (0.30, 84), (0.46, 88)]
    for (st, note) in notes:
        i0 = int(st * SR_SFX)
        f = midi(note)
        ln = int(0.62 * SR_SFX)
        for k in range(ln):
            idx = i0 + k
            if idx >= n:
                break
            t = k / SR_SFX
            e = math.exp(-t * 6.0) * min(1.0, t / 0.006)
            v = (math.sin(2 * math.pi * f * t) * 0.62 +
                 math.sin(2 * math.pi * f * 2.0 * t) * 0.22 +
                 math.sin(2 * math.pi * f * 3.0 * t) * 0.10)
            buf[idx] += v * e * 0.34
    return finish(buf, 0.76, fade=(0, int(0.06 * SR_SFX)))


def sfx_tap(dur=0.06):
    """按钮点击"""
    n = int(dur * SR_SFX)
    buf = [0.0] * n
    for k in range(n):
        t = k / SR_SFX
        e = math.exp(-t * 120.0)
        buf[k] = (math.sin(2 * math.pi * 1180.0 * t) * 0.7 + noise() * 0.3) * e
    return finish(buf, 0.42, fade=(0, int(0.006 * SR_SFX)))


# ---------------------------------------------------------------- 产出

def main():
    os.makedirs(OUT, exist_ok=True)

    print('合成 BGM … %d 小节 / %.1f 秒' % (BARS, TOTAL))
    bgm = finish(buf, 0.82)
    wav_path = os.path.join(OUT, 'bgm.wav')
    write_wav(wav_path, bgm, SR_BGM)
    print('  bgm.wav  %.0f KB  (%.0f Hz)' % (os.path.getsize(wav_path) / 1024, SR_BGM))

    # BGM 必须是 WAV：AAC 编码器有前置延迟和尾部 padding，
    # 用 WebAudio 采样级循环时会在接缝处露出静音，听感就是"循环有一段空白"
    old_m4a = os.path.join(OUT, 'bgm.m4a')
    if os.path.exists(old_m4a):
        os.remove(old_m4a)
        print('  已移除旧的 bgm.m4a（不适用于无缝循环）')

    sfx = {
        'dice': sfx_dice(),
        'step': sfx_step(),
        'takeoff': sfx_takeoff(),
        'bump': sfx_bump(),
        'arrive': sfx_arrive(),
        'win': sfx_win(),
        'tap': sfx_tap(),
    }
    for name, data in sfx.items():
        p = os.path.join(OUT, name + '.wav')
        write_wav(p, data, SR_SFX)
        print('  %-8s %.1f KB' % (name + '.wav', os.path.getsize(p) / 1024))

    total = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT))
    print('音频总体积 %.0f KB' % (total / 1024))


if __name__ == '__main__':
    main()
