// 효과음: 소리 파일 없이 브라우저에서 합성 (라켓 타구음, 탁구대 바운드음, 득점·경기 끝 알림)
export class Sfx {
  constructor() { this.ctx = null; }
  // 브라우저는 터치/클릭 이후에만 소리를 허용 → 첫 터치 때 호출
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.out = this.ctx.createDynamicsCompressor();
      this.out.connect(this.ctx.destination);
      const n = Math.floor(this.ctx.sampleRate * 0.3);
      this.noise = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }
  get ok() { return this.ctx && this.ctx.state === 'running'; }
  _env(g, t, peak, decay) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.0015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  }
  _noise(t, freq, q, decay, peak) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise;
    f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    this._env(g, t, peak, decay);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random() * 0.2); s.stop(t + decay + 0.02);
  }
  _tone(t, freq, decay, peak, type = 'sine', bend = 1) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (bend !== 1) o.frequency.exponentialRampToValueAtTime(freq * bend, t + decay);
    this._env(g, t, peak, decay);
    o.connect(g).connect(this.out);
    o.start(t); o.stop(t + decay + 0.02);
  }
  // power: 라켓과 공이 부딪힌 속도(m/s)
  hit(power) {
    if (!this.ok) return;
    const k = Math.min(1, Math.max(0, power / 14));
    const t = this.ctx.currentTime + 0.002;
    this._noise(t, 1700 + 1500 * k, 1.1, 0.025 + 0.025 * k, 0.25 + 0.7 * k); // 러버에 맞는 '탁'
    this._tone(t, 1050 + 450 * k, 0.055, 0.12 + 0.25 * k, 'sine', 0.9); // 나무 판 울림
    if (k > 0.5) this._tone(t, 150, 0.06, 0.25 * k, 'sine', 0.7); // 세게 칠 때 묵직함
  }
  // speed: 탁구대에 떨어질 때 수직 속도(m/s)
  bounce(speed) {
    if (!this.ok || speed < 0.3) return;
    const k = Math.min(1, speed / 6);
    const t = this.ctx.currentTime + 0.002;
    this._noise(t, 3100, 2.2, 0.018, 0.12 + 0.5 * k); // 셀룰로이드 공의 높은 '똑'
    this._tone(t, 2500, 0.03, 0.08 + 0.22 * k);
    this._tone(t, 230, 0.035, 0.08 * k); // 탁구대 판 울림
  }
  _notes(list, gap, len, peak) {
    if (!this.ok) return;
    const t0 = this.ctx.currentTime + 0.01;
    list.forEach((f, i) => this._tone(t0 + i * gap, f, len, peak, 'triangle'));
  }
  point() { this._notes([660, 880], 0.11, 0.18, 0.18); }
  over(win = true) { this._notes(win ? [523, 659, 784, 1047] : [523, 440, 349], 0.13, 0.3, 0.2); }
}
