// 사람 플레이어: 카메라 자세(MediaPipe) + 폰 센서를 합쳐 캐릭터 관절과 라켓 자세를 만든다.
//  - 라켓 각도·회전속도: 폰 (빠르고 정확)
//  - 몸 위치·팔 위치: 카메라 (느리고 흐려질 수 있음)
//  - 라켓 손 위치는 폰 회전으로 바로 움직이고, 카메라는 그 위치를 천천히 바로잡기만 함
//    (카메라가 느리거나 잠깐 놓쳐도 라켓은 바로 반응)
import { v3, quat, TABLE } from './physics.js';
import { SIDE } from './rules.js';
import { quatFromBasis } from './ai.js';

const HL = TABLE.L / 2;
// 마네킹 치수(m) — 키 약 1.78m
export const AV = {
  hipHalf: 0.1, shHalf: 0.19, torso: 0.52, neck: 0.07, head: 0.15,
  upper: 0.29, fore: 0.26, hand: 0.09, thigh: 0.44, shin: 0.42, foot: 0.17, ankleH: 0.08,
  grip: 0.175, // 손목 → 라켓 판 중심 (라켓 로컬 +y)
};
// 임시로 정한 값
export const TUNE = {
  ampX: 2.5, // 좌우 이동 증폭 (카메라 밖으로 덜 나가게 크게)
  ampZ: 1.5, // 앞뒤 이동 증폭
  hfov: (62 * Math.PI) / 180, // 웹캠 가로 화각 가정
  pivot: 0.5, // 스윙 회전 중심: 팔꿈치(0)~어깨(1) 사이
  tossGain: 1.15, // 카메라가 손 속도를 덜 재는 것 보정
  tossMin: 0.7, // 토스로 인정하는 손 위쪽 속도(m/s)
  accLeak: 0.5, // 가속도로 적분한 속도가 잊히는 시간(초) — 센서 오차가 쌓이지 않게
  accDead: 0.35, // 이보다 작은 가속도(m/s²)는 잡음으로 보고 무시
  accSpinOff: [3, 8], // 폰 회전이 이 범위(rad/s)로 빨라질수록 가속도를 덜 믿음 (빠른 회전 땐 자이로가 담당)
  camTau: 0.15, // 카메라가 손 위치를 바로잡는 시간(초). 짧을수록 카메라를 더 믿음
  accTau: 0.4, // 가속도로 얻은 이동이 카메라 몫으로 넘어가는 시간(초)
  vis: 0.3, // 이보다 확실하면 관절이 보인다고 봄 (낮을수록 후함)
  leadFrames: 1.5, // 앞당겨 예측: 화면에 실제로 보이기까지 걸리는 프레임 수만큼 폰 회전을 미리 계산
  leadMax: 0.06, // 앞당기는 최대 시간(초)
  autoSpeed: 3.2, // 카메라 없이: 캐릭터가 알아서 움직이는 최대 속도(m/s)
  phoneTossMin: 0.3, // 카메라 없이: 폰을 이 속도(m/s) 넘게 위로 들면 토스 준비
};
const M = {
  nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16,
  lIn: 19, rIn: 20, lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28, lFt: 31, rFt: 32,
};
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// One Euro 필터 (벡터)
class OneEuro {
  constructor(minCut = 1.5, beta = 0.4, dCut = 1.0) { this.minCut = minCut; this.beta = beta; this.dCut = dCut; this.x = null; }
  static a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  filter(x, dt) {
    if (!this.x || dt <= 0) { this.x = x.slice(); this.dx = x.map(() => 0); return this.x; }
    const ad = OneEuro.a(this.dCut, dt);
    const dx = x.map((v, i) => (v - this.x[i]) / dt);
    this.dx = this.dx.map((v, i) => v + ad * (dx[i] - v));
    const sp = Math.hypot(...this.dx);
    const a = OneEuro.a(this.minCut + this.beta * sp, dt);
    this.x = this.x.map((v, i) => v + a * (x[i] - v));
    return this.x;
  }
}

// 2관절 IK: 어깨 S → 손목 W, 팔꿈치는 hint 쪽으로
export function ik2(S, W, a, b, hint) {
  const d = v3.sub(W, S);
  let L = v3.len(d);
  const dn = L > 1e-6 ? v3.mul(d, 1 / L) : [0, -1, 0];
  L = clamp(L, Math.abs(a - b) + 1e-3, a + b - 1e-4);
  const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1);
  let h = v3.sub(hint, S);
  h = v3.sub(h, v3.mul(dn, v3.dot(h, dn)));
  if (v3.len(h) < 1e-4) h = Math.abs(dn[1]) < 0.9 ? v3.sub([0, -1, 0], v3.mul(dn, -dn[1])) : [1, 0, 0];
  h = v3.norm(h);
  const elbow = v3.add(S, v3.add(v3.mul(dn, a * cosA), v3.mul(h, a * Math.sqrt(1 - cosA * cosA))));
  return { elbow, wrist: v3.add(S, v3.mul(dn, L)) };
}

export const JOINTS = ['hip', 'lHip', 'rHip', 'lKn', 'rKn', 'lAn', 'rAn', 'lToe', 'rToe', 'shMid', 'neck', 'head', 'lSh', 'rSh', 'lEl', 'rEl', 'lWr', 'rWr', 'lTip', 'rTip', 'nose'];

export class HumanPlayer {
  constructor(i) {
    this.i = i;
    this.side = SIDE[i];
    this.right = [this.side, 0, 0];
    this.facing = [0, 0, -this.side];
    this.hand = 'R';
    this.view = 'fp'; // 시점: fp(1인칭, 기본) / tp(3인칭)
    this.lane = 0.5;
    this.heading = null; // 폰 영점 방향(rad)
    this.qM = [0, 0, 0, 1];
    this.depthCalib = null;
    this.scale = null;
    this.cam = null;
    this.camSeq = 0;
    this.usedCamSeq = -1;
    this.oriHist = [];
    this.lastSampleT = -1;
    this.qNow = quat.fromAxisAngle([0, 1, 0], this.side > 0 ? Math.PI : 0);
    this.wNow = [0, 0, 0];
    this.base = [0, 0, this.side * (HL + 0.65)];
    this.root = this.base.slice();
    this.rootVel = [0, 0, 0];
    this.rootF = new OneEuro(2.0, 1.0);
    this.jointF = new OneEuro(3.0, 0.8);
    this.armRel = null; // 회전 중심 → 라켓 손목 (폰 회전으로 즉시 돌고, 카메라로 천천히 보정)
    this.qPrev = null;
    this.dAcc = [0, 0, 0]; // 가속도 센서로 얻은 짧은 직선 이동
    this.free = { hist: [], v: [0, 0, 0], p: null, armed: false, peak: null };
    this.joints = null;
    this.paddle = { p: v3.add(this.base, [0.2 * this.side, 1.0, -0.3 * this.side]), q: this.qNow.slice(), v: [0, 0, 0], w: [0, 0, 0] };
    this.vTrans = [0, 0, 0]; // 회전으로 설명 안 되는 손의 이동 속도 (가속도 센서)
    this.transHist = [];
    this.leverR = [0, 0, 0];
    this.hasAccel = false;
    this.status = { body: false, bodyMsg: '카메라에 몸이 안 보여요', phone: false, calibrated: false, latency: 0, camLag: 0, poseHz: 0, phoneHz: 0 };
    this.rate = { pose: [], phone: [] };
    // 카메라 없이: 몸은 자동으로 움직이고(autoTarget은 게임이 정함), 라켓은 폰으로만
    this.noCam = false;
    this.autoRoot = this.base.slice();
    this.autoTarget = null;
  }
  setNoCam(on) {
    if (this.noCam === on) return;
    this.noCam = on;
    this.cam = null;
    this.armRel = null;
    this.autoRoot = this.base.slice();
    this.autoTarget = null;
    this.status.body = on;
    this.status.legs = on;
    this.status.edge = 0;
    if (on) this.status.bodyMsg = '카메라 없이: 캐릭터가 알아서 공 쪽으로 움직여요';
  }
  get racket() { return this.hand === 'R' ? 'r' : 'l'; }
  get freeSide() { return this.hand === 'R' ? 'l' : 'r'; }

  // ---------- 폰 ----------
  // 지구 좌표(동,북,위) → 게임 좌표 회전. 영점 때 폰 뒷면이 향한 수평 방향 = 플레이어 앞
  _setHeading(psi) {
    this.heading = psi;
    const c = Math.cos(psi), s = Math.sin(psi);
    const r = this.right, f = this.facing;
    const colE = v3.add(v3.mul(r, c), v3.mul(f, s));
    const colN = v3.add(v3.mul(r, -s), v3.mul(f, c));
    this.qM = quatFromBasis(colE, colN, [0, 1, 0]);
    this.oriHist = [];
    this.status.calibrated = true;
  }
  // 영점: full이면 지금 쥔 자세 그대로를 '라켓을 세워 상대를 향한 자세'로 삼음 (편한 자세로 쥐어도 됨)
  calibrate(sample, full = false) {
    if (!sample) return false;
    // 앞 방향 = 폰 뒷면과 위쪽의 수평 성분 (세워 쥐든 눕혀 쥐든)
    const back = quat.rotate(sample.q, [0, 0, -1]), top = quat.rotate(sample.q, [0, 1, 0]);
    const hx = back[0] + (full ? top[0] : 0), hy = back[1] + (full ? top[1] : 0);
    if (Math.hypot(hx, hy) < 0.3) return false; // 폰이 거의 눕혀져 있음
    this._setHeading(Math.atan2(hx, hy));
    const qUp = quat.fromAxisAngle([0, 1, 0], this.side > 0 ? Math.PI : 0);
    this.qC = full ? quat.mul(quat.conj(quat.mul(this.qM, sample.q)), qUp) : [0, 1, 0, 0];
    if (this.noCam) this.armRel = null; // 영점 = 라켓을 몸 앞에 세운 기본 자세
    return true;
  }
  _phoneToGame(q) {
    // q_paddle = q_M ⊗ q_phone ⊗ q_C  (q_C: 기본 R_y(π) = 라켓 포핸드 면이 폰 뒷면. 영점 때 쥔 자세만큼 보정)
    return quat.mul(quat.mul(this.qM, q), this.qC || [0, 1, 0, 0]);
  }
  _qAt(t) {
    const h = this.oriHist;
    if (!h.length) return this.qNow;
    if (t <= h[0].t) return h[0].q;
    for (let k = h.length - 1; k > 0; k--) {
      if (h[k - 1].t <= t) {
        const a = h[k - 1], b = h[k];
        const u = b.t > a.t ? clamp((t - a.t) / (b.t - a.t), 0, 1) : 1;
        return quat.slerp(a.q, b.q, u);
      }
    }
    return h[h.length - 1].q;
  }
  updatePhone(now, link, net) {
    const s = link && link.sample;
    this.status.phone = !!(link && link.open && s && now - s.recv < 500);
    if (!s) return;
    if (this.heading === null) this.calibrate(s); // 첫 샘플로 임시 영점
    const queue = link.queue || [];
    while (queue.length) { const x = queue.shift(); this._integrateAccel(x, net.sampleTime(link, x) / 1000); this.status.phoneHz = this._hz('phone', now / 1000); }
    const ts = net.sampleTime(link) / 1000;
    if (s.t !== this.lastSampleT) {
      this.lastSampleT = s.t;
      const qg = this._phoneToGame(s.q);
      const wEarth = quat.rotate(s.q, s.w);
      const wNew = quat.rotate(this.qM, wEarth);
      // 각가속도 (스윙이 끝나며 느려지는 걸 예측에 반영)
      if (this.wSample && this.tSample != null && ts - this.tSample > 0.003) {
        const a = v3.mul(v3.sub(wNew, this.wSample), 1 / (ts - this.tSample));
        this.alpha = this.alpha ? v3.add(v3.mul(this.alpha, 0.5), v3.mul(a, 0.5)) : a;
      }
      this.wSample = wNew;
      this.oriHist.push({ t: ts, q: qg });
      while (this.oriHist.length > 2 && this.oriHist[0].t < ts - 1.5) this.oriHist.shift();
      this.qSample = qg;
      this.tSample = ts;
    }
    // 받은 값을 지금 + 화면 지연(lead)까지 앞당김
    const age = clamp(now / 1000 - this.tSample, 0, 0.06) + clamp(this.lead || 0, 0, TUNE.leadMax);
    let rv = v3.mul(this.wSample, age);
    if (this.alpha) {
      const r2 = v3.add(rv, v3.mul(this.alpha, 0.5 * age * age));
      // 감속은 반영하되, 더 빨라지는 쪽으로는 예측 안 함 (넘어가지 않게)
      rv = v3.dot(r2, rv) <= 0 ? [0, 0, 0] : v3.len(r2) > v3.len(rv) ? rv : r2;
    }
    this.qNow = age > 0 ? quat.integrate(this.qSample, v3.mul(rv, 1 / age), age) : this.qSample;
    this.wNow = this.wSample;
    this.status.latency = link.clock.rtt / 2;
  }

  // 초당 횟수 (최근 1초)
  _hz(k, t) {
    const a = this.rate[k];
    a.push(t);
    while (a.length && a[0] < t - 1) a.shift();
    return a.length;
  }
  // 가속도 센서: 손 위치에서 잰 가속도 중 '팔 회전'으로 설명되는 부분을 빼고 남은 이동만 적분
  _integrateAccel(x, ts) {
    if (!x.a) return;
    const dt = this.lastAccT != null ? clamp(ts - this.lastAccT, 0, 0.05) : 0;
    this.lastAccT = ts;
    const aG = quat.rotate(this.qM, quat.rotate(x.q, x.a));
    const wG = quat.rotate(this.qM, quat.rotate(x.q, x.w));
    const alpha = this.prevAccW && dt > 0 ? v3.mul(v3.sub(wG, this.prevAccW), 1 / dt) : [0, 0, 0];
    this.prevAccW = wG;
    const r = this.leverR;
    const aRot = v3.add(v3.cross(alpha, r), v3.cross(wG, v3.cross(wG, r)));
    let aRes = v3.sub(aG, aRot);
    const [w0, w1] = TUNE.accSpinOff;
    const trust = clamp(1 - (v3.len(wG) - w0) / (w1 - w0), 0, 1);
    const m = v3.len(aRes);
    aRes = m > TUNE.accDead ? v3.mul(aRes, ((m - TUNE.accDead) / m) * trust) : [0, 0, 0];
    let v = v3.add(v3.mul(this.vTrans, Math.exp(-dt / TUNE.accLeak)), v3.mul(aRes, dt));
    const sp = v3.len(v);
    if (sp > 3) v = v3.mul(v, 3 / sp);
    this.vTrans = v;
    // 짧은 이동만 남기고 천천히 0으로 (긴 이동은 카메라 몫)
    let d = v3.add(v3.mul(this.dAcc, Math.exp(-dt / TUNE.accTau)), v3.mul(v, dt));
    const L = v3.len(d);
    if (L > 0.3) d = v3.mul(d, 0.3 / L);
    this.dAcc = d;
    this.transHist.push({ t: ts, d });
    while (this.transHist.length > 2 && this.transHist[0].t < ts - 1.0) this.transHist.shift();
    this.hasAccel = true;
  }
  _dAccAt(t) {
    const h = this.transHist;
    for (let k = h.length - 1; k >= 0; k--) if (h[k].t <= t) return h[k].d;
    return [0, 0, 0];
  }
  _dAccNow(t) {
    const last = this.transHist[this.transHist.length - 1];
    if (!last) return [0, 0, 0];
    return v3.add(last.d, v3.mul(this.vTrans, clamp(t + (this.lead || 0) - last.t, 0, 0.08)));
  }

  // ---------- 카메라 ----------
  onPose(pose, tCam, aspect) {
    const lm = pose.lm, wl = pose.wl;
    const vis = (k) => (lm[k].visibility == null ? 1 : lm[k].visibility);
    const V = TUNE.vis;
    const shOk = vis(M.lSh) > V && vis(M.rSh) > V;
    const hipOk = vis(M.lHip) > V && vis(M.rHip) > V;
    const Rr = this.racket;
    const armOk = Rr === 'r' ? vis(M.rEl) > V && vis(M.rWr) > V : vis(M.lEl) > V && vis(M.lWr) > V;
    const legsOk = hipOk && [M.lKn, M.rKn, M.lAn, M.rAn].every((k) => vis(k) > V);
    this.status.body = shOk;
    this.status.legs = legsOk;
    this.status.bodyMsg = !shOk ? '어깨가 카메라에 보이게 서 주세요' : !armOk ? '라켓 손이 안 보여요 (폰만으로 움직여요)' : !hipOk ? '허리까지 보이면 더 정확해요' : !legsOk ? '조금 뒤로 가면 다리까지 보여요' : '몸 전체가 잘 보여요';
    if (!shOk) return;
    const tNow = performance.now() / 1000;
    this.lastSeen = tNow;
    // 화면 가장자리 경고: 어깨가 화면 끝 6% 안에 들어오면 (화면 왼쪽 = 실제로는 사람의 오른쪽)
    const xs = [lm[M.lSh].x, lm[M.rSh].x];
    this.status.edge = Math.min(...xs) < 0.06 ? -1 : Math.max(...xs) > 0.94 ? 1 : 0;
    this.lastEdge = this.status.edge;
    this.status.poseHz = this._hz('pose', tNow);
    this.status.camLag = this.status.camLag ? this.status.camLag * 0.7 + (tNow - tCam) * 0.3 : tNow - tCam;
    const G = (k) => {
      const p = wl[k];
      return [this.right[0] * -p.x + this.facing[0] * -p.z, -p.y, this.right[2] * -p.x + this.facing[2] * -p.z];
    };
    const mid = (a, b) => v3.mul(v3.add(a, b), 0.5);
    const dir = (a, b) => v3.norm(v3.sub(b, a));
    // 화면 비율로 몸 크기 → 거리 추정
    const shN = [(lm[M.lSh].x + lm[M.rSh].x) / 2, (lm[M.lSh].y + lm[M.rSh].y) / 2];
    // 허리가 안 보이면 마지막으로 본 어깨-허리 간격으로 허리 위치를 짐작
    if (hipOk) this.hipFromSh = [(lm[M.lHip].x + lm[M.rHip].x) / 2 - shN[0], (lm[M.lHip].y + lm[M.rHip].y) / 2 - shN[1]];
    const hf = this.hipFromSh || [0, 0.3];
    const hpN = [shN[0] + hf[0], shN[1] + hf[1]];
    if (hipOk) {
      const torsoImg = Math.hypot(shN[0] - hpN[0], (shN[1] - hpN[1]) / aspect);
      // 카메라 방향(z) 성분은 화면에 안 보이므로 빼고 잼 (숙여도 크기 추정이 안 흔들리게)
      const tx = (wl[M.lSh].x + wl[M.rSh].x - wl[M.lHip].x - wl[M.rHip].x) / 2, ty = (wl[M.lSh].y + wl[M.rSh].y - wl[M.lHip].y - wl[M.rHip].y) / 2;
      const torsoW = Math.hypot(tx, ty);
      if (torsoImg > 0.02) {
        const s = torsoW / torsoImg;
        this.scale = this.scale ? this.scale + 0.12 * (s - this.scale) : s;
      }
    }
    if (!this.scale) this.scale = 1.6;
    // 어깨 높이(카메라 높이 기준, m): 화면 위치 × 크기 비율이라 앞뒤로 움직여도 거의 그대로
    const shRel = ((0.5 - shN[1]) * this.scale) / aspect;
    if (this.shRel0 == null) this.shRel0 = shRel;
    this.shRelNow = shRel;
    const depth = this.scale / (2 * Math.tan(TUNE.hfov / 2));
    if (this.depthCalib === null) this.depthCalib = depth;
    this.depthNow = depth;
    const lateral = -(hpN[0] - this.lane) * this.scale; // 내 오른쪽(+)
    const fwd = this.depthCalib - depth; // 화면 쪽으로 다가간 거리
    const lat = clamp(lateral * TUNE.ampX, -1.7, 1.7);
    const dz = clamp(fwd * TUNE.ampZ, -1.8, 0.45);
    const rootT = v3.add(v3.add(this.base, v3.mul(this.right, lat)), v3.mul(this.facing, dz));

    // 마네킹 비율로 다시 조립 (엉덩이 중심 = 원점)
    const g = {};
    const shC = mid(G(M.lSh), G(M.rSh));
    const shLine = dir(G(M.lSh), G(M.rSh));
    // 허리가 안 보이면 어깨 아래로 곧게 섰다고 봄
    const hipL = hipOk ? G(M.lHip) : v3.add(shC, v3.add([0, -AV.torso, 0], v3.mul(shLine, -AV.hipHalf)));
    const hipR = hipOk ? G(M.rHip) : v3.add(shC, v3.add([0, -AV.torso, 0], v3.mul(shLine, AV.hipHalf)));
    const hipC = mid(hipL, hipR);
    const hipLine = dir(hipL, hipR);
    const spine = dir(hipC, shC);
    g.hip = [0, 0, 0];
    g.lHip = v3.mul(hipLine, -AV.hipHalf);
    g.rHip = v3.mul(hipLine, AV.hipHalf);
    g.shMid = v3.mul(spine, AV.torso);
    g.lSh = v3.add(g.shMid, v3.mul(shLine, -AV.shHalf));
    g.rSh = v3.add(g.shMid, v3.mul(shLine, AV.shHalf));
    g.neck = v3.add(g.shMid, v3.mul(spine, AV.neck));
    const earC = mid(G(M.lEar), G(M.rEar));
    g.head = v3.add(g.neck, v3.mul(dir(shC, earC), AV.head));
    g.nose = v3.add(g.head, v3.mul(dir(earC, G(M.nose)), 0.1));
    // 서 있을 때 엉덩이 높이 0.9m에서 어깨가 움직인 만큼 (앉기 최대 45cm, 점프 최대 30cm)
    // 상체를 앞으로 숙여서 어깨가 내려간 만큼은 빼고 (숙이기 ≠ 앉기)
    if (this.spineY0 == null) this.spineY0 = spine[1];
    this.spineYNow = spine[1];
    const leanDrop = AV.torso * (this.spineY0 - spine[1]);
    const hipNoLegs = 0.9 - clamp(this.shRel0 - shRel - leanDrop, -0.3, 0.45);
    for (const s of ['l', 'r']) {
      const S = s === 'l' ? M.lSh : M.rSh, E = s === 'l' ? M.lEl : M.rEl, W = s === 'l' ? M.lWr : M.rWr, I = s === 'l' ? M.lIn : M.rIn;
      g[s + 'El'] = v3.add(g[s + 'Sh'], v3.mul(dir(G(S), G(E)), AV.upper));
      g[s + 'Wr'] = v3.add(g[s + 'El'], v3.mul(dir(G(E), G(W)), AV.fore));
      g[s + 'Tip'] = v3.add(g[s + 'Wr'], v3.mul(dir(G(W), G(I)), AV.hand));
      const Hp = s === 'l' ? M.lHip : M.rHip, K = s === 'l' ? M.lKn : M.rKn, A = s === 'l' ? M.lAn : M.rAn, F = s === 'l' ? M.lFt : M.rFt;
      if (legsOk) {
        g[s + 'Kn'] = v3.add(g[s + 'Hip'], v3.mul(dir(G(Hp), G(K)), AV.thigh));
        g[s + 'An'] = v3.add(g[s + 'Kn'], v3.mul(dir(G(K), G(A)), AV.shin));
        const ft = dir(G(A), G(F));
        g[s + 'Toe'] = v3.add(g[s + 'An'], v3.mul(v3.norm([ft[0], Math.min(ft[1], 0.2), ft[2]]), AV.foot));
      } else {
        // 다리가 안 보이면: 어깨가 내려간 만큼 앉고 올라간 만큼 뜀. 발은 바닥에 두고 무릎을 굽힘
        const an = v3.add(g[s + 'Hip'], v3.add([0, -(hipNoLegs - AV.ankleH), 0], v3.add(v3.mul(this.right, s === 'r' ? 0.06 : -0.06), v3.mul(this.facing, 0.02))));
        const leg = ik2(g[s + 'Hip'], an, AV.thigh, AV.shin, v3.add(g[s + 'Hip'], v3.mul(this.facing, 1)));
        g[s + 'Kn'] = leg.elbow;
        g[s + 'An'] = leg.wrist;
        g[s + 'Toe'] = v3.add(g[s + 'An'], v3.add(v3.mul(this.facing, AV.foot), [0, -0.05, 0]));
      }
    }
    // 라켓 손 측정값 (거르지 않은 원본, 회전 중심 기준)
    const meas = armOk ? v3.sub(g[Rr + 'Wr'], v3.lerp(g[Rr + 'El'], g[Rr + 'Sh'], TUNE.pivot)) : null;
    const minAnkle = Math.min(g.lAn[1], g.rAn[1]);
    const hipY = legsOk ? clamp(AV.ankleH - minAnkle, 0.55, 1.02) : hipNoLegs;
    // 프레임 저장
    const flat = JOINTS.flatMap((k) => g[k]);
    const dt = this.cam ? Math.max(1e-3, tCam - this.cam.t) : 0.033;
    const sm = this.jointF.filter(flat, dt);
    const rel = {};
    JOINTS.forEach((k, idx) => { rel[k] = [sm[idx * 3], sm[idx * 3 + 1], sm[idx * 3 + 2]]; });
    const rootPrev = this.cam ? this.cam.root : rootT;
    const rootS = this.rootF.filter([rootT[0], hipY, rootT[2]], dt);
    this.rootVel = v3.lerp(this.rootVel, v3.mul(v3.sub(rootS, rootPrev), 1 / dt), 0.35);
    // 라켓 팔 회전 중심(팔꿈치~어깨)의 속도: 밀어내기처럼 회전 없는 움직임도 라켓 속도에 넣기 위해
    const pivotW = v3.add(rootS, v3.lerp(rel[Rr + 'El'], rel[Rr + 'Sh'], TUNE.pivot));
    if (this.cam && this.cam.pivot) {
      let pv = v3.mul(v3.sub(pivotW, this.cam.pivot), 1 / dt);
      const sp = v3.len(pv);
      if (sp > 4) pv = v3.mul(pv, 4 / sp); // 인식이 튈 때 과한 속도 방지
      this.pivotVel = v3.lerp(this.pivotVel || [0, 0, 0], pv, 0.4);
    }
    this.cam = { t: tCam, rel, root: rootS, pivot: pivotW, meas };
    this.camSeq++;
    // 빈손(토스) 속도: 마네킹 비율로 바꾸기 전, 실제 손목 위치(엉덩이 기준, m)로 잼
    const fw = this.freeSide === 'l' ? M.lWr : M.rWr;
    if (vis(fw) > V) {
      this.free.hist.push({ t: tCam, p: v3.sub(G(fw), hipC) });
      while (this.free.hist.length > 5) this.free.hist.shift();
    }
  }
  // 깊이 영점(준비 완료 때 현재 위치를 기준으로)
  lockDepth() {
    if (this.depthNow) this.depthCalib = this.depthNow;
    if (this.shRelNow != null) this.shRel0 = this.shRelNow; // 앉기/점프 기준 높이도 지금 선 자세로
    if (this.spineYNow != null) this.spineY0 = this.spineYNow;
  }

  // ---------- 매 프레임 ----------
  update(now) {
    const t = now / 1000;
    const cam = this.cam;
    const R = this.racket;
    let J, pivot;
    if (this.noCam) {
      ({ J, pivot } = this._autoBody(t));
    } else {
      if (!cam) {
        this.joints = null;
        return this.paddle;
      }
      // 몸 위치는 카메라 사이를 부드럽게 이어 줌
      const age = clamp(t - cam.t, 0, 0.1);
      const root = v3.add(cam.root, v3.mul([this.rootVel[0], 0, this.rootVel[2]], age));
      J = {};
      for (const k of JOINTS) J[k] = v3.add(root, cam.rel[k]);
      pivot = v3.lerp(J[R + 'El'], J[R + 'Sh'], TUNE.pivot);
    }
    const sh = J[R + 'Sh'], el = J[R + 'El'];
    // 1) 폰이 이번 프레임에 돈 만큼 팔을 바로 돌림
    if (!this.armRel) {
      // 카메라 없으면 기본 자세: 손이 어깨 아래 앞쪽, 라켓 쪽으로 조금
      const hs = R === 'r' ? 1 : -1;
      this.armRel = this.noCam ? v3.add(v3.add([0, -0.45 + AV.upper * 0.5, 0], v3.mul(this.facing, 0.3)), v3.mul(this.right, 0.12 * hs)) : v3.sub(J[R + 'Wr'], pivot);
    }
    else if (this.qPrev) this.armRel = quat.rotate(quat.mul(this.qNow, quat.conj(this.qPrev)), this.armRel);
    this.qPrev = this.qNow;
    // 2) 새 카메라 값이 오면, 그 뒤로 폰이 돈 만큼 앞당겨서 조금씩 끌어당김
    if (cam && this.camSeq !== this.usedCamSeq) {
      const dtCam = this.lastCamT != null ? clamp(cam.t - this.lastCamT, 0.01, 0.3) : 0.033;
      this.lastCamT = cam.t;
      this.usedCamSeq = this.camSeq;
      if (cam.meas) {
        const dq = quat.mul(this.qNow, quat.conj(this._qAt(cam.t)));
        const mNow = quat.rotate(dq, cam.meas);
        const err = v3.sub(v3.sub(mNow, this._dAccAt(cam.t)), this.armRel);
        const k = 1 - Math.exp(-dtCam / TUNE.camTau);
        this.armRel = v3.add(this.armRel, v3.mul(err, k));
      }
    }
    const maxL = AV.upper * (1 - TUNE.pivot) + AV.fore;
    const L = v3.len(this.armRel);
    if (L > maxL) this.armRel = v3.mul(this.armRel, maxL / L);
    else if (L < 0.12) this.armRel = v3.mul(this.armRel, 0.12 / Math.max(L, 1e-4));
    let wrist = v3.add(pivot, this.armRel);
    // 공 쪽으로 라켓 보정 (게임이 정함: 카메라 없으면 크게, 있으면 살짝)
    if (this.reachOff) wrist = v3.add(wrist, this.reachOff);
    // 3) 가속도 센서로 얻은 짧은 직선 이동(밀기·블록)
    if (this.hasAccel) wrist = v3.add(wrist, this._dAccNow(t));
    const reach = AV.upper + AV.fore;
    const ds = v3.sub(wrist, sh);
    if (v3.len(ds) > reach) wrist = v3.add(sh, v3.mul(ds, reach / v3.len(ds)));
    this.leverR = v3.sub(wrist, pivot);
    const p = v3.add(wrist, quat.rotate(this.qNow, [0, AV.grip, 0]));
    // 라켓 속도 = 팔 회전(자이로) + 직선 이동(가속도 센서, 없으면 카메라)
    const vLin = this.hasAccel ? this.vTrans : this.pivotVel || [0, 0, 0];
    const v = v3.add(vLin, v3.cross(this.wNow, v3.sub(p, pivot)));
    this.paddle = { p, q: this.qNow, v, w: this.wNow };
    // 캐릭터 라켓 팔은 라켓 손잡이에 맞춤
    const ik = ik2(sh, wrist, AV.upper, AV.fore, el);
    J[R + 'El'] = ik.elbow;
    J[R + 'Wr'] = ik.wrist;
    J[R + 'Tip'] = v3.add(ik.wrist, quat.rotate(this.qNow, [0, AV.hand, 0]));
    this.joints = J;
    return this.paddle;
  }
  // 카메라 없이: 게임이 정한 목표(autoTarget)로 몸을 옮기고, 관절은 그럴듯하게 만듦
  _autoBody(t) {
    const dt = this.lastAutoT != null ? clamp(t - this.lastAutoT, 0, 0.1) : 0;
    this.lastAutoT = t;
    const tgt = this.autoTarget || this.base;
    const d = [tgt[0] - this.autoRoot[0], 0, tgt[2] - this.autoRoot[2]];
    const L = Math.hypot(d[0], d[2]);
    const step = TUNE.autoSpeed * dt;
    this.autoRoot = L > step ? v3.add(this.autoRoot, v3.mul(d, step / L)) : [tgt[0], 0, tgt[2]];
    const R = this.racket;
    // 회전 중심은 몸을 비틀지 않은 자세의 어깨 아래로 고정 (라켓에 따라 흔들리지 않게)
    const neutral = { p: v3.add([this.autoRoot[0], 1.0, this.autoRoot[2]], v3.add(v3.mul(this.right, R === 'r' ? 0.3 : -0.3), v3.mul(this.facing, 0.4))), q: this.qNow };
    const J0 = proceduralJoints({ side: this.side, body: this.autoRoot, paddle: neutral, hand: this.hand });
    const pivot = v3.add(J0[R + 'Sh'], [0, -AV.upper * 0.5, 0]);
    // 서브 차례면 공 든 손을 눈앞에 (1인칭에서 공이 보이게)
    const hs = R === 'r' ? 1 : -1;
    const ballHand = this.serveHold ? v3.add([this.autoRoot[0], 1.3, this.autoRoot[2]], v3.add(v3.mul(this.facing, 0.58), v3.mul(this.right, -0.24 * hs))) : null;
    const J = proceduralJoints({ side: this.side, body: this.autoRoot, paddle: this.paddle, hand: this.hand, ballHand });
    this.status.body = true;
    return { J, pivot };
  }
  // 1인칭 눈 위치: 머리 중심에서 얼굴 쪽으로 조금 앞, 살짝 위
  eye() {
    const J = this.joints;
    if (!J) return [this.base[0], 1.62, this.base[2] - this.side * 0.05];
    return v3.add(v3.lerp(J.head, J.nose, 0.8), [0, 0.03, 0]);
  }
  // 공을 든 손 위치
  ballInHand() {
    if (!this.joints) return null;
    const F = this.freeSide;
    const w = this.joints[F + 'Wr'], tip = this.joints[F + 'Tip'];
    return v3.add(v3.lerp(w, tip, 0.75), [0, this.noCam ? 0.07 : 0.035, 0]); // 카메라 없을 땐 손 위로 잘 보이게
  }
  // 토스 감지: 빈손이 위로 빠르게 올라가다 속도가 줄기 시작하면 그 순간 속도로 공을 놓음
  detectToss() {
    if (this.noCam) return this._phoneToss();
    const h = this.free.hist;
    if (h.length < 3) return null;
    // 최근 3개로 기울기
    const a = h[h.length - 3], c = h[h.length - 1];
    const dt = c.t - a.t;
    if (dt <= 0) return null;
    const v = v3.mul(v3.sub(c.p, a.p), 1 / dt);
    if (this.free.lastT === c.t) return null;
    this.free.lastT = c.t;
    const handHigh = c.p[1] > -0.12; // 손이 엉덩이 높이 근처 이상
    if (!this.free.armed) {
      if (v[1] > TUNE.tossMin && handHigh) { this.free.armed = true; this.free.peak = v; }
      return null;
    }
    if (v[1] > this.free.peak[1]) { this.free.peak = v; return null; }
    if (v[1] < this.free.peak[1] * 0.85) {
      this.free.armed = false;
      const pk = this.free.peak;
      const vy = clamp(pk[1] * TUNE.tossGain, 1.6, 4.5);
      // 실제 토스처럼 거의 수직: 수평 성분은 약하게만
      return [clamp(pk[0] * 0.3, -0.4, 0.4), vy, clamp(pk[2] * 0.3, -0.4, 0.4)];
    }
    return null;
  }
  // 카메라 없이 토스: 라켓 폰을 위로 툭 들어 올리면, 올린 속도가 줄기 시작할 때 공을 띄움
  _phoneToss() {
    const vy = (this.hasAccel ? this.vTrans : this.paddle.v)[1];
    const thr = this.hasAccel ? TUNE.phoneTossMin : 1.2;
    const f = this.free;
    if (f.block) { if (vy < 0.1) f.block = false; return null; } // 한 번 띄운 뒤엔 손이 멈출 때까지 다시 안 띄움
    if (!f.armed) {
      if (vy > thr) { f.armed = true; f.peak = vy; }
      return null;
    }
    if (vy > f.peak) { f.peak = vy; return null; }
    if (vy < f.peak * 0.85) {
      f.armed = false;
      f.block = true;
      return [0, clamp(2.0 + (f.peak - thr) * 1.5, 2.0, 3.6), 0];
    }
    return null;
  }
  resetToss() { this.free.armed = false; this.free.peak = null; this.free.block = false; }
}

// CPU(또는 카메라 없는 캐릭터)용 자세: 몸 위치와 라켓 자세로 그럴듯한 관절을 만든다
const rotY = (v, a) => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
export function proceduralJoints({ side, body, paddle, ballHand = null, hand = 'R' }) {
  const right = [side, 0, 0], fwd = [0, 0, -side];
  const hipY = 0.86;
  const root = [body[0], hipY, body[2]];
  const R = hand === 'R' ? 'r' : 'l', F = hand === 'R' ? 'l' : 'r';
  const rel = v3.sub(paddle.p, root);
  const lat = v3.dot(rel, right) * (hand === 'R' ? 1 : -1);
  const twist = clamp(lat * 0.7, -0.45, 0.65) * (hand === 'R' ? 1 : -1);
  const yaw = -side * twist; // 라켓 쪽으로 상체를 돌림
  const lean = 0.22;
  const spine = rotY(v3.norm(v3.add([0, Math.cos(lean), 0], v3.mul(fwd, Math.sin(lean)))), yaw);
  const shLine = rotY(right, yaw);
  const hipLine = rotY(right, yaw * 0.35);
  const J = {};
  J.hip = root;
  J.lHip = v3.add(root, v3.mul(hipLine, -AV.hipHalf));
  J.rHip = v3.add(root, v3.mul(hipLine, AV.hipHalf));
  J.shMid = v3.add(root, v3.mul(spine, AV.torso));
  J.lSh = v3.add(J.shMid, v3.mul(shLine, -AV.shHalf));
  J.rSh = v3.add(J.shMid, v3.mul(shLine, AV.shHalf));
  J.neck = v3.add(J.shMid, v3.mul(spine, AV.neck));
  J.head = v3.add(J.neck, v3.mul(v3.norm(v3.add(spine, v3.mul(fwd, 0.25))), AV.head));
  const look = paddle.lookAt ? v3.norm(v3.sub(paddle.lookAt, J.head)) : fwd;
  J.nose = v3.add(J.head, v3.mul(v3.norm([look[0], look[1] * 0.5, look[2]]), 0.1));
  // 다리: 어깨너비로 벌리고 무릎 굽힘
  for (const s of ['l', 'r']) {
    const sgn = s === 'r' ? 1 : -1;
    const an = v3.add([root[0], AV.ankleH, root[2]], v3.add(v3.mul(right, sgn * 0.24), v3.mul(fwd, sgn * 0.04 * (hand === 'R' ? -1 : 1))));
    const leg = ik2(J[s + 'Hip'], an, AV.thigh, AV.shin, v3.add(J[s + 'Hip'], v3.add(v3.mul(fwd, 1), v3.mul(right, sgn * 0.2))));
    J[s + 'Kn'] = leg.elbow;
    J[s + 'An'] = leg.wrist;
    J[s + 'Toe'] = v3.add(J[s + 'An'], v3.add(v3.mul(v3.norm(v3.add(fwd, v3.mul(right, sgn * 0.3))), AV.foot), [0, -0.05, 0]));
  }
  // 라켓 팔
  const wr = v3.sub(paddle.p, quat.rotate(paddle.q, [0, AV.grip, 0]));
  const sh = J[R + 'Sh'];
  const hint = v3.add(sh, v3.add([0, -0.6, 0], v3.mul(R === 'r' ? right : v3.mul(right, -1), 0.5)));
  const a = ik2(sh, wr, AV.upper, AV.fore, hint);
  J[R + 'El'] = a.elbow;
  J[R + 'Wr'] = a.wrist;
  J[R + 'Tip'] = v3.add(a.wrist, quat.rotate(paddle.q, [0, AV.hand, 0]));
  // 빈 팔: 공을 들고 있거나 균형 잡기
  const fsh = J[F + 'Sh'];
  const target = ballHand || v3.add(fsh, v3.add([0, -0.42, 0], v3.add(v3.mul(fwd, 0.22), v3.mul(right, F === 'l' ? -0.08 : 0.08))));
  const b = ik2(fsh, target, AV.upper, AV.fore, v3.add(fsh, v3.add([0, -0.5, 0], v3.mul(right, F === 'l' ? -0.6 : 0.6))));
  J[F + 'El'] = b.elbow;
  J[F + 'Wr'] = b.wrist;
  J[F + 'Tip'] = v3.add(b.wrist, v3.mul(v3.norm(v3.sub(b.wrist, b.elbow)), AV.hand));
  return J;
}
