// 타이밍 판정: 휘두르는 가장 빠른 순간(폰 회전이 가장 빠를 때)에 공이 맞았는지
//  - 폰 샘플마다 회전 빠르기를 기록해서 휘두르기(시작·가장 빠른 순간)를 찾음
//  - 공이 맞은 순간과 가장 빠른 순간의 차이(ms)로 PERFECT / GREAT / GOOD / BAD / MISS
//  - 차이가 + 면 너무 일찍 휘두름(EARLY), - 면 늦게 휘두름(LATE)
import { v3 } from './physics.js';

// 임시로 정한 값 (보통 난이도)
export const JUDGE = {
  perfect: 35, great: 70, good: 110, miss: 180, // |차이| ms 기준. miss보다 크면 헛스윙
  swingOn: 4, // 폰 회전이 이 빠르기(rad/s)를 넘으면 휘두르기 시작
  swingOff: 2, // 이 밑으로 내려가면 휘두르기 끝
  window: 0.6, // 맞기 전 이 시간(초) 안에 시작한 휘두르기만 봄 (그보다 오래전이면 안 휘두른 것)
  lateWait: 0.18, // 늦게 휘두른 건 폰 값이 늦게 오니, 맞은 뒤 이 시간(초)까지의 폰 값을 보고 판정
  riseDefault: 0.08, // 휘두르기 시작 → 가장 빠른 순간까지 (처음값, 휘두를 때마다 그 사람에 맞게 배움)
};
export const GRADES = ['PERFECT', 'GREAT', 'GOOD', 'BAD', 'MISS'];
// 판정별 공: k = 속도 배율, yaw/pitch = 무작위로 빗나가는 최대 각도(°), fix = 상대 코트에 안 들어가면 들어가게 고침
export const SHOT = {
  PERFECT: { k: 1.08, yaw: 0, pitch: 0, fix: true },
  GREAT: { k: 1, yaw: 0, pitch: 0 },
  GOOD: { k: 0.92, yaw: 2, pitch: 1 },
  BAD: { k: 0.78, yaw: 7, pitch: 4 },
};
// 콤보: 이 판정 이상이 이어지면 콤보
export const comboOk = (g) => g === 'PERFECT' || g === 'GREAT';

// k: 판정 폭 배율 (능력 '집중' 2배, '판정 조이기' 0.43배)
export function gradeOf(dtMs, k = 1) {
  const a = Math.abs(dtMs) / k;
  return a <= JUDGE.perfect ? 'PERFECT' : a <= JUDGE.great ? 'GREAT' : a <= JUDGE.good ? 'GOOD' : a <= JUDGE.miss ? 'BAD' : 'MISS';
}

// 세 점을 지나는 포물선의 꼭짓점 시각 (샘플 사이의 진짜 가장 빠른 순간)
function vertex(a, b, c) {
  const d = (a.t - b.t) * (a.t - c.t) * (b.t - c.t);
  if (Math.abs(d) < 1e-12) return b.t;
  const A = (c.t * (b.w - a.w) + b.t * (a.w - c.w) + a.t * (c.w - b.w)) / d;
  const B = (c.t * c.t * (a.w - b.w) + b.t * b.t * (c.w - a.w) + a.t * a.t * (b.w - c.w)) / d;
  if (A >= 0) return b.t;
  return Math.min(c.t, Math.max(a.t, -B / (2 * A)));
}

export class SwingTracker {
  constructor() {
    this.list = []; // 최근 휘두르기들 { t0 시작, tp 가장 빠른 순간, wp 그때 빠르기, done 가장 빠른 순간이 지났는지 }
    this.cur = null;
    this.prev = null;
    this.rise = JUDGE.riseDefault;
  }
  // t: 샘플 시각(초, 화면 기기 시계), w: 폰 회전 빠르기(rad/s)
  add(t, w) {
    if (this.prev && t <= this.prev.t) return;
    const s = { t, w };
    if (!this.cur) {
      if (w > JUDGE.swingOn) {
        // 시작 시각: 앞 샘플과 사이에서 swingOn을 넘은 때
        const p = this.prev;
        const t0 = p && p.w < JUDGE.swingOn ? p.t + ((JUDGE.swingOn - p.w) / (w - p.w)) * (t - p.t) : t;
        this.cur = { t0, tp: t, wp: w, done: false, before: p, peak: s };
        this.list.push(this.cur);
        while (this.list.length > 6) this.list.shift();
      }
    } else {
      const c = this.cur;
      if (!c.done) {
        if (w >= c.wp) { c.before = this.prev; c.peak = s; c.wp = w; c.tp = t; } else {
          // 줄어들기 시작: 앞뒤 샘플로 가장 빠른 순간을 다듬음
          if (!c.after) { c.after = s; if (c.before) c.tp = vertex(c.before, c.peak, s); }
          if (w < c.wp * 0.9) this._peakDone(c);
        }
      }
      if (w < JUDGE.swingOff) { if (!c.done) this._peakDone(c); this.cur = null; }
    }
    this.prev = s;
  }
  _peakDone(c) {
    c.done = true;
    // 이 사람의 '시작 → 가장 빠른 순간' 시간을 배움 (늦게 휘둘렀을 때 가장 빠른 순간을 짐작하는 데 씀)
    const r = c.tp - c.t0;
    if (r > 0.02 && r < 0.3) this.rise = Math.min(0.2, Math.max(0.04, this.rise * 0.7 + r * 0.3));
  }
  // tHit: 공이 맞은(맞을) 때 (초). 돌려줌: { grade, dt(ms, + 일찍 / - 늦게), noSwing, final }
  //  final=false: 아직 모름 (늦게 휘두르는 중일 수 있음 — 폰 값이 30~50ms 늦게 오므로 맞은 순간엔 안 보일 수 있음)
  judge(tHit, k = 1) {
    const known = this.prev ? this.prev.t : -Infinity; // 받은 폰 값이 어디까지인지
    const waitOver = known >= tHit + JUDGE.lateWait;
    let s = null, best = Infinity;
    for (const x of this.list) {
      if (x.t0 > tHit + JUDGE.lateWait || tHit - x.t0 > JUDGE.window) continue;
      const tp = x.done ? x.tp : Math.max(x.tp, x.t0 + this.rise); // 아직 빨라지는 중이면 배운 시간으로 짐작
      const d = Math.abs(tHit - tp);
      if (d < best) { best = d; s = { x, tp }; }
    }
    if (!s) return { grade: 'BAD', dt: null, noSwing: true, final: waitOver }; // 안 휘두르고 갖다 대기만 함
    const dt = (tHit - s.tp) * 1000;
    let grade = gradeOf(dt, k);
    if (grade === 'MISS' && dt < 0) grade = 'BAD'; // 늦은 건 이미 맞았으니 헛스윙은 아님
    return { grade, dt, noSwing: false, peak: s.x.wp, final: s.x.done || waitOver };
  }
}

// 판정에 따라 나가는 공을 바꿈: 속도 배율 + 무작위로 빗나감 (수평 yaw, 위아래 pitch)
export function shapeShot(v, grade, rnd = Math.random) {
  const sh = SHOT[grade];
  if (!sh) return v.slice();
  let out = v3.mul(v, sh.k);
  if (sh.yaw) {
    const a = ((rnd() * 2 - 1) * sh.yaw * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    out = [out[0] * c + out[2] * s, out[1], -out[0] * s + out[2] * c];
  }
  if (sh.pitch) {
    const h = Math.hypot(out[0], out[2]);
    if (h > 1e-6) {
      const a = ((rnd() * 2 - 1) * sh.pitch * Math.PI) / 180;
      const el = Math.atan2(out[1], h) + a, L = Math.hypot(h, out[1]);
      const nh = Math.cos(el) * L;
      out = [(out[0] / h) * nh, Math.sin(el) * L, (out[2] / h) * nh];
    }
  }
  return out;
}
