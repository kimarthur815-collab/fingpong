// 폰 컨트롤러: 기울기(쿼터니언)와 회전 속도를 화면 기기로 보냄
import { PhoneNet } from './net.js';
import { autoFullscreen } from './device.js';
import { Sfx } from './sfx.js';
import { quat } from './physics.js';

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

// 능력 탁구: 가진 능력 버튼(누르면 다음 타구에 적용) + 카드 고르기
let abilSig = '';
function showAbil(v) {
  const box = $('abil');
  box.hidden = !v;
  $('draft').hidden = !(v && v.pick);
  if (!v) return;
  const sig = JSON.stringify(v);
  if (sig === abilSig) return;
  abilSig = sig;
  box.innerHTML = v.owned.length ? '' : '<div class="hint" style="grid-column:1/-1;text-align:center">능력은 3점마다 더 많이 잃은 쪽이 골라요</div>';
  for (const o of v.owned) {
    const b = document.createElement('button');
    b.className = `ab ${o.kind} ${v.armed === o.id ? 'on' : ''}`;
    b.disabled = o.cd > 0;
    b.innerHTML = `${o.name}<small>${o.cd > 0 ? `${o.cd}점 뒤에` : v.armed === o.id ? (o.kind === 'atk' ? '다음 타구에 발동' : '켜짐') : '누르면 켜기'}</small>`;
    b.onclick = () => { if (net) net.send({ type: 'arm', id: o.id }); if (navigator.vibrate) navigator.vibrate(20); };
    box.appendChild(b);
  }
  if (v.pick) {
    const c = $('cards');
    c.innerHTML = '';
    for (const k of v.pick) {
      const b = document.createElement('button');
      b.className = `pick ${k.kind}`;
      b.innerHTML = `<b>${k.name}</b><span>${k.kind === 'atk' ? '공격' : '방어'} · ${k.desc}</span>`;
      b.onclick = () => { if (net) net.send({ type: 'pick', id: k.id }); $('draft').hidden = true; };
      c.appendChild(b);
    }
  }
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
$('calib2').onclick = calib;
$('ready').onclick = () => {
  ready = !ready;
  $('ready').classList.toggle('on', ready);
  $('ready').textContent = ready ? '준비 완료 ✓' : '준비 완료';
  if (net) net.send({ type: 'ready', ready });
};
