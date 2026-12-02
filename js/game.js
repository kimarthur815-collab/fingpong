// 한 경기 진행: 물리 + 규칙 + 플레이어(사람/CPU/온라인 상대)
//
// 온라인 동기화 방식
//  - 두 화면이 같은 물리로 공을 각자 계산한다 (결정적).
//  - 공을 친 쪽이 '타구 이벤트(시각, 친 직후 공 상태)'를 보내고, 받은 쪽은 그 시각부터 따라잡아 계산한다.
//    → 내 쪽으로 오는 공은 내 화면에서 지연 없이 칠 수 있다.
//  - 판정은 "다음에 쳐야 할 사람"의 화면이 한다(토스 중엔 서버). 판정 결과만 보내서 점수를 맞춘다.
import { World, makePaddle, setPaddlePose, teleportPaddle, predict, v3, quat, TABLE } from './physics.js';
import { Match, SIDE } from './rules.js';
import { CpuPlayer, LEVELS } from './ai.js';
import { proceduralJoints, JOINTS } from './body.js';

const HL = TABLE.L / 2;
export const HIT_ASSIST = 0.035; // 타격 보정: 라켓 판 가장자리를 3.5cm 넓혀서 판정 (임시값)
// 도움 단계 (임시값): speed = 게임 속도(물리 시간만 느리게, 공 궤적 모양은 그대로),
// margin = 라켓 판정 확장, magnet = 이 거리(m) 안으로 지나가는 공을 라켓 가운데로 끌어당김
export const HELP = {
  strong: { speed: 0.8, margin: 0.06, magnet: 0.2 },
  weak: { speed: 0.9, margin: 0.045, magnet: 0.1 },
  off: { speed: 1.0, margin: HIT_ASSIST, magnet: 0 },
};
const POINT_PAUSE = 1.8;

export class Game {
  constructor({ mode, humans, net, localIndex = 0, planner, firstServer = 0, onEvent, bestOf = 1, level = 'normal', help = 'strong' }) {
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
      if (this.kind[i] === 'remote') pd.enabled = false;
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
    this._say(this._serveMsg());
    this.onEvent({ type: 'rally', server: s, score: m.score.slice() });
  }
  _serveMsg() {
    const s = this.match.server;
    if (this.kind[s] === 'human') return `${s + 1}P 서브 — 공 안 든 손을 위로 올려 띄우세요`;
    if (this.kind[s] === 'cpu') return 'CPU 서브';
    return '상대 서브';
  }
  _say(t, dur = 0) { this.message = t; this.messageUntil = dur; }

  // ---------- 매 프레임 ----------
  update(now, dtReal) {
    const W = this.world;
    this.now = now;
    const dt = dtReal * this.speed; // 게임 속 시간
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
    if (this.state === 'replay') {
      const r = this.replay;
      r.t += dtReal * r.speed;
      if (r.t >= r.end) this._finishPoint();
      return;
    }
    if (this.state !== 'play') return;
    const m = this.match;
    if (m.phase === 'hold') this._serveHold(dt);
    this._magnet(dt);
    const events = W.step(dt);
    this._sounds(events);
    let res = null;
    for (const e of events) {
      if (e.type === 'paddle') {
        const who = e.id === 'p0' ? 0 : 1;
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
      } else if (this.iJudge()) {
        const r = m.onEvent(e);
        if (r && (r.point !== undefined || r.let)) res = r;
      }
      if (res) break;
    }
    if (!res && this.iJudge()) res = m.tick(dt, W.ball);
    if (res) this._result(res);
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
    const tEnd = this.pointT + 0.45;
    const frames = this.rec.filter((f) => f.t >= this.pointT - 2.8 && f.t <= tEnd);
    if (frames.length < 10) return;
    this.replay = { frames, t: frames[0].t, end: frames[frames.length - 1].t, speed: 0.4 };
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
      if (e.type === 'table' && e.top) this.onEvent({ type: 'bounce', p: e.p, speed: Math.abs(e.vin[1]) });
      else if (e.type === 'floor') this.onEvent({ type: 'floor', speed: Math.abs(e.vin[1]) });
      else if (e.type === 'net') this.onEvent({ type: 'net', speed: v3.len(e.vin) });
    }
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
        ball: { p: b.p.slice(), v: b.v.slice(), w: b.w.slice() }, side: this.cpu.side, body: this.cpu.body.slice(), level: this.cpu.level,
      }).then((r) => { if (tok === this.planToken) this.cpu.applyPlan(r, t0); });
    }
  }
  _result(res, fromRemote = false) {
    if (res.let) this._say('렛 — 서브 다시', 1.5);
    else {
      const who = res.point === 0 ? '1P' : this.kind[1] === 'cpu' ? 'CPU' : '2P';
      this._say(`${res.reason} — ${who} 득점`, 1.5);
    }
    this.pointT = this.world.t;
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
    if (this.kind[s] === 'human') {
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
    const tLocal = now + ((e.t - W.t) * 1000) / this.speed;
    this.net.remote.send('hit', { T: this.sharedNow(tLocal), by: e.id === 'p0' ? 0 : 1, p: e.p, v: e.vout, w: e.wout, vin: e.vin, win: e.win });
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
    if ((d.type === 'toss' || d.type === 'hit') && (this.state === 'point' || this.state === 'replay')) this._finishPoint(); // 상대가 먼저 다음 서브를 시작함
    if (d.type === 'toss') {
      if (this.match.phase !== 'hold') return;
      this._catchUp(d.T, d.p, d.v, [0, 0, 0], now);
      this.match.toss();
      this._say('', 0);
    } else if (d.type === 'hit') {
      const ev = this._catchUp(d.T, d.p, d.v, d.w, now);
      const e = { type: 'paddle', id: 'p' + d.by, p: d.p, vin: d.vin, win: d.win, vout: d.v, wout: d.w };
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
    const age = Math.max(0, Math.min(0.5, (now - this.sharedToLocal(T)) / 1000)) * this.speed;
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
    if (this.kind[i] === 'human') return this.humans[i].cam ? this.humans[i].cam.root[0] : 0;
    if (this.kind[i] === 'cpu') return this.cpu.body[0];
    return this.remoteView ? this.remoteView.joints.hip[0] : 0;
  }
}
