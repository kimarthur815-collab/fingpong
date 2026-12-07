// 폰 컨트롤러: 기울기(쿼터니언)와 회전 속도를 화면 기기로 보냄
import { PhoneNet } from './net.js';
import { autoFullscreen } from './device.js';
import { Sfx } from './sfx.js';
import { quat } from './physics.js';
import { icon } from './icons.js';

const sfx = new Sfx();

autoFullscreen('portrait-primary');

const $ = (id) => document.getElementById(id);
const [hostId, slotStr] = decodeURIComponent(location.hash.slice(1)).split('.');
const slot = slotStr === '1' ? 1 : 0;
$('slot').textContent = `${slot + 1}P`;

// W3C DeviceOrientation: R = Rz(α)·Rx(β)·Ry(γ) (기기 좌표 → 지구 좌표 동-북-위)
function eulerToQuat(a, b, g) {
  const d = Math.PI / 360;
  const cz = Math.cos(a * d), sz = Math.sin(a * d);
  const cx = Math.cos(b * d), sx = Math.sin(b * d);
  const cy = Math.cos(g * d), sy = Math.sin(g * d);
  // qz * qx
  const x1 = cz * sx, y1 = sz * sx, z1 = sz * cx, w1 = cz * cx;
  // (qz*qx) * qy
  return [
    w1 * 0 + x1 * cy + y1 * 0 - z1 * sy,
    w1 * sy - x1 * 0 + y1 * cy + z1 * 0,
    w1 * 0 + x1 * sy - y1 * 0 + z1 * cy,
    w1 * cy - x1 * 0 - y1 * sy - z1 * 0,
  ];
}

let net = null;
let q = null;
let qT = 0; // q를 받은 시각 (기울기 이벤트)
let w = [0, 0, 0];
let acc = [0, 0, 0]; // 중력 뺀 가속도 (기기 좌표, m/s²)
let gotMotion = false;
let hand = 'R';
let ready = false;
let wakeLock = null;

async function keepAwake() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch (e) { /* 지원 안 함 */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && net) keepAwake();
});

function send() {
  if (!net || !net.open || !q) return;
  const r5 = (x) => Math.round(x * 1e5) / 1e5;
  const r3 = (x) => Math.round(x * 1e3) / 1e3;
  const r2 = (x) => Math.round(x * 100) / 100;
  const now = performance.now();
  // 기울기 이벤트 뒤로 지난 시간만큼 회전 속도로 앞당김 (기울기와 회전 속도 이벤트가 따로 오는 기기)
  let qs = q;
  if (!fastOn && qT) {
    const dt = Math.min(Math.max(now - qT, 0), 30) / 1000;
    if (dt > 0) qs = quat.integrate(q, quat.rotate(q, w), dt);
  }
  net.send(['s', Math.round(now * 10) / 10, r5(qs[0]), r5(qs[1]), r5(qs[2]), r5(qs[3]), r3(w[0]), r3(w[1]), r3(w[2]), r2(acc[0]), r2(acc[1]), r2(acc[2])]);
}

// 센서 고속 모드 (안드로이드 크롬): 센서를 초당 120번 직접 읽음.
// 처음 20번은 기존 방식과 기울기를 비교해서, 다르면 안 씀
let fastOn = false, fastLin = false;
window.__phone = { get fast() { return fastOn; } }; // 테스트용
function startFast() {
  if (!('RelativeOrientationSensor' in window) || !('Gyroscope' in window)) return;
  let ori, gyro, lin, checked = 0, bad = 0;
  const stop = () => { fastOn = false; fastLin = false; for (const x of [ori, gyro, lin]) try { x && x.stop(); } catch (e) { /* */ } };
  // 하늘 방향을 폰 기준으로 (회전 방향이 반대로 오는 기기면 폰을 세웠을 때 크게 달라짐)
  const sky = (a) => { const [x, y, z, w] = a; return [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]; };
  try {
    ori = new RelativeOrientationSensor({ frequency: 120, referenceFrame: 'device' });
    gyro = new Gyroscope({ frequency: 120 });
    lin = 'LinearAccelerationSensor' in window ? new LinearAccelerationSensor({ frequency: 120 }) : null;
    fastLin = !!lin;
    ori.onreading = () => {
      const fq = ori.quaternion;
      if (!fq) return;
      if (!fastOn) {
        if (!q) return;
        const a = sky(fq), b = sky(q);
        if (Math.abs(b[2]) > 0.8) return; // 폰이 거의 누워 있으면 비교가 안 되니 건너뜀 (세워 들었을 때만 셈)
        if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.2) bad++;
        if (++checked >= 30) { if (bad <= 3) fastOn = true; else stop(); }
        return;
      }
      q = [fq[0], fq[1], fq[2], fq[3]];
      send();
    };
    gyro.onreading = () => { if (gyro.x != null) { w = [gyro.x, gyro.y, gyro.z]; gotMotion = true; } };
    if (lin) lin.onreading = () => { if (fastOn && lin.x != null) acc = [lin.x, lin.y, lin.z]; };
    for (const x of [ori, gyro, lin]) if (x) { x.onerror = stop; x.start(); }
  } catch (e) { stop(); }
}

function onOrient(e) {
  if (fastOn || e.alpha == null) return;
  q = eulerToQuat(e.alpha, e.beta, e.gamma);
  qT = performance.now();
  send(); // 새 기울기는 회전 속도 이벤트를 기다리지 않고 바로 보냄
}
function onMotion(e) {
  if (fastOn) { if (!fastLin) onMotionAcc(e); return; } // 고속 모드면 회전·가속도 센서 값이 따로 옴
  const r = e.rotationRate;
  if (r && r.alpha != null) {
    gotMotion = true;
    const k = Math.PI / 180;
    w = [r.beta * k, r.gamma * k, r.alpha * k]; // 기기 x, y, z 축
  }
  onMotionAcc(e);
  send();
}
function onMotionAcc(e) {
  const a = e.acceleration;
  if (a && a.x != null) acc = [a.x, a.y, a.z];
  else if (e.accelerationIncludingGravity && e.accelerationIncludingGravity.x != null && q) {
    // 중력 포함 값만 주는 기기: 기울기로 중력을 빼서 씀
    const g = e.accelerationIncludingGravity;
    const [x, y, z, ww] = q; // 지구 위쪽(0,0,9.81)을 기기 좌표로
    const gx = 2 * (x * z - ww * y) * 9.81, gy = 2 * (y * z + ww * x) * 9.81, gz = (1 - 2 * (x * x + y * y)) * 9.81;
    acc = [g.x - gx, g.y - gy, g.z - gz];
  }
}

async function askPermission() {
  const asks = [];
  if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) asks.push(DeviceMotionEvent.requestPermission());
  if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) asks.push(DeviceOrientationEvent.requestPermission());
  const res = await Promise.all(asks.map((p) => p.catch(() => 'denied')));
  return res.every((r) => r === 'granted');
}

$('go').onclick = async () => {
  sfx.unlock();
  if (!hostId) { $('startHint').textContent = 'QR 주소가 잘못됐어요. 화면 기기의 QR을 다시 찍어 주세요.'; return; }
  const ok = await askPermission();
  if (!ok) { $('startHint').textContent = '모션 센서 권한이 필요해요. 브라우저 설정에서 허용한 뒤 다시 눌러 주세요.'; return; }
  window.addEventListener('deviceorientation', onOrient);
  window.addEventListener('devicemotion', onMotion);
  startFast();
  keepAwake();
  $('start').hidden = true;
  $('main').hidden = false;
  net = new PhoneNet(hostId, slot);
  net.on('status', (s) => { $('status').textContent = s; $('status').className = ''; });
  net.on('open', () => {
    $('status').textContent = `연결됨 · ${slot + 1}P`;
    $('status').className = 'ok';
    net.send({ type: 'hand', hand });
    net.send({ type: 'ready', ready });
  });
  net.on('close', () => { $('status').textContent = '연결이 끊겼어요. 다시 연결하는 중…'; $('status').className = ''; });
  net.on('msg', onMsg);
  net.start();
  setTimeout(() => {
    if (!q) $('sub').textContent = '모션 센서 값이 안 들어와요. 이 기기는 센서가 없거나 권한이 꺼져 있어요.';
    else if (!gotMotion) $('sub').textContent = '회전 속도 센서가 없어 스윙 속도가 부정확할 수 있어요.';
  }, 2500);
};

// 타이밍 판정마다 다른 진동: PERFECT 톡톡, GREAT 한 번 또렷, GOOD 짧게, BAD 길고 둔하게, MISS 약하게 떨림
const JUDGE_BUZZ = { PERFECT: [18, 40, 30], GREAT: [28], GOOD: [12], BAD: [70], MISS: [6, 40, 6, 40, 6] };
let lastJudgeAt = -1e9;
function onMsg(d) {
  if (d.type === 'hit') {
    // 손에 든 폰에서 타구음 + 친 세기에 따라 진동 길이 (아이폰 사파리는 진동 없음). 판정 진동이 막 울렸으면 그걸 살림
    sfx.hit(d.power);
    const k = Math.min(1, Math.max(0, d.power / 15));
    if (navigator.vibrate && performance.now() - lastJudgeAt > 200) navigator.vibrate(Math.round(14 + 70 * k));
    return;
  }
  if (d.type === 'judge') {
    lastJudgeAt = performance.now();
    if (navigator.vibrate) navigator.vibrate(JUDGE_BUZZ[d.grade] || 20);
    const el = $('jd');
    if (el) {
      el.className = d.grade;
      el.innerHTML = `<b>${d.grade}</b>${d.combo >= 2 ? `<span>${d.combo} 콤보</span>` : ''}`;
    }
    return;
  }
  if (d.type === 'replay') { $('skip').hidden = !d.on; return; }
  if (d.type === 'abil') { showAbil(d.view); return; }
  if (d.type === 'screen') {
    $('check').hidden = d.screen !== 'check';
    $('game').hidden = d.screen !== 'game';
    if (d.screen !== 'check') { ready = false; $('ready').classList.remove('on'); $('ready').textContent = '준비 완료'; }
  } else if (d.type === 'score') {
    $('score').textContent = `${d.score[0]} : ${d.score[1]}`;
  } else if (d.type === 'info') {
    $('sub').textContent = d.text || '';
  }
}

// 능력 탁구: 폰을 안 보고 쓰기
//  - 화면 아무 데나 두 번 톡톡 = 고른 능력 켜기/끄기
//  - 위/아래로 쓸기 = 다른 능력 고르기 (진동 횟수 = 몇 번째, TV 화면 목록에도 노란 테두리)
//  - 버튼 한 번 누르기 = 그 능력 고르기 (켜지는 건 두 번 톡톡)
const KIND = { atk: '공격', def: '방어', dis: '방해' };
const BUZZ = { arm: [90], off: [20, 60, 20], wait: [8, 40, 8, 40, 8] };
let abilSig = '', abState = null, selId = null;
const buzz = (p) => { if (navigator.vibrate) navigator.vibrate(p); };
function owned() { return (abState && abState.owned) || []; }
function select(id, feel = true) {
  const list = owned();
  const k = list.findIndex((o) => o.id === id);
  if (k < 0) return;
  selId = id;
  if (feel) { const pat = []; for (let n = 0; n <= k; n++) pat.push(35, 90); buzz(pat); }
  if (net) net.send({ type: 'sel', id });
  abilSig = '';
  showAbil(abState);
}
function useSelected() {
  const o = owned().find((x) => x.id === selId);
  if (!o) return;
  if (o.cd > 0) { buzz(BUZZ.wait); return; }
  buzz(abState.armed === o.id ? BUZZ.off : BUZZ.arm);
  if (net) net.send({ type: 'arm', id: o.id });
}
function showAbil(v) {
  const box = $('abil');
  abState = v;
  box.hidden = !v;
  $('draft').hidden = !(v && v.pick);
  if (!v) return;
  const list = v.owned;
  if (list.length && !list.some((o) => o.id === selId)) { selId = list[0].id; if (net) net.send({ type: 'sel', id: selId }); }
  const sig = JSON.stringify(v) + selId;
  if (sig === abilSig) return;
  abilSig = sig;
  box.innerHTML = list.length ? '<div class="hint abhelp">두 번 톡톡하면 켜기, 위아래로 쓸면 고르기</div>' : '<div class="hint abhelp">능력은 3점마다 더 많이 잃은 쪽이 골라요</div>';
  for (const o of list) {
    const b = document.createElement('button');
    b.className = `ab ${o.kind} ${v.armed === o.id ? 'on' : ''} ${selId === o.id ? 'sel' : ''}`;
    if (o.cd > 0) b.classList.add('cd');
    const st = o.cd > 0 ? (o.cd >= 90 ? '다 씀' : `${o.cd}점 뒤에`) : v.armed === o.id ? (o.kind === 'atk' ? '다음 타구에 발동' : '켜짐') : '';
    b.innerHTML = `${icon(o.id)}<span>${o.name}</span><small>${st}</small>`;
    b.dataset.id = o.id;
    box.appendChild(b);
  }
  if (v.pick) {
    const c = $('cards');
    c.innerHTML = '';
    for (const k of v.pick) {
      const b = document.createElement('button');
      b.className = `pick ${k.kind}`;
      b.innerHTML = `${icon(k.id)}<div><i>${KIND[k.kind]}</i><b>${k.name}</b><span>${k.desc}</span></div>`;
      b.onclick = () => { if (net) net.send({ type: 'pick', id: k.id }); $('draft').hidden = true; };
      c.appendChild(b);
    }
  }
}
// 화면 전체 손짓 (경기 화면에서, 능력이 있을 때만)
{
  let down = null, lastTap = null;
  const active = () => !$('game').hidden && $('draft').hidden && owned().length;
  window.addEventListener('pointerdown', (e) => { down = active() ? { x: e.clientX, y: e.clientY, t: performance.now(), el: e.target } : null; }, { passive: true });
  window.addEventListener('pointerup', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y, dt = performance.now() - down.t;
    const el = down.el; down = null;
    if (el.closest && el.closest('#calib2, #skip')) return;
    if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.3 && dt < 600) {
      // 쓸기: 위로 = 앞 능력, 아래로 = 다음 능력 (끝에서 돌아감)
      const list = owned(), k = Math.max(0, list.findIndex((o) => o.id === selId));
      select(list[(k + (dy < 0 ? -1 : 1) + list.length) % list.length].id);
      lastTap = null;
      return;
    }
    if (Math.hypot(dx, dy) > 30 || dt > 350) { lastTap = null; return; }
    const now = performance.now();
    if (lastTap && now - lastTap.t < 330 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 70) { lastTap = null; useSelected(); return; }
    lastTap = { t: now, x: e.clientX, y: e.clientY };
    const btn = el.closest && el.closest('.ab');
    if (btn && btn.dataset.id !== selId) select(btn.dataset.id);
  }, { passive: true });
}

function setHand(h) {
  hand = h;
  $('handR').classList.toggle('on', h === 'R');
  $('handL').classList.toggle('on', h === 'L');
  if (net) net.send({ type: 'hand', hand });
}
$('handR').onclick = () => setHand('R');
$('handL').onclick = () => setHand('L');
const calib = () => {
  if (net) net.send({ type: 'calib' });
  $('sub').textContent = '영점을 맞췄어요';
};
$('calib').onclick = calib;
$('skip').onclick = () => { if (net) net.send({ type: 'skip' }); $('skip').hidden = true; };
// 경기 중 영점: 두 번 톡톡과 헷갈리지 않게 길게(0.6초) 누르기
{
  let t = null;
  const b = $('calib2');
  b.addEventListener('pointerdown', () => { clearTimeout(t); b.classList.add('hold'); t = setTimeout(() => { calib(); buzz([40]); b.classList.remove('hold'); }, 600); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => { clearTimeout(t); b.classList.remove('hold'); });
}
$('ready').onclick = () => {
  ready = !ready;
  $('ready').classList.toggle('on', ready);
  $('ready').textContent = ready ? '준비 완료 ✓' : '준비 완료';
  if (net) net.send({ type: 'ready', ready });
};
window.__phone = { showAbil, onMsg }; // 테스트용 (화면 확인)
