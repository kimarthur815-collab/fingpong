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
  // 공격: 다음 리턴에 발동
  hitch: { name: '멈칫 공', kind: 'atk', cd: 2, desc: '다음 타구가 네트를 넘으면 공중에서 0.25초 멈췄다가 다시 날아가요' },
  kick: { name: '꺾이는 바운드', kind: 'atk', cd: 2, desc: '다음 타구가 상대 코트에 튀는 순간 옆으로 40° 꺾여요' },
  knuckle: { name: '나비 공', kind: 'atk', cd: 2, desc: '다음 타구가 회전 없이 좌우로 흔들리며 날아가요' },
  meteor: { name: '메테오', kind: 'atk', cd: 3, desc: '다음 타구가 높이 떴다가 내리꽂히고, 튄 뒤 낮게 깔려요' },
  banzai: { name: '만세 필살기', kind: 'atk', cd: 3, desc: '켜고 두 팔을 머리 위로 들면 충전돼요. 다음 타구가 PERFECT면 2배, GREAT면 1.5배 빠르게 (카메라 없으면 켜자마자 충전)' },
  // 방해: 상대에게 걸림
  squeeze: { name: '판정 조이기', kind: 'dis', cd: 3, desc: '상대의 다음 타구 판정 폭이 절반 아래로 줄어요 (PERFECT ±15ms)' },
  mirror: { name: '거울 라켓', kind: 'dis', cd: 3, desc: '상대의 다음 타구가 보내려던 곳의 좌우 반대로 가요' },
  fog: { name: '안개', kind: 'dis', cd: 3, desc: '이번 랠리 동안 상대 화면의 네트 너머가 뿌옇게 보여요' },
  // 방어
  body: { name: '몸으로 받기', kind: 'def', cd: 3, desc: '이번 랠리에서 내 코트에 튄 공이 내 몸(머리·몸통·팔)에 맞으면 튕겨 넘어가요' },
  twins: { name: '분신술', kind: 'def', cd: 3, desc: '이번 랠리 내 다음 타구까지 좌우 70cm에 분신 라켓이 생겨서, 공에 가까운 쪽이 쳐요' },
  focus: { name: '집중', kind: 'def', cd: 3, desc: '다음 3번 타구 동안 내 판정 폭이 2배 (PERFECT ±70ms)' },
  rewind: { name: '되감기', kind: 'def', cd: 99, once: true, desc: '켜 둔 동안 점수를 잃으면 1.5초 전으로 돌아가 다시 해요 (경기당 한 번)' },
};
export const KIND_NAME = { atk: '공격', def: '방어', dis: '방해' };
export const ABIL_IDS = Object.keys(ABIL);
export const SLOW_SCALE = 0.5;
export const FIRE_GAIN = 1.5;
export const CURVE_RPS = 90;
export const PICK_TIME = 20; // 초 안에 안 고르면 무작위
export const CPU_USE = 0.35; // CPU가 랠리 시작 때 쓸 수 있는 능력을 켤 확률
export const HITCH_HOLD = 0.25; // 멈칫 공: 멈추는 시간(초, 게임 속)
export const KICK_DEG = 40; // 꺾이는 바운드 각도
export const KNUCKLE = { amp: 0.1, hz: 2.4 }; // 나비 공: 좌우 흔들림 폭(m), 빠르기
export const METEOR = { hs: 3.2, extraG: 2, spin: 60 }; // 메테오: 수평 속도, 내려올 때 더하는 중력(배), 앞회전(회/초)
export const BANZAI = { PERFECT: 2, GREAT: 1.5, hold: 0.25 }; // 만세: 판정별 배율, 두 팔을 들고 있어야 하는 시간
export const TWIN_OFF = 0.7; // 분신 라켓 거리(m)
export const REWIND_SEC = 1.5;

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
export function applyAttack(id, ball, side, opts = {}) {
  const opp = -side;
  const b = { p: ball.p.slice(), v: ball.v.slice(), w: ball.w.slice() };
  const l0 = landing(b);
  const good = l0 && l0.side === opp && !l0.net;
  if (id === 'fire' || id === 'banzai') {
    const gain = id === 'fire' ? FIRE_GAIN : opts.gain || 1.5;
    const hs = Math.hypot(b.v[0], b.v[2]) * gain;
    const v = good ? aim(b.p, b.w, [l0.p[0], l0.p[2]], hs, opp) : null;
    b.v = v || v3.mul(b.v, 1 + (gain - 1) * 0.6);
  } else if (id === 'knuckle') {
    // 회전을 없애고, 떨어지는 곳은 그대로 (흔들림은 날아가는 동안 따로)
    b.w = [0, 0, 0];
    const v = good ? aim(b.p, b.w, [l0.p[0], l0.p[2]], Math.hypot(b.v[0], b.v[2]), opp) : null;
    if (v) b.v = v;
  } else if (id === 'meteor') {
    // 느리고 높게, 상대 코트 깊은 곳으로 + 앞회전 (내려올 때 중력을 더해서 내리꽂힘)
    const tx = good ? l0.p[0] * 0.7 : 0;
    b.w = [opp * 2 * Math.PI * METEOR.spin, 0, 0];
    const v = aim(b.p, b.w, [tx, opp * HL * 0.85], METEOR.hs, opp) || aim(b.p, b.w, [tx, opp * HL * 0.6], METEOR.hs + 1, opp);
    if (v) b.v = v; else b.w = ball.w.slice();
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

// 거울 라켓: 떨어질 곳의 좌우를 반대로 (같은 빠르기로 다시 조준). 안 되면 그대로
export function mirrorShot(ball, side) {
  const opp = -side;
  const l = landing(ball);
  if (!l || l.side !== opp || l.net || Math.abs(l.p[0]) < 0.08) return null;
  const v = aim(ball.p, ball.w, [-l.p[0], l.p[2]], Math.hypot(ball.v[0], ball.v[2]), opp);
  return v;
}
