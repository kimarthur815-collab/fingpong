// 공식 단식 규칙 (ITTF): 11점, 2점 차 듀스, 2점마다 서브 교대(10:10부터 1점마다),
// 서브는 자기 코트 → 상대 코트 순서로 한 번씩, 네트 맞고 들어가면 렛(다시),
// 상대가 친 공이 내 코트에 닿기 전에 치면(오브스트럭션) 실점, 두 번 바운드 실점
import { predict, TABLE } from './physics.js';

export const SIDE = [1, -1]; // 플레이어 0은 +z 쪽, 1은 -z 쪽
const other = (i) => 1 - i;

export class Match {
  constructor({ firstServer = 0, pointsToWin = 11, bestOf = 1 } = {}) {
    this.score = [0, 0];
    this.games = [0, 0]; // 이긴 게임 수
    this.bestOf = bestOf; // 1·3·5게임
    this.gameNo = 1;
    this.firstServer = firstServer;
    this.server = firstServer;
    this.pointsToWin = pointsToWin;
    this.winner = -1; // 경기(매치) 승자
    this.gameWinner = -1; // 방금 끝난 게임의 승자 (다음 게임 전까지)
    this.resetRally();
  }
  // 다음 게임: 점수 초기화, 앞 게임에서 먼저 서브한 사람이 이번엔 먼저 리시브 (ITTF)
  nextGame() {
    this.score = [0, 0];
    this.gameNo++;
    this.firstServer = other(this.firstServer);
    this.server = this.firstServer;
    this.gameWinner = -1;
    this.resetRally();
  }
  get receiver() { return other(this.server); }
  resetRally() {
    this.phase = 'hold'; // hold(손에 공) → toss → serve → rally → dead
    this.lastHitter = -1;
    this.toHit = -1;
    this.bounced = false; // toHit 쪽 코트에 바운드 했는가
    this.serveBounces = 0;
    this.netTouch = false;
    this.idle = 0;
  }
  // 서브할 차례 계산
  _updateServer() {
    const total = this.score[0] + this.score[1];
    const deuce = this.score[0] >= this.pointsToWin - 1 && this.score[1] >= this.pointsToWin - 1;
    let turns;
    if (!deuce) turns = Math.floor(total / 2);
    else turns = Math.floor((2 * (this.pointsToWin - 1)) / 2) + (total - 2 * (this.pointsToWin - 1));
    this.server = (this.firstServer + turns) % 2;
  }
  _point(winner, reason) {
    if (this.phase === 'dead') return null;
    this.score[winner]++;
    this.phase = 'dead';
    const [a, b] = this.score;
    if ((a >= this.pointsToWin || b >= this.pointsToWin) && Math.abs(a - b) >= 2) {
      const g = a > b ? 0 : 1;
      this.games[g]++;
      this.gameWinner = g;
      if (this.games[g] >= Math.ceil(this.bestOf / 2)) this.winner = g;
    }
    const res = { point: winner, reason, score: this.score.slice(), games: this.games.slice(), gameWon: this.gameWinner, winner: this.winner };
    if (this.gameWinner < 0) this._updateServer();
    return res;
  }
  _let() {
    this.phase = 'dead';
    return { let: true, reason: '렛 — 서브 다시' };
  }
  // 외부에서 판정을 그대로 받을 때(온라인)
  applyPoint(winner, reason) { return this._point(winner, reason); }
  applyLet() { return this._let(); }

  toss() { if (this.phase === 'hold') this.phase = 'toss'; }
  // 판정 없이 '누가 쳤다'만 기록 (온라인에서 판정자가 아닐 때)
  noteHit(who) {
    if (this.phase === 'dead' || this.phase === 'hold') return;
    if (this.phase === 'toss') {
      this.phase = 'serve';
      this.serveBounces = 0;
      this.netTouch = false;
    } else this.phase = 'rally';
    this.lastHitter = who;
    this.toHit = other(who);
    this.bounced = false;
  }

  // 물리 이벤트 처리. paddle 이벤트의 id는 'p0' / 'p1'
  onEvent(e) {
    if (this.phase === 'dead' || this.phase === 'hold') return null;
    const s = this.server, r = this.receiver;
    if (e.type === 'paddle') {
      const who = e.id === 'p0' ? 0 : 1;
      if (this.phase === 'toss') {
        if (who !== s) return this._point(s, '서브 방해');
        this.phase = 'serve';
        this.lastHitter = s;
        this.serveBounces = 0;
        this.netTouch = false;
        return { hit: who };
      }
      if (this.phase === 'serve') {
        if (who === s) return this._point(r, '서브 두 번 침');
        // 리시버가 서브 공을 바운드 전에 침
        if (this.serveBounces < 2) return this._obstruct(who, e);
      }
      if (this.phase === 'rally') {
        if (who === this.lastHitter) return this._point(other(who), '두 번 침');
        if (!this.bounced) return this._obstruct(who, e);
      }
      this.phase = 'rally';
      this.lastHitter = who;
      this.toHit = other(who);
      this.bounced = false;
      return { hit: who };
    }
    if (e.type === 'net') { this.netTouch = true; return null; }
    if (e.type === 'table') {
      const courtOf = e.side === SIDE[0] ? 0 : 1;
      if (!e.top) {
        // 탁구대 옆면: 아웃
        if (this.phase === 'toss') return this._point(r, '서브 토스 실패');
        if (this.phase === 'serve') return this._point(r, '서브 아웃');
        return this.bounced ? this._point(this.lastHitter, '리턴 실패') : this._point(this.toHit, '아웃');
      }
      if (this.phase === 'toss') return this._point(r, '토스한 공을 못 침');
      if (this.phase === 'serve') {
        this.serveBounces++;
        if (this.serveBounces === 1) {
          if (courtOf !== s) return this._point(r, '서브는 내 코트에 먼저 튀어야 함');
          return null;
        }
        if (this.serveBounces === 2) {
          if (courtOf !== r) return this._point(r, '서브가 상대 코트에 안 들어감');
          if (this.netTouch) return this._let();
          this.phase = 'rally';
          this.lastHitter = s;
          this.toHit = r;
          this.bounced = true;
          return null;
        }
      }
      if (this.phase === 'rally') {
        if (courtOf === this.lastHitter && !this.bounced) return this._point(this.toHit, '내 코트에 떨어짐');
        if (courtOf === this.toHit) {
          if (this.bounced) return this._point(this.lastHitter, '두 번 바운드');
          this.bounced = true;
          return null;
        }
        // 상대가 못 받고 공이 다시 넘어와 떨어짐
        return this._point(this.lastHitter, '리턴 실패');
      }
      return null;
    }
    if (e.type === 'floor') {
      if (this.phase === 'toss') return this._point(r, '토스한 공을 못 침');
      if (this.phase === 'serve') return this._point(r, '서브 아웃');
      if (this.phase === 'rally') return this.bounced ? this._point(this.lastHitter, '리턴 실패') : this._point(this.toHit, '아웃');
    }
    return null;
  }
  // 바운드 전에 친 공: 그대로 뒀으면 내 코트에 들어왔을지 예측해서 판정
  _obstruct(who, e) {
    const pr = predict({ p: e.p, v: e.vin, w: e.win }, 1.5, {
      until: (b, ev) => ev.some((x) => x.type === 'table' || x.type === 'floor'),
    });
    const first = pr.events.find((x) => x.type === 'table' || x.type === 'floor');
    const landsOn = first && first.type === 'table' && first.top ? (first.side === SIDE[0] ? 0 : 1) : -1;
    if (this.phase === 'serve' && this.serveBounces === 0) {
      // 서브가 아직 서버 코트에도 안 튐: 제대로 된 서브였으면 방해, 아니면 서브 실패
      return landsOn === this.server ? this._point(this.server, '바운드 전에 침') : this._point(this.receiver, '서브 실패');
    }
    if (landsOn === who) return this._point(other(who), '바운드 전에 침');
    // 어차피 아웃될 공이었음
    return this._point(who, '아웃');
  }
  // 공이 멈추거나 멀리 사라졌을 때 (dt마다 호출)
  tick(dt, ball) {
    if (this.phase !== 'serve' && this.phase !== 'rally' && this.phase !== 'toss') return null;
    const sp = Math.hypot(ball.v[0], ball.v[1], ball.v[2]);
    const far = Math.abs(ball.p[0]) > 7 || Math.abs(ball.p[2]) > 9 || ball.p[1] < -0.5;
    this.idle = sp < 0.3 ? this.idle + dt : 0;
    if (!far && this.idle < 1.5) return null;
    if (this.phase === 'toss' || this.phase === 'serve') return this._point(this.receiver, '서브 실패');
    return this.bounced ? this._point(this.lastHitter, '리턴 실패') : this._point(this.toHit, '아웃');
  }
  get over() { return this.winner >= 0; }
}

export const COURT = { halfW: TABLE.W / 2, halfL: TABLE.L / 2 };
