// 연결: PeerJS(WebRTC). 화면 기기 하나가 Peer 하나를 열고
//  - 폰은 QR 주소로 접속 (role: phone, slot: 0/1)
//  - 온라인 상대 화면은 방 코드로 접속 (role: display)
// 신호 중계는 PeerJS 공개 서버(0.peerjs.com). 테스트용으로 ?peer=host:port 로 다른 서버 지정 가능
/* global peerjs */

export const PREFIX = 'fingpong-';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomCode(n = 5) {
  let s = '';
  const a = crypto.getRandomValues(new Uint32Array(n));
  for (let i = 0; i < n; i++) s += ALPHA[a[i] % ALPHA.length];
  return s;
}
export function peerOptions() {
  const q = new URLSearchParams(location.search).get('peer');
  if (!q) return { debug: 1 };
  const [host, port] = q.split(':');
  return { host, port: +port || 9000, path: '/', secure: false, debug: 1, config: { iceServers: [] } };
}

class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= []).push(fn); return this; }
  emit(ev, ...a) { for (const fn of this._h[ev] || []) fn(...a); }
}

const median = (arr) => {
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// 시계 동기화: 상대 시각 ≈ 내 시각 + offset
class Clock {
  constructor() { this.samples = []; this.offset = 0; this.rtt = 0; }
  add(t0, t1, now) {
    this.samples.push({ off: t1 - (t0 + now) / 2, rtt: now - t0 });
    if (this.samples.length > 15) this.samples.shift();
    const best = this.samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, 5);
    this.offset = median(best.map((s) => s.off));
    this.rtt = median(this.samples.map((s) => s.rtt));
  }
}

export class DisplayNet extends Emitter {
  constructor() {
    super();
    this.peer = null;
    this.code = null;
    this.phones = new Map();
    this.remote = null;
    this._pending = {};
  }
  async open() {
    for (let i = 0; i < 5; i++) {
      const code = randomCode();
      try {
        await this._openPeer(PREFIX + code);
        this.code = code;
        return code;
      } catch (e) {
        if (e && e.type === 'unavailable-id') continue;
        throw e;
      }
    }
    throw new Error('방 코드를 만들 수 없어요');
  }
  _openPeer(id) {
    return new Promise((resolve, reject) => {
      const p = new peerjs.Peer(id, peerOptions());
      let opened = false;
      p.on('open', () => {
        opened = true;
        this.peer = p;
        resolve();
      });
      p.on('error', (e) => {
        if (!opened) { p.destroy(); reject(e); return; }
        this.emit('error', e);
      });
      p.on('disconnected', () => { setTimeout(() => { if (!p.destroyed && p.disconnected) p.reconnect(); }, 1000); });
      p.on('connection', (conn) => this._onConn(conn));
    });
  }
  phoneUrl(slot) {
    const q = new URLSearchParams(location.search).get('peer');
    const u = new URL('phone.html', location.href);
    if (q) u.searchParams.set('peer', q);
    u.hash = `${PREFIX}${this.code}.${slot}`;
    return u.href;
  }
  _onConn(conn) {
    const m = conn.metadata || {};
    if (m.role === 'phone') this._addPhone(conn, m.slot | 0);
    else if (m.role === 'display') this._addRemote(conn, m.ch, false);
    else conn.close();
  }
  // ---------- 폰 ----------
  _addPhone(conn, slot) {
    const link = { slot, conn, sample: null, clock: new Clock(), open: false };
    const old = this.phones.get(slot);
    conn.on('open', () => {
      if (old && old.conn !== conn) old.conn.close();
      link.open = true;
      this.phones.set(slot, link);
      this.emit('phone', slot, link);
      link.timer = setInterval(() => this.sendPhone(slot, { type: 'ping', t0: performance.now() }), 700);
    });
    conn.on('data', (d) => this._onPhoneData(link, d));
    const lost = () => {
      clearInterval(link.timer);
      if (this.phones.get(slot) === link) {
        this.phones.delete(slot);
        this.emit('phone-lost', slot);
      }
    };
    conn.on('close', lost);
    conn.on('error', lost);
  }
  _onPhoneData(link, d) {
    if (Array.isArray(d)) {
      // ['s', t, qx, qy, qz, qw, wx, wy, wz]
      if (d[0] !== 's') return;
      if (link.sample && d[1] <= link.sample.t) return; // 순서 뒤바뀐 옛 샘플
      link.sample = { t: d[1], q: [d[2], d[3], d[4], d[5]], w: [d[6], d[7], d[8]], a: d.length >= 12 ? [d[9], d[10], d[11]] : null, recv: performance.now() };
      (link.queue ||= []).push(link.sample); // 프레임 사이에 온 샘플도 빠짐없이 적분하려고
      if (link.queue.length > 30) link.queue.shift();
      return;
    }
    if (d && d.type === 'pong') { link.clock.add(d.t0, d.t1, performance.now()); return; }
    this.emit('phone-msg', link.slot, d);
  }
  sendPhone(slot, msg) {
    const l = this.phones.get(slot);
    if (l && l.open) try { l.conn.send(msg); } catch (e) { /* 끊김 */ }
  }
  // 폰 샘플이 찍힌 시각을 내 시계로 (ms)
  sampleTime(link, s = link.sample) {
    if (!s) return 0;
    return link.clock.samples.length ? s.t - link.clock.offset : s.recv - 15;
  }
  // ---------- 온라인 상대 화면 ----------
  connectTo(code) {
    const id = PREFIX + code.trim().toUpperCase();
    return new Promise((resolve, reject) => {
      const opts = (ch, reliable) => ({ label: ch, reliable, serialization: 'json', metadata: { role: 'display', ch } });
      const ev = this.peer.connect(id, opts('ev', true));
      const st = this.peer.connect(id, opts('st', false));
      const timer = setTimeout(() => reject(new Error('방을 찾을 수 없어요')), 12000);
      this._remoteResolve = (link) => { clearTimeout(timer); resolve(link); };
      this._addRemote(ev, 'ev', true);
      this._addRemote(st, 'st', true);
      const onErr = (e) => { if (e && e.type === 'peer-unavailable') { clearTimeout(timer); reject(new Error('방을 찾을 수 없어요')); } };
      this.peer.once('error', onErr);
    });
  }
  _addRemote(conn, ch, asGuest) {
    if (this.remote && this.remote.ready && !asGuest) { conn.close(); return; } // 이미 상대가 있음
    const p = (this._pending[conn.peer] ||= { ev: null, st: null, clock: new Clock(), guest: asGuest });
    conn.on('open', () => {
      p[ch] = conn;
      if (p.ev && p.st) {
        delete this._pending[conn.peer];
        const link = {
          ev: p.ev, st: p.st, clock: p.clock, guest: p.guest, ready: true,
          send: (type, data = {}) => { try { link.ev.send({ type, ...data }); } catch (e) { /* */ } },
          sendFast: (type, data = {}) => { try { link.st.send({ type, ...data }); } catch (e) { /* */ } },
          now: () => performance.now() + link.clock.offset, // 상대 시계
        };
        this.remote = link;
        const onData = (d) => {
          if (d.type === 'ping') { link.send('pong', { t0: d.t0, t1: performance.now() }); return; }
          if (d.type === 'pong') { link.clock.add(d.t0, d.t1, performance.now()); return; }
          this.emit('remote-msg', d);
        };
        link.ev.on('data', onData);
        link.st.on('data', onData);
        const lost = () => {
          if (this.remote !== link) return;
          this.remote = null;
          clearInterval(link.timer);
          this.emit('remote-lost');
        };
        link.ev.on('close', lost);
        link.st.on('close', lost);
        link.timer = setInterval(() => link.send('ping', { t0: performance.now() }), 1000);
        if (this._remoteResolve) { this._remoteResolve(link); this._remoteResolve = null; }
        this.emit('remote', link);
      }
    });
  }
  closeRemote() {
    if (!this.remote) return;
    const l = this.remote;
    this.remote = null;
    clearInterval(l.timer);
    try { l.ev.close(); l.st.close(); } catch (e) { /* */ }
  }
}

// ---------- 폰 쪽 ----------
export class PhoneNet extends Emitter {
  constructor(hostId, slot) {
    super();
    this.hostId = hostId;
    this.slot = slot;
    this.conn = null;
    this.peer = null;
    this.open = false;
  }
  start() {
    this.peer = new peerjs.Peer(peerOptions());
    this.peer.on('open', () => this._connect());
    this.peer.on('error', (e) => {
      this.emit('status', e.type === 'peer-unavailable' ? '화면 기기를 찾을 수 없어요. QR을 다시 찍어 주세요' : `연결 오류 (${e.type || e})`);
      if (e.type !== 'peer-unavailable') setTimeout(() => this._retry(), 2000);
    });
    this.peer.on('disconnected', () => { setTimeout(() => { if (!this.peer.destroyed && this.peer.disconnected) this.peer.reconnect(); }, 1000); });
  }
  _retry() {
    if (this.open) return;
    if (this.peer.disconnected) this.peer.reconnect();
    else this._connect();
  }
  _connect() {
    this.emit('status', '연결 중…');
    const c = this.peer.connect(this.hostId, {
      reliable: false, serialization: 'json', metadata: { role: 'phone', slot: this.slot },
    });
    this.conn = c;
    c.on('open', () => { this.open = true; this.emit('open'); });
    c.on('data', (d) => {
      if (d && d.type === 'ping') { this.send({ type: 'pong', t0: d.t0, t1: performance.now() }); return; }
      this.emit('msg', d);
    });
    c.on('close', () => {
      if (this.conn !== c) return;
      this.open = false;
      this.emit('close');
      setTimeout(() => this._retry(), 1500);
    });
  }
  send(d) {
    if (this.open) try { this.conn.send(d); } catch (e) { /* */ }
  }
}
