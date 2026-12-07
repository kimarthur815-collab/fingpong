// 사람 플레이어: 카메라 자세(MediaPipe) + 폰 센서를 합쳐 캐릭터 관절과 라켓 자세를 만든다.
//  - 라켓 각도·회전속도: 폰 (빠르고 정확)
//  - 몸 위치·팔 위치: 카메라 (느리고 흐려질 수 있음)
//  - 손 방향 = 폰 방향 그대로, 라켓 = 영점 때 쥔 자세만큼 돌리고 좌우·앞뒤 기울기를 키움
//  - 손 위치: 폰이 세로축으로 돈 만큼(스윙) 바로 돌고, 기울이기(손목·아래팔)로는 거의 안 움직임.
//    카메라가 있으면 카메라가 천천히 바로잡고, 없으면 영점 때 손 위치 기준
//  - 팔꿈치·손목은 arm.js가 사람 팔로 가능한 자세 안에서 고름
import { v3, quat, TABLE } from './physics.js';
import { SIDE } from './rules.js';
import { quatFromBasis } from './ai.js';
import { solveArm, restPose, restElbow, handFrame, handAxis, armViolation } from './arm.js';
import { EASY } from './easy.js';
import { SwingTracker } from './judge.js';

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
  swing: 0.8, // 폰이 세로축으로 돈 각도 중 손이 어깨 둘레로 따라 도는 비율 (나머지는 손목·아래팔)
  tiltRoll: 1.5, // 라켓 좌우 기울기 키움 (영점 자세 기준)
  tiltPitch: 1.25, // 라켓 앞뒤 기울기 키움
  tossGain: 1.15, // 카메라가 손 속도를 덜 재는 것 보정
  tossMin: 0.7, // 토스로 인정하는 손 위쪽 속도(m/s)
  accLeak: 1.5, // 가속도로 적분한 속도가 잊히는 시간(초) — 남는 속도는 카메라 비교(armCamTau)로 지움
  armGain: 0.7, // 카메라를 쓸 때 폰으로 잰 손 이동(실제 m)을 마네킹 팔 크기로 줄이는 비율 (카메라도 마네킹 비율로 봄)
  armCamTau: 0.3, // 카메라 두 장 사이 손 이동과 비교해 폰 손 속도를 바로잡는 시간(초)
  accDead: 0.35, // 이보다 작은 가속도(m/s²)는 잡음으로 보고 무시
  accSpinOff: [3, 8], // 폰 회전이 이 범위(rad/s)로 빨라질수록 가속도를 덜 믿음 (빠른 회전 땐 자이로가 담당)
  camTau: 0.15, // 카메라가 손 위치를 바로잡는 시간(초). 짧을수록 카메라를 더 믿음
  accTau: 0.8, // 가속도로 얻은 이동이 카메라 몫으로 넘어가는 시간(초)
  accMax: 0.45, // 가속도로 옮기는 손 이동의 최대 거리(m)
  bodyShareX: 1, // 폰 좌우 이동 중 '몸이 움직였다'고 보는 비율 (카메라가 늦게 보는 동안 몸을 먼저 옮김)
  bodyShareZ: 0, // 폰 앞뒤 이동 중 몸 몫 (앞뒤는 팔을 뻗는 경우가 많아서 안 씀)
  bodyPhoneMax: 0.2, // 폰으로 몸을 먼저 옮기는 최대 시간(초) — 그 뒤는 카메라 값
  bodySpin: [1, 2.5], // 폰 회전이 이 범위(rad/s)로 빨라질수록 몸 이동으로 안 침 (휘두르기는 팔)
  bodySpinAcc: [8, 25], // 회전 가속(rad/s²)이 이 범위로 커질수록 몸 이동으로 안 침 (휘두르기 시작·끝)
  bodyLeak: 3.0, // 폰으로 잰 몸 속도가 잊히는 시간(초) — 치우침은 카메라 비교로 잡으니 길게
  bodyPosTau: 0.06, // 폰으로 앞당긴 몸 위치를 카메라 값 쪽으로 당기는 시간(초) — 짧을수록 카메라를 더 믿음(더 떨림)
  bodyCamTau: 0.4, // 카메라 두 장 사이 이동과 비교해 폰 몸 속도를 바로잡는 시간(초)
  swingOn: [3, 8], // 폰 회전(rad/s)이 이 범위로 빨라질수록 '휘두르는 중'(공 쪽 보정을 크게)
  bhBand: (20 * Math.PI) / 180, // 포핸드·백핸드 기준 사이를 부드럽게 넘어가는 폭
  readyTilt: (45 * Math.PI) / 180, // 영점 자세 = 라켓 머리가 상대 쪽으로 이만큼 기운 준비 자세
  vis: 0.3, // 이보다 확실하면 관절이 보인다고 봄 (낮을수록 후함)
  leadFrames: 1.5, // 앞당겨 예측: 화면에 실제로 보이기까지 걸리는 프레임 수만큼 폰 회전을 미리 계산
  leadMax: 0.06, // 앞당기는 최대 시간(초)
  phoneAgeMax: 0.06, // 폰 샘플이 늦게 온 만큼 앞당기는 최대 시간(초)
  rootCut: 3.0, rootBeta: 1.5, // 몸 위치 필터 (One Euro: 기본 차단 주파수 Hz, 속도에 따라 더 빠르게)
  jointCut: 3.0, jointBeta: 0.8, // 관절 필터
  rootVelK: 0.5, // 몸 속도를 새 카메라 값 쪽으로 옮기는 비율
  bodyPredict: 0.1, // 카메라 지연만큼 몸 위치를 앞당기는 최대 시간(초)
  blendTau: 0.03, // 새 카메라 값이 왔을 때 튀지 않고 이어지는 시간(초)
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
    this.rootF = new OneEuro(TUNE.rootCut, TUNE.rootBeta);
    this.jointF = new OneEuro(TUNE.jointCut, TUNE.jointBeta);
    this.qUp = quat.fromAxisAngle([0, 1, 0], this.side > 0 ? Math.PI : 0); // 라켓을 세워 상대를 향한 자세
    // 영점 자세(준비 자세): 세운 자세에서 라켓 머리를 상대 쪽으로 readyTilt만큼 기울임 (면도 그만큼 아래를 봄)
    this.qZero = quat.mul(quat.fromAxisAngle(v3.cross([0, 1, 0], this.facing), TUNE.readyTilt), this.qUp);
    this.qOff = [0, 0, 0, 1]; // 손 → 라켓 (영점 때 쥔 자세만큼)
    this.qRef = this.qUp; // 기울기를 키우는 기준 자세 (영점을 맞추면 준비 자세)
    this.qHand = this.qNow;
    this.wHand = [0, 0, 0];
    this.A = null; // 어깨 → 손목 (카메라 있을 때 상태)
    this.aHist = [];
    this.An = null; // 카메라 없을 때 영점 손 위치 (어깨 기준)
    this.Eprev = null;
    this.dAcc = [0, 0, 0]; // 가속도 센서로 얻은 짧은 직선 이동
    this.free = { hist: [], v: [0, 0, 0], p: null, armed: false, peak: null };
    this.joints = null;
    this.paddle = { p: v3.add(this.base, [0.2 * this.side, 1.0, -0.3 * this.side]), q: this.qNow.slice(), v: [0, 0, 0], w: [0, 0, 0] };
    this.vTrans = [0, 0, 0]; // 회전으로 설명 안 되는 손의 이동 속도 (가속도 센서)
    this.transHist = [];
    this.vArm = [0, 0, 0];
    this.vaHist = []; // 팔 몫 손 속도 기록 (카메라 비교용)
    this.vB = [0, 0, 0]; // 폰으로 잰 몸 속도 (실제 m/s, 수평) — 카메라가 찍은 뒤 구간만 씀
    this.vBHist = [];
    this.leverR = [0, 0, 0];
    this.hasAccel = false;
    this.swingT = new SwingTracker(); // 타이밍 판정용 휘두르기 기록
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
    this.A = null;
    this.An = null;
    this.Eprev = null;
    this.Wrel = null;
    this.autoRoot = this.base.slice();
    this.autoTarget = null;
    this.status.body = on;
    this.status.legs = on;
    this.status.edge = 0;
    if (on) this.status.bodyMsg = '카메라 없이: 캐릭터가 알아서 공 쪽으로 움직여요';
  }
  // 간편 조작: 카메라 없이, 폰 기울기(보낼 곳)와 휘두르기(치는 때·세기)만 씀
  setEasy(on) {
    this.easy = on;
    if (on) this.status.bodyMsg = '간편 조작: 기울여서 보낼 곳, 휘둘러서 치기';
  }
  // 영점 대비 기울기: lat 오른쪽 +, fwd 위쪽이 앞(상대 쪽)으로 +, 각각 -1~1
  tilt() {
    const u = quat.rotate(this.qHand, [0, 1, 0]), u0 = quat.rotate(this.qHandCal || this.qHand, [0, 1, 0]);
    const k = 1 / EASY.tiltFull;
    return {
      lat: clamp((v3.dot(u, this.right) - v3.dot(u0, this.right)) * k, -1, 1),
      fwd: clamp((v3.dot(u, this.facing) - v3.dot(u0, this.facing)) * k, -1, 1),
    };
  }
  // 휘두르기: 폰 회전이 빨라지는 순간을 잡고, 그 휘두름의 가장 빠른 값을 계속 갱신
  _detectSwing(t) {
    const w = v3.len(this.wHand || [0, 0, 0]);
    if (!this.swingCur) {
      if (w > EASY.swingOn) { this.swingCur = true; this.swing = { t, peak: w, used: false }; }
    } else {
      if (this.swing && w > this.swing.peak) this.swing.peak = w;
      if (w < EASY.swingOff) this.swingCur = false;
    }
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
    const qh = this._handQ(sample.q);
    this.qOff = full ? quat.mul(quat.conj(qh), this.qZero) : [0, 0, 0, 1];
    this.qRef = full ? this.qZero : this.qUp; // 임시 영점(첫 샘플)은 폰 방향 그대로, 세운 자세 기준
    this.qRefB = full ? quat.mul(quat.fromAxisAngle(quat.rotate(this.qZero, [0, 1, 0]), Math.PI), this.qZero) : null; // 백핸드 준비 자세
    this.qHandCal = qh;
    this.psi = 0;
    this.An = null; // 카메라 없을 땐 지금 손 자세가 영점 손 위치
    return true;
  }
  // 손(=폰) 방향: 폰 뒷면 = 손바닥(포핸드 면), 폰 위쪽 = 라켓 머리 쪽
  _handQ(q) { return quat.mul(quat.mul(this.qM, q), [0, 1, 0, 0]); }
  // 라켓 방향: 영점 보정 뒤, 영점(준비) 자세 기준으로 좌우·앞뒤 기울기를 키움 (세로축 회전은 그대로)
  // 포핸드 준비 자세(qRef)와 백핸드 준비 자세(qRefB: 머리 축으로 180° = 팔뚝을 돌린 자세) 중 가까운 쪽을 기준으로 기울기를 키움
  // (준비 자세는 머리가 앞으로 기울어 있어서, 포핸드 기준 하나로만 키우면 백핸드 면이 크게 비뚤어짐)
  _racketQ(qh) {
    const q0 = quat.mul(qh, this.qOff);
    const RA = this._ampAbout(q0, this.qRef);
    if (!this.qRefB) return RA;
    const ang = (a, b) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
    const band = TUNE.bhBand;
    const u = clamp((ang(q0, this.qRef) - ang(q0, this.qRefB)) / (2 * band) + 0.5, 0, 1);
    const wB = u * u * (3 - 2 * u); // 두 기준 사이에선 부드럽게 넘어감
    if (wB <= 0) return RA;
    const RB = this._ampAbout(q0, this.qRefB);
    return wB >= 1 ? RB : quat.slerp(RA, RB, wB);
  }
  _ampAbout(q0, ref) {
    const Dq = quat.mul(q0, quat.conj(ref));
    const tl = Math.hypot(Dq[1], Dq[3]);
    if (tl < 1e-6) return q0;
    const tw = [0, Dq[1] / tl, 0, Dq[3] / tl];
    let [x, y, z, w] = quat.mul(quat.conj(tw), Dq);
    if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
    const sl = Math.hypot(x, y, z);
    if (sl < 1e-9) return q0;
    const th = 2 * Math.atan2(sl, w);
    const ax = [x / sl, y / sl, z / sl];
    const roll = v3.dot(ax, this.facing);
    const g = TUNE.tiltPitch + (TUNE.tiltRoll - TUNE.tiltPitch) * roll * roll;
    const th2 = Math.PI * (1 - Math.pow(Math.max(0, 1 - th / Math.PI), g));
    return quat.mul(quat.mul(tw, quat.fromAxisAngle(ax, th2)), ref);
  }
  _phoneToGame(q) { return this._racketQ(this._handQ(q)); }
  updatePhone(now, link, net) {
    const s = link && link.sample;
    this.status.phone = !!(link && link.open && s && now - s.recv < 500);
    if (!s) return;
    if (this.heading === null) this.calibrate(s); // 첫 샘플로 임시 영점
    const queue = link.queue || [];
    while (queue.length) {
      const x = queue.shift(), tx = net.sampleTime(link, x) / 1000;
      if (x.w) this.swingT.add(tx, v3.len(x.w));
      this._integrateAccel(x, tx);
      this.status.phoneHz = this._hz('phone', now / 1000);
    }
    const ts = net.sampleTime(link) / 1000;
    if (s.t !== this.lastSampleT) {
      this.lastSampleT = s.t;
      if (s.w) this.swingT.add(ts, v3.len(s.w));
      const qg = this._handQ(s.q);
      const wEarth = quat.rotate(s.q, s.w);
      const wNew = quat.rotate(this.qM, wEarth);
      // 각가속도 (스윙이 끝나며 느려지는 걸 예측에 반영)
      if (this.wSample && this.tSample != null && ts - this.tSample > 0.003) {
        const a = v3.mul(v3.sub(wNew, this.wSample), 1 / (ts - this.tSample));
        this.alpha = this.alpha ? v3.add(v3.mul(this.alpha, 0.5), v3.mul(a, 0.5)) : a;
      }
      this.wSample = wNew;
      this.qSample = qg;
      this.tSample = ts;
    }
    // 받은 값을 지금 + 화면 지연(lead)까지 앞당김
    const age = clamp(now / 1000 - this.tSample, 0, TUNE.phoneAgeMax) + clamp(this.lead || 0, 0, TUNE.leadMax);
    let rv = v3.mul(this.wSample, age);
    if (this.alpha) {
      const r2 = v3.add(rv, v3.mul(this.alpha, 0.5 * age * age));
      // 감속은 반영하되, 더 빨라지는 쪽으로는 예측 안 함 (넘어가지 않게)
      rv = v3.dot(r2, rv) <= 0 ? [0, 0, 0] : v3.len(r2) > v3.len(rv) ? rv : r2;
    }
    this.qHand = age > 0 ? quat.integrate(this.qSample, v3.mul(rv, 1 / age), age) : this.qSample;
    this.wHand = this.wSample;
    // 라켓 = 손 + 영점 보정 + 기울기 키움. 라켓 각속도는 키운 만큼 더함
    const q0 = quat.mul(this.qHand, this.qOff);
    this.qNow = this._racketQ(this.qHand);
    const corr = quat.mul(this.qNow, quat.conj(q0));
    const tNowS = now / 1000;
    let wExtra = [0, 0, 0];
    if (this.corrPrev && this.tCorr != null && tNowS - this.tCorr > 1e-3) {
      let d = quat.mul(corr, quat.conj(this.corrPrev));
      if (d[3] < 0) d = d.map((x) => -x);
      const sl = Math.hypot(d[0], d[1], d[2]);
      if (sl > 1e-9) wExtra = v3.mul([d[0], d[1], d[2]], (2 * Math.atan2(sl, d[3])) / sl / (tNowS - this.tCorr));
      if (v3.len(wExtra) > 40) wExtra = v3.mul(wExtra, 40 / v3.len(wExtra));
    }
    this.corrPrev = corr;
    this.tCorr = tNowS;
    this.wNow = v3.add(this.wHand, wExtra);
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
    // 몸 몫: 카메라를 쓸 때, 폰 이동 중 좌우·앞뒤 일부를 '몸이 움직인 것'으로 봄 → 카메라가 늦게 보는 동안 몸을 먼저 옮김
    const share = (x) => v3.add(v3.mul(this.right, v3.dot(x, this.right) * TUNE.bodyShareX), v3.mul(this.facing, v3.dot(x, this.facing) * TUNE.bodyShareZ));
    let va = v;
    if (!this.noCam) {
      // 몸 쪽은 한 샘플 늦게(앞뒤 샘플을 다 보고) 판단: 휘두르기 시작 순간은 회전보다 가속이 먼저 와서, 앞 샘플만 보면 못 거름
      const cur = { ts, dt, a: [aRes[0], 0, aRes[2]], wG };
      const pb = this.pendB;
      this.pendB = cur;
      if (pb) {
        // 휘두르는 중(빨리 돌거나 회전이 빨라지고 느려질 때)엔 몸 이동으로 안 치고, 쌓인 몸 속도도 빨리 잊음
        const spin = Math.max(v3.len(pb.wG), v3.len(wG), pb.wPrev ? v3.len(pb.wPrev) : 0);
        const span = pb.tPrev != null ? ts - pb.tPrev : dt + pb.dt;
        const acc = span > 1e-3 ? v3.len(v3.sub(wG, pb.wPrev || pb.wG)) / span : 0;
        const bt = clamp(1 - (spin - TUNE.bodySpin[0]) / (TUNE.bodySpin[1] - TUNE.bodySpin[0]), 0, 1)
          * clamp(1 - (acc - TUNE.bodySpinAcc[0]) / (TUNE.bodySpinAcc[1] - TUNE.bodySpinAcc[0]), 0, 1);
        this.bodyTrust = bt;
        const leak = bt > 0.5 ? TUNE.bodyLeak : 0.1;
        let vb = v3.add(v3.mul(this.vB, Math.exp(-pb.dt / leak)), v3.mul(pb.a, pb.dt * bt));
        const sb = v3.len(vb);
        if (sb > 3) vb = v3.mul(vb, 3 / sb);
        this.vB = vb;
        this.vBHist.push({ t: pb.ts, v: vb, dt: pb.dt, busy: v3.len(pb.a) * bt > 1.5 });
        while (this.vBHist.length > 2 && this.vBHist[0].t < pb.ts - 0.6) this.vBHist.shift();
      }
      cur.wPrev = pb ? pb.wG : null;
      cur.tPrev = pb ? pb.ts : null;
      va = v3.sub(v, share(v));
    }
    this.vArm = va;
    this.vaHist.push({ t: ts, v: va, busy: v3.len(aRes) > 1.5 });
    while (this.vaHist.length > 2 && this.vaHist[0].t < ts - 0.6) this.vaHist.shift();
    // 짧은 이동만 남기고 천천히 0으로 (긴 이동은 카메라 몫). 몸 몫은 빼고 팔 몫만
    const keep = Math.exp(-dt / TUNE.accTau);
    let d = v3.add(v3.mul(this.dAcc, keep), v3.mul(va, dt * (this.noCam ? 1 : TUNE.armGain)));
    // 카메라를 쓰면 줄어든 몫은 버리지 않고 손 위치(A)로 넘김 → 폰 몫이 줄어도 손이 처지지 않고, 카메라는 진짜 오차만 고침
    if (!this.noCam && this.A) this.aMove = v3.add(this.aMove || [0, 0, 0], v3.mul(this.dAcc, 1 - keep));
    const L = v3.len(d);
    if (L > TUNE.accMax) d = v3.mul(d, TUNE.accMax / L);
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
    return v3.add(last.d, v3.mul(this.vArm, clamp(t + (this.lead || 0) - last.t, 0, 0.08)));
  }
  // 카메라가 찍은 뒤(t0 ~ t)로 폰이 잰 몸 이동 (실제 m, 몸 몫 비율 적용). 짧은 구간만 쓰니 오차가 거의 안 쌓임
  _bodyDispRaw(t0, t, ahead = false) {
    const h = this.vBHist;
    if (!h.length) return [0, 0, 0];
    let d = [0, 0, 0], prevT = t0;
    for (const x of h) {
      if (x.t <= t0) continue;
      if (x.t > t) break;
      d = v3.add(d, v3.mul(x.v, x.t - prevT));
      prevT = x.t;
    }
    const last = h[h.length - 1];
    const tail = ahead ? clamp(t + (this.lead || 0) - Math.max(prevT, last.t), 0, 0.08) : Math.max(0, Math.min(t, last.t) - prevT);
    return v3.add(d, v3.mul(ahead ? last.v : this._vBAt(t), tail));
  }
  // 몸 이동(실제 m, 몸 몫) → 게임 이동 (게임은 몸 이동을 키움)
  _bodyGame(d) {
    return v3.add(v3.mul(this.right, v3.dot(d, this.right) * TUNE.ampX), v3.mul(this.facing, v3.dot(d, this.facing) * TUNE.ampZ));
  }
  _bodyDisp(t0, t, ahead = true) {
    const d = this._bodyDispRaw(t0, t, ahead);
    return v3.add(v3.mul(this.right, v3.dot(d, this.right) * TUNE.bodyShareX), v3.mul(this.facing, v3.dot(d, this.facing) * TUNE.bodyShareZ));
  }
  _vBAt(t) {
    const h = this.vBHist;
    for (let k = h.length - 1; k >= 0; k--) if (h[k].t <= t) return h[k].v;
    return h.length ? h[0].v : this.vB;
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
    // 두 명이면 가운데 선도 끝: 넘어가면 옆 사람과 섞여서 아바타가 튀거나 바뀜
    const lo = this.lane > 0.55 ? 0.5 : 0.06, hi = this.lane < 0.45 ? 0.5 : 0.94;
    this.status.edge = Math.min(...xs) < lo ? -1 : Math.max(...xs) > hi ? 1 : 0;
    this.status.edgeMid = (this.status.edge < 0 && lo === 0.5) || (this.status.edge > 0 && hi === 0.5);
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
    // 라켓 손 측정값 (거르지 않은 원본, 어깨 기준)
    const meas = armOk ? v3.sub(g[Rr + 'Wr'], g[Rr + 'Sh']) : null;
    const minAnkle = Math.min(g.lAn[1], g.rAn[1]);
    const hipY = legsOk ? clamp(AV.ankleH - minAnkle, 0.55, 1.02) : hipNoLegs;
    // 프레임 저장
    const flat = JOINTS.flatMap((k) => g[k]);
    const dt = this.cam ? Math.max(1e-3, tCam - this.cam.t) : 0.033;
    const sm = this.jointF.filter(flat, dt);
    const rel = {};
    JOINTS.forEach((k, idx) => { rel[k] = [sm[idx * 3], sm[idx * 3 + 1], sm[idx * 3 + 2]]; });
    const rootPrev = this.cam ? this.cam.root : rootT;
    let rootS = this.rootF.filter([rootT[0], hipY, rootT[2]], dt);
    // 폰이 있으면 몸 위치(좌우·앞뒤)는 필터 대신: 지난 값 + 그 사이 폰이 잰 이동, 그걸 카메라 값 쪽으로 조금씩 당김 (필터 지연이 없음)
    const lastV = this.vBHist[this.vBHist.length - 1];
    if (this.cam && this.cam.fused && this.hasAccel && !this.noCam && lastV && performance.now() / 1000 - lastV.t < 0.3 && dt < 0.3) {
      const pred = v3.add(this.cam.fused, this._bodyGame(this._bodyDisp(this.cam.t, tCam, false)));
      const K = 1 - Math.exp(-dt / TUNE.bodyPosTau);
      rootS = [pred[0] + (rootT[0] - pred[0]) * K, rootS[1], pred[2] + (rootT[2] - pred[2]) * K];
    }
    const fused = rootS;
    this.rootVel = v3.lerp(this.rootVel, v3.mul(v3.sub(rootS, rootPrev), 1 / dt), TUNE.rootVelK);
    // 라켓 팔 회전 중심(팔꿈치~어깨)의 속도: 밀어내기처럼 회전 없는 움직임도 라켓 속도에 넣기 위해
    const pivotW = v3.add(rootS, rel[Rr + 'Sh']);
    if (this.cam && this.cam.pivot) {
      let pv = v3.mul(v3.sub(pivotW, this.cam.pivot), 1 / dt);
      const sp = v3.len(pv);
      if (sp > 4) pv = v3.mul(pv, 4 / sp); // 인식이 튈 때 과한 속도 방지
      this.pivotVel = v3.lerp(this.pivotVel || [0, 0, 0], pv, 0.4);
    }
    this.cam = { t: tCam, rel, root: rootS, fused, pivot: pivotW, meas, raw: rootT, prevRaw: this.cam ? this.cam.raw : null, prevT: this.cam ? this.cam.t : null };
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
  // 몸통 방향 (라켓 팔 자세 풀기용)
  _bodyFrame(J) {
    let R = v3.sub(J.rSh, J.lSh);
    R = v3.norm([R[0], 0, R[2]]);
    if (v3.dot(R, this.right) < 0.2) R = this.right; // 어깨선이 이상하면 정면 기준
    const U = [0, 1, 0];
    return { U, R, F: v3.cross(U, R), chest: v3.lerp(J.hip, J.shMid, 0.6), hipY: J.hip[1], shY: J.shMid[1] };
  }
  // 세로축 둘레 회전 (양수: 오른쪽 → 앞 → 왼쪽)
  _rotU(B, v, a) {
    const c = Math.cos(a), s = Math.sin(a);
    const rr = v3.dot(v, B.R), ff = v3.dot(v, B.F), uu = v3.dot(v, B.U);
    return v3.add(v3.add(v3.mul(B.R, rr * c - ff * s), v3.mul(B.F, rr * s + ff * c)), v3.mul(B.U, uu));
  }
  _aAt(t) {
    const h = this.aHist;
    if (!h.length) return this.A;
    if (t <= h[0].t) return h[0].a;
    for (let k = h.length - 1; k > 0; k--) {
      if (h[k - 1].t <= t) {
        const x = h[k - 1], y = h[k];
        return v3.lerp(x.a, y.a, y.t > x.t ? clamp((t - x.t) / (y.t - x.t), 0, 1) : 1);
      }
    }
    return h[h.length - 1].a;
  }
  update(now) {
    const t = now / 1000;
    if (this.easy) this._detectSwing(t);
    // 휘두르는 정도 0~1 (최근 0.25초 안의 가장 빠른 회전 기준): 공 쪽 보정을 휘두를 때만 크게
    const dtS = this.lastSwingT != null ? clamp(t - this.lastSwingT, 0, 0.1) : 0;
    this.lastSwingT = t;
    this.swingPeak = Math.max(v3.len(this.wHand || [0, 0, 0]), (this.swingPeak || 0) * Math.exp(-dtS / 0.25));
    this.swingK = clamp((this.swingPeak - TUNE.swingOn[0]) / (TUNE.swingOn[1] - TUNE.swingOn[0]), 0, 1);
    const cam = this.cam;
    const R = this.racket, hs = R === 'r' ? 1 : -1;
    let J;
    if (this.noCam) J = this._autoBody(t);
    else {
      if (!cam) {
        this.joints = null;
        return this.paddle;
      }
      // 몸 위치는 카메라 사이를 부드럽게 이어 줌
      const age = clamp(t - cam.t, 0, TUNE.bodyPredict);
      // 폰이 있으면: 카메라가 찍은 뒤로 폰이 잰 만큼(몸 몫) 먼저 옮김 (게임은 몸 이동을 키우니 같은 배율로)
      // 폰이 없으면: 카메라로 잰 속도로 앞당김
      let root;
      const lastV = this.vBHist[this.vBHist.length - 1];
      if (this.hasAccel && lastV && t - lastV.t < 0.2) {
        // 폰 몸 속도는 카메라가 본 속도로 천천히 바로잡음 (새는 적분이 한쪽으로 쏠리는 것 방지)
        if (this.vbSeq !== this.camSeq) {
          this.vbSeq = this.camSeq;
          // 카메라 두 장 사이에 몸이 움직인 거리 vs 같은 시간 동안 폰이 잰 거리 → 차이만큼 폰 속도를 고침 (시점이 정확히 맞음)
          const dtc = cam.prevT != null ? cam.t - cam.prevT : 0;
          if (cam.prevRaw && dtc > 0.01 && dtc < 0.3) {
            const dc = v3.sub(cam.raw, cam.prevRaw);
            const camD = v3.add(v3.mul(this.right, v3.dot(dc, this.right) / TUNE.ampX), v3.mul(this.facing, v3.dot(dc, this.facing) / TUNE.ampZ));
            const phD = this._bodyDispRaw(cam.prevT, cam.t);
            const err = v3.mul(v3.sub(camD, phD), 1 / dtc);
            // 폰이 가속을 재는 동안엔 안 고침 (팔만 움직일 때 반대로 고쳤다가 끝나고 거꾸로 밀리는 것 방지). 조용할 때 남은 속도만 지움
            const busy = this.vBHist.some((x) => x.t > cam.prevT - 0.05 && x.t <= cam.t && x.busy);
            if (!busy) this.vB = v3.add(this.vB, v3.mul([err[0], 0, err[2]], 1 - Math.exp(-dtc / TUNE.bodyCamTau)));
          }
        }
        const d = this._bodyDisp(t - clamp(t - cam.t, 0, TUNE.bodyPhoneMax), t);
        root = v3.add(cam.root, this._bodyGame(d));
      } else root = v3.add(cam.root, v3.mul([this.rootVel[0], 0, this.rootVel[2]], age));
      J = {};
      for (const k of JOINTS) J[k] = v3.add(root, cam.rel[k]);
      // 새 카메라 값이 오면 지난 화면 자세에서 튀지 않게, 차이를 짧게 줄여 가며 이어 줌
      const dtB = this.lastBlendT != null ? clamp(t - this.lastBlendT, 0, 0.1) : 0;
      this.lastBlendT = t;
      if (this.blendSeq !== this.camSeq) {
        this.blendSeq = this.camSeq;
        if (this.shownJ) {
          this.blendOff = {};
          for (const k of JOINTS) {
            const d = v3.sub(this.shownJ[k], J[k]);
            this.blendOff[k] = v3.len(d) < 0.5 ? v3.mul(d, Math.exp(-dtB / TUNE.blendTau)) : [0, 0, 0]; // 크게 튀면(사람 바뀜 등) 바로 따라감
          }
        }
      } else if (this.blendOff) {
        const f = Math.exp(-dtB / TUNE.blendTau);
        for (const k of JOINTS) this.blendOff[k] = v3.mul(this.blendOff[k], f);
      }
      if (this.blendOff) for (const k of JOINTS) J[k] = v3.add(J[k], this.blendOff[k]);
      this.shownJ = {};
      for (const k of JOINTS) this.shownJ[k] = J[k];
    }
    const S = J[R + 'Sh'];
    const B = this._bodyFrame(J);
    const qh = this.qHand, qr = this.qNow;
    const H = handFrame(quat.rotate(qh, [0, 1, 0]), quat.rotate(qh, [0, 0, 1]), hs);
    const Lu = AV.upper, Lf = AV.fore;
    let Wt, Epref, kPref;
    if (this.noCam) {
      // 영점 때 손 위치 (그 손 방향으로 가장 편한 팔 자세)
      if (!this.An || !this.qHandCal) {
        if (!this.qHandCal) this.qHandCal = qh;
        const rp = restPose({ S, H, hs, B, Lu, Lf });
        this.An = v3.sub(rp.W, S);
        this.psi = 0;
        this.Eprev = rp.E;
      }
      // 영점 이후 세로축으로 돈 각 ψ → 손이 어깨 둘레로 도는 각 (한 바퀴 돌면 제자리로 오는 연속 함수)
      //   ψ -100°~180°: 0.8배 (오른쪽 뒤 백스윙 ~ 왼쪽 앞 백핸드)
      //   ψ 180°~260°(= 라켓 면이 오른쪽 뒤를 보는 드문 자세): 백핸드 쪽에서 백스윙 쪽으로 빠르게 넘어감
      const Dq = quat.mul(qh, quat.conj(this.qHandCal));
      const psi = 2 * Math.atan2(Dq[1], Dq[3]); // -2π~2π
      let p = ((((psi * 180) / Math.PI + 100) % 360) + 360) % 360 - 100; // -100~260
      const arcDeg = p <= 180 ? TUNE.swing * p : TUNE.swing * 180 - ((TUNE.swing * 180 + 100 * TUNE.swing) * (p - 180)) / 80;
      const arc = (arcDeg * Math.PI) / 180;
      this.psi = psi;
      Wt = v3.add(S, this._rotU(B, this.An, arc));
      // 몸 앞으로 너무 붙으면 앞으로 (백핸드)
      const c = v3.sub(Wt, B.chest), fwd = v3.dot(c, B.F), lat = v3.dot(c, B.R) * hs;
      if (lat < 0.25 && fwd < 0.22) Wt = v3.add(Wt, v3.mul(B.F, (0.22 - fwd) * (1 - Math.max(0, lat) / 0.25)));
      Epref = restElbow(S, B, hs, Lu, arc * 0.6);
      kPref = 2;
    } else {
      // 카메라: 어깨 → 손목 상태. 폰이 세로축으로 돈 만큼 바로 돌리고, 카메라로 천천히 바로잡음
      if (!this.A) this.A = v3.sub(J[R + 'Wr'], S);
      if (this.aMove) { this.A = v3.add(this.A, this.aMove); this.aMove = null; }
      if (this.qHandPrev) {
        const d = quat.mul(qh, quat.conj(this.qHandPrev));
        const dpsi = 2 * Math.atan2(d[1], d[3]);
        const dy = Math.atan2(Math.sin(dpsi), Math.cos(dpsi));
        if (dy) this.A = this._rotU(B, this.A, TUNE.swing * dy);
      }
      if (this.camSeq !== this.usedCamSeq) {
        const dtCam = this.lastCamT != null ? clamp(cam.t - this.lastCamT, 0.01, 0.3) : 0.033;
        this.lastCamT = cam.t;
        this.usedCamSeq = this.camSeq;
        // 바로잡을 양만 정해 두고, 실제로는 매 프레임 조금씩 옮김 (카메라 값이 올 때 손이 툭 튀지 않게)
        if (cam.meas) this.aErr = v3.sub(cam.meas, this._aAt(cam.t));
        // 폰 손 속도 바로잡기: 카메라 두 장 사이 손 이동(어깨 기준) vs 같은 시간 폰이 잰 팔 이동 → 남는 속도(새는 적분 쏠림)를 지움
        if (cam.meas && this.prevMeas && this.hasAccel) {
          const dtm = cam.t - this.prevMeas.t;
          if (dtm > 0.01 && dtm < 0.3) {
            let dph = [0, 0, 0], pt = this.prevMeas.t;
            let busy = false;
            for (const x of this.vaHist) { if (x.t <= this.prevMeas.t - 0.05) continue; if (x.t > cam.t) break; busy = busy || x.busy; if (x.t <= this.prevMeas.t) continue; dph = v3.add(dph, v3.mul(x.v, (x.t - pt) * TUNE.armGain)); pt = x.t; }
            const e = v3.mul(v3.sub(v3.sub(cam.meas, this.prevMeas.m), dph), 1 / dtm);
            const k = busy ? 0 : 1 - Math.exp(-dtm / TUNE.armCamTau); // 가속 중엔 안 고침, 조용할 때 남은 속도만 지움
            // 팔 몫만큼만 손 속도에 되돌림 (몸 몫인 축은 몸 쪽에서 따로 고침)
            const er = v3.dot(e, this.right), ef = v3.dot(e, this.facing);
            let dv = v3.mul(v3.add(v3.add(TUNE.bodyShareX < 0.95 ? v3.mul(this.right, er / (1 - TUNE.bodyShareX)) : [0, 0, 0], v3.mul(this.facing, ef / (1 - TUNE.bodyShareZ))), [0, e[1], 0]), 1 / TUNE.armGain);
            dv = v3.mul(dv, k);
            const dl = v3.len(dv);
            if (dl > 0.3) dv = v3.mul(dv, 0.3 / dl); // 인식이 튈 때 한 번에 크게 안 바뀌게
            this.vTrans = v3.add(this.vTrans, dv);
          }
        }
        if (cam.meas) this.prevMeas = { t: cam.t, m: cam.meas };
      }
      if (this.aErr) {
        const dtF = this.lastAErrT != null ? clamp(t - this.lastAErrT, 0, 0.1) : 0;
        const step = v3.mul(this.aErr, 1 - Math.exp(-dtF / TUNE.camTau));
        this.A = v3.add(this.A, step);
        this.aErr = v3.sub(this.aErr, step);
      }
      this.lastAErrT = t;
      Wt = v3.add(S, this.A);
      Epref = J[R + 'El'];
      kPref = 6;
    }
    this.qHandPrev = qh;
    const dAcc = this.hasAccel ? this._dAccNow(t) : [0, 0, 0];
    const reach = this.reachOff || [0, 0, 0];
    // 카메라 없을 땐 먼저 사람 팔로 되는 손 위치를 찾고(필요하면 옮김), 그 다음 가속도·공 쪽 보정을 더함
    if (this.noCam) {
      const s1 = solveArm({ S, W: Wt, H, hs, B, Lu, Lf, Eprev: this.Eprev, Epref, kPref });
      // 그래도 아래팔 회전이 한계를 넘는 손 방향이면(라켓 거꾸로 등), 그 손 방향에 가장 편한 자세 쪽으로 옮겨 감
      const bad = armViolation(S, s1.E, s1.W, H, hs) > 0.08;
      const dtF = this.lastArmT != null ? clamp(t - this.lastArmT, 0, 0.1) : 0;
      this.restK = (this.restK || 0) + ((bad ? 1 : 0) - (this.restK || 0)) * (1 - Math.exp(-dtF / (bad ? 0.15 : 0.3)));
      // 고친 만큼을 바로 다 옮기지 않고 0.06초에 걸쳐 (경계에서 손이 튀지 않게)
      const fix = v3.sub(s1.W, Wt);
      this.fixOff = this.fixOff ? v3.add(this.fixOff, v3.mul(v3.sub(fix, this.fixOff), 1 - Math.exp(-dtF / 0.06))) : fix;
      Wt = v3.add(Wt, this.fixOff);
      if (this.restK > 0.01) {
        const rp = restPose({ S, H, hs, B, Lu, Lf, Eprev: this.Eprev, Wprev: this.Wrel && v3.add(S, this.Wrel), prev: this.restAng });
        this.restAng = rp.ang;
        Wt = v3.lerp(Wt, rp.W, this.restK);
      }
    } else {
      this.aHist.push({ t, a: v3.add(this.A, dAcc) });
      while (this.aHist.length > 2 && this.aHist[0].t < t - 1) this.aHist.shift();
    }
    const Wtarget = v3.add(v3.add(Wt, dAcc), reach);
    // 손 위치는 거의 그대로 두고 팔꿈치를 고름 (카메라를 믿고, 공 쪽 보정은 살림. 손목을 5cm 넘게 옮겨야 하면 안 옮김)
    const dtA = this.lastArmT != null ? clamp(t - this.lastArmT, 0.001, 0.1) : 0.016;
    const elbowStep = this.Eprev ? 4.5 * dtA : 0; // 팔꿈치는 초속 4.5m까지
    const sol = solveArm({ S, W: Wtarget, H, hs, B, Lu, Lf, Eprev: this.Eprev, Epref, kPref, maxMove: 0.05, elbowStep });
    // 손이 한 프레임에 너무 멀리 튀지 않게 (초속 10m까지)
    this.lastArmT = t;
    if (this.Wrel) {
      const prevW = v3.add(S, this.Wrel);
      const jump = v3.sub(sol.W, prevW), jl = v3.len(jump), lim = ((this.restK || 0) > 0.3 ? 4 : 8) * dtA; // 이상한 자세로 넘어갈 땐 더 천천히
      if (jl > lim) {
        const W2 = v3.add(prevW, v3.mul(jump, lim / jl));
        const s2 = solveArm({ S, W: W2, H, hs, B, Lu, Lf, Eprev: this.Eprev, Epref, kPref, fixedW: true, elbowStep });
        sol.W = s2.W; sol.E = s2.E; sol.d = s2.d;
      }
    }
    this.Wrel = v3.sub(sol.W, S);
    this.Eprev = sol.E;
    const W = sol.W;
    this.leverR = v3.mul(v3.sub(W, S), 0.6);
    const p = v3.add(W, quat.rotate(qr, [0, AV.grip, 0]));
    // 라켓 속도 = 직선 이동(가속도 센서 / 카메라) + 스윙(세로축 회전만큼 손이 돎) + 손목 둘레 라켓 회전
    const vLin = this.hasAccel ? this.vTrans : this.noCam ? [0, 0, 0] : this.pivotVel || [0, 0, 0];
    const vHand = v3.cross(v3.mul(B.U, TUNE.swing * v3.dot(this.wHand, B.U)), v3.sub(W, S));
    const v = v3.add(v3.add(vLin, vHand), v3.cross(this.wNow, v3.sub(p, W)));
    this.paddle = { p, q: qr, v, w: this.wNow };
    J[R + 'El'] = sol.E;
    J[R + 'Wr'] = W;
    J[R + 'Tip'] = v3.add(W, v3.mul(handAxis(H, sol.d), AV.hand));
    this.joints = J;
    return this.paddle;
  }
  // 카메라 없이: 게임이 정한 목표(autoTarget)로 몸을 옮기고(낮은 공이면 무릎을 굽힘), 관절은 그럴듯하게 만듦
  _autoBody(t) {
    const dt = this.lastAutoT != null ? clamp(t - this.lastAutoT, 0, 0.1) : 0;
    this.lastAutoT = t;
    const tgt = this.autoTarget || this.base;
    const d = [tgt[0] - this.autoRoot[0], 0, tgt[2] - this.autoRoot[2]];
    const L = Math.hypot(d[0], d[2]);
    const step = TUNE.autoSpeed * dt;
    this.autoRoot = L > step ? v3.add(this.autoRoot, v3.mul(d, step / L)) : [tgt[0], 0, tgt[2]];
    const ct = clamp(this.autoCrouch || 0, 0, 0.35);
    this.crouch = (this.crouch || 0) + (ct - (this.crouch || 0)) * (1 - Math.exp(-dt / 0.12));
    const R = this.racket;
    // 서브 차례면 공 든 손을 눈앞에 (1인칭에서 공이 보이게)
    const hs = R === 'r' ? 1 : -1;
    const hipY = 0.86 - this.crouch;
    const ballHand = this.serveHold ? v3.add([this.autoRoot[0], hipY + 0.44, this.autoRoot[2]], v3.add(v3.mul(this.facing, 0.58), v3.mul(this.right, -0.24 * hs))) : null;
    const J = proceduralJoints({ side: this.side, body: this.autoRoot, paddle: this.paddle, hand: this.hand, ballHand, hipY });
    this.status.body = true;
    return J;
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
    if (this.easy) return null; // 간편 조작은 휘두르면 게임이 알아서 서브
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
export function proceduralJoints({ side, body, paddle, ballHand = null, hand = 'R', hipY = 0.86, armState = null }) {
  const right = [side, 0, 0], fwd = [0, 0, -side];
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
  // 라켓 팔: 손목은 라켓 손잡이에 두고, 팔꿈치는 사람 팔로 가능한 곳 (armState에 지난 팔꿈치를 기억해 튀지 않게)
  const wr = v3.sub(paddle.p, quat.rotate(paddle.q, [0, AV.grip, 0]));
  const sh = J[R + 'Sh'];
  const hs = hand === 'R' ? 1 : -1;
  const Bf = { U: [0, 1, 0], R: shLine, F: v3.cross([0, 1, 0], shLine), chest: v3.lerp(root, J.shMid, 0.6), hipY: root[1], shY: J.shMid[1] };
  const H = handFrame(quat.rotate(paddle.q, [0, 1, 0]), quat.rotate(paddle.q, [0, 0, 1]), hs);
  const sol = solveArm({ S: sh, W: wr, H, hs, B: Bf, Lu: AV.upper, Lf: AV.fore, Eprev: armState && armState.E, Epref: restElbow(sh, Bf, hs, AV.upper), kPref: 1, fixedW: true, elbowStep: armState && armState.E ? 0.08 : 0 });
  if (armState) armState.E = sol.E;
  J[R + 'El'] = sol.E;
  J[R + 'Wr'] = sol.W;
  J[R + 'Tip'] = v3.add(sol.W, v3.mul(handAxis(H, sol.d), AV.hand));
  // 빈 팔: 공을 들고 있거나 균형 잡기
  const fsh = J[F + 'Sh'];
  const target = ballHand || v3.add(fsh, v3.add([0, -0.42, 0], v3.add(v3.mul(fwd, 0.22), v3.mul(right, F === 'l' ? -0.08 : 0.08))));
  const b = ik2(fsh, target, AV.upper, AV.fore, v3.add(fsh, v3.add([0, -0.5, 0], v3.mul(right, F === 'l' ? -0.6 : 0.6))));
  J[F + 'El'] = b.elbow;
  J[F + 'Wr'] = b.wrist;
  J[F + 'Tip'] = v3.add(b.wrist, v3.mul(v3.norm(v3.sub(b.wrist, b.elbow)), AV.hand));
  return J;
}
