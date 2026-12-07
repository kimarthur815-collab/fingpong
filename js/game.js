// 한 경기 진행: 물리 + 규칙 + 플레이어(사람/CPU/온라인 상대)
//
// 온라인 동기화 방식
//  - 두 화면이 같은 물리로 공을 각자 계산한다 (결정적).
//  - 공을 친 쪽이 '타구 이벤트(시각, 친 직후 공 상태)'를 보내고, 받은 쪽은 그 시각부터 따라잡아 계산한다.
//    → 내 쪽으로 오는 공은 내 화면에서 지연 없이 칠 수 있다.
//  - 판정은 "다음에 쳐야 할 사람"의 화면이 한다(토스 중엔 서버). 판정 결과만 보내서 점수를 맞춘다.
import { World, makePaddle, setPaddlePose, teleportPaddle, predict, v3, quat, TABLE, PADDLE } from './physics.js';
import { ABIL, SLOW_SCALE, PICK_TIME, CPU_USE, applyAttack, decoys, wallReturn, draw3, mirrorShot, HITCH_HOLD, KICK_DEG, KNUCKLE, METEOR, BANZAI, TWIN_OFF, REWIND_SEC } from './ability.js';
import { EASY, shotSpeed, shotTarget, returnShot, serveShot } from './easy.js';
import { Match, SIDE } from './rules.js';
import { shapeShot, comboOk, JUDGE } from './judge.js';
import { landing } from './ability.js';
import { CpuPlayer, LEVELS } from './ai.js';
import { proceduralJoints, JOINTS } from './body.js';

const HL = TABLE.L / 2, HW = TABLE.W / 2;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const HIT_ASSIST = 0.035; // 타격 보정: 라켓 판 가장자리를 3.5cm 넓혀서 판정 (임시값)
// 도움 단계 (임시값): speed = 게임 속도(물리 시간만 느리게, 공 궤적 모양은 그대로),
// margin = 라켓 판정 확장, magnet = 이 거리(m) 안으로 지나가는 공을 라켓 가운데로 끌어당김
export const HELP = {
  strong: { speed: 0.8, margin: 0.06, magnet: 0.2 },
  weak: { speed: 0.9, margin: 0.045, magnet: 0.1 },
  off: { speed: 1.0, margin: HIT_ASSIST, magnet: 0 },
};
const POINT_PAUSE = 1.8;
// 공 쪽 라켓 보정 최대 거리(m), 카메라를 쓸 때: 기본 + 휘두르는 중이면 더 (임시값)
// 리플레이: 득점 2초 전부터 0.35초 뒤까지. 앞은 0.8배, 마지막 0.8초는 0.4배 슬로 → 약 3.9초 (예전 3.25초 전부 0.4배 → 약 8초)
// 연출: dur 실제 초, scale 그동안 게임 시간 배율, stop 처음 이만큼은 완전히 멈춤, cam 카메라가 공으로, bars 레터박스
export const CINE = {
  clone: { dur: 0.8, scale: 0.12, cam: true, bars: true },
  fire: { dur: 0.7, scale: 0.15, stop: 0.2, cam: true, bars: true },
  combo: { dur: 0.1, scale: 0, cam: false, bars: false },
  rewind: { dur: 0.95, scale: 0, cam: false, bars: true },
};
export const REPLAY = { before: 2.0, after: 0.35, slowLast: 0.8, fast: 0.8, slow: 0.4 };
export const REACH = { cam: 0.1, camSwing: 0.2 };

export class Game {
  constructor({ mode, humans, net, localIndex = 0, planner, firstServer = 0, onEvent, bestOf = 1, level = 'normal', help = 'strong', ability = false }) {
    this.help = HELP[help] || HELP.strong;
    this.speed = this.help.speed;
    this.mode = mode;
    this.net = net;
    this.humans = humans;
    this.planner = planner;
    this.onEvent = onEvent || (() => {});
    this.world = new World();
    this.pads = [makePaddle('p0'), makePaddle('p1')];
    this.world.paddles.push(...this.pads);
    this.local = mode === 'online' ? [localIndex] : mode === 'local' ? [0, 1] : [0];
    this.kind = [0, 1].map((i) => (this.local.includes(i) ? 'human' : mode === 'cpu' ? 'cpu' : 'remote'));
    if (mode === 'cpu') this.cpu = new CpuPlayer(1, LEVELS[level] || LEVELS.normal);
    this.level = level;
    this.pads.forEach((pd, i) => {
      if (this.kind[i] === 'human') pd.margin = this.help.margin;
      if (this.kind[i] === 'remote' || (this.kind[i] === 'human' && humans[i] && humans[i].easy)) pd.enabled = false; // 간편 조작은 라켓에 닿아도 안 침 (휘둘러야 침)
    });
    this.match = new Match({ firstServer, bestOf });
    this.rallyHits = 0;
    this.lastHitSpeed = 0;
    this.rec = []; // 리플레이용 최근 프레임
    this.replay = null;
    this.state = 'countdown';
    this.timer = 3.2;
    this.message = '';
    this.remoteBuf = [];
    this.remoteView = null;
    this.planToken = 0;
    this.streamTimer = 0;
    this.lastBallHand = null;
    this.timeScale = 1; // 능력 '시간 느리게'
    this.fx = null; // 공격 능력 그리기용 {kind, by, t0, decoys, ghost}
    this.lastGrade = [null, null]; // 마지막 타구 판정 (만세 필살기)
    this.snaps = []; // 되감기용: 이번 랠리의 공·규칙 상태 기록
    this.cine = null; // 연출(컷인) { kind, who, t, dur, scale, stop, cam, bars, p, path }
    // 능력 탁구 상태
    this.ab = ability ? {
      owned: [[], []], armed: [null, null],
      giant: [false, false], shrink: [false, false], wall: [false, false],
      fog: [false, false], body: [false, false], twins: [false, false], focusN: [0, 0], charged: [false, false], chargeT: [0, 0],
      slowOn: false, slowBy: -1, last3: [], pick: null, remotePick: null, ver: 0,
    } : null;
  }
  // 게임 속 시간 빠르기: 도움 설정 × 시간 느리게(능력) × 연출(컷인 동안 거의 멈춤)
  get effSpeed() { return this.speed * this.timeScale * this.cineScale; }
  // 연출을 뺀 빠르기: 앞으로 올 시각을 실제 시각으로 바꿀 때 (컷인은 곧 끝나니)
  get flowSpeed() { return this.speed * this.timeScale; }
  get cineScale() {
    const c = this.cine;
    if (!c || this.online) return 1; // 온라인은 두 화면이 어긋나지 않게 시간은 그대로
    if (c.t < (c.stop || 0)) return 0;
    const end = c.dur - c.t;
    return end < 0.12 ? c.scale + (1 - c.scale) * (1 - end / 0.12) : c.scale;
  }
  get online() { return this.mode === 'online'; }
  get localIndex() { return this.local[0]; }
  sharedNow(now) { return this.online && this.net.remote && this.net.remote.guest ? now + this.net.remote.clock.offset : now; }
  sharedToLocal(T) { return this.online && this.net.remote && this.net.remote.guest ? T - this.net.remote.clock.offset : T; }
  // 판정할 사람
  authority() {
    const m = this.match;
    if (m.phase === 'hold' || m.phase === 'toss') return m.server;
    if (m.phase === 'serve') return m.receiver;
    return m.toHit;
  }
  iJudge() { return !this.online || this.authority() === this.localIndex; }

  // ---------- 랠리 시작 ----------
  startRally() {
    const m = this.match;
    m.resetRally();
    this.rallyHits = 0;
    this.lastHitSpeed = 0;
    this.murmured = false;
    this.world.live = false;
    this.planToken++;
    const s = m.server;
    if (this.kind[s] === 'cpu') {
      this.cpu.serveStance();
      teleportPaddle(this.pads[1], this.cpu.pose.p, this.cpu.pose.q);
      this.cpuServeAt = 1.3;
      this.cpuServePlan = undefined;
      const tok = this.planToken;
      this.planner('serve', this.cpu.prepareServe()).then((r) => { if (tok === this.planToken) this.cpuServePlan = r; });
    } else if (this.kind[s] === 'human') {
      this.humans[s].resetToss();
    }
    if (this.cpu && s !== 1) this.cpu.ready();
    if (this.ab && this.cpu) this._cpuAbility();
    this._say(this._serveMsg());
    this.onEvent({ type: 'rally', server: s, score: m.score.slice() });
  }
  _serveMsg() {
    const s = this.match.server;
    if (this.kind[s] === 'human' && this.humans[s].easy) return `${s + 1}P 서브 — 폰을 휘두르세요 (기울기로 보낼 곳)`;
    if (this.kind[s] === 'human') return this.humans[s].noCam ? `${s + 1}P 서브 — 폰을 위로 툭 들어 공을 띄우세요` : `${s + 1}P 서브 — 공 안 든 손을 위로 올려 띄우세요`;
    if (this.kind[s] === 'cpu') return 'CPU 서브';
    return '상대 서브';
  }
  _say(t, dur = 0) { this.message = t; this.messageUntil = dur; }

  // ---------- 매 프레임 ----------
  update(now, dtReal) {
    const W = this.world;
    this.now = now;
    if (this.cine) { this.cine.t += dtReal; if (this.cine.t >= this.cine.dur) this.cine = null; }
    this._pendingJudges(now); // 늦게 정해지는 판정은 득점 뒤에도 마저 보여 줌
    const dt = dtReal * this.effSpeed; // 게임 속 시간
    if (this.ab) this._padSizes();
    // 라켓
    for (const i of [0, 1]) {
      if (this.kind[i] === 'human') {
        const p = this.humans[i].paddle;
        // 인식이 튀어서 한 프레임에 50cm 넘게 움직이면 휩쓸지 않고 순간이동 (엉뚱한 타구 방지)
        if (v3.len(v3.sub(p.p, this.pads[i].p1)) > 0.5) teleportPaddle(this.pads[i], p.p, p.q);
        setPaddlePose(this.pads[i], p.p, p.q, p.v, p.w);
      } else if (this.kind[i] === 'cpu') {
        const p = this.cpu.update(W.t + dt, dt);
        setPaddlePose(this.pads[i], p.p, p.q, p.v, p.w);
      }
    }
    if (this.online) this._remoteUpdate(now, dtReal);
    this._autoMove();
    if (this.state === 'paused') return;
    if (this.state === 'countdown') {
      this.timer -= dtReal;
      this._say(this.timer > 0.2 ? `${Math.ceil(this.timer - 0.2)}` : '시작!');
      if (this.timer <= 0) { this.state = 'play'; this.startRally(); }
      this._holdBall();
      return;
    }
    if (this.state === 'point') {
      this.timer -= dtReal;
      this._sounds(W.step(dt));
      // 멋진 포인트면 득점 문구를 잠깐 보여준 뒤 슬로 리플레이
      if (this.replayWanted && this.timer < POINT_PAUSE - 1.3) this._startReplay();
      else if (this.timer <= 0) this._finishPoint();
      return;
    }
    if (this.state === 'pick') {
      const pk = this.ab.pick;
      if (pk && pk.cards && !pk.done && this.kind[pk.who] !== 'remote') {
        pk.timer -= dtReal;
        if (pk.timer <= 0) this.abPick(pk.who, pk.cards[Math.floor(Math.random() * pk.cards.length)]);
      }
      return;
    }
    if (this.state === 'replay') {
      const r = this.replay;
      // 앞부분은 0.8배로 빨리, 득점 직전 0.8초만 0.4배 슬로
      r.t += dtReal * (r.t < r.slowFrom ? REPLAY.fast : REPLAY.slow);
      if (r.t >= r.end) this._finishPoint();
      return;
    }
    if (this.state !== 'play') return;
    const m = this.match;
    if (m.phase === 'hold') this._serveHold(dt);
    this._magnet(dt);
    this._reach(dt);
    if (this.ab) this._banzaiStep(dtReal);
    const wallEv = this._wall(dt) || this._bodyBlock(dt) || this._easy();
    const hold = this.ab ? this._fxStep(dt) : false; // 멈칫 공: 공중에서 멈춘 동안은 물리를 안 돌림
    const events = hold ? [] : W.step(dt);
    if (wallEv) events.unshift(wallEv);
    this._sounds(events);
    let res = null;
    for (const e of events) {
      if (e.type === 'paddle') {
        const who = e.id === 'p0' ? 0 : 1;
        // 타이밍 판정 (내 손의 사람만): 헛스윙이면 공이 라켓을 그냥 지나감
        if (this.kind[who] === 'human' && !e.wall && !e.easy && this._judgeHit(who, e, now, W, m.phase === 'toss') === 'miss') continue;
        if (this.ab) this._abHit(who, e, m.phase === 'toss');
        const power = Math.abs(v3.dot(v3.sub(e.vin, e.vpaddle), e.n)); // 라켓에 부딪힌 속도
        this._countHit(v3.len(e.vout));
        this.onEvent({ type: 'hit', who, p: e.p, power, speed: v3.len(e.vout), spin: v3.len(e.wout) / (2 * Math.PI) });
        if (this.kind[who] === 'cpu') this.cpu.onHit();
        if (this.online && this.kind[who] === 'human') this._sendHit(e, now, W);
        let r = null;
        if (this.iJudge()) r = m.onEvent(e);
        else m.noteHit(who);
        if (r && (r.point !== undefined || r.let)) res = r;
        else this._afterHit(who);
      } else {
        if (this.ab && e.type === 'table' && e.top) this._fxBounce(e);
        if (this.iJudge()) {
          const r = m.onEvent(e);
          if (r && (r.point !== undefined || r.let)) res = r;
        }
      }
      if (res) break;
    }
    if (!res && this.iJudge() && !hold) res = m.tick(dt, W.ball);
    if (res) this._result(res);
    else if (this.ab && W.live && (m.phase === 'serve' || m.phase === 'rally')) this._snap(now);
  }
  // 도움: 내 코트에 바운드한 뒤 라켓 근처(magnet 거리 안)로 지나갈 공을 라켓 가운데 쪽으로 살짝 휘게 함
  _magnet(dt) {
    const R = this.help.magnet;
    const m = this.match, b = this.world.ball;
    if (!R || !this.world.live || !(m.phase === 'rally' || m.phase === 'serve') || !m.bounced) return;
    const i = m.toHit;
    if (this.kind[i] !== 'human') return;
    const pd = this.pads[i];
    const rel = v3.sub(b.p, pd.p1);
    const sp2 = v3.dot(b.v, b.v);
    if (sp2 < 0.25) return;
    const t = -v3.dot(rel, b.v) / sp2; // 가장 가까워지는 때(직선 가정)
    if (t < 0.02 || t > 0.3) return;
    const n = quat.rotate(pd.q1, [0, 0, 1]);
    let miss = v3.add(rel, v3.mul(b.v, t));
    miss = v3.sub(miss, v3.mul(n, v3.dot(miss, n))); // 라켓 면 위에서 빗나간 거리
    const d = v3.len(miss);
    if (d < 0.05 || d > R) return;
    const fix = v3.mul(miss, -(d - 0.05) / d / t); // 남은 시간 안에 5cm 안으로 들어오게 하는 속도
    const k = Math.min(1, (4 * dt) / t);
    b.v = v3.add(b.v, v3.mul(fix, k));
  }
  // 포인트가 끝난 뒤: 다음 게임 / 다음 랠리 / 경기 끝
  _finishPoint() {
    this.replay = null;
    this.replayWanted = false;
    this.onEvent({ type: 'replay', on: false });
    const m = this.match;
    // 능력 카드 고르기가 남았으면 먼저
    const pk = this.ab && this.ab.pick;
    if (pk) {
      if (!pk.done) {
        if (this.state !== 'pick') {
          this.state = 'pick';
          this._say(this.kind[pk.who] === 'remote' ? '상대가 능력을 고르는 중' : `${pk.who + 1}P 능력 고르기 — 폰에서 한 장 고르세요`);
          this.ab.ver++;
          this.onEvent({ type: 'draft', who: pk.who, cards: pk.cards });
        }
        return;
      }
      this.ab.owned[pk.who].push({ id: pk.done, cd: 0 });
      this.ab.pick = null;
      this.ab.ver++;
      this.onEvent({ type: 'picked', who: pk.who, id: pk.done });
    }
    if (m.over) {
      this.state = 'over';
      this.onEvent({ type: 'over', winner: m.winner, score: m.score.slice(), games: m.games.slice() });
      return;
    }
    if (m.gameWinner >= 0) {
      m.nextGame();
      this.state = 'play';
      this.startRally();
      this._say(`게임 ${m.gameNo} — ${this._serveMsg()}`);
      return;
    }
    this.state = 'play';
    this.startRally();
  }
  skipReplay() { if (this.state === 'replay') this._finishPoint(); }
  _startReplay() {
    this.replayWanted = false;
    const tEnd = this.pointT + REPLAY.after;
    const frames = this.rec.filter((f) => f.t >= this.pointT - REPLAY.before && f.t <= tEnd);
    if (frames.length < 10) return;
    this.replay = { frames, t: frames[0].t, end: frames[frames.length - 1].t, slowFrom: this.pointT - REPLAY.slowLast };
    this.state = 'replay';
    this._say('리플레이 — 누르면 건너뛰기');
    this.onEvent({ type: 'replay', on: true });
  }
  // 그리는 쪽(main)에서 매 프레임 넣어 줌
  record(view) {
    if (this.state === 'replay') return;
    const b = this.world.ball;
    this.rec.push({
      t: this.world.t, ball: b.p.slice(), w: b.w.slice(),
      av: view.avatars.map((J) => (J ? Object.fromEntries(Object.entries(J).map(([k, v]) => [k, v.slice()])) : null)),
      pd: view.paddles.map((p) => (p ? { p: p.p.slice(), q: p.q.slice() } : null)),
    });
    while (this.rec.length && this.rec[0].t < this.world.t - 6) this.rec.shift();
  }
  // 리플레이 중 현재 장면 (가까운 두 프레임 보간)
  replayFrame() {
    const r = this.replay;
    if (!r) return null;
    const F = r.frames;
    let k = 0;
    while (k < F.length - 2 && F[k + 1].t < r.t) k++;
    const a = F[k], b = F[k + 1] || a;
    const u = b.t > a.t ? Math.min(1, Math.max(0, (r.t - a.t) / (b.t - a.t))) : 0;
    const L = (x, y) => x.map((v, i) => v + (y[i] - v) * u);
    return {
      ball: L(a.ball, b.ball), w: a.w,
      avatars: a.av.map((J, i) => (J && b.av[i] ? Object.fromEntries(Object.keys(J).map((key) => [key, L(J[key], b.av[i][key])])) : J)),
      paddles: a.pd.map((p, i) => (p && b.pd[i] ? { p: L(p.p, b.pd[i].p), q: u < 0.5 ? p.q : b.pd[i].q } : p)),
    };
  }
  _sounds(events) {
    for (const e of events) {
      if (this.fx && this.fx.ghost && e.type === 'table' && e.top && e.side === -SIDE[this.fx.by]) this.fx.ghost = false;
      if (e.type === 'table' && e.top) this.onEvent({ type: 'bounce', p: e.p, speed: Math.abs(e.vin[1]) });
      else if (e.type === 'floor') this.onEvent({ type: 'floor', speed: Math.abs(e.vin[1]) });
      else if (e.type === 'net') this.onEvent({ type: 'net', speed: v3.len(e.vin) });
    }
  }
  // ---------- 타이밍 판정 ----------
  _judgeHit(who, e, now, W, isServe) {
    const h = this.humans[who];
    if (!h || !h.swingT) return null;
    // 맞은 순간을 실제 시각으로 (게임 속 시간은 도움 설정으로 느릴 수 있음) + 화면에 보이기까지의 지연
    const tHit = (now + ((e.t - W.t) * 1000) / this.flowSpeed) / 1000 + (h.lead || 0);
    const jk = this._judgeScale(who);
    const j = h.swingT.judge(tHit, jk);
    if (!j.final) {
      // 늦게 휘두르는 중일 수 있음: 공은 그대로 보내고, 폰 값이 오면 판정해서 그때 공을 바꿈
      (this.pendJ ||= []).push({ who, tHit, k: jk, hits: this.rallyHits + 1, isServe, tEnd: tHit + JUDGE.lateWait + 0.12 });
      this.lastGrade[who] = 'pending';
      return 'pending';
    }
    this._noteJudge(who, j);
    const dtW = Math.max(0, W.t - e.t);
    if (j.grade === 'MISS') {
      // 헛스윙: 맞기 전 공으로 되돌리고, 이 라켓은 잠깐 공을 통과시킴
      W.setBall(v3.add(e.p, v3.mul(e.vin, dtW)), e.vin, e.win);
      this.pads[who].cooldown = 0.3;
      return 'miss';
    }
    const s = this._shapeBall(who, j.grade, isServe, e.p, e.vout, e.wout);
    W.setBall(v3.add(e.p, v3.mul(s.v, dtW)), s.v, s.w);
    e.vout = s.v.slice(); e.wout = s.w.slice();
    return j.grade;
  }
  // 판정대로 공을 바꿈. PERFECT: 상대 코트에 안 들어가는 공이면 들어가게 (서브는 그대로)
  _shapeBall(who, grade, isServe, p, v0, w0) {
    let v = shapeShot(v0, grade), w = w0;
    if (grade === 'PERFECT' && !isServe) {
      const side = SIDE[who];
      const l = landing({ p, v, w });
      if (!l || l.side !== -side || l.net) {
        const tx = l ? Math.max(-HW * 0.8, Math.min(HW * 0.8, l.p[0])) : 0;
        const tz = -side * (l ? Math.max(HL * 0.3, Math.min(HL * 0.88, Math.abs(l.p[2]))) : HL * 0.6);
        const shot = returnShot(p, side, [tx, tz], Math.max(4, Math.hypot(v[0], v[2])));
        v = shot.v; w = shot.w;
      }
    }
    return { v, w };
  }
  // 늦게 정해진 판정: 폰 값이 오면 판정하고, 공이 아직 그 타구 그대로 가는 중이면 판정대로 바꿈 (온라인이면 상대에게도)
  _pendingJudges(now) {
    if (!this.pendJ || !this.pendJ.length) return;
    const W = this.world, m = this.match;
    this.pendJ = this.pendJ.filter((pj) => {
      const h = this.humans[pj.who];
      const j = h.swingT.judge(pj.tHit, pj.k || 1);
      if (!j.final && now / 1000 < pj.tEnd) return true;
      this._noteJudge(pj.who, j, false);
      if (!j.noSwing && this.state === 'play' && W.live && this.rallyHits === pj.hits && m.lastHitter === pj.who && !m.bounced) { // 안 휘두른 공(막기)은 이미 약하니 그대로
        const s = this._shapeBall(pj.who, j.grade, pj.isServe, W.ball.p, W.ball.v, W.ball.w);
        W.setBall(W.ball.p, s.v, s.w);
        if (this.online) this.net.remote.send('adj', { T: this.sharedNow(now), p: W.ball.p, v: s.v, w: s.w });
        this._afterHit(pj.who); // CPU는 바뀐 공으로 다시 계획
      }
      return false;
    });
  }
  // 판정 폭 배율: 내가 '집중' 중이면 2배, 상대가 '판정 조이기'를 켰으면 0.43배
  _judgeScale(who) {
    const ab = this.ab;
    if (!ab) return 1;
    return (ab.armed[who] === 'focus' ? 2 : 1) * (ab.armed[1 - who] === 'squeeze' ? 15 / 35 : 1);
  }
  _noteJudge(who, j, atHit = true) {
    this.lastGrade[who] = j.grade;
    this.combo ||= [0, 0];
    this.combo[who] = comboOk(j.grade) ? this.combo[who] + 1 : 0;
    if (atHit && this.combo[who] >= 10 && !this.cine) this._cine('combo', who); // 콤보 10부터: 맞는 순간 0.1초 멈춤
    this.onEvent({ type: 'judge', who, grade: j.grade, dt: j.dt, noSwing: j.noSwing, combo: this.combo[who] });
  }
  _countHit(speed) {
    this.rallyHits++;
    this.lastHitSpeed = speed;
    if (this.rallyHits === 8 && !this.murmured) { this.murmured = true; this.onEvent({ type: 'murmur' }); }
  }
  _afterHit(who) {
    const other = 1 - who;
    if (this.kind[other] === 'cpu') {
      const tok = ++this.planToken;
      const t0 = this.world.t;
      const b = this.world.ball;
      this.planner('return', {
        ball: { p: b.p.slice(), v: b.v.slice(), w: b.w.slice() }, side: this.cpu.side, body: this.cpu.body.slice(), level: this._cpuLevel(other),
      }).then((r) => { if (tok === this.planToken) this.cpu.applyPlan(r, t0); });
    }
  }
  _result(res, fromRemote = false) {
    if (!fromRemote && !res.let && this.ab && this._tryRewind(res)) return;
    this.snaps = [];
    if (res.let) this._say('렛 — 서브 다시', 1.5);
    else {
      const who = res.point === 0 ? '1P' : this.kind[1] === 'cpu' ? 'CPU' : '2P';
      this._say(`${res.reason} — ${who} 득점`, 1.5);
    }
    this.pointT = this.world.t;
    if (this.ab && !res.let) this._abPoint(res.point);
    else if (this.ab) this._abEndRally();
    // 멋진 포인트: 6타 이상 랠리이거나 마지막 공이 54km/h(15m/s) 이상 (임시 기준)
    const great = !res.let && (this.rallyHits >= 6 || this.lastHitSpeed >= 15);
    this.replayWanted = great;
    this.onEvent({ type: 'point', res, score: this.match.score.slice(), games: this.match.games.slice(), rallyHits: this.rallyHits, great });
    if (this.online && !fromRemote) this.net.remote && this.net.remote.send(res.let ? 'let' : 'point', { winner: res.point, reason: res.reason });
    this.state = 'point';
    this.timer = POINT_PAUSE;
    this.planToken++;
  }
  // 서브 전: 공은 서버 손에
  _holdBall() {
    const s = this.match.server;
    let p = null;
    if (this.kind[s] === 'human') p = this.humans[s].ballInHand();
    else if (this.kind[s] === 'cpu') p = this.cpu.freeHand();
    else p = this.remoteView && this.remoteView.bh;
    if (p) { this.world.setBall(p, [0, 0, 0]); this.lastBallHand = p; }
    else if (this.lastBallHand) this.world.setBall(this.lastBallHand, [0, 0, 0]);
    else this.world.setBall([0, -1, SIDE[s] * (HL + 0.4)], [0, 0, 0]);
    this.world.live = false;
  }
  _serveHold(dt) {
    const s = this.match.server;
    this._holdBall();
    const hs_ = this.humans[s];
    if (this.kind[s] === 'human' && hs_.easy) {
      // 간편 조작: 휘두르면 공을 띄우고, 떨어질 때 알아서 서브
      const sw = hs_.swing;
      if (sw && !sw.used && this.now / 1000 - sw.t < EASY.window && this.lastBallHand) {
        sw.used = true;
        this.easyServe = { who: s, y: this.world.ball.p[1] };
        this._toss(this.world.ball.p.slice(), [0, 2.4, 0], true);
      }
    } else if (this.kind[s] === 'human') {
      const v = this.humans[s].detectToss();
      if (v && this.lastBallHand) this._toss(this.world.ball.p.slice(), v, true);
    } else if (this.kind[s] === 'cpu') {
      this.cpuServeAt -= dt;
      if (this.cpuServeAt <= 0 && this.cpuServePlan !== undefined) {
        this.cpu.applyPlan(this.cpuServePlan, this.world.t);
        this._toss(this.cpu.freeHand(), this.cpu.serveToss, false);
      }
    }
  }
  _toss(p, v, send) {
    this.world.setBall(p, v, [0, 0, 0]);
    this.world.live = true;
    this.match.toss();
    this._say('', 0);
    if (send && this.online) this.net.remote.send('toss', { T: this.sharedNow(this.now), p, v });
  }
  _sendHit(e, now, W) {
    const tLocal = now + ((e.t - W.t) * 1000) / this.flowSpeed;
    this.net.remote.send('hit', { T: this.sharedNow(tLocal), by: e.id === 'p0' ? 0 : 1, p: e.p, v: e.vout, w: e.wout, vin: e.vin, win: e.win, fx: e.fx || null });
  }

  // ---------- 온라인 ----------
  onRemote(d, now) {
    if (d.type === 'st') {
      this.remoteBuf.push(d);
      if (this.remoteBuf.length > 40) this.remoteBuf.shift();
      return;
    }
    if (this.state === 'over') return;
    const W = this.world;
    if (d.type === 'abil') { this._abRemote(d); return; }
    if ((d.type === 'toss' || d.type === 'hit') && (this.state === 'point' || this.state === 'replay' || this.state === 'pick')) this._finishPoint(); // 상대가 먼저 다음 서브를 시작함
    if (d.type === 'toss') {
      if (this.match.phase !== 'hold') return;
      this._catchUp(d.T, d.p, d.v, [0, 0, 0], now);
      this.match.toss();
      this._say('', 0);
    } else if (d.type === 'rw') {
      // 상대(판정하는 쪽)가 되감기를 함
      if (this.state !== 'play' || !this.ab) return;
      this._applyRewind(d.sn);
      this._cine('rewind', d.who, { path: [] });
      if (this.ab.armed[d.who] === 'rewind') this._consume(d.who);
      this.onEvent({ type: 'fx', id: 'rewind', who: d.who });
      this._say('되감기! 1.5초 전으로', 1.2);
    } else if (d.type === 'adj') {
      // 상대 타구가 늦은 판정으로 바뀜: 공 상태만 맞춤 (타구로 세지 않음)
      if (this.state !== 'play') return;
      const ev = this._catchUp(d.T, d.p, d.v, d.w, now);
      let res = null;
      for (const x of ev) {
        if (res || !this.iJudge()) break;
        const r = this.match.onEvent(x);
        if (r && (r.point !== undefined || r.let)) res = r;
      }
      if (res) this._result(res);
    } else if (d.type === 'hit') {
      const ev = this._catchUp(d.T, d.p, d.v, d.w, now);
      const e = { type: 'paddle', id: 'p' + d.by, p: d.p, vin: d.vin, win: d.win, vout: d.v, wout: d.w };
      if (this.ab) this._abHit(d.by, e, false, d.fx || null, true);
      this._countHit(v3.len(d.v));
      // 반발 후 속도 변화 ≈ (1+반발계수) × 부딪힌 속도
      this.onEvent({ type: 'hit', who: d.by, p: d.p, power: v3.len(v3.sub(d.v, d.vin)) / 1.75, speed: v3.len(d.v), spin: v3.len(d.w) / (2 * Math.PI) });
      if (this.state !== 'play') return;
      let res = null;
      if (this.authority() === this.localIndex) {
        // 내가 판정자일 때 상대가 침 (두 번 치기 등) → 규칙대로
        const r = this.match.onEvent(e);
        if (r && (r.point !== undefined || r.let)) res = r;
      } else this.match.noteHit(d.by); // 상대의 정상 타구 → 이제 내가 판정자
      for (const x of ev) {
        if (res || !this.iJudge()) break;
        const r = this.match.onEvent(x);
        if (r && (r.point !== undefined || r.let)) res = r;
      }
      if (res) this._result(res);
    } else if (d.type === 'point' || d.type === 'let') {
      if (this.state === 'point' || this.state === 'replay') return;
      const res = d.type === 'let' ? this.match.applyLet() : this.match.applyPoint(d.winner, d.reason);
      if (res) this._result(res, true);
    }
  }
  // 상대가 보낸 공 상태(T 시각)에서 지금까지 계산
  _catchUp(T, p, v, w, now) {
    const age = Math.max(0, Math.min(0.5, (now - this.sharedToLocal(T)) / 1000)) * this.flowSpeed;
    const W = this.world;
    W.live = true;
    if (age < 0.002) { W.setBall(p, v, w); return []; }
    const pr = predict({ p, v, w }, age, { dt: 0.001 });
    const last = pr.samples[pr.samples.length - 1];
    W.setBall(last.p, last.v, last.w);
    return pr.events;
  }
  _remoteUpdate(now, dt) {
    const link = this.net.remote;
    if (!link) return;
    // 내 자세를 초당 30번 보냄
    this.streamTimer -= dt;
    const me = this.localIndex;
    const h = this.humans[me];
    if (this.streamTimer <= 0 && h.joints) {
      this.streamTimer = 1 / 30;
      const r3 = (x) => Math.round(x * 1000) / 1000;
      const J = JOINTS.flatMap((k) => h.joints[k].map(r3));
      const P = [...h.paddle.p.map(r3), ...h.paddle.q.map((x) => Math.round(x * 1e4) / 1e4)];
      const bh = this.match.phase === 'hold' && this.match.server === me ? h.ballInHand() : null;
      link.sendFast('st', { T: this.sharedNow(now), J, P, bh: bh && bh.map(r3) });
    }
    // 상대 자세: 100ms 늦게 보간
    const T = this.sharedNow(now) - 100;
    const buf = this.remoteBuf;
    if (!buf.length) return;
    buf.sort((a, b) => a.T - b.T);
    let a = buf[0], b = buf[buf.length - 1];
    for (let k = 0; k < buf.length - 1; k++) if (buf[k].T <= T && buf[k + 1].T >= T) { a = buf[k]; b = buf[k + 1]; break; }
    const u = b.T > a.T ? Math.max(0, Math.min(1, (T - a.T) / (b.T - a.T))) : 1;
    const lerp = (x, y) => x.map((v, k) => v + (y[k] - v) * u);
    const Jf = lerp(a.J, b.J);
    const joints = {};
    JOINTS.forEach((k, idx) => { joints[k] = [Jf[idx * 3], Jf[idx * 3 + 1], Jf[idx * 3 + 2]]; });
    const P = lerp(a.P, b.P);
    const q = P.slice(3, 7);
    const ql = Math.hypot(...q) || 1;
    this.remoteView = { joints, paddle: { p: P.slice(0, 3), q: q.map((x) => x / ql) }, bh: (b.bh || a.bh) || null };
    const ri = 1 - me;
    teleportPaddle(this.pads[ri], this.remoteView.paddle.p, this.remoteView.paddle.q);
  }

  // 공 쪽으로 라켓 보정: 내게 오는 공(바운드 뒤)이나 내가 토스한 공이 라켓 옆을 지나갈 것 같으면 라켓을 그쪽으로 옮김
  // 카메라 없으면 최대 35cm, 있으면 10cm + 휘두르는 중이면 20cm 더 (공 쪽으로 휘두른다고 보고) (임시값)
  _reach(dt) {
    const W = this.world, m = this.match, b = W.ball;
    for (const i of [0, 1]) {
      const h = this.humans[i];
      if (this.kind[i] !== 'human' || !h) continue;
      const R = h.easy ? 0.6 : h.noCam ? 0.35 : REACH.cam + REACH.camSwing * (h.swingK || 0);
      let tgt = [0, 0, 0];
      const mine = W.live && (((m.phase === 'rally' || m.phase === 'serve') && m.toHit === i && m.bounced) || (m.phase === 'toss' && m.server === i && b.v[1] < 0.5));
      if (mine) {
        const pad0 = v3.sub(h.paddle.p, h.reachOff || [0, 0, 0]); // 보정 전 라켓 위치
        const sp2 = v3.dot(b.v, b.v);
        // 분신술: 좌우 70cm 분신 라켓 중 공이 더 가까이 지나가는 쪽에서 침 (진짜 라켓이 그 자리로 감)
        const offs = this.ab && this.ab.twins[i] ? [[0, 0, 0], v3.mul(h.right || [1, 0, 0], TWIN_OFF), v3.mul(h.right || [1, 0, 0], -TWIN_OFF)] : [[0, 0, 0]];
        let best = null;
        for (const o of offs) {
          const rel = v3.sub(b.p, v3.add(pad0, o));
          const t = sp2 > 0.01 ? -v3.dot(rel, b.v) / sp2 : 0;
          if (t < 0 || t >= 0.35) continue;
          const miss = v3.add(rel, v3.mul(b.v, t));
          const d = v3.len(miss);
          if (!best || d < best.d) best = { o, t, miss, d };
        }
        if (best && best.d < R + 0.15) tgt = v3.add(best.o, v3.mul(best.miss, Math.min(1, R / Math.max(best.d, 1e-4)) * clamp((0.35 - best.t) / 0.2, 0, 1))); // 0.15초 전부터 다 옮김
      }
      const k = 1 - Math.exp(-dt / 0.03);
      h.reachOff = v3.add(h.reachOff || [0, 0, 0], v3.mul(v3.sub(tgt, h.reachOff || [0, 0, 0]), k));
    }
  }

  // ---------- 간편 조작: 휘두르면 알아서 침 ----------
  _easyHit(i, v, w, n) {
    const W = this.world, b = W.ball;
    const vin = b.v.slice(), win = b.w.slice(), p = b.p.slice();
    W.setBall(p, v, w);
    return { type: 'paddle', id: 'p' + i, t: W.t, p, n, vin, win, vout: v.slice(), wout: w.slice(), vpaddle: [0, 0, 0], easy: true }; // easy: 판정은 _easy에서 (자동 서브는 판정 없음)
  }
  _easy() {
    const W = this.world, m = this.match, b = W.ball;
    // 서브: 띄운 공이 손 높이까지 내려오면
    const es = this.easyServe;
    if (es && m.phase === 'toss' && m.server === es.who && W.live && b.v[1] < 0 && b.p[1] <= es.y + 0.05) {
      this.easyServe = null;
      const h = this.humans[es.who], side = SIDE[es.who];
      const tl = h.tilt();
      const v = serveShot(b.p, side, shotTarget(side, h.right, tl.lat, tl.fwd));
      if (v) return this._easyHit(es.who, v, [0, 0, 0], [0, 0, -side]);
      return null; // 못 찾으면 못 친 걸로
    }
    if (m.phase !== 'toss') this.easyServe = null;
    // 리턴: 내 코트에 튄 공이 라켓 근처에 오고, 그 조금 전이나 그때 휘둘렀으면
    if (!W.live || !(m.phase === 'rally' || m.phase === 'serve') || !m.bounced) return null;
    const i = m.toHit;
    const h = this.humans[i];
    if (i < 0 || this.kind[i] !== 'human' || !h || !h.easy) return null;
    const side = SIDE[i];
    const pad = v3.sub(h.paddle.p, h.reachOff || [0, 0, 0]);
    const dist = v3.len(v3.sub(b.p, pad));
    const prev = (this._easyDist ||= [9, 9])[i];
    this._easyDist[i] = dist;
    const sw = h.swing;
    if (!sw || sw.used || this.now / 1000 - sw.t > EASY.window || b.p[2] * side < 0) return null;
    if (!(dist < EASY.near || (dist < EASY.far && dist > prev))) return null;
    sw.used = true;
    // 타이밍 판정: 공이 라켓에 가장 가까워지는 때 vs 휘두르는 가장 빠른 순간
    const rel = v3.sub(b.p, pad), sp2 = v3.dot(b.v, b.v);
    const tCpa = sp2 > 0.01 ? Math.max(0, Math.min(0.3, -v3.dot(rel, b.v) / sp2)) : 0;
    const tHit = (this.now + (tCpa * 1000) / this.flowSpeed) / 1000 + (h.lead || 0);
    const jk = this._judgeScale(i);
    let j = h.swingT ? h.swingT.judge(tHit, jk) : { grade: 'GREAT', dt: 0, final: true };
    if (!j.final) { (this.pendJ ||= []).push({ who: i, tHit, k: jk, hits: this.rallyHits + 1, isServe: false, tEnd: tHit + JUDGE.lateWait + 0.12 }); this.lastGrade[i] = 'pending'; j = { grade: 'GREAT' }; } else this._noteJudge(i, j);
    if (j.grade === 'MISS') return null; // 헛스윙: 공이 그냥 지나감
    const tl = h.tilt();
    const tgt = shotTarget(side, h.right, tl.lat, tl.fwd);
    // 판정에 따라: PERFECT 더 세게, GOOD 조금 빗나감, BAD 약하고 많이 빗나감(아웃 날 수 있음)
    const spread = { GOOD: 0.12, BAD: 0.45 }[j.grade] || 0;
    const aimAt = [tgt[0] + (Math.random() * 2 - 1) * spread, tgt[1] + (Math.random() * 2 - 1) * spread];
    const spd = j.grade === 'PERFECT' ? Math.min(EASY.speedMax, shotSpeed(sw.peak) + 1.5) : j.grade === 'GOOD' ? Math.max(EASY.speedMin, shotSpeed(sw.peak) - 1) : j.grade === 'BAD' ? EASY.speedMin : shotSpeed(sw.peak);
    const shot = returnShot(b.p, side, aimAt, spd);
    return this._easyHit(i, shot.v, shot.w, [0, 0, -side]);
  }

  // ---------- 카메라 없이: 캐릭터 자동 이동 ----------
  // 내게 오는 공이면 (내 코트 바운드 뒤) 가장 높이 뜬 곳에서 포핸드/백핸드로 치기 좋게 서고, 아니면 제자리로
  _autoMove() {
    const W = this.world, m = this.match;
    for (const i of [0, 1]) {
      const h = this.humans[i];
      if (this.kind[i] !== 'human' || !h || !h.noCam) continue;
      const side = SIDE[i], hs = h.hand === 'R' ? 1 : -1;
      // 라켓이 몸 기준 어디 있는지 (천천히 따라감): 포핸드든 백핸드든 지금 든 라켓을 공에 갖다 댐
      const off = [h.paddle.p[0] - h.autoRoot[0], 0, h.paddle.p[2] - h.autoRoot[2]];
      const k = 1 - Math.exp(-(1 / 60) / 0.25);
      h.autoOff = h.autoOff ? v3.add(h.autoOff, v3.mul(v3.sub(off, h.autoOff), k)) : off;
      let tgt = [-0.15 * hs * side, 0, side * (HL + 0.7)];
      let crouch = 0.06; // 준비 자세: 무릎을 살짝
      const incoming = this.state === 'play' && W.live && m.toHit === i && (m.phase === 'rally' || m.phase === 'serve');
      if (incoming) {
        if (!this._autoPlan || this._autoPlan.ver !== this.rallyHits + ':' + m.bounced) {
          const r = predict(W.ball, 1.5, { dt: 0.01, stopOnFloor: true });
          let t0 = 0, ok = true;
          if (!m.bounced) {
            const b = r.events.find((e) => e.type === 'table' && e.top);
            ok = !!b && b.side === side;
            t0 = b ? b.t : 0;
          }
          // 공이 지금 라켓 높이를 지나는 곳 (못 닿으면 가장 높이 뜬 곳)
          const py = h.paddle.p[1] + (h.crouch || 0) - 0.15; // 무릎을 조금 굽혀 칠 높이
          let best = null;
          if (ok) for (const smp of r.samples) {
            const zz = smp.p[2] * side;
            if (smp.t <= t0 || zz < HL - 0.35 || zz > HL + 1.1 || smp.p[1] < TABLE.H + 0.08) continue;
            if (!best || Math.abs(smp.p[1] - py) < Math.abs(best.p[1] - py) - 0.01) best = smp;
          }
          this._autoPlan = { ver: this.rallyHits + ':' + m.bounced, P: best && best.p };
        }
        const P = this._autoPlan.P;
        if (P) {
          const o = h.autoOff;
          tgt = [clamp(P[0] - o[0], -1.6, 1.6), 0, side * clamp((P[2] - o[2]) * side, HL + 0.2, HL + 1.5)];
          // 낮은 공이면 무릎을 굽혀 라켓 높이를 맞춤 (최대 35cm)
          crouch = clamp(h.paddle.p[1] + (h.crouch || 0) - P[1], 0.06, 0.35);
        }
      } else this._autoPlan = null;
      h.autoTarget = tgt;
      h.autoCrouch = crouch;
      h.serveHold = this.state !== 'over' && m.phase === 'hold' && m.server === i;
    }
  }

  // ---------- 능력 탁구 ----------
  // 라켓 판정 크기: 거대 2배, 작게 0.6배 (도움 판정 확장 포함해서)
  _padSizes() {
    const ab = this.ab;
    this.pads.forEach((pd, i) => {
      const base = this.kind[i] === 'human' ? this.help.margin : 0;
      const k = this.padScale(i);
      pd.margin = k * (PADDLE.ax + base) - PADDLE.ax;
    });
  }
  padScale(i) { const ab = this.ab; return !ab ? 1 : ab.giant[i] ? 2 : ab.shrink[i] ? 0.6 : 1; }
  // CPU 정확도: 라켓 작게 2.5배·판정 조이기 2배·안개 1.6배 더 빗맞고, 분신술·집중은 0.6배
  _cpuLevel(i) {
    const L = this.cpu.level, ab = this.ab;
    if (!ab) return L;
    let k = 1;
    if (ab.shrink[i]) k *= 2.5;
    if (ab.armed[1 - i] === 'squeeze') k *= 2;
    if (ab.fog[1 - i]) k *= 1.6;
    if (ab.twins[i] || ab.armed[i] === 'focus') k *= 0.6;
    if (k === 1) return L;
    return { ...L, angleNoise: L.angleNoise * k, timeNoise: L.timeNoise * k + (k > 1 ? 0.006 : 0), speedNoise: L.speedNoise * Math.sqrt(k) };
  }
  _defSet(i, id, on) {
    const ab = this.ab;
    if (id === 'giant') ab.giant[i] = on;
    else if (id === 'shrink') ab.shrink[1 - i] = on;
    else if (id === 'wall') ab.wall[i] = on;
    else if (id === 'fog') ab.fog[i] = on;
    else if (id === 'body') ab.body[i] = on;
    else if (id === 'twins') ab.twins[i] = on;
    else if (id === 'focus') ab.focusN[i] = on ? 3 : 0;
    else if (id === 'banzai') {
      // 카메라가 없거나(간편·카메라 없이) CPU·원격이면 켜자마자 충전
      const h = this.humans[i];
      ab.charged[i] = on && !(this.kind[i] === 'human' && h && !h.noCam);
      ab.chargeT[i] = 0;
    }
  }
  // 폰에서 누름: 켜기/끄기 (이미 발동한 것은 못 끔)
  abArm(i, id) {
    const ab = this.ab;
    if (!ab || this.kind[i] === 'remote') return;
    const o = ab.owned[i].find((x) => x.id === id);
    if (!o || o.cd > 0) return;
    this._abSet(i, ab.armed[i] === id ? null : id);
  }
  _abSet(i, id, fromRemote = false) {
    const ab = this.ab;
    if (ab.armed[i]) this._defSet(i, ab.armed[i], false);
    ab.armed[i] = id;
    if (id) this._defSet(i, id, true);
    ab.ver++;
    if (id) this.onEvent({ type: 'arm', who: i, id });
    if (this.online && !fromRemote && this.net.remote) this.net.remote.send('abil', { k: 'arm', who: i, id });
  }
  _consume(i) {
    const ab = this.ab;
    const id = ab.armed[i];
    if (!id) return;
    this._defSet(i, id, false);
    ab.armed[i] = null;
    const o = ab.owned[i].find((x) => x.id === id);
    if (o) o.cd = ABIL[id].cd;
    ab.ver++;
  }
  _endSlow() { const ab = this.ab; ab.slowOn = false; ab.slowBy = -1; this.timeScale = 1; }
  // 타구마다: 공격 능력 적용, 방어 능력 발동/소모
  _abHit(who, e, isServe, remoteFx = null, isRemote = false) {
    const ab = this.ab, other = 1 - who, W = this.world;
    this.fx = null;
    if (ab.slowOn && ab.slowBy === who) this._endSlow(); // 느려진 공을 받아 침
    if (ab.armed[other] === 'slow') { ab.slowOn = true; ab.slowBy = other; this.timeScale = SLOW_SCALE; this._consume(other); this.onEvent({ type: 'fx', id: 'slow', who: other }); }
    if (ab.armed[who] === 'giant' || ab.armed[who] === 'twins') this._consume(who);
    if (ab.armed[other] === 'shrink' || ab.armed[other] === 'squeeze') this._consume(other); // 판정 조이기: 판정은 이미 했음
    if (ab.armed[who] === 'focus' && !e.wall && --ab.focusN[who] <= 0) this._consume(who);
    const setBall = (v, w) => {
      W.ball.v = v; W.ball.w = w;
      e.p = W.ball.p.slice(); e.vout = v.slice(); e.wout = w.slice(); e.t = W.t;
    };
    let fx = remoteFx;
    if (e.wall) fx = e.body ? 'body' : 'wall';
    // 거울 라켓 (상대가 켬): 내 타구의 좌우를 반대로
    if (ab.armed[other] === 'mirror' && !e.wall && !isServe) {
      if (!isRemote) {
        const v = mirrorShot({ p: W.ball.p, v: W.ball.v, w: W.ball.w }, SIDE[who]);
        if (v) setBall(v, W.ball.w.slice());
        this.onEvent({ type: 'fx', id: 'mirror', who: other, p: e.p });
      }
      this._consume(other);
    }
    const id = ab.armed[who];
    const banzaiWait = id === 'banzai' && !ab.charged[who]; // 아직 충전 안 됨: 그대로 둠
    if (!isRemote && !e.wall && id && ABIL[id].kind === 'atk' && !isServe && !banzaiWait) {
      if (['fire', 'curve', 'knuckle', 'meteor'].includes(id)) {
        const nb = applyAttack(id, { p: W.ball.p, v: W.ball.v, w: W.ball.w }, SIDE[who]);
        setBall(nb.v, nb.w);
      } else if (id === 'banzai') {
        const g = this.lastGrade[who];
        const gain = this.kind[who] === 'human' && g && g !== 'pending' ? BANZAI[g] : BANZAI.GREAT; // GOOD 이하면 그대로
        if (gain) { const nb = applyAttack('banzai', { p: W.ball.p, v: W.ball.v, w: W.ball.w }, SIDE[who], { gain }); setBall(nb.v, nb.w); }
      }
      fx = id;
      this._consume(who);
    } else if (remoteFx && ab.armed[who] === remoteFx) this._consume(who);
    if (fx === 'wall' && ab.wall[who]) this._consume(who);
    if (fx === 'body' && ab.body[who]) this._consume(who);
    e.fx = fx;
    if (fx && fx !== 'wall' && fx !== 'body') {
      const b = { p: e.p, v: e.vout, w: e.wout };
      this.fx = { kind: fx, by: who, t0: W.t, decoys: fx === 'clone' ? decoys(b) : null, ghost: fx === 'ghost', kick: e.p[0] >= 0 ? 1 : -1 };
    }
    if (fx) this.onEvent({ type: 'fx', id: fx, who, p: e.p });
    if (fx === 'clone' || fx === 'fire') this._cine(fx, who, { p: e.p.slice() });
  }
  // 연출 시작: 컷인(clone·fire) = 레터박스 + 시간 거의 멈춤 + 카메라가 공으로, combo = 0.1초 히트스톱, rewind = 흑백 되감기
  _cine(kind, who, extra = {}) {
    const C = CINE[kind];
    if (!C || this.state !== 'play') return;
    this.cine = { kind, who, t: 0, ...C, ...extra };
    this.onEvent({ type: 'cine', kind, who, dur: C.dur, bars: C.bars, online: this.online });
  }
  // 방어벽: 내가 놓친 공(내 코트에 바운드 후)이 내 쪽 끝 30cm 뒤를 지나면 대신 넘김
  _wall(dt) {
    const ab = this.ab, m = this.match, W = this.world, b = W.ball;
    if (!ab || !W.live || !(m.phase === 'rally' || m.phase === 'serve') || !m.bounced) return null;
    const i = m.toHit;
    if (i < 0 || !ab.wall[i] || this.kind[i] === 'remote') return null;
    const side = SIDE[i], zw = side * (HL + 0.3);
    const z1 = b.p[2] + b.v[2] * dt;
    if (!((b.p[2] - zw) * side < 0 && (z1 - zw) * side >= 0) || b.p[1] < 0.3) return null;
    const p = v3.add(b.p, v3.mul(b.v, (zw - b.p[2]) / b.v[2]));
    const vin = b.v.slice(), win = b.w.slice();
    const v = wallReturn(p, side);
    W.setBall(p, v, [0, 0, 0]);
    return { type: 'paddle', id: 'p' + i, t: W.t, p, n: [0, 0, -side], vin, win, vout: v.slice(), wout: [0, 0, 0], vpaddle: [0, 0, 0], wall: true };
  }
  // 만세 필살기: 켠 뒤 두 손목이 머리보다 높게 0.25초 있으면 충전
  _banzaiStep(dtReal) {
    const ab = this.ab;
    for (const i of [0, 1]) {
      if (ab.armed[i] !== 'banzai' || ab.charged[i] || this.kind[i] !== 'human') continue;
      const J = this.humans[i] && this.humans[i].joints;
      const up = J && J.head && J.lWr && J.rWr && J.lWr[1] > J.head[1] + 0.03 && J.rWr[1] > J.head[1] + 0.03;
      ab.chargeT[i] = up ? ab.chargeT[i] + dtReal : 0;
      if (ab.chargeT[i] >= BANZAI.hold) { ab.charged[i] = true; ab.ver++; this.onEvent({ type: 'fx', id: 'charge', who: i }); }
    }
  }
  // 몸으로 받기: 내 코트에 튄 공이 내 머리·몸통·팔에 닿으면 상대 코트 가운데로 튕겨 넘김 (내 타구로 침)
  _bodyBlock(dt) {
    const ab = this.ab, m = this.match, W = this.world, b = W.ball;
    if (!ab || !W.live || !(m.phase === 'rally' || m.phase === 'serve') || !m.bounced) return null;
    const i = m.toHit;
    if (i < 0 || !ab.body[i] || this.kind[i] !== 'human') return null;
    const J = this.humans[i].joints, side = SIDE[i];
    if (!J || !J.head || b.v[2] * side <= 0) return null;
    const p0 = b.p, p1 = v3.add(b.p, v3.mul(b.v, dt));
    const parts = [
      [J.head, J.head, 0.12], [J.shMid, v3.lerp(J.shMid, J.hip, 0.6), 0.17],
      [J.lSh, J.lEl, 0.06], [J.rSh, J.rEl, 0.06], [J.lEl, J.lWr, 0.05],
    ];
    // 공이 이번 프레임에 지나는 선분과 몸 부위(캡슐) 사이 가장 가까운 거리
    const segDist = (a0, a1, c0, c1) => {
      let best = Infinity, at = null;
      for (let k = 0; k <= 8; k++) {
        const q = v3.lerp(a0, a1, k / 8), d = v3.sub(c1, c0), L2 = v3.dot(d, d);
        const u = L2 > 1e-9 ? clamp(v3.dot(v3.sub(q, c0), d) / L2, 0, 1) : 0;
        const dist = v3.len(v3.sub(q, v3.add(c0, v3.mul(d, u))));
        if (dist < best) { best = dist; at = q; }
      }
      return { d: best, at };
    };
    for (const [c0, c1, r] of parts) {
      if (!c0 || !c1) continue;
      const hit = segDist(p0, p1, c0, c1);
      if (hit.d > r + 0.02) continue;
      const vin = b.v.slice(), win = b.w.slice();
      const v = wallReturn(hit.at, side);
      W.setBall(hit.at, v, [0, 0, 0]);
      return { type: 'paddle', id: 'p' + i, t: W.t, p: hit.at.slice(), n: [0, 0, -side], vin, win, vout: v.slice(), wout: [0, 0, 0], vpaddle: [0, 0, 0], wall: true, body: true };
    }
    return null;
  }
  // 날아가는 동안 효과: 멈칫(네트 넘으면 멈춤), 나비(좌우 흔들림), 메테오(내려올 때 중력 더함). 멈춘 동안 true
  _fxStep(dt) {
    const fx = this.fx, W = this.world, b = W.ball;
    if (!fx || !W.live || fx.done) return false;
    const opp = -SIDE[fx.by];
    if (fx.kind === 'hitch') {
      if (fx.hold > 0) {
        fx.hold -= dt;
        if (fx.hold <= 0) { fx.done = true; this._afterHit(fx.by); } // CPU는 다시 계획
        return true;
      }
      if (b.p[2] * opp > 0.05) { fx.hold = HITCH_HOLD; this.onEvent({ type: 'fx', id: 'hitchStop', who: fx.by, p: b.p.slice() }); return true; }
    } else if (fx.kind === 'knuckle') {
      const off = KNUCKLE.amp * Math.sin(2 * Math.PI * KNUCKLE.hz * (W.t - fx.t0));
      b.p[0] += off - (fx.off || 0);
      fx.off = off;
    } else if (fx.kind === 'meteor') {
      if (b.v[1] < 0 && b.p[2] * opp > 0) b.v[1] -= METEOR.extraG * 9.81 * dt;
    }
    return false;
  }
  // 상대 코트에 튈 때: 꺾이는 바운드는 옆으로 꺾고, 효과는 끝 (CPU는 다시 계획)
  _fxBounce(e) {
    const fx = this.fx, W = this.world;
    if (!fx || fx.done || e.side !== -SIDE[fx.by] || !['kick', 'knuckle', 'meteor'].includes(fx.kind)) return;
    fx.done = true;
    if (fx.kind === 'kick') {
      // 옆으로 꺾이게: 수평 속도를 같은 크기로 돌림 (x 쪽으로 fx.kick 방향)
      const v = W.ball.v, hs = Math.hypot(v[0], v[2]), ang = Math.atan2(v[0], v[2]) + fx.kick * Math.sign(v[2] || 1) * (KICK_DEG * Math.PI) / 180;
      W.ball.v = [hs * Math.sin(ang), v[1], hs * Math.cos(ang)];
      this.onEvent({ type: 'fx', id: 'kickTurn', who: fx.by, p: W.ball.p.slice() });
    }
    if (fx.kind === 'meteor') this.onEvent({ type: 'fx', id: 'meteorHit', who: fx.by, p: W.ball.p.slice() });
    this._afterHit(fx.by);
  }
  // 되감기용 기록 (이번 랠리, 2.5초)
  _snap(now) {
    const W = this.world, m = this.match;
    const fx = this.fx ? { ...this.fx, age: W.t - this.fx.t0 } : null;
    this.snaps.push({ now, ball: { p: W.ball.p.slice(), v: W.ball.v.slice(), w: W.ball.w.slice() }, m: this._matchState(), rallyHits: this.rallyHits, fx });
    while (this.snaps.length > 2 && this.snaps[0].now < now - 2500) this.snaps.shift();
  }
  _matchState() {
    const m = this.match, o = {};
    for (const k of ['phase', 'lastHitter', 'toHit', 'bounced', 'serveBounces', 'netTouch', 'idle', 'server', 'gameWinner', 'winner']) o[k] = m[k];
    o.score = m.score.slice(); o.games = m.games.slice();
    return o;
  }
  // 점수를 잃은 사람이 되감기를 켜 뒀으면 1.5초 전으로
  _tryRewind(res) {
    const ab = this.ab, loser = 1 - res.point;
    if (ab.armed[loser] !== 'rewind' || !this.snaps.length || this.kind[loser] === 'remote' && !this.iJudge()) return false;
    const tWant = this.now - REWIND_SEC * 1000;
    let sn = this.snaps[0];
    for (const x of this.snaps) if (x.now <= tWant) sn = x;
    const path = this.snaps.filter((x) => x.now >= sn.now).map((x) => x.ball.p); // 흑백 되감기 연출: 이 길을 거꾸로 보여 줌
    path.push(this.world.ball.p.slice());
    this._applyRewind(sn);
    this.state = 'play';
    this._cine('rewind', loser, { path });
    this._consume(loser);
    this.onEvent({ type: 'fx', id: 'rewind', who: loser });
    this._say('되감기! 1.5초 전으로', 1.2);
    if (this.online && this.net.remote) this.net.remote.send('rw', { sn, who: loser });
    return true;
  }
  _applyRewind(sn) {
    const W = this.world, m = this.match;
    Object.assign(m, sn.m, { score: sn.m.score.slice(), games: sn.m.games.slice() });
    W.setBall(sn.ball.p, sn.ball.v, sn.ball.w);
    W.live = true;
    this.rallyHits = sn.rallyHits;
    this.fx = sn.fx ? { ...sn.fx, t0: W.t - sn.fx.age } : null;
    this.pendJ = [];
    this.snaps = this.snaps.filter((x) => x.now <= sn.now);
    for (const pd of this.pads) pd.cooldown = 0;
    this.planToken++;
    if (m.lastHitter >= 0) this._afterHit(m.lastHitter); // CPU는 되감긴 공으로 다시 계획
  }
  _abEndRally() {
    const ab = this.ab;
    this._endSlow();
    this.fx = null;
    for (const i of [0, 1]) if (['giant', 'shrink', 'wall', 'fog', 'body', 'twins'].includes(ab.armed[i])) this._consume(i);
  }
  _abPoint(winner) {
    const ab = this.ab;
    for (const o of [...ab.owned[0], ...ab.owned[1]]) if (o.cd > 0) o.cd--;
    this._abEndRally();
    ab.ver++;
    ab.last3.push(winner);
    if (ab.last3.length < 3) return;
    const w0 = ab.last3.filter((x) => x === 0).length;
    ab.last3 = [];
    if (this.match.winner >= 0) return;
    const who = w0 >= 2 ? 1 : 0; // 3점 중 더 많이 잃은 사람
    if (this.kind[who] === 'remote') {
      ab.pick = { who, cards: null, done: null, timer: PICK_TIME };
      if (ab.remotePick && ab.remotePick.who === who) { ab.pick.done = ab.remotePick.id; ab.remotePick = null; }
      return;
    }
    const cards = draw3(ab.owned[who]);
    if (!cards.length) return;
    ab.pick = { who, cards, done: null, timer: PICK_TIME };
    if (this.kind[who] === 'cpu') ab.pick.done = cards[Math.floor(Math.random() * cards.length)];
  }
  abPick(i, id, fromRemote = false) {
    const ab = this.ab;
    if (!ab) return;
    const pk = ab.pick;
    if (!pk || pk.who !== i || pk.done) {
      if (fromRemote) ab.remotePick = { who: i, id }; // 아직 그 점수를 처리하기 전
      return;
    }
    if (!fromRemote && !(pk.cards || []).includes(id)) return;
    pk.done = id;
    if (this.online && !fromRemote && this.net.remote) this.net.remote.send('abil', { k: 'pick', who: i, id });
    if (this.state === 'pick') { this.state = 'point'; this._finishPoint(); }
  }
  _abRemote(d) {
    if (!this.ab || !ABIL[d.id] && d.id !== null) return;
    if (d.k === 'arm') this._abSet(d.who, d.id, true);
    else if (d.k === 'pick') this.abPick(d.who, d.id, true);
  }
  _cpuAbility() {
    const ab = this.ab;
    if (ab.armed[1] || Math.random() > CPU_USE) return;
    const ready = ab.owned[1].filter((o) => o.cd === 0);
    if (ready.length) this._abSet(1, ready[Math.floor(Math.random() * ready.length)].id);
  }
  // 폰에 보낼 능력 상태
  abView(i) {
    const ab = this.ab;
    if (!ab) return null;
    const pk = ab.pick && ab.pick.who === i && !ab.pick.done && this.state === 'pick' ? ab.pick.cards : null;
    return {
      owned: ab.owned[i].map((o) => ({ id: o.id, name: ABIL[o.id].name, kind: ABIL[o.id].kind, cd: o.cd, desc: ABIL[o.id].desc })),
      armed: ab.armed[i],
      pick: pk && pk.map((id) => ({ id, name: ABIL[id].name, kind: ABIL[id].kind, desc: ABIL[id].desc })),
    };
  }

  // ---------- 그리기용 상태 ----------
  view() {
    const out = { avatars: [null, null], paddles: [null, null] };
    for (const i of [0, 1]) {
      if (this.kind[i] === 'human') {
        out.avatars[i] = this.humans[i].joints;
        out.paddles[i] = this.humans[i].paddle;
      } else if (this.kind[i] === 'cpu') {
        const holding = this.match.phase === 'hold' && this.match.server === i;
        out.avatars[i] = proceduralJoints({
          side: this.cpu.side, body: this.cpu.body, paddle: { ...this.cpu.pose, lookAt: this.world.ball.p },
          ballHand: holding ? v3.add(this.cpu.freeHand(), [0, -0.035, 0]) : null,
          armState: (this._armState ||= {}),
        });
        out.paddles[i] = this.cpu.pose;
      } else if (this.remoteView) {
        out.avatars[i] = this.remoteView.joints;
        out.paddles[i] = this.remoteView.paddle;
      }
    }
    return out;
  }
  rootX(i) {
    if (this.kind[i] === 'human') return this.humans[i].noCam ? this.humans[i].autoRoot[0] : this.humans[i].cam ? this.humans[i].cam.root[0] : 0;
    if (this.kind[i] === 'cpu') return this.cpu.body[0];
    return this.remoteView ? this.remoteView.joints.hip[0] : 0;
  }
}
