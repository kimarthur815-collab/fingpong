// CPU 상대: 같은 물리엔진으로 공 궤적을 예측하고, 원하는 곳에 떨어지도록 라켓 각도를 역계산해 친다.
import { World, impact, MAT, BALL_R, PADDLE, TABLE, v3, quat, predict } from './physics.js';
import { SIDE } from './rules.js';

const H = TABLE.H, HL = TABLE.L / 2, HW = TABLE.W / 2;
const deg = Math.PI / 180;
const randn = () => {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

// CPU 난이도 3단계 (값은 임시)
const LEVELS = {
  easy: { name: 'easy', reaction: 0.26, moveSpeed: 2.2, angleNoise: 1.7 * deg, speedNoise: 0.06, timeNoise: 0.008, targetX: 0.3, targetDepth: [0.7, 1.0], power: 0.75 },
  normal: { name: 'normal', reaction: 0.15, moveSpeed: 3.2, angleNoise: 0.7 * deg, speedNoise: 0.03, timeNoise: 0.004, targetX: 0.5, targetDepth: [0.55, 1.05], power: 1 },
  hard: { name: 'hard', reaction: 0.1, moveSpeed: 4.0, angleNoise: 0.4 * deg, speedNoise: 0.02, timeNoise: 0.003, targetX: 0.62, targetDepth: [0.5, 1.15], power: 1.15 },
};
export { LEVELS };
export const CPU_LEVEL = LEVELS.normal;

// 3x3 기저(열벡터 x,y,z) → 쿼터니언
export function quatFromBasis(x, y, z) {
  const m00 = x[0], m01 = y[0], m02 = z[0];
  const m10 = x[1], m11 = y[1], m12 = z[1];
  const m20 = x[2], m21 = y[2], m22 = z[2];
  const tr = m00 + m11 + m22;
  let q;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const l = Math.hypot(...q);
  return q.map((c) => c / l);
}
// 라켓 면(face: 'fh' 빨강=로컬+z, 'bh' 검정=로컬-z)이 n을 보게, 판 위쪽은 upHint 쪽으로
export function paddleQuat(n, upHint, face) {
  const z = face === 'fh' ? n : v3.mul(n, -1);
  let y = v3.sub(upHint, v3.mul(z, v3.dot(upHint, z)));
  if (v3.len(y) < 1e-3) y = Math.abs(z[1]) < 0.9 ? v3.sub([0, 1, 0], v3.mul(z, z[1])) : [1, 0, 0];
  y = v3.norm(y);
  return quatFromBasis(v3.cross(y, z), y, z);
}

// 라켓 법선: yaw ψ, pitch θ (θ>0 = 면이 위를 봄), 상대 방향 기준
export function normalFrom(side, psi, theta) {
  return [Math.cos(theta) * Math.sin(psi), Math.sin(theta), -side * Math.cos(theta) * Math.cos(psi)];
}

// 친 뒤 공의 결과 시뮬레이션
// mode 'rally': 첫 착지 / mode 'serve': 두 번째 착지
export function evalShot(ballIn, n, V, mode, side) {
  const b = { p: ballIn.p.slice(), v: ballIn.v.slice(), w: ballIn.w.slice() };
  if (!impact(b, n, V, MAT.rubber)) return null;
  const w = new World();
  w.maxSub = 0.002;
  w.live = true;
  w.setBall(b.p, b.v, b.w);
  let clear = Infinity, netHit = false, prevZ = b.p[2], prevY = b.p[1];
  const bounces = [];
  for (let t = 0; t < 2.0; t += 0.002) {
    const ev = w.step(0.002);
    const p = w.ball.p;
    if (Math.sign(p[2]) !== Math.sign(prevZ) && prevZ !== 0) {
      const u = prevZ / (prevZ - p[2]);
      const y = prevY + (p[1] - prevY) * u;
      clear = Math.min(clear, y - (H + TABLE.netH + BALL_R));
    }
    prevZ = p[2]; prevY = p[1];
    for (const e of ev) {
      if (e.type === 'net') netHit = true;
      if (e.type === 'table' || e.type === 'floor') bounces.push(e);
    }
    const need = mode === 'serve' ? 2 : 1;
    if (bounces.length >= need || w.ball.p[1] < 0.05) break;
  }
  const opp = -side;
  const land = mode === 'serve' ? bounces[1] : bounces[0];
  const first = bounces[0];
  let ok = !!land && land.type === 'table' && land.top && Math.sign(land.p[2]) === opp && !netHit;
  if (mode === 'serve') ok = ok && first.type === 'table' && first.top && Math.sign(first.p[2]) === side;
  return {
    ok, netHit, clear,
    land: land ? land.p : w.ball.p.slice(),
    vout: b.v, wout: b.w,
  };
}

// 라켓 법선 (ψ, θ)와 스윙(속도 S, 위쪽 각 β)을 찾아 목표 착지점 맞추기.
// combos = [{speed, beta}] 를 순서대로 시도, 격자 탐색 후 뉴턴법으로 다듬음
export function solve(ballIn, side, combos, target, mode, budget = 260) {
  let best = null, evals = 0;
  const consider = (psi, th, V) => {
    const n = normalFrom(side, psi, th);
    const r = evalShot(ballIn, n, V, mode, side);
    evals++;
    if (!r) return null;
    const err = Math.hypot(r.land[0] - target[0], r.land[2] - target[1]);
    if (r.ok && r.clear >= (mode === 'serve' ? 0.015 : 0.03) && (!best || err < best.err)) best = { n, V, res: r, err, psi, th };
    return { r, err };
  };
  for (const c of combos) {
    const fwdH = v3.norm([target[0] - ballIn.p[0], 0, target[1] - ballIn.p[2]]);
    const dir = v3.norm(v3.add(v3.mul(fwdH, Math.cos(c.beta)), [0, Math.sin(c.beta), 0]));
    const V = v3.mul(dir, c.speed);
    const psi0 = Math.atan2(fwdH[0], -side * fwdH[2]);
    let start = null;
    for (let th = -66; th <= 72; th += 6) {
      const o = consider(psi0, th * deg, V);
      if (!o) continue;
      const score = o.err + (o.r.ok ? 0 : 3);
      if (!start || score < start.score) start = { th: th * deg, score };
    }
    if (start) {
      let psi = psi0, th = start.th;
      for (let it = 0; it < 8 && evals < budget; it++) {
        const o = consider(psi, th, V);
        if (!o) break;
        const ex = o.r.land[0] - target[0], ez = o.r.land[2] - target[1];
        if (Math.hypot(ex, ez) < 0.02) break;
        const d = 0.004;
        const a = consider(psi + d, th, V), b = consider(psi, th + d, V);
        if (!a || !b) break;
        const J00 = (a.r.land[0] - o.r.land[0]) / d, J01 = (b.r.land[0] - o.r.land[0]) / d;
        const J10 = (a.r.land[2] - o.r.land[2]) / d, J11 = (b.r.land[2] - o.r.land[2]) / d;
        const det = J00 * J11 - J01 * J10;
        if (Math.abs(det) < 1e-9) break;
        let dpsi = (J11 * -ex - J01 * -ez) / det;
        let dth = (-J10 * -ex + J00 * -ez) / det;
        const m = Math.max(Math.abs(dpsi), Math.abs(dth));
        if (m > 0.12) { dpsi *= 0.12 / m; dth *= 0.12 / m; }
        psi += dpsi; th += dth;
      }
    }
    if (best && best.err < 0.06) break;
    if (evals >= budget) break;
  }
  return best;
}

export const STYLES = {
  drive: { name: 'drive', speed: 8.5, beta: 25 * deg },
  loop: { name: 'loop', speed: 10, beta: 42 * deg },
  push: { name: 'push', speed: 2.8, beta: -6 * deg },
  block: { name: 'block', speed: 2.2, beta: 8 * deg },
};
const variants = (st, k = 1) => [
  { speed: st.speed * k, beta: st.beta },
  { speed: st.speed * 0.8 * k, beta: st.beta + 8 * deg },
  { speed: st.speed * 1.2 * k, beta: st.beta - 8 * deg },
];

// ---- 계산만 하는 순수 함수 (웹 워커에서도 실행) ----
const H_ = H;
export function computeServe({ ball, side, level }) {
  const pr = predict(ball, 1.2, { dt: 0.002 });
  let hitS = null;
  for (const s of pr.samples) if (s.t > 0.15 && s.v[1] < 0 && s.p[1] <= H_ + 0.12) { hitS = s; break; }
  if (!hitS) return null;
  const tx = (Math.random() * 2 - 1) * 0.45;
  const tz = -side * (0.6 + Math.random() * 0.5);
  const combos = [];
  for (const sp of [3.6, 4.4, 3.0, 5.2]) for (const b of [-25, -10, 5, -40, 18]) combos.push({ speed: sp, beta: b * deg });
  const sol = solve(hitS, side, combos, [tx, tz], 'serve', 420);
  return sol ? { hitS, n: sol.n, V: sol.V, style: 'serve', face: 'fh' } : null;
}
export function computeReturn({ ball, side, body, level }) {
  const L = level;
  const pr = predict(ball, 2.2, { dt: 0.002 });
  const bounce = pr.events.find((e) => e.type === 'table' && e.top && Math.sign(e.p[2]) === side);
  if (!bounce) return null; // 아웃될 공 → 안 침
  let best = null;
  for (const s of pr.samples) {
    if (s.t < bounce.t + 0.06) continue;
    if (s.p[1] < H_ + 0.04 || s.p[1] > H_ + 0.75) continue;
    const z = side * s.p[2];
    if (z < HL - 0.3 || z > HL + 1.6) continue;
    if (Math.abs(s.p[0]) > HW + 1.0) continue;
    const stance = stanceFor(side, body, s.p);
    const travel = v3.len(v3.sub(stance.body, body));
    const late = travel / L.moveSpeed - (s.t - L.reaction);
    const score = (late > 0 ? 10 + late * 20 : 0) + Math.abs(s.p[1] - (H_ + 0.28)) * 3 + travel * 0.4 + (s.v[1] > 0 ? 0.6 : 0);
    if (!best || score < best.score) best = { s, score, stance };
  }
  if (!best) return null;
  const hitS = best.s;
  const tx = (Math.random() * 2 - 1) * L.targetX;
  const tz = -side * (L.targetDepth[0] + Math.random() * (L.targetDepth[1] - L.targetDepth[0]));
  const low = hitS.p[1] < H_ + 0.14;
  const back = incomingBackspin(hitS);
  let order;
  if (low || back > 250) order = [STYLES.push, STYLES.loop, STYLES.block];
  else if (v3.len(hitS.v) > 11) order = [STYLES.block, STYLES.drive];
  else order = Math.random() < 0.3 ? [STYLES.loop, STYLES.drive, STYLES.block] : [STYLES.drive, STYLES.loop, STYLES.block];
  const combos = order.flatMap((st) => variants(st, L.power || 1)); // 난이도별 스윙 세기
  const sol = solve(hitS, side, combos, [tx, tz], 'rally', 300);
  if (sol) return { hitS, n: sol.n, V: sol.V, style: 'rally', face: best.stance.face, stance: best.stance };
  // 해를 못 찾음: 대충 막기
  return {
    hitS, n: v3.norm([-hitS.v[0] * 0.05, 0.25, -side]), V: [0, 0.5, -side * 2], style: 'block',
    face: best.stance.face, stance: best.stance,
  };
}
function incomingBackspin(s) {
  const dir = v3.norm([s.v[0], 0, s.v[2]]);
  const topAxis = v3.norm(v3.cross([0, 1, 0], dir));
  return -v3.dot(s.w, topAxis);
}
function stanceFor(side, body, p) {
  const xr = side * p[0];
  const bodyX = body[0] * side;
  const face = xr - bodyX > -0.12 ? 'fh' : 'bh';
  const off = face === 'fh' ? 0.52 : -0.12;
  const bx = (xr - off) * side;
  const bz = side * Math.max(HL + 0.3, side * p[2] + 0.32);
  return { body: [bx, 0, bz], face };
}

export class CpuPlayer {
  constructor(index, level = CPU_LEVEL) {
    this.i = index;
    this.side = SIDE[index];
    this.level = level;
    this.right = [this.side, 0, 0];
    this.facing = [0, 0, -this.side];
    this.body = [0, 0, this.side * (HL + 0.55)];
    this.bodyTarget = this.body.slice();
    this.plan = null;
    this.ready();
  }
  // 대기 자세
  readyPose() {
    const p = v3.add(this.body, [this.side * 0.18, H + 0.2, -this.side * 0.35]);
    const n = this.facing;
    const q = paddleQuat(n, v3.norm(v3.add(v3.mul(this.right, 0.5), [0, 0.85, 0])), 'fh');
    return { p, q };
  }
  ready() {
    const r = this.readyPose();
    this.pose = { p: r.p, q: r.q, v: [0, 0, 0], w: [0, 0, 0] };
    this.plan = null;
  }
  // 서브 위치에 서기
  serveStance() {
    this.body = [this.side * -0.15, 0, this.side * (HL + 0.45)];
    this.bodyTarget = this.body.slice();
    this.ready();
  }
  freeHand() {
    // 왼손(공 든 손) 위치
    return v3.add(this.body, [-this.side * 0.25, H + 0.05, -this.side * 0.3]);
  }
  tossVelocity() {
    return [randn() * 0.03, 2.45 + randn() * 0.08, randn() * 0.03];
  }
  // 서브: 토스 속도를 먼저 정하고 그 궤적으로 미리 계획 (토스 전 hold 중에 계산)
  prepareServe() {
    this.serveToss = this.tossVelocity();
    return { ball: { p: this.freeHand(), v: this.serveToss, w: [0, 0, 0] }, side: this.side, level: this.level };
  }
  // 계산 결과 적용: r = computeServe/computeReturn 결과, t0 = 계산 기준 시각
  applyPlan(r, t0) {
    if (!r) { this.plan = null; return; }
    this._commit({ n: r.n, V: r.V, style: { name: r.style, speed: v3.len(r.V) } }, r.hitS, t0 + r.hitS.t, r.face, this.level, r.stance);
  }
  planServeSync(t0) {
    const args = this.prepareServe();
    this.applyPlan(computeServe(args), t0);
  }
  planReturn(ball, now) {
    this.applyPlan(computeReturn({ ball: { p: ball.p.slice(), v: ball.v.slice(), w: ball.w.slice() }, side: this.side, body: this.body.slice(), level: this.level }), now);
  }
  _commit(sol, hitS, tHit, face, L, stance) {
    // 사람 같은 오차 (서브는 실수 없이)
    const k = sol.style.name === 'serve' ? 0 : 1;
    const n = v3.norm(v3.add(sol.n, [randn() * L.angleNoise * k, randn() * L.angleNoise * k, randn() * L.angleNoise * k]));
    const V = v3.mul(sol.V, 1 + randn() * L.speedNoise * k);
    const tErr = randn() * L.timeNoise * k;
    const contactP = hitS.p; // 공 중심
    const pHit = v3.sub(contactP, v3.mul(n, BALL_R + PADDLE.h));
    const upHint = face === 'fh'
      ? v3.norm(v3.add(v3.mul(this.right, 0.55), [0, 0.8, 0]))
      : v3.norm(v3.add(v3.mul(this.right, -0.55), [0, 0.8, 0]));
    const qHit = paddleQuat(n, upHint, face);
    const Tsw = sol.style.speed > 6 ? 0.2 : 0.14;
    this.plan = {
      tHit: tHit + tErr, pHit, V, qHit, Tsw,
      pBack: v3.sub(pHit, v3.mul(V, Tsw * 0.5)),
      style: sol.style.name, face,
    };
    if (stance) this.bodyTarget = stance.body;
    else this.bodyTarget = this.body.slice();
    this.moveStart = tHit - hitS.t + L.reaction;
  }
  // 내가 공을 맞혔을 때
  onHit() { if (this.plan) this.plan.done = true; }
  // 매 프레임: 주어진 시각(프레임 끝)의 라켓 자세/속도
  update(now, dt) {
    // 몸 이동 (속도 제한)
    const d = v3.sub(this.bodyTarget, this.body);
    const dl = v3.len(d);
    const step = this.level.moveSpeed * dt;
    if (dl > 1e-4 && now >= (this.moveStart || 0)) this.body = dl <= step ? this.bodyTarget.slice() : v3.add(this.body, v3.mul(d, step / dl));
    // 몸이 아직 제자리에 못 왔으면 라켓도 그만큼 못 미침
    const lag = v3.sub(this.body, this.bodyTarget);
    const pl = this.plan;
    const prev = this.pose;
    let p, q, v;
    if (!pl) {
      const r = this.readyPose();
      const k = 1 - Math.exp(-dt * 8);
      p = v3.lerp(prev.p, r.p, k);
      q = quat.slerp(prev.q, r.q, k);
      v = v3.mul(v3.sub(p, prev.p), 1 / Math.max(dt, 1e-4));
    } else {
      const t0 = pl.tHit - pl.Tsw;
      if (now < t0) {
        // 백스윙 위치로 이동
        const k = 1 - Math.exp(-dt * 12);
        p = v3.lerp(prev.p, pl.pBack, k);
        q = quat.slerp(prev.q, pl.qHit, k);
        v = v3.mul(v3.sub(p, prev.p), 1 / Math.max(dt, 1e-4));
      } else if (now <= pl.tHit) {
        // 등가속 스윙: 백스윙(속도 0) → 타점(속도 V)
        const tau = (now - t0) / pl.Tsw;
        p = v3.add(v3.add(pl.pBack, lag), v3.mul(pl.V, pl.Tsw * 0.5 * tau * tau));
        v = v3.mul(pl.V, tau);
        q = pl.qHit;
      } else {
        // 팔로스루 (맞힌 뒤엔 짧게 멈춤)
        const ft = pl.done ? 0.07 : 0.2, t = Math.min(now - pl.tHit, ft);
        p = v3.add(v3.add(pl.pHit, lag), v3.mul(pl.V, t - (0.5 * t * t) / ft));
        v = v3.mul(pl.V, 1 - t / ft);
        q = pl.qHit;
        if (now - pl.tHit > 0.45) this.plan = null;
      }
    }
    this.pose = { p, q, v, w: [0, 0, 0] };
    return this.pose;
  }
}
