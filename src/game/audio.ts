/**
 * 零素材音效：全部用 Web Audio 现场合成，不打包任何音频文件。
 * 第一次真正出声发生在用户点击开始菜单之后，浏览器才会放行。
 */

let ctx: AudioContext | null = null;
let muted = false;

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

export function toggleMute(): boolean {
  muted = !muted;
  return muted;
}

export function isMuted(): boolean {
  return muted;
}

function tone(
  freq: number,
  duration: number,
  type: OscillatorType,
  gain: number,
  slideTo?: number,
  delay = 0,
): void {
  if (muted) return;
  const c = audio();
  if (!c) return;

  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + duration);
  }
  g.gain.setValueAtTime(Math.max(0.0001, gain), t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(g);
  g.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.03);
}

function noise(duration: number, gain: number, cutoff: number, delay = 0): void {
  if (muted) return;
  const c = audio();
  if (!c) return;

  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * duration));
  const buffer = c.createBuffer(1, len, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  }

  const src = c.createBufferSource();
  src.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = cutoff;
  const g = c.createGain();
  g.gain.setValueAtTime(Math.max(0.0001, gain), t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

  src.connect(filter);
  filter.connect(g);
  g.connect(c.destination);
  src.start(t0);
}

/** 遥控/踩雷爆炸 */
export function sfxExplosion(): void {
  noise(0.45, 0.5, 900);
  tone(60, 0.35, 'sine', 0.35, 28);
}

/** 踩到雷（比遥控引爆更闷一点） */
export function sfxStomp(): void {
  noise(0.3, 0.35, 700);
  tone(70, 0.25, 'sine', 0.25, 32);
}

/** 插旗成功 */
export function sfxMark(): void {
  tone(880, 0.07, 'square', 0.05);
  tone(1320, 0.06, 'square', 0.04, undefined, 0.06);
}

/** 探索读条完成 */
export function sfxDig(): void {
  tone(520, 0.06, 'sine', 0.07);
  tone(780, 0.06, 'sine', 0.06, undefined, 0.05);
}

/** 买到道具 */
export function sfxItem(): void {
  tone(660, 0.06, 'triangle', 0.06);
  tone(990, 0.08, 'triangle', 0.05, undefined, 0.05);
}

/** 近战命中 */
export function sfxMelee(): void {
  noise(0.1, 0.28, 2000);
  tone(170, 0.07, 'square', 0.05);
}

/** 一圈塌陷 */
export function sfxCollapse(): void {
  noise(0.6, 0.32, 420);
  tone(45, 0.5, 'sine', 0.22, 24);
}

/** 胜利 */
export function sfxWin(): void {
  [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.18, 'triangle', 0.1, undefined, i * 0.12));
}

/** 失败 */
export function sfxLose(): void {
  [392, 330, 262].forEach((f, i) => tone(f, 0.24, 'sawtooth', 0.07, undefined, i * 0.14));
}
