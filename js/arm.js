// 라켓 팔 자세 풀기.
// 손 방향(폰)과 손목 목표 위치가 주어지면, 사람 팔로 가능한 자세 안에서 팔꿈치 위치(팔이 도는 각)를 고르고,
// 그래도 안 되면 손목 위치를 조금 옮긴다.
//  - 손목: 젖힘(-)·굽힘(+), 그리고 라켓 손잡이 기준으로 아래팔이 새끼손가락 쪽으로 기운 각
//    (셰이크핸드는 손잡이를 대각선으로 쥐어 약 35°, 폰을 망치 쥐듯 쥐면 약 90° — 둘 다 되게 넓게)
//  - 아래팔 회전(엎침·뒤침): 팔꿈치를 굽혔을 때 손바닥이 몸 안쪽을 보는 자세에서 ±85°
//  - 팔꿈치: 최대 145° 굽힘, 몸통을 뚫지 않게, 등 뒤나 몸 반대편으로 너무 안 가게
import { v3 } from './physics.js';

const D = Math.PI / 180;
export const ARM = {
  eMin: -75 * D, eMax: 60 * D, eC: -20 * D, // 손목 젖힘(-)~굽힘(+)과 편한 가운데
  uMin: -10 * D, uMax: 110 * D, uC: 40 * D, // 손잡이 → 아래팔이 새끼손가락 쪽으로 기운 각과 편한 가운데
  pron: 85 * D, // 아래팔 회전 한계
  flexMax: 145 * D, // 팔꿈치 최대 굽힘
};
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const over = (x, a, b) => (x < a ? a - x : x > b ? x - b : 0);
const d2 = (a, b) => { const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2]; return x * x + y * y + z * z; };

// 손 프레임: t = 손잡이→라켓 머리, n = 손바닥(포핸드 면) 쪽, hs = 오른손 1 / 왼손 -1
export function handFrame(t, n, hs) {
  const thumb = v3.mul(v3.norm(v3.cross(t, n)), hs);
  return { t, n, thumb, pinky: v3.mul(thumb, -1) };
}
// 손목 각 (e: 굽힘, u: 새끼 쪽 기울기) → 아래팔 방향(팔꿈치→손목)
export function forearmDir(H, e, u) {
  const a = v3.add(v3.mul(H.t, Math.cos(u)), v3.mul(H.pinky, Math.sin(u)));
  return v3.norm(v3.add(v3.mul(a, Math.cos(e)), v3.mul(H.n, -Math.sin(e))));
}
// 아래팔 방향 → 손목 각
export function wristAngles(H, d) {
  const dn = v3.dot(d, H.n);
  const e = Math.asin(clamp(-dn, -1, 1));
  const p = v3.sub(d, v3.mul(H.n, dn));
  return { e, u: Math.atan2(v3.dot(p, H.pinky), v3.dot(p, H.t)) };
}
// 아래팔 회전각: 팔꿈치 경첩 축(몸 안쪽)에서 손바닥이 얼마나 돌았나 (0 = 손바닥이 몸 안쪽)
export function pronation(H, S, E, W, e, u, hs) {
  const du = v3.norm(v3.sub(E, S)), d = v3.norm(v3.sub(W, E));
  const h = v3.cross(du, d);
  const hl = v3.len(h);
  if (hl < 1e-3) return { rho: 0, w: 0 };
  const m = v3.mul(h, -hs / hl); // (위팔 × 아래팔)은 오른팔에서 바깥쪽 → 안쪽은 반대
  const a = v3.add(v3.mul(H.t, Math.cos(u)), v3.mul(H.pinky, Math.sin(u)));
  let pf = v3.add(v3.mul(a, Math.sin(e)), v3.mul(H.n, Math.cos(e)));
  pf = v3.norm(v3.sub(pf, v3.mul(d, v3.dot(pf, d))));
  return { rho: Math.atan2(v3.dot(v3.cross(m, pf), d), v3.dot(m, pf)), w: Math.min(1, hl / 0.3) };
}

// 몸통 근처 벌점 (팔꿈치·아래팔 가운데): 몸통 속, 등 뒤 깊이, 몸 반대편, 어깨보다 한참 위
function bodyPen(P, B, hs) {
  const rel = v3.sub(P, B.chest);
  const lat = v3.dot(rel, B.R) * hs; // 라켓 쪽 +
  const fwd = v3.dot(rel, B.F);
  let pen = 0;
  if (P[1] > B.hipY - 0.05 && P[1] < B.shY + 0.1) {
    const q = (lat / 0.17) ** 2 + (fwd / 0.12) ** 2;
    if (q < 1) pen += 30 * (1 - q) ** 2 + 2;
  }
  if (fwd < -0.2) pen += 200 * (-0.2 - fwd) ** 2;
  if (lat < 0.02) pen += 100 * (0.02 - lat) ** 2;
  if (P[1] > B.shY + 0.1) pen += 50 * (P[1] - B.shY - 0.1) ** 2;
  return pen;
}
// 손이 몸통 속이면 앞으로 꺼냄
function handOut(W, B, hs) {
  if (W[1] < B.hipY - 0.05 || W[1] > B.shY + 0.1) return W;
  const rel = v3.sub(W, B.chest);
  const lat = v3.dot(rel, B.R) * hs, fwd = v3.dot(rel, B.F);
  const a = 0.2, b = 0.15;
  if ((lat / a) ** 2 + (fwd / b) ** 2 >= 1) return W;
  const need = b * Math.sqrt(Math.max(0, 1 - (lat / a) ** 2));
  return v3.add(W, v3.mul(B.F, need - fwd));
}

// o: { S 어깨, W 손목 목표, H 손 프레임, hs, B 몸통 {U,F,R,chest,hipY,shY}, Lu, Lf, Eprev?, Epref?, kPref?, fixedW?, maxMove? }
// fixedW: 손목은 안 옮김(팔꿈치만 고름). maxMove: 손목을 이보다 많이 옮겨야 하면 안 옮김 (카메라를 믿을 때)
// elbowStep: 팔꿈치가 한 번에 원 둘레로 움직일 수 있는 거리(m) — 반대편으로 순간이동하지 않고 빠르게 돌아가게
// 돌려줌: { E 팔꿈치, W 손목, d 아래팔 방향, moved 손목을 옮긴 거리 }
export function solveArm(o) {
  const { S, H, hs, B, Lu, Lf } = o;
  let W = o.fixedW ? o.W.slice() : handOut(o.W, B, hs);
  const Lmax = Lu + Lf - 0.004;
  const Lmin = Math.sqrt(Lu * Lu + Lf * Lf - 2 * Lu * Lf * Math.cos(Math.PI - ARM.flexMax)) + 0.004;
  let dv = v3.sub(W, S);
  let Dd = v3.len(dv);
  const nd = Dd > 1e-6 ? v3.mul(dv, 1 / Dd) : B.F;
  const Dc = clamp(Dd, Lmin, Lmax);
  const Wc = v3.add(S, v3.mul(nd, Dc));
  // 팔꿈치가 놓일 수 있는 원 (어깨-손목 축 둘레)
  const cosA = clamp((Lu * Lu + Dc * Dc - Lf * Lf) / (2 * Lu * Dc), -1, 1);
  const C0 = v3.add(S, v3.mul(nd, Lu * cosA));
  const rc = Lu * Math.sqrt(1 - cosA * cosA);
  let e1 = v3.sub([0, -1, 0], v3.mul(nd, -nd[1]));
  if (v3.len(e1) < 1e-3) e1 = v3.sub(B.R, v3.mul(nd, v3.dot(B.R, nd)));
  e1 = v3.norm(e1);
  const e2 = v3.cross(nd, e1);
  const elbowAt = (phi) => v3.add(C0, v3.add(v3.mul(e1, rc * Math.cos(phi)), v3.mul(e2, rc * Math.sin(phi))));
  const kPref = o.kPref == null ? 6 : o.kPref;
  const cost = (E) => {
    const d = v3.norm(v3.sub(Wc, E));
    const { e, u } = wristAngles(H, d);
    let c = 40 * (over(e, ARM.eMin, ARM.eMax) ** 2 + over(u, ARM.uMin, ARM.uMax) ** 2) + 0.3 * ((e - ARM.eC) ** 2 + (u - ARM.uC) ** 2);
    const pr = pronation(H, S, E, Wc, e, u, hs);
    c += pr.w * (40 * over(Math.abs(pr.rho), 0, ARM.pron) ** 2 + 0.15 * pr.rho * pr.rho);
    c += bodyPen(E, B, hs) + 0.5 * bodyPen(v3.lerp(E, Wc, 0.5), B, hs);
    if (o.Epref) c += kPref * d2(E, o.Epref);
    if (o.Eprev) c += 3 * d2(E, o.Eprev);
    return c;
  };
  // 36방향 + 지난 팔꿈치·바라는 팔꿈치 쪽을 본 뒤, 가장 좋은 곳 주변을 좁혀 찾음
  let bp = 0, bc = Infinity;
  const phiOf = (P) => { const r = v3.sub(P, C0); return Math.atan2(v3.dot(r, e2), v3.dot(r, e1)); };
  const cands = [];
  for (let k = 0; k < 36; k++) cands.push((k / 36) * 2 * Math.PI);
  if (o.Eprev) cands.push(phiOf(o.Eprev));
  if (o.Epref) cands.push(phiOf(o.Epref));
  for (const phi of cands) {
    const c = cost(elbowAt(phi));
    if (c < bc) { bc = c; bp = phi; }
  }
  let lo = bp - 10 * D, hi = bp + 10 * D;
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo);
  let f1 = cost(elbowAt(x1)), f2 = cost(elbowAt(x2));
  for (let k = 0; k < 12; k++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = cost(elbowAt(x1)); }
    else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = cost(elbowAt(x2)); }
  }
  let phi = (lo + hi) / 2;
  let limited = false;
  if (o.Eprev && o.elbowStep && rc > 1e-3) {
    const p0 = phiOf(o.Eprev);
    const dp = Math.atan2(Math.sin(phi - p0), Math.cos(phi - p0));
    const mx = o.elbowStep / rc;
    if (Math.abs(dp) > mx) { phi = p0 + Math.sign(dp) * mx; limited = true; }
  }
  let E = elbowAt(phi);
  let d = v3.norm(v3.sub(Wc, E));
  W = Wc; // 팔 길이 안으로
  if (!o.fixedW && !limited) {
    // 어떤 팔꿈치로도 손목이 한계를 넘으면: 손목을 한계까지만 꺾고 손 위치를 옮김
    const { e, u } = wristAngles(H, d);
    const ec = clamp(e, ARM.eMin, ARM.eMax), uc = clamp(u, ARM.uMin, ARM.uMax);
    if (ec !== e || uc !== u) {
      const d2_ = forearmDir(H, ec, uc);
      const E2 = v3.add(S, v3.mul(v3.norm(v3.sub(v3.sub(Wc, v3.mul(d2_, Lf)), S)), Lu));
      const W2 = v3.add(E2, v3.mul(d2_, Lf));
      if (o.maxMove == null || Math.sqrt(d2(W2, Wc)) <= o.maxMove) { d = d2_; E = E2; W = W2; }
    }
  }
  return { E, W, d, phi, moved: Math.sqrt(d2(W, o.W)) };
}

// 지금 자세가 한계를 얼마나 넘었나 (라디안 합: 손목 굽힘·기울기 + 아래팔 회전)
export function armViolation(S, E, W, H, hs) {
  const d = v3.norm(v3.sub(W, E));
  const { e, u } = wristAngles(H, d);
  const pr = pronation(H, S, E, W, e, u, hs);
  return over(e, ARM.eMin, ARM.eMax) + over(u, ARM.uMin, ARM.uMax) + pr.w * over(Math.abs(pr.rho), 0, ARM.pron);
}

// 그리기용 손 방향(손목→손가락): 손잡이에서 새끼 쪽으로 기운 각 u 중 손목 옆굽힘(-20°~30°)을 뺀 나머지는 쥔 각도
export function handAxis(H, d) {
  const { u } = wristAngles(H, d);
  const dev = clamp(u - ARM.uC, -20 * D, 30 * D);
  const g = u - dev;
  return v3.norm(v3.add(v3.mul(H.t, Math.cos(g)), v3.mul(H.pinky, Math.sin(g))));
}

// 카메라 없을 때: 손목은 편한 각도로 고정하고, 팔꿈치를 어깨 둘레 어디에 둘지 골라서 손 위치를 정함
// (라켓을 왼쪽으로 눕히면 팔꿈치가 옆으로 들리는 식으로, 아래팔 회전이 한계를 안 넘게)
// Erest: 쉬는 팔꿈치(어깨 아래 조금 앞·바깥, yaw만큼 돌림), Eprev: 지난 프레임 팔꿈치
export function restElbow(S, B, hs, Lu, yaw = 0) {
  let r = v3.add(v3.add(v3.mul(B.U, -0.9), v3.mul(B.F, 0.2)), v3.mul(B.R, 0.25 * hs));
  if (yaw) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const rr = v3.dot(r, B.R), ff = v3.dot(r, B.F), uu = v3.dot(r, B.U);
    r = v3.add(v3.add(v3.mul(B.R, rr * c - ff * s), v3.mul(B.F, rr * s + ff * c)), v3.mul(B.U, uu)); // 오른쪽 → 앞 → 왼쪽 (양수)
  }
  return v3.add(S, v3.mul(v3.norm(r), Lu));
}
export function restPose(o) {
  const { S, H, hs, B, Lu, Lf } = o;
  const Erest = o.Erest || restElbow(S, B, hs, Lu);
  const yPref = S[1] - 0.4; // 손목은 어깨보다 40cm 아래쯤이 편함 (탁구 준비 자세)
  const handPen = (W) => {
    const rel = v3.sub(W, S);
    const fwd = v3.dot(rel, B.F);
    let p = 0;
    if (fwd < 0.42) p += 60 * (0.42 - fwd) ** 2; // 손은 몸 앞으로 (1인칭에서 라켓이 보이게)
    const side = v3.dot(rel, B.R) * hs;
    if (side > -0.02) p += 20 * (side + 0.02) ** 2; // 준비 자세: 라켓은 가슴 앞쪽
    if (W[1] > B.shY + 0.3) p += 30 * (W[1] - B.shY - 0.3) ** 2;
    if (W[1] < B.hipY - 0.15) p += 30 * (B.hipY - 0.15 - W[1]) ** 2;
    const c = v3.sub(W, B.chest), lat = v3.dot(c, B.R) * hs, f2 = v3.dot(c, B.F);
    if (W[1] > B.hipY - 0.05 && W[1] < B.shY + 0.1) {
      const q = (lat / 0.2) ** 2 + (f2 / 0.15) ** 2;
      if (q < 1) p += 30 * (1 - q) ** 2 + 2;
    }
    return p + 1 * (W[1] - yPref) ** 2;
  };
  // 팔꿈치 방향(방위 θ, 높이 φ)과 손목 각(e, u)
  const elbowAt = (th, ph) => {
    const dir = v3.add(v3.mul(B.U, Math.sin(ph)), v3.mul(v3.add(v3.mul(B.R, Math.cos(th)), v3.mul(B.F, Math.sin(th))), Math.cos(ph)));
    return v3.add(S, v3.mul(dir, Lu));
  };
  const cost = (x) => {
    const [th, ph, e, u] = x;
    const E = elbowAt(th, ph);
    const W = v3.add(E, v3.mul(forearmDir(H, e, u), Lf));
    const pr = pronation(H, S, E, W, e, u, hs);
    let c = 40 * (over(e, ARM.eMin, ARM.eMax) ** 2 + over(u, ARM.uMin, ARM.uMax) ** 2) + 0.3 * ((e - ARM.eC) ** 2 + (u - ARM.uC) ** 2);
    c += pr.w * (40 * over(Math.abs(pr.rho), 0, ARM.pron) ** 2 + 0.15 * pr.rho * pr.rho);
    c += bodyPen(E, B, hs) + 0.5 * bodyPen(v3.lerp(E, W, 0.5), B, hs) + handPen(W);
    c += 2 * d2(E, Erest);
    if (o.Eprev) c += 3 * d2(E, o.Eprev);
    if (o.Wprev) c += 4 * d2(W, o.Wprev);
    return c;
  };
  let best = null, bc = Infinity;
  const tryX = (x) => { const c = cost(x); if (c < bc) { bc = c; best = x.slice(); } };
  if (o.prev) tryX(o.prev);
  for (let i = 0; i < 16; i++) for (const ph of [-80, -60, -40, -20, 0, 15]) tryX([(i / 16) * 2 * Math.PI, ph * D, ARM.eC, ARM.uC]);
  // 좌표마다 좁혀 가며
  const lim = [[-Infinity, Infinity], [-88 * D, 30 * D], [ARM.eMin, ARM.eMax], [ARM.uMin, ARM.uMax]];
  for (let step = 16 * D; step > 0.5 * D; step /= 2) {
    let moved = true, guard = 0;
    while (moved && guard++ < 20) {
      moved = false;
      for (let k = 0; k < 4; k++) for (const sgn of [1, -1]) {
        const x = best.slice();
        x[k] = clamp(x[k] + sgn * step, lim[k][0], lim[k][1]);
        const c = cost(x);
        if (c < bc - 1e-9) { bc = c; best = x; moved = true; }
      }
    }
  }
  const E = elbowAt(best[0], best[1]);
  return { E, W: v3.add(E, v3.mul(forearmDir(H, best[2], best[3]), Lf)), ang: best };
}
