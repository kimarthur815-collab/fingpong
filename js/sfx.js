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
  // 네트(그물)에 걸림: 둔탁한 '퍽'
  net(speed) {
    if (!this.ok) return;
    const k = Math.min(1, speed / 8);
    const t = this.ctx.currentTime + 0.002;
    this._noise(t, 500, 0.8, 0.06, 0.1 + 0.35 * k);
    this._tone(t, 180, 0.05, 0.05 + 0.1 * k, 'sine', 0.8);
  }
  // 바닥: 탁구대보다 낮고 길게 울림
  floor(speed) {
    if (!this.ok || speed < 0.5) return;
    const k = Math.min(1, speed / 6);
    const t = this.ctx.currentTime + 0.002;
    this._noise(t, 1500, 1.6, 0.03, 0.08 + 0.3 * k);
    this._tone(t, 1300, 0.05, 0.05 + 0.12 * k);
    this._tone(t, 120, 0.06, 0.06 * k);
  }
  // 관중 박수: 짧은 손뼉 소리를 여러 개 흩뿌림. size 0~1
  applause(size = 0.5) {
    if (!this.ok) return;
    const c = this.ctx, t0 = c.currentTime + 0.05;
    const dur = 1.2 + 1.6 * size, n = Math.round(40 + 160 * size);
    for (let i = 0; i < n; i++) {
      const u = Math.random();
      const t = t0 + u * dur;
      const fade = Math.pow(1 - u, 1.4); // 처음에 몰렸다가 잦아듦
      this._noise(t, 900 + Math.random() * 1600, 1.4, 0.03 + Math.random() * 0.02, (0.03 + 0.06 * size) * (0.3 + fade));
    }
  }
  // 긴 랠리 때 관중 '오…': 걸러낸 잡음이 천천히 커졌다 작아짐
  murmur() {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime + 0.02;
    for (const [f, q] of [[480, 3], [820, 4]]) {
      const s = c.createBufferSource(), bp = c.createBiquadFilter(), g = c.createGain();
      s.buffer = this.noise; s.loop = true;
      bp.type = 'bandpass'; bp.frequency.setValueAtTime(f, t); bp.frequency.linearRampToValueAtTime(f * 1.25, t + 1.4); bp.Q.value = q;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.5);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      s.connect(bp).connect(g).connect(this.out);
      s.start(t); s.stop(t + 1.7);
    }
  }
  game() { this._notes([587, 784, 988], 0.12, 0.22, 0.18); }
  // 컷인: 바람 가르는 소리 (대역 잡음이 높아졌다 낮아짐)
  whoosh() {
    if (!this.ok) return;
    const c = this.ctx, t = c.currentTime + 0.005, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise;
    f.type = 'bandpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(2600, t + 0.18); f.frequency.exponentialRampToValueAtTime(700, t + 0.5);
    this._env(g, t, 0.22, 0.5);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random() * 0.2); s.stop(t + 0.55);
  }
  // 매치 포인트: 중계 화면 전환음처럼 짧게 두 번
  sting() {
    if (!this.ok) return;
    const t = this.ctx.currentTime + 0.005;
    this._tone(t, 523.3, 0.22, 0.14, 'triangle'); this._tone(t, 784, 0.22, 0.1, 'triangle');
    this._tone(t + 0.16, 698.5, 0.5, 0.14, 'triangle'); this._tone(t + 0.16, 1046.5, 0.5, 0.1, 'triangle');
  }
  // 능력 발동: 공격은 짧게 올라가는 음, 방어는 낮게 두 음, 방해는 흔들리는 음, 되감기는 내려가는 음, 충전은 높게 세 음
  abil(id) {
    if (!this.ok) return;
    const t = this.ctx.currentTime + 0.005;
    if (id === 'rewind') this._notes([988, 784, 587, 440], 0.06, 0.12, 0.12);
    else if (id === 'banzai') this._notes([880, 1175, 1568], 0.06, 0.14, 0.13);
    else if (['squeeze', 'mirror', 'fog'].includes(id)) { this._tone(t, 330, 0.18, 0.1, 'triangle'); this._tone(t + 0.09, 311, 0.18, 0.1, 'triangle'); }
    else if (['slow', 'giant', 'wall', 'shrink', 'body', 'twins', 'focus'].includes(id)) { this._tone(t, 392, 0.14, 0.11, 'triangle'); this._tone(t + 0.08, 523, 0.2, 0.11, 'triangle'); }
    else this._notes([659, 988], 0.05, 0.12, 0.12);
  }
  // 타이밍 판정: PERFECT 밝은 두 음이 올라감, GREAT 맑은 한 음, GOOD 짧고 작게, BAD 낮고 둔하게, MISS 바람 빠지는 소리. 콤보 10마다 짧은 팡파르
  judge(grade, combo = 0) {
    if (!this.ok) return;
    const t = this.ctx.currentTime + 0.005;
    if (grade === 'PERFECT') { this._tone(t, 1318.5, 0.12, 0.15, 'triangle'); this._tone(t + 0.06, 1975.5, 0.2, 0.13, 'triangle'); }
    else if (grade === 'GREAT') this._tone(t, 1174.7, 0.15, 0.13, 'triangle');
    else if (grade === 'GOOD') this._tone(t, 880, 0.07, 0.08, 'sine');
    else if (grade === 'BAD') this._tone(t, 196, 0.14, 0.12, 'square', 0.8);
    else this._noise(t, 700, 0.6, 0.25, 0.1);
    if (combo >= 10 && combo % 10 === 0) this._notes([784, 988, 1319], 0.07, 0.16, 0.12);
  }
  _notes(list, gap, len, peak) {
    if (!this.ok) return;
    const t0 = this.ctx.currentTime + 0.01;
    list.forEach((f, i) => this._tone(t0 + i * gap, f, len, peak, 'triangle'));
  }
  point() { this._notes([660, 880], 0.11, 0.18, 0.18); }
  // 경기 끝 놀리기 춤 비트 (매 프레임 grooveTick으로 조금씩 앞서 예약)
  grooveStart(bpm) {
    if (!this.ok || this.gr) return;
    this.gr = { t0: this.ctx.currentTime + 0.05, s8: 30 / bpm, next: 0 };
  }
  grooveStop() { this.gr = null; }
  grooveTime() { return this.gr && this.ok ? this.ctx.currentTime - this.gr.t0 : null; }
  grooveTick() {
    const g = this.gr;
    if (!g || !this.ok) return;
    const now = this.ctx.currentTime;
    while (g.t0 + g.next * g.s8 < now + 0.15) {
      const k = g.next++, t = g.t0 + k * g.s8, st = k % 8, bar = Math.floor(k / 8);
      if (t < now - 0.02) continue;
      if (st === 0 || st === 3) this._tone(t, 125, 0.28, 0.55, 'sine', 0.32); // 쿵
      if (st === 2 || st === 6) this._noise(t, 1600, 0.9, 0.13, 0.3); // 짝
      this._noise(t, 8500, 1.4, st === 7 ? 0.12 : 0.035, 0.07); // 츠
      if (st === 0 || st === 4 || st === 5) this._tone(t, [55, 55, 65.4, 49][bar % 4] * (st === 5 ? 2 : 1), 0.22, 0.22, 'triangle'); // 둥
      // 놀리는 가락 (솔-미-라-솔-미), 네 마디마다
      if (bar % 4 === 0) {
        const n = { 0: 784, 2: 659, 3: 880, 4: 784, 6: 659 }[st];
        if (n) this._tone(t, n, st === 6 ? 0.3 : 0.16, 0.09, 'square');
      }
    }
  }
  over(win = true) { this._notes(win ? [523, 659, 784, 1047] : [523, 440, 349], 0.13, 0.3, 0.2); }
}
