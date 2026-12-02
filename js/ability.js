// 능력 탁구: 능력 목록, 공 조준 계산, 선수별 능력 상태
import { predict, v3, TABLE } from './physics.js';

const HL = TABLE.L / 2;

// 임시로 정한 값: cd = 쓴 뒤 다시 쓸 수 있을 때까지의 점수(랠리) 수
export const ABIL = {
  fire: { name: '불꽃 스매시', kind: 'atk', cd: 2, desc: '다음 타구가 1.5배 빠르게 (떨어지는 곳은 그대로)' },
  clone: { name: '분신 공', kind: 'atk', cd: 3, desc: '다음 타구가 셋으로 보여요 (진짜는 하나)' },
  curve: { name: '폭주 커브', kind: 'atk', cd: 2, desc: '다음 타구가 크게 휘어 들어가요' },
  ghost: { name: '투명 공', kind: 'atk', cd: 3, desc: '다음 타구가 상대 코트에 닿을 때까지 거의 안 보여요' },
  slow: { name: '시간 느리게', kind: 'def', cd: 3, desc: '상대의 다음 타구가 내게 오는 동안 시간 0.5배' },
  giant: { name: '거대 라켓', kind: 'def', cd: 3, desc: '이번 랠리 내 다음 타구까지 라켓 2배' },
  wall: { name: '방어벽', kind: 'def', cd: 4, desc: '이번 랠리에서 놓친 공을 한 번 대신 받아넘겨요' },
  shrink: { name: '상대 라켓 작게', kind: 'def', cd: 3, desc: '이번 랠리 상대의 다음 타구까지 상대 라켓 0.6배' },
};
export const ABIL_IDS = Object.keys(ABIL);
export const SLOW_SCALE = 0.5;
export const FIRE_GAIN = 1.5;
export const CURVE_RPS = 90;
export const PICK_TIME = 20; // 초 안에 안 고르면 무작위
export const CPU_USE = 0.35; // CPU가 랠리 시작 때 쓸 수 있는 능력을 켤 확률

// 공이 처음 탁구대 윗면에 닿는 곳 (네트에 걸리면 net: true)
export function landing(ball, tMax = 1.6) {
  let net = false;
  const r = predict(ball, tMax, {
    dt: 0.004,
    until: (b, ev) => {
      for (const e of ev) {
        if (e.type === 'net') net = true;
        if ((e.type === 'table' && e.top) || e.type === 'floor') return true;
      }
      return false;
    },
  });
  const e = r.events.find((x) => x.type === 'table' && x.top);
  return e ? { p: e.p, side: e.side, net } : null;
}
const bisect = (lo, hi, f, n = 16) => {
  // f(x) < 0 이면 x가 작음
  for (let k = 0; k < n; k++) { const m = (lo + hi) / 2; if (f(m) < 0) lo = m; else hi = m; }
  return (lo + hi) / 2;
};
// p에서 수평 속도 hs로, target(x,z) 쪽 상대 코트에 떨어지게 하는 속도. 못 찾으면 null
export function aim(p, w, target, hs, oppSide) {
  const dx = target[0] - p[0], dz = target[1] - p[2];
  const L = Math.hypot(dx, dz) || 1;
  const vx = (dx / L) * hs, vz = (dz / L) * hs;
  const land = (vy) => landing({ p, v: [vx, vy, vz], w });
  const err = (vy) => {
    const l = land(vy);
    if (!l) return 1; // 너무 멀리 감 → vy 줄이기
    if (l.side !== oppSide) return -1; // 네트 앞(내 쪽)에 떨어짐 → vy 키우기
    return (l.p[2] - target[1]) * oppSide; // 상대 쪽 기준 더 깊으면 +
  };
  let vy = bisect(-6, 6, err);
  // 네트에 걸리면 조금씩 올림
  for (let k = 0; k < 8; k++) {
    const l = land(vy);
    if (l && l.side === oppSide && !l.net) return [vx, vy, vz];
    vy += 0.25;
  }
  return null;
}

// 친 직후 공에 공격 능력 적용. 공 상태를 바꿔서 돌려줌 (fx는 그리기용)
export function applyAttack(id, ball, side) {
  const opp = -side;
  const b = { p: ball.p.slice(), v: ball.v.slice(), w: ball.w.slice() };
  const l0 = landing(b);
  const good = l0 && l0.side === opp && !l0.net;
  if (id === 'fire') {
    const hs = Math.hypot(b.v[0], b.v[2]) * FIRE_GAIN;
    const v = good ? aim(b.p, b.w, [l0.p[0], l0.p[2]], hs, opp) : null;
    b.v = v || v3.mul(b.v, 1.3);
  } else if (id === 'curve') {
    const s = Math.random() < 0.5 ? 1 : -1;
    b.w = v3.add(b.w, [0, s * 2 * Math.PI * CURVE_RPS, 0]);
    if (good) {
      // 떨어지는 곳(x)이 그대로가 되게 처음 방향을 돌림
      const hs = Math.hypot(b.v[0], b.v[2]);
      const a0 = Math.atan2(b.v[0], b.v[2]);
      const lx = (a) => { const l = landing({ p: b.p, v: [hs * Math.sin(a), b.v[1], hs * Math.cos(a)], w: b.w }); return l ? l.p[0] : null; };
      const f = (a) => { const x = lx(a); return x === null ? 0 : (x - l0.p[0]) * Math.sign(Math.cos(a0)); };
      const a = bisect(a0 - 0.6, a0 + 0.6, f, 14);
      const vAt = (vy) => [hs * Math.sin(a), vy, hs * Math.cos(a)];
      const zerr = (vy) => {
        const l = landing({ p: b.p, v: vAt(vy), w: b.w });
        if (!l) return 1;
        if (l.side !== opp) return -1;
        return (l.p[2] - l0.p[2]) * opp;
      };
      b.v = vAt(bisect(-6, 6, zerr));
      const chk = landing(b);
      if (!chk || chk.side !== opp || chk.net) b.v = ball.v.slice(); // 안 되면 휘기만 (원래 방향)
    }
  }
  return b;
}

// 분신 공: 진짜 공 옆으로 퍼지는 가짜 공 2개 궤적
export function decoys(ball) {
  const out = [];
  for (const a of [-0.16, 0.16]) {
    const c = Math.cos(a), s = Math.sin(a);
    const v = [ball.v[0] * c + ball.v[2] * s, ball.v[1] * (1 + a * 0.6), -ball.v[0] * s + ball.v[2] * c];
    out.push(predict({ p: ball.p, v, w: ball.w }, 1.5, { dt: 0.01, stopOnFloor: true }).samples);
  }
  return out;
}

// 방어벽: 내 쪽 끝 뒤 벽에서 상대 코트 가운데로 넘기는 공
export function wallReturn(p, side) {
  const opp = -side;
  const target = [0, opp * HL * 0.5];
  for (const hs of [6, 5, 7, 4]) {
    const v = aim(p, [0, 0, 0], target, hs, opp);
    if (v) return v;
  }
  return [0, 3.5, opp * 5];
}

// 카드 3장 (갖고 있지 않은 것 중에서)
export function draw3(owned, rnd = Math.random) {
  const pool = ABIL_IDS.filter((id) => !owned.some((o) => o.id === id));
  const out = [];
  while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
  return out;
}
