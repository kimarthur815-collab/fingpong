// FINGPONG 물리엔진 — 단위: m, s, kg, rad
// 좌표: x = 탁구대 폭 방향(1P 기준 오른쪽 +), y = 위, z = 탁구대 길이 방향(1P 쪽이 +)
//
// 근거 자료
//  - 항력 C_D(속도, 스핀 파라미터), 마그누스 C_M(속도, 회전): arXiv 2606.28805
//    "Physics Models for Sim-to-Real Transfer in Professional-Level Robot Table Tennis" 표 I~III
//  - 충돌(점 접촉 임펄스, 구름/미끄럼 판정 α, 얇은 껍질 κ=3/2): Nakashima et al. 2010 → 위 논문 형식
//  - 탁구대 마찰 μ=0.25, 반발 e=0.96-0.02|vn| (2606.28805의 0.98-0.02|vn|을 ITTF 규정 "30cm 낙하 → 약 23cm"에 맞춤)
//  - 라켓(평면 러버) 반발 e=0.878-0.020|vn|, 접선 반발 e_t=0.819-0.010|vt|, 법선축 회전 감쇠 0.805 (2606.28805 표 IV)
//  - 비행 중 회전 감쇠: 드라이브 한 번에 3~4% 감소 (Zhang & Wu) → 이동거리 1m당 1.1%

export const G = 9.81;
export const BALL_M = 0.0027;
export const BALL_R = 0.020;
export const KAPPA = 1.5; // m r^2 / I (얇은 구 껍질)
export const BALL_I = BALL_M * BALL_R * BALL_R / KAPPA;

const RHO = 1.204; // 공기 밀도 (20°C)
const AREA = Math.PI * BALL_R * BALL_R;
const VOL = (4 / 3) * Math.PI * BALL_R ** 3;
const KD = (0.5 * RHO * AREA) / BALL_M; // 항력 가속도 = KD * Cd * |v| * v
const KM = (RHO * VOL) / BALL_M; // 마그누스 가속도 = KM * Cm * (ω × v)
export const SPIN_DECAY = 0.011; // 이동 1m당 회전 감소율 (임시값, 근거는 위 주석)

export const TABLE = {
  L: 2.74, W: 1.525, H: 0.76, T: 0.03,
  netH: 0.1525, netOver: 0.1525, netT: 0.004,
};

// ---------------- 공기역학 계수 ----------------
const CD_V = [2.5, 7.5, 12.5, 17.5];
const CD_SP = [
  [0, 0.3, 0.7, 0.95, 1.5, 2.0],
  [0, 0.4, 0.75, 1.1, 1.3, 2.0],
  [0, 0.4, 0.62, 0.95, 1.3, 2.0],
  [0, 0.4, 0.5, 0.84, 1.2, 2.0],
];
const CD_VAL = [
  [0.55, 0.55, 0.55, 0.55, 0.55, 0.55],
  [0.49, 0.49, 0.55, 0.48, 0.53, 0.53],
  [0.47, 0.47, 0.53, 0.41, 0.48, 0.48],
  [0.47, 0.47, 0.51, 0.37, 0.45, 0.45],
];
function pwl(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i]) {
      const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return ys[i - 1] + t * (ys[i] - ys[i - 1]);
    }
  }
  return ys[ys.length - 1];
}
export function dragCoeff(v, sp) {
  const row = (i) => pwl(CD_SP[i], CD_VAL[i], sp);
  if (v <= CD_V[0]) return row(0);
  if (v >= CD_V[3]) {
    const a = row(2), b = row(3);
    const x = Math.min(v, 30);
    return Math.min(0.6, Math.max(0.3, b + ((b - a) * (x - 17.5)) / 5));
  }
  for (let i = 1; i < 4; i++) {
    if (v <= CD_V[i]) {
      const t = (v - CD_V[i - 1]) / (CD_V[i] - CD_V[i - 1]);
      return row(i - 1) + t * (row(i) - row(i - 1));
    }
  }
  return row(3);
}

const CM_V = [2.0, 3.5, 7.5, 10.5, 13.5, 17.0];
const CM_M1 = [0, -1.1e-3, -8.0e-4, -6.58e-4, -5.6e-4, -4.48e-4];
const CM_S = [0.08, 0.31, 0.37, 0.375, 0.383, 0.371];
const CM_WB = [150, 200, 350, 440, 550, 650];
const CM_A = [-1.852e-7, -1.667e-7, -2.0e-7, -2.604e-7, -3.571e-7, -1.0e-7];
const CM_B = [-1.296e-4, -3.333e-5, 1.7e-4, 3.646e-4, 5.357e-4, 2.3e-4];
const CM_C = [0.0983, 0.1, 0.0587, -0.0225, -0.0893, -0.0375];
function cmRow(i, w) {
  const c = w <= CM_WB[i] ? CM_M1[i] * w + CM_S[i] : CM_A[i] * w * w + CM_B[i] * w + CM_C[i];
  return c > 0 ? c : 0;
}
export function magnusCoeff(v, w) {
  w = Math.min(w, 1000); // 측정 범위 밖은 끝값 유지
  if (v <= CM_V[0]) return cmRow(0, w);
  if (v >= CM_V[5]) return cmRow(5, w);
  for (let i = 1; i < 6; i++) {
    if (v <= CM_V[i]) {
      const t = (v - CM_V[i - 1]) / (CM_V[i] - CM_V[i - 1]);
      return cmRow(i - 1, w) + t * (cmRow(i, w) - cmRow(i - 1, w));
    }
  }
  return cmRow(5, w);
}

// ---------------- 작은 벡터/쿼터니언 도구 ----------------
export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
};
export const quat = {
  // [x, y, z, w]
  rotate(q, v) {
    const [x, y, z, w] = q;
    const ix = w * v[0] + y * v[2] - z * v[1];
    const iy = w * v[1] + z * v[0] - x * v[2];
    const iz = w * v[2] + x * v[1] - y * v[0];
    const iw = -x * v[0] - y * v[1] - z * v[2];
    return [
      ix * w + iw * -x + iy * -z - iz * -y,
      iy * w + iw * -y + iz * -x - ix * -z,
      iz * w + iw * -z + ix * -y - iy * -x,
    ];
  },
  conj: (q) => [-q[0], -q[1], -q[2], q[3]],
  mul(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  },
  slerp(a, b, t) {
    let [bx, by, bz, bw] = b;
    let c = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
    if (c < 0) { c = -c; bx = -bx; by = -by; bz = -bz; bw = -bw; }
    let k0, k1;
    if (c > 0.9995) { k0 = 1 - t; k1 = t; } else {
      const th = Math.acos(c), s = Math.sin(th);
      k0 = Math.sin((1 - t) * th) / s; k1 = Math.sin(t * th) / s;
    }
    const r = [a[0] * k0 + bx * k1, a[1] * k0 + by * k1, a[2] * k0 + bz * k1, a[3] * k0 + bw * k1];
    const l = Math.hypot(r[0], r[1], r[2], r[3]) || 1;
    return [r[0] / l, r[1] / l, r[2] / l, r[3] / l];
  },
  fromAxisAngle(ax, ang) {
    const s = Math.sin(ang / 2);
    return [ax[0] * s, ax[1] * s, ax[2] * s, Math.cos(ang / 2)];
  },
  // 각속도 w(rad/s, 월드)로 dt만큼 회전
  integrate(q, w, dt) {
    const a = Math.hypot(w[0], w[1], w[2]);
    if (a * dt < 1e-9) return q.slice();
    const d = quat.fromAxisAngle([w[0] / a, w[1] / a, w[2] / a], a * dt);
    const r = quat.mul(d, q);
    const l = Math.hypot(r[0], r[1], r[2], r[3]);
    return [r[0] / l, r[1] / l, r[2] / l, r[3] / l];
  },
};

// ---------------- 충돌 재질 ----------------
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const MAT = {
  table: { en: (vn) => (vn < 0.1 ? 0 : clamp(0.96 - 0.02 * vn, 0.7, 0.95)), mu: 0.25, grip: () => 0.4, es: 1 },
  // 네트는 그물이라 거의 튀지 않음, 위쪽 테이프는 조금 더 튐 (임시값)
  net: { en: (vn, n) => 0.12 + 0.35 * Math.max(0, n[1]), mu: 0.3, grip: () => 0.4, es: 1 },
  floor: { en: (vn) => (vn < 0.1 ? 0 : clamp(0.85 - 0.02 * vn, 0.6, 0.88)), mu: 0.3, grip: () => 0.4, es: 1 },
  // 평면(인버티드) 러버. 접선 반발이 있어 '구름'보다 더 많이 회전이 걸림. μ_r 은 임시값
  rubber: {
    en: (vn) => clamp(0.878 - 0.02 * vn, 0.45, 0.9),
    mu: 1.0,
    grip: (vt) => (1 + clamp(0.819 - 0.01 * vt, 0, 0.82)) / (1 + KAPPA),
    es: 0.805,
  },
};

// 공(b: {p,v,w})이 법선 n(표면→공) 방향의 면에 부딪힘. vs = 접촉점에서 표면 속도
export function impact(b, n, vs, mat) {
  const vr = [b.v[0] - vs[0], b.v[1] - vs[1], b.v[2] - vs[2]];
  const vn = vr[0] * n[0] + vr[1] * n[1] + vr[2] * n[2];
  if (vn >= 0) return false;
  const avn = -vn;
  // 접촉점 미끄럼 속도 = vr + ω × (−r n)
  const wxn = v3.cross(b.w, n);
  const vc = [vr[0] - BALL_R * wxn[0], vr[1] - BALL_R * wxn[1], vr[2] - BALL_R * wxn[2]];
  const vcn = vc[0] * n[0] + vc[1] * n[1] + vc[2] * n[2];
  const vt = [vc[0] - vcn * n[0], vc[1] - vcn * n[1], vc[2] - vcn * n[2]];
  const slip = Math.hypot(vt[0], vt[1], vt[2]);
  const e = mat.en(avn, n);
  const jn = (1 + e) * avn; // 법선 임펄스 / m
  let jt = [0, 0, 0];
  if (slip > 1e-6) {
    const alpha = Math.min(mat.grip(slip), (mat.mu * (1 + e) * avn) / slip);
    jt = [-alpha * vt[0], -alpha * vt[1], -alpha * vt[2]]; // 접선 임펄스 / m
  }
  b.v[0] += jn * n[0] + jt[0];
  b.v[1] += jn * n[1] + jt[1];
  b.v[2] += jn * n[2] + jt[2];
  // Δω = r (J_t × n) / I = (κ / r) (jt × n)
  const d = v3.cross(jt, n);
  const k = KAPPA / BALL_R;
  b.w[0] += k * d[0];
  b.w[1] += k * d[1];
  b.w[2] += k * d[2];
  if (mat.es !== 1) {
    const wn = b.w[0] * n[0] + b.w[1] * n[1] + b.w[2] * n[2];
    const dd = (mat.es - 1) * wn;
    b.w[0] += dd * n[0];
    b.w[1] += dd * n[1];
    b.w[2] += dd * n[2];
  }
  return true;
}

// ---------------- 비행 (RK4, 계수는 스텝 시작값 고정) ----------------
function deriv(v, w, cd, cm, out) {
  const s = Math.hypot(v[0], v[1], v[2]);
  const kd = KD * cd * s;
  const km = KM * cm;
  out[0] = -kd * v[0] + km * (w[1] * v[2] - w[2] * v[1]);
  out[1] = -kd * v[1] + km * (w[2] * v[0] - w[0] * v[2]) - G;
  out[2] = -kd * v[2] + km * (w[0] * v[1] - w[1] * v[0]);
  return s;
}
const _k = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
export function flightStep(b, dt) {
  const sp = Math.hypot(b.v[0], b.v[1], b.v[2]);
  const ws = Math.hypot(b.w[0], b.w[1], b.w[2]);
  const cd = dragCoeff(sp, sp > 1e-3 ? (BALL_R * ws) / sp : 0);
  const cm = magnusCoeff(sp, ws);
  const v0 = b.v, w = b.w;
  deriv(v0, w, cd, cm, _k[0]);
  const v1 = [v0[0] + 0.5 * dt * _k[0][0], v0[1] + 0.5 * dt * _k[0][1], v0[2] + 0.5 * dt * _k[0][2]];
  deriv(v1, w, cd, cm, _k[1]);
  const v2 = [v0[0] + 0.5 * dt * _k[1][0], v0[1] + 0.5 * dt * _k[1][1], v0[2] + 0.5 * dt * _k[1][2]];
  deriv(v2, w, cd, cm, _k[2]);
  const v3_ = [v0[0] + dt * _k[2][0], v0[1] + dt * _k[2][1], v0[2] + dt * _k[2][2]];
  deriv(v3_, w, cd, cm, _k[3]);
  for (let i = 0; i < 3; i++) {
    b.p[i] += (dt / 6) * (v0[i] + 2 * v1[i] + 2 * v2[i] + v3_[i]);
    b.v[i] += (dt / 6) * (_k[0][i] + 2 * _k[1][i] + 2 * _k[2][i] + _k[3][i]);
  }
  const decay = Math.exp(-SPIN_DECAY * sp * dt);
  b.w[0] *= decay; b.w[1] *= decay; b.w[2] *= decay;
}

// ---------------- 정적 충돌체 ----------------
const T = TABLE;
const BOX_TABLE = { min: [-T.W / 2, T.H - T.T, -T.L / 2], max: [T.W / 2, T.H, T.L / 2] };
const BOX_NET = {
  min: [-(T.W / 2 + T.netOver), T.H, -T.netT / 2],
  max: [T.W / 2 + T.netOver, T.H + T.netH, T.netT / 2],
};
function sphereBox(p, box) {
  const cx = clamp(p[0], box.min[0], box.max[0]);
  const cy = clamp(p[1], box.min[1], box.max[1]);
  const cz = clamp(p[2], box.min[2], box.max[2]);
  const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
  const d = Math.hypot(dx, dy, dz);
  if (d >= BALL_R) return null;
  if (d > 1e-9) return { n: [dx / d, dy / d, dz / d], c: [cx, cy, cz], depth: BALL_R - d };
  // 중심이 상자 안: 가장 가까운 면으로
  const pen = [
    [p[0] - box.min[0], [-1, 0, 0]], [box.max[0] - p[0], [1, 0, 0]],
    [p[1] - box.min[1], [0, -1, 0]], [box.max[1] - p[1], [0, 1, 0]],
    [p[2] - box.min[2], [0, 0, -1]], [box.max[2] - p[2], [0, 0, 1]],
  ].sort((a, b) => a[0] - b[0])[0];
  return { n: pen[1], c: p.slice(), depth: BALL_R + pen[0] };
}
function floorHit(p) {
  return p[1] < BALL_R ? { n: [0, 1, 0], c: [p[0], 0, p[2]], depth: BALL_R - p[1] } : null;
}

const STATIC = [
  { kind: 'table', test: (p) => sphereBox(p, BOX_TABLE), mat: MAT.table },
  { kind: 'net', test: (p) => sphereBox(p, BOX_NET), mat: MAT.net },
  { kind: 'floor', test: floorHit, mat: MAT.floor },
];

// ---------------- 라켓 ----------------
// 라켓 로컬 좌표: 원점 = 판 중심, +y = 판 위쪽(손잡이 반대), +z = 포핸드(빨강) 면 법선
export const PADDLE = { ax: 0.075, ay: 0.0785, h: 0.005, handle: 0.1 };

// 라켓 1개: 프레임 시작/끝 자세(p0,q0)→(p1,q1), 임펄스용 속도 v(선), w(각)
export function makePaddle(id, opts = {}) {
  return {
    id,
    p0: [0, 1, 0], q0: [0, 0, 0, 1], p1: [0, 1, 0], q1: [0, 0, 0, 1],
    v: [0, 0, 0], w: [0, 0, 0],
    margin: opts.margin || 0, // 타격 보정 (판 가장자리 확장, m)
    enabled: true,
    cooldown: 0,
  };
}
// 프레임 경계: 새 자세 지정 (이전 끝 자세가 새 시작 자세)
export function setPaddlePose(pd, p, q, v, w) {
  pd.p0 = pd.p1; pd.q0 = pd.q1;
  pd.p1 = p.slice(); pd.q1 = q.slice();
  pd.v = v.slice(); pd.w = w.slice();
}
export function teleportPaddle(pd, p, q) {
  pd.p0 = p.slice(); pd.q0 = q.slice(); pd.p1 = p.slice(); pd.q1 = q.slice();
  pd.v = [0, 0, 0]; pd.w = [0, 0, 0];
}

function paddleLocal(pd, s, bp) {
  const P = v3.lerp(pd.p0, pd.p1, s);
  const Q = quat.slerp(pd.q0, pd.q1, s);
  return { L: quat.rotate(quat.conj(Q), v3.sub(bp, P)), P, Q };
}

// ---------------- 세계 ----------------
export class World {
  constructor() {
    this.t = 0;
    this.ball = { p: [0, 1.2, 0], v: [0, 0, 0], w: [0, 0, 0] };
    this.live = false; // false면 공이 손에 들려 있거나 멈춤
    this.paddles = [];
    this.maxSub = 0.001;
  }
  setBall(p, v, w = [0, 0, 0]) {
    this.ball.p = p.slice(); this.ball.v = v.slice(); this.ball.w = w.slice();
  }
  // dt 동안 진행. 라켓 자세는 프레임 동안 (p0,q0)→(p1,q1) 보간
  step(dt) {
    const events = [];
    const n = Math.max(1, Math.ceil(dt / this.maxSub - 1e-9));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const s0 = i / n, s1 = (i + 1) / n;
      if (this.live) this._substep(h, s0, s1, events);
      this.t += h;
    }
    for (const pd of this.paddles) pd.cooldown = Math.max(0, pd.cooldown - dt);
    return events;
  }
  _substep(h, s0, s1, events) {
    const b = this.ball;
    const pPrev = b.p.slice();
    const vPrev = b.v.slice();
    flightStep(b, h);
    // 1) 라켓 (연속 충돌)
    for (const pd of this.paddles) {
      if (!pd.enabled || pd.cooldown > 0) continue;
      const hit = this._paddleSweep(pd, pPrev, vPrev, s0, s1);
      if (hit) {
        events.push(hit);
        pd.cooldown = 0.1; // 같은 라켓 연속 접촉 방지 (실제 접촉은 1ms 남짓)
        return; // 이번 스텝 남은 시간은 무시(1ms 이하)
      }
    }
    // 2) 탁구대·네트·바닥: 이동 구간을 나눠 검사 후 이분법으로 접촉 시점
    for (const c of STATIC) {
      const samples = 4;
      let prevS = 0;
      for (let k = 1; k <= samples; k++) {
        const s = k / samples;
        const hit = c.test(v3.lerp(pPrev, b.p, s));
        if (!hit) { prevS = s; continue; }
        let lo = prevS, hi = s;
        if (c.test(v3.lerp(pPrev, b.p, lo))) { lo = hi = 0; } // 이미 겹쳐 있음
        for (let it = 0; it < 7 && hi - lo > 1e-4; it++) {
          const mid = (lo + hi) / 2;
          if (c.test(v3.lerp(pPrev, b.p, mid))) hi = mid; else lo = mid;
        }
        const pc = v3.lerp(pPrev, b.p, hi);
        const info = c.test(pc) || hit;
        const vc = v3.lerp(vPrev, b.v, hi);
        const bb = { p: pc, v: vc, w: b.w };
        const vin = vc.slice();
        if (impact(bb, info.n, [0, 0, 0], c.mat)) {
          // 접촉면 밖으로 밀어내고 남은 시간만큼 직선 이동
          const push = info.depth + 1e-5;
          const rest = (1 - hi) * h;
          b.p = [pc[0] + info.n[0] * push + bb.v[0] * rest, pc[1] + info.n[1] * push + bb.v[1] * rest, pc[2] + info.n[2] * push + bb.v[2] * rest];
          b.v = bb.v;
          events.push({
            type: c.kind, t: this.t + hi * h, p: pc, n: info.n, vin, vout: b.v.slice(),
            side: pc[2] >= 0 ? 1 : -1, top: info.n[1] > 0.5,
          });
        } else {
          const push = info.depth + 1e-5;
          b.p = [pc[0] + info.n[0] * push, pc[1] + info.n[1] * push, pc[2] + info.n[2] * push];
        }
        break;
      }
    }
  }
  _paddleSweep(pd, pPrev, vPrev, s0, s1) {
    const b = this.ball;
    const A = paddleLocal(pd, s0, pPrev);
    const B = paddleLocal(pd, s1, b.p);
    const reach = PADDLE.h + BALL_R;
    const ex = PADDLE.ax + pd.margin, ey = PADDLE.ay + pd.margin;
    for (const side of [1, -1]) {
      const f0 = side * A.L[2] - reach;
      const f1 = side * B.L[2] - reach;
      if (!(f0 > 0 && f1 <= 0)) continue;
      const u = f0 / (f0 - f1);
      const lx = A.L[0] + (B.L[0] - A.L[0]) * u;
      const ly = A.L[1] + (B.L[1] - A.L[1]) * u;
      if ((lx / ex) ** 2 + (ly / ey) ** 2 > 1) continue;
      // 접촉 시점 상태
      const s = s0 + (s1 - s0) * u;
      const P = v3.lerp(pd.p0, pd.p1, s);
      const Q = quat.slerp(pd.q0, pd.q1, s);
      const n = quat.rotate(Q, [0, 0, side]);
      const bp = v3.lerp(pPrev, b.p, u);
      const bv = v3.lerp(vPrev, b.v, u);
      const c = v3.sub(bp, v3.mul(n, BALL_R)); // 접촉점
      const vs = v3.add(pd.v, v3.cross(pd.w, v3.sub(c, P)));
      const bb = { p: bp, v: bv, w: b.w };
      const vin = bv.slice(), win = b.w.slice();
      if (!impact(bb, n, vs, MAT.rubber)) continue;
      // 라켓 면 바깥으로 배치
      const lp = quat.rotate(Q, [lx, ly, side * (reach + 1e-4)]);
      b.p = v3.add(P, lp);
      b.v = bb.v;
      return {
        type: 'paddle', id: pd.id, face: side > 0 ? 'fh' : 'bh', t: this.t,
        p: b.p.slice(), vin, win, vout: b.v.slice(), wout: b.w.slice(), vpaddle: vs, n,
        offset: [lx, ly],
      };
    }
    return null;
  }
}

// 예측: 라켓 없이 정적 충돌만으로 앞으로 simulate. 매 dt마다 상태 기록
export function predict(ball, tMax, opts = {}) {
  const dt = opts.dt || 0.002;
  const w = new World();
  w.maxSub = dt;
  w.live = true;
  w.setBall(ball.p, ball.v, ball.w);
  const out = [];
  const events = [];
  let t = 0;
  out.push({ t, p: w.ball.p.slice(), v: w.ball.v.slice(), w: w.ball.w.slice() });
  while (t < tMax) {
    const ev = w.step(dt);
    t += dt;
    for (const e of ev) { e.t = t; events.push(e); }
    out.push({ t, p: w.ball.p.slice(), v: w.ball.v.slice(), w: w.ball.w.slice() });
    if (opts.stopOnFloor && ev.some((e) => e.type === 'floor')) break;
    if (opts.until && opts.until(w.ball, ev, t)) break;
  }
  return { samples: out, events };
}
