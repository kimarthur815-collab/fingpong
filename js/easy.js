// 간편 조작: 폰 기울기로 보낼 곳, 휘두르는 빠르기로 세기를 정하면 공을 알아서 쳐 줌
import { predict, TABLE } from './physics.js';
import { aim, landing } from './ability.js';

const HL = TABLE.L / 2, HW = TABLE.W / 2;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// 임시값
export const EASY = {
  swingOn: 5, // 폰 회전이 이 빠르기(rad/s)를 넘으면 휘두른 걸로 봄
  swingOff: 2.5,
  tiltFull: 0.6, // 기울기(라켓 위쪽 방향 변화)가 이만큼이면 끝까지 (약 37°)
  window: 0.45, // 휘두른 뒤 이 시간(초) 안에 공이 오면 침
  near: 0.35, // 공이 라켓에서 이만큼 안에 오면 침
  far: 0.8, // 그 전이라도 공이 멀어지기 시작하면 이 거리 안에서 침
  speedMin: 5, speedMax: 12, // 공 수평 속도(m/s): 약하게 ~ 세게
  topspin: 30, // 회전/초
};

// 휘두른 빠르기(rad/s) → 공 수평 속도
export const shotSpeed = (peak) => clamp(EASY.speedMin + (peak - EASY.swingOn) * 0.5, EASY.speedMin, EASY.speedMax);

// 기울기(-1~1) → 상대 코트에 떨어질 곳 [x, z]. lat: 오른쪽으로 기울이면 +, fwd: 앞으로 기울이면 + (짧게)
export function shotTarget(side, right, lat, fwd) {
  const x = right[0] * lat * HW * 0.75;
  const depth = clamp(HL * (0.62 - 0.38 * fwd), HL * 0.22, HL * 0.92); // 네트에서 거리
  return [x, -side * depth];
}

// 리턴: 떨어질 곳을 겨눈 속도 (센 공이 안 되면 조금씩 약하게)
export function returnShot(p, side, target, speed) {
  const dir = [target[0] - p[0], 0, target[1] - p[2]];
  const L = Math.hypot(dir[0], dir[2]) || 1;
  // 앞쪽으로 도는 회전(탑스핀): 축 = 위 × 진행 방향
  const w = [(dir[2] / L) * Math.PI * 2 * EASY.topspin, 0, (-dir[0] / L) * Math.PI * 2 * EASY.topspin];
  // 목표 가까이 떨어지는 것 중 가장 빠른 것. 안 되면 들어가는 것 중 목표에 가장 가까운 것
  let best = null, bd = Infinity;
  for (const ww of [w, [0, 0, 0]]) {
    for (let hs = speed; hs >= 3; hs -= 1) {
      const v = aim(p, ww, target, hs, -side);
      const l = v && landing({ p, v, w: ww });
      if (!l || l.side !== -side || l.net) continue;
      const d = Math.hypot(l.p[0] - target[0], l.p[2] - target[1]);
      if (d < 0.25) return { v, w: ww };
      if (d < bd) { bd = d; best = { v, w: ww }; }
    }
  }
  if (best) return best;
  // 그래도 안 되면 높이 띄워 넘김
  return { v: [dir[0] / L * 3, 3.5, dir[2] / L * 3], w: [0, 0, 0] };
}

// 서브: 내 코트에 한 번, 상대 코트 target 근처에 떨어지게
// 서브 첫 바운드(내 코트)가 own 에 오도록 vy 를 이분 탐색
function ownBounce(p, own, hs, side) {
  const dx = own[0] - p[0], dz = own[1] - p[2], L = Math.hypot(dx, dz) || 1;
  const vx = (dx / L) * hs, vz = (dz / L) * hs;
  const first = (vy) => {
    const r = predict({ p, v: [vx, vy, vz], w: [0, 0, 0] }, 1.5, { dt: 0.004, stopOnFloor: true });
    const e = r.events.find((x) => x.type === 'table' || x.type === 'floor' || x.type === 'net');
    return e && e.type === 'table' && e.top ? e.p[2] * side : null;
  };
  let lo = -14, hi = 2; // lo: 바로 앞에 떨어짐, hi: 멀리 감
  for (let k = 0; k < 22; k++) {
    const mid = (lo + hi) / 2, d = first(mid);
    if (d !== null && d > own[1] * side) lo = mid; else hi = mid; // 바운드가 더 가까운(내 쪽 깊은) 곳이면 vy 올림
  }
  const d = first(lo);
  return d !== null && Math.abs(d - own[1] * side) < 0.1 ? [vx, lo, vz] : null;
}
export function serveShot(p, side, target) {
  return serveTry(p, side, target) || serveTry(p, side, [0, -side * HL * 0.6]);
}
function serveTry(p, side, target) {
  let best = null, bd = Infinity;
  for (const f of [0.35, 0.5, 0.65]) {
    const own = [clamp(p[0] + (target[0] - p[0]) * 0.3, -HW * 0.8, HW * 0.8), side * HL * f];
    for (const hs of [3.5, 4.5, 5.5, 6.5]) {
      const v = ownBounce(p, own, hs, side);
      if (!v) continue;
      const r = predict({ p, v, w: [0, 0, 0] }, 2, { dt: 0.004, stopOnFloor: true });
      const tops = r.events.filter((e) => e.type === 'table' && e.top);
      if (r.events.some((e) => e.type === 'net')) continue;
      if (tops.length < 2 || tops[0].side !== side || tops[1].side !== -side) continue;
      const d = Math.hypot(tops[1].p[0] - target[0], tops[1].p[2] - target[1]);
      if (d < bd) { bd = d; best = v; }
    }
  }
  return best;
}
