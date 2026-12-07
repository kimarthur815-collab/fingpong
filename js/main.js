// FINGPONG 화면 기기 앱: 메뉴 → (온라인 로비) → QR 연결·모션 확인 → 경기 → 결과
import { Scene3D, PLAYER_COLORS } from './scene.js';
import { PoseTracker, assign, drawPreview } from './pose.js';
import { HumanPlayer, proceduralJoints, TUNE } from './body.js';
import { DisplayNet } from './net.js';
import { Game, REPLAY, CINE } from './game.js';
import { computeServe, computeReturn } from './ai.js';
import { TABLE } from './physics.js';
import qrcode from '../vendor/qrcode.js';
import { PHONE_DISPLAY, autoFullscreen } from './device.js';
import { Sfx } from './sfx.js';
import { Records } from './records.js';
import { ABIL, KIND_NAME, HITCH_HOLD } from './ability.js';
import { icon } from './icons.js';
import { TWERK, danceSetup, twerkJoints, blendJoints, blendPaddle, danceWeight } from './dance.js';

const $ = (s) => document.querySelector(s);
const HL = TABLE.L / 2;

autoFullscreen(null); // 폰 화면 기기는 세로·가로 둘 다 됨
if (PHONE_DISPLAY) document.body.classList.add('phone-display');
const scene3d = new Scene3D($('#gl'));
const sfx = new Sfx();
window.addEventListener('pointerdown', () => sfx.unlock(), true);
window.addEventListener('keydown', () => sfx.unlock(), true);
window.addEventListener('pointerdown', () => { if (app.game && app.game.state === 'replay') app.game.skipReplay(); });
const net = new DisplayNet();
const tracker = new PoseTracker();
// 큰 파일은 기기에 저장 (sw.js)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const humans = [new HumanPlayer(0), new HumanPlayer(1)];
const app = {
  screen: 'menu', mode: null, local: [0], game: null, remoteReady: false, starting: 0,
  netReady: null, netError: null, camError: null, lastRemoteReadySent: null,
};
window.__fingpong = { app, humans, net, tracker, scene3d }; // 테스트용
setTimeout(() => Object.assign(window.__fingpong, { startGame, showJudge, enterPrep })); // 테스트용 (화면 확인)
// 경기 설정 (마지막 선택을 기억)
app.settings = (() => { const d = { level: 'normal', bestOf: 1, help: 'strong', ability: false, noCam: false, control: 'easy' }; try { return { ...d, ...JSON.parse(localStorage.getItem('fingpong-settings') || '{}') }; } catch (e) { return d; } })();
const HELP_NAME = { strong: '강', weak: '약', off: '끔' };
const shared = () => ({ bestOf: app.settings.bestOf, help: app.settings.help, ability: app.settings.ability }); // 온라인에서 방장이 정하는 값
function saveSettings() { try { localStorage.setItem('fingpong-settings', JSON.stringify(app.settings)); } catch (e) { /* */ } }
const LEVEL_KO = { easy: '쉬움', normal: '보통', hard: '어려움' };

// ---------- CPU 계산 (웹 워커) ----------
let worker = null;
const VQ = new URL(import.meta.url).search; // 버전값(?v=..)을 워커에도 붙여 캐시된 옛 파일을 피함
try { worker = new Worker(new URL('./ai-worker.js' + VQ, import.meta.url), { type: 'module' }); } catch (e) { worker = null; }
const pending = new Map();
let reqId = 0;
if (worker) worker.onmessage = (e) => { const f = pending.get(e.data.id); pending.delete(e.data.id); if (f) f(e.data.result); };
function planner(kind, args) {
  if (!worker) return Promise.resolve(kind === 'serve' ? computeServe(args) : computeReturn(args));
  return new Promise((res) => { const id = ++reqId; pending.set(id, res); worker.postMessage({ id, kind, args }); });
}

// ---------- 화면 전환 ----------
function show(name) {
  document.querySelectorAll('.screen').forEach((e) => { e.hidden = e.id !== name; });
  app.screen = name;
}
function toMenu() {
  if (app.game) app.game = null;
  if (app.mode === 'online') net.closeRemote();
  app.mode = null;
  app.starting = 0;
  sendPhones({ type: 'screen', screen: 'check' });
  show('menu');
}
document.querySelectorAll('[data-back]').forEach((b) => { b.onclick = toMenu; });

const MENU_NOTE = PHONE_DISPLAY
  ? '이 폰이 화면이에요. 세워 두고 앞 카메라에 몸 전체가 보이게 한 뒤, 다른 폰을 라켓으로 쓰세요.'
  : '카메라가 있는 노트북·PC나 폰 한 대를 화면으로 쓰고, 다른 폰을 라켓으로 써요.';
$('#menuNote').textContent = MENU_NOTE;
// 접속 서버 연결 (QR·온라인에 필요). 실패하면 몇 초마다 다시 시도
let netWaiters = [];
app.netReady = new Promise((res) => netWaiters.push(res));
async function openNet() {
  try {
    const code = await net.open();
    $('#roomCode').textContent = code;
    app.netError = null;
    $('#menuNote').textContent = MENU_NOTE;
    netWaiters.forEach((f) => f(code));
    netWaiters = [];
    if (app.screen === 'prep') buildPrepCards();
  } catch (e) {
    app.netError = e;
    $('#menuNote').textContent = '연결 서버(PeerJS)에 접속하지 못했어요. 다시 시도하는 중… 인터넷 연결을 확인해 주세요.';
    setTimeout(openNet, 4000);
  }
}
openNet();

$('#recBtn').onclick = () => { showRecords(); show('records'); };
function showRecords() {
  const r = Records.get();
  const row = (label, key, a = '승', b = '패') => {
    const w = r.wins[key];
    return `<tr><td>${label}</td><td>${w ? `${w[0]}${a} ${w[1]}${b}` : '—'}</td></tr>`;
  };
  const best = (x, unit) => (x ? `${x.v}${unit} <small class="muted">${x.date}</small>` : '—');
  $('#recBody').innerHTML = `
    <table class="rec">
      ${row('CPU 쉬움', 'cpu-easy')}${row('CPU 보통', 'cpu-normal')}${row('CPU 어려움', 'cpu-hard')}
      ${row('둘이 하기', 'local', ' (1P 승)', ' (2P 승)')}${row('온라인', 'online')}
      ${row('능력 · CPU 쉬움', 'cpu-easy-ab')}${row('능력 · CPU 보통', 'cpu-normal-ab')}${row('능력 · CPU 어려움', 'cpu-hard-ab')}
      ${row('능력 · 둘이 하기', 'local-ab', ' (1P 승)', ' (2P 승)')}${row('능력 · 온라인', 'online-ab')}
      <tr><td>최고 타구 속도</td><td>${best(r.speed, 'km/h')}</td></tr>
      <tr><td>최고 회전수</td><td>${best(r.spin, 'rpm')}</td></tr>
      <tr><td>최장 랠리</td><td>${best(r.rally, '타')}</td></tr>
    </table>`;
}
// 메뉴: 일반 / 능력 탁구
function syncMenuTabs() {
  document.querySelectorAll('[data-ab]').forEach((b) => b.classList.toggle('on', (b.dataset.ab === '1') === !!app.settings.ability));
  $('#abNote').hidden = !app.settings.ability;
}
document.querySelectorAll('[data-ab]').forEach((b) => {
  b.onclick = () => { app.settings.ability = b.dataset.ab === '1'; saveSettings(); syncMenuTabs(); };
});
syncMenuTabs();
if (!app.settings.noCam && app.settings.control !== 'easy') setTimeout(preloadModel, 300); // 메뉴를 보는 동안 미리 불러 둠
document.querySelectorAll('.mbtn').forEach((b) => {
  b.onclick = () => {
    const mode = b.dataset.mode;
    if (mode === 'online') { show('lobby'); app.mode = 'online-lobby'; return; }
    enterPrep(mode, 0);
  };
});

// ---------- 온라인 로비 ----------
$('#joinBtn').onclick = async () => {
  const code = $('#joinCode').value.trim().toUpperCase();
  if (code.length < 5) { $('#joinMsg').textContent = '코드 5자리를 입력해 주세요'; return; }
  if (code === net.code) { $('#joinMsg').textContent = '내 방 코드예요. 상대의 코드를 입력해 주세요'; return; }
  $('#joinMsg').textContent = '연결 중…';
  try {
    await app.netReady;
    await net.connectTo(code);
    $('#joinMsg').textContent = '';
    enterPrep('online', 1);
  } catch (e) {
    $('#joinMsg').textContent = e.message || '연결하지 못했어요';
  }
};
net.on('remote', (link) => {
  if (!link.guest) link.send('settings', shared());
  if (link.guest) return; // 내가 들어간 경우는 joinBtn에서 처리
  if (app.screen === 'lobby') enterPrep('online', 0);
});
net.on('remote-lost', () => {
  if (app.mode === 'online') {
    toMenu();
    $('#menuNote').textContent = '온라인 상대와 연결이 끊겼어요.';
  }
});
net.on('remote-msg', (d) => {
  if (d.type === 'ready') app.remoteReady = !!d.ready;
  else if (d.type === 'start') { if (d.bestOf) app.remoteBestOf = d.bestOf; if (d.help) app.remoteHelp = d.help; app.remoteAbility = !!d.ability; startGame(d.firstServer || 0, d.bestOf); }
  else if (d.type === 'settings') { app.remoteBestOf = d.bestOf; app.remoteHelp = d.help || 'strong'; app.remoteAbility = !!d.ability; if (app.screen === 'prep') buildPrepCards(); }
  else if (app.game) app.game.onRemote(d, performance.now());
});

// ---------- 폰 ----------
const slotOf = (i) => app.local.indexOf(i);
function sendPhones(msg) { for (const slot of net.phones.keys()) net.sendPhone(slot, msg); }
net.on('phone', (slot) => {
  net.sendPhone(slot, { type: 'screen', screen: app.screen === 'hud' || app.screen === 'over' ? 'game' : 'check' });
  app.abVer = -1; // 다시 연결된 폰에도 능력 상태 보내기
  if (app.game) net.sendPhone(slot, { type: 'score', score: app.game.match.score });
});
net.on('phone-lost', (slot) => {
  const g = app.game;
  if (g && (g.state === 'play' || g.state === 'countdown') && g.mode !== 'online') { g.pausedFrom = g.state; g.state = 'paused'; }
});
net.on('phone-msg', (slot, d) => {
  const i = app.local[slot];
  if (i === undefined) return;
  const h = humans[i];
  const link = net.phones.get(slot);
  if (d.type === 'calib') {
    const ok = h.calibrate(link && link.sample, true);
    net.sendPhone(slot, { type: 'info', text: ok ? '영점을 맞췄어요' : '폰 뒷면이 화면 쪽을 보게 들고 다시 눌러 주세요' });
  } else if (d.type === 'skip') { if (app.game) app.game.skipReplay(); } else if (d.type === 'arm') { if (app.game) app.game.abArm(i, d.id); } else if (d.type === 'sel') { (app.abSel ||= [null, null])[i] = d.id; app.abVer = -1; } else if (d.type === 'pick') { if (app.game) app.game.abPick(i, d.id); } else if (d.type === 'hand') h.hand = d.hand === 'L' ? 'L' : 'R';
  else if (d.type === 'ready') h.readyFlag = !!d.ready;
});

// ---------- 준비(QR + 모션 확인) ----------
async function enterPrep(mode, localIndex) {
  app.mode = mode;
  app.local = mode === 'local' ? [0, 1] : [localIndex];
  app.remoteReady = false;
  app.starting = 0;
  app.localIndex = localIndex;
  tracker.asgPrev = []; tracker.lastAsg = null;
  for (const h of humans) { h.readyFlag = false; h.cam = null; h.depthCalib = null; h.scale = null; }
  if (mode === 'local') { humans[0].lane = 0.75; humans[1].lane = 0.25; } else humans[localIndex].lane = 0.5;
  $('#prepHint').textContent = mode === 'local' ? '폰 두 대로 QR을 각각 찍고, 1P는 왼쪽 · 2P는 오른쪽에 서세요' : '폰으로 QR을 찍어 연결한 뒤, 카메라 앞에서 몸이 잘 따라 움직이는지 확인하세요';
  buildPrepCards();
  show('prep');
  $('#remoteState').hidden = mode !== 'online';
  sendPhones({ type: 'screen', screen: 'check' });
  app.netReady.then(() => { if (app.screen === 'prep') buildPrepCards(); });
  applyCamMode();
}
// 카메라 쓰기 / 없이 하기. 카메라가 안 켜지면 저절로 '없이 하기'
const easyNow = () => app.settings.control === 'easy';
const noCamNow = () => !!(easyNow() || app.settings.noCam || app.camFailed);
function applyCamMode() {
  const off = noCamNow();
  for (const i of app.local) { humans[i].setNoCam(off); humans[i].setEasy(easyNow()); }
  if (easyNow()) { $('#camMsg').textContent = '간편 조작: 카메라 없이, 폰을 기울여 보낼 곳을 정하고 휘두르면 쳐요'; return; }
  if (off) {
    $('#camMsg').textContent = app.camFailed ? `카메라를 쓸 수 없어서 카메라 없이 해요 (${app.camFailed}). 캐릭터가 알아서 움직이고, 폰을 위로 툭 들면 서브 토스예요` : '카메라 없이 해요. 캐릭터가 알아서 공 쪽으로 움직이고, 폰을 위로 툭 들면 서브 토스예요';
    return;
  }
  startCam();
}
// 자세 인식 모델은 첫 화면부터 미리 불러 둠 (카메라와 동시에)
function preloadModel() {
  if (!app.modelP) {
    const t0 = performance.now();
    app.modelP = tracker.loadModel().then(() => { app.modelSec = (performance.now() - t0) / 1000; });
    app.modelP.catch(() => { app.modelP = null; });
  }
  return app.modelP;
}
async function startCam() {
  const t0 = performance.now();
  const tick = setInterval(() => {
    if (noCamNow()) return;
    const sec = Math.round((performance.now() - t0) / 1000);
    $('#camMsg').textContent = `${tracker.stream ? '자세 인식 준비 중' : '카메라를 켜는 중'}… ${sec}초${app.modelP && !tracker.ok ? ' (처음 한 번은 파일을 받느라 오래 걸려요)' : ''}`;
  }, 250);
  try {
    const cam = tracker.startCamera().then(() => { app.camSec = (performance.now() - t0) / 1000; });
    await Promise.all([cam, preloadModel()]);
    await tracker.setNumPoses(app.mode === 'local' ? 2 : 1);
    clearInterval(tick);
    if (!noCamNow()) $('#camMsg').textContent = '';
    app.camError = null;
  } catch (e) {
    app.camError = e;
    app.camFailed = e && e.name === 'NotAllowedError' ? '카메라 권한 없음' : '카메라를 켤 수 없음';
    clearInterval(tick);
    if (app.screen === 'prep') { applyCamMode(); document.querySelectorAll('[data-set="noCam"]').forEach((x) => x.classList.toggle('on', x.dataset.val === 'true')); }
  }
}

function qrImg(url) {
  const q = qrcode(0, 'M');
  q.addData(url);
  q.make();
  return q.createDataURL(5, 2);
}
function settingsRows() {
  const cur = (key) => (key === 'noCam' ? noCamNow() : app.settings[key]); // 카메라가 안 켜져서 저절로 바뀐 것도 보이게
  const seg = (key, val, label) => `<button class="seg ${cur(key) === val ? 'on' : ''}" data-set="${key}" data-val="${val}">${label}</button>`;
  let h = '';
  h += `<div class="view-row" title="간편: 카메라 없이 폰 기울기(보낼 곳)와 휘두르기만 / 몸 따라하기: 라켓이 폰 움직임을 그대로 따라감"><span class="muted">조작</span>${seg('control', 'easy', '간편')}${seg('control', 'full', '몸 따라하기')}</div>`;
  if (!easyNow()) h += `<div class="view-row" title="카메라 없이: 캐릭터가 알아서 공 쪽으로 움직이고, 폰을 위로 툭 들면 서브 토스"><span class="muted">카메라</span>${seg('noCam', false, '켜기')}${seg('noCam', true, '없이 하기')}</div>`;
  if (app.mode === 'cpu') h += `<div class="view-row"><span class="muted">CPU 난이도</span>${seg('level', 'easy', '쉬움')}${seg('level', 'normal', '보통')}${seg('level', 'hard', '어려움')}</div>`;
  if (app.mode === 'online' && net.remote && net.remote.guest) {
    h += `<div class="view-row"><span class="muted">경기 길이</span><span>${app.remoteBestOf || 1}게임 <small class="muted">(방장이 정해요)</small></span></div>`;
    h += `<div class="view-row"><span class="muted">도움</span><span>${HELP_NAME[app.remoteHelp || 'strong']} <small class="muted">(방장이 정해요)</small></span></div>`;
    h += `<div class="view-row"><span class="muted">종류</span><span>${app.remoteAbility ? '능력 탁구' : '일반 탁구'} <small class="muted">(방장이 정해요)</small></span></div>`;
  } else {
    h += `<div class="view-row"><span class="muted">경기 길이</span>${seg('bestOf', 1, '1게임')}${seg('bestOf', 3, '3게임')}${seg('bestOf', 5, '5게임')}</div>`;
    h += `<div class="view-row"><span class="muted">종류</span>${seg('ability', false, '일반 탁구')}${seg('ability', true, '능력 탁구')}</div>`;
    h += `<div class="view-row" title="강: 게임 속도 0.8배 + 판정 넓게 + 라켓 20cm 안 공 끌어당김 / 약: 0.9배 + 조금 / 끔: 실제 그대로"><span class="muted">도움</span>${seg('help', 'strong', '강')}${seg('help', 'weak', '약')}${seg('help', 'off', '끔')}</div>`;
  }
  return h;
}
function buildPrepCards() {
  const cols = $('#prepCols');
  cols.innerHTML = '';
  cols.classList.toggle('two', app.local.length === 2);
  $('#prep').classList.toggle('two', app.local.length === 2);
  for (const i of app.local) {
    const slot = slotOf(i);
    const col = document.createElement('div');
    col.className = 'prep-col';
    const url = net.code ? net.phoneUrl(slot) : null;
    col.innerHTML = `
      ${app.local.length === 2 ? `<div class="stage" id="stage${i}"></div>` : ''}
      <div class="pcard" style="--pc:${PLAYER_COLORS[i].css}">
        <div class="pcard-h"><b>${i + 1}P</b>
          <span class="muted" style="margin-left:auto">${app.mode === 'local' ? (i === 0 ? '왼쪽에 서는 사람' : '오른쪽에 서는 사람') : ''}</span></div>
        <div class="qr" id="qr${i}">${url ? `<img src="${qrImg(url)}" alt="QR"><div><p><b>폰 카메라로 QR을 찍어 주세요</b></p><p class="muted">같은 와이파이면 더 빨라요</p><a href="${url}" target="_blank" rel="noopener">${url}</a></div>` : '<p>연결 서버에 접속하는 중…</p>'}</div>
        <ul class="checks" id="checks${i}" hidden>
          <li data-k="phone">폰 연결</li>
          <li data-k="body">몸 인식</li>
          <li data-k="calib">라켓 영점 <small>준비 자세로 쥐고 '영점 맞추기'</small></li>
          <li data-k="hand">라켓 손</li>
          <li data-k="ready">준비 완료 <small>폰에서 누르기</small></li>
        </ul>
        <p class="perf muted" id="perf${i}" hidden></p>
        <p class="tip" id="tip${i}" hidden>${easyNow() ? '폰을 기울이면 보낼 곳, 휘두르면 쳐요. 나머지는 알아서 움직여요.' : '폰을 휘둘러 보세요. 캐릭터가 똑같이 따라 하면 잘 된 거예요.'}</p>
        ${i === app.local[0] ? settingsRows() : ''}
        <div class="view-row"><span class="muted">경기 시점</span>
          <button class="seg ${humans[i].view === 'fp' ? 'on' : ''}" data-view="fp" data-p="${i}">1인칭</button>
          <button class="seg ${humans[i].view === 'tp' ? 'on' : ''}" data-view="tp" data-p="${i}">3인칭</button></div>
      </div>
      ${app.local.length === 2 ? '' : `<div class="stage" id="stage${i}"></div>`}`;
    cols.appendChild(col);
  }
  cols.querySelectorAll('[data-set]').forEach((b) => {
    b.onclick = () => {
      const key = b.dataset.set;
      app.settings[key] = key === 'bestOf' ? +b.dataset.val : key === 'ability' || key === 'noCam' ? b.dataset.val === 'true' : b.dataset.val;
      saveSettings();
      cols.querySelectorAll(`[data-set="${key}"]`).forEach((x) => x.classList.toggle('on', x.dataset.val === String(app.settings[key])));
      if (key === 'ability') syncMenuTabs();
      if (key === 'control') { applyCamMode(); buildPrepCards(); return; }
      if (key === 'noCam') { app.camFailed = false; applyCamMode(); cols.querySelectorAll('[data-set="noCam"]').forEach((x) => x.classList.toggle('on', x.dataset.val === String(noCamNow()))); }
      if ((key === 'bestOf' || key === 'help' || key === 'ability') && app.mode === 'online' && net.remote) net.remote.send('settings', shared());
    };
  });
  cols.querySelectorAll('[data-view]').forEach((b) => {
    b.onclick = () => {
      const i = +b.dataset.p;
      humans[i].view = b.dataset.view;
      cols.querySelectorAll(`[data-p="${i}"]`).forEach((x) => x.classList.toggle('on', x.dataset.view === humans[i].view));
    };
  });
}
function setCheck(i, k, ok, text) {
  const li = document.querySelector(`#checks${i} li[data-k="${k}"]`);
  if (!li) return;
  li.classList.toggle('ok', ok);
  if (text !== undefined && li.dataset.text !== text) { li.dataset.text = text; li.innerHTML = text; }
}
function updatePrep(now) {
  let allReady = true;
  for (const i of app.local) {
    const h = humans[i];
    const link = net.phones.get(slotOf(i));
    const phoneOk = !!(link && link.open);
    document.getElementById(`qr${i}`).hidden = phoneOk;
    document.getElementById(`checks${i}`).hidden = !phoneOk;
    document.getElementById(`tip${i}`).hidden = !phoneOk;
    if (!phoneOk) { allReady = false; continue; }
    const lat = Math.round(link.clock.rtt / 2);
    const sensorOk = h.status.phone;
    setCheck(i, 'phone', sensorOk, sensorOk ? `폰 연결됨 <small>지연 약 ${lat}ms</small>` : '폰 연결됨 <small>센서 값을 기다리는 중</small>');
    setCheck(i, 'body', h.status.body, `몸 인식 <small>${h.cam || h.noCam ? h.status.bodyMsg : '카메라에 들어와 주세요'}</small>`);
    setCheck(i, 'calib', h.status.calibrated && sensorOk, h.status.calibrated ? '라켓 영점 <small>맞춤</small>' : "라켓 영점 <small>준비 자세로 쥐고 '영점 맞추기'</small>");
    setCheck(i, 'hand', true, `라켓 손 <small>${h.hand === 'R' ? '오른손' : '왼손'} (폰에서 바꾸기)</small>`);
    setCheck(i, 'ready', !!h.readyFlag, h.readyFlag ? '준비 완료' : '준비 완료 <small>폰에서 누르기</small>');
    if (!(sensorOk && h.status.body && h.status.calibrated && h.readyFlag)) allReady = false;
    // 반응 속도 숫자 (0.5초마다)
    const perf = document.getElementById(`perf${i}`);
    perf.hidden = false;
    if (!perf.dataset.t || now - perf.dataset.t > 500) {
      perf.dataset.t = now;
      const st = h.status;
      const camMs = Math.round(st.camLag * 1000);
      const prepT = app.camSec != null && app.modelSec != null ? ` <small>(준비: 카메라 ${app.camSec.toFixed(1)}초, 인식 모델 ${app.modelSec.toFixed(1)}초)</small>` : '';
      perf.innerHTML = `<span>${h.noCam ? '카메라 없이' : `카메라 ${st.poseHz}회/초, 지연 ${camMs}ms${prepT}`}</span><span>폰 ${st.phoneHz}회/초, 지연 ${lat}ms</span><span>화면 ${Math.round(app.fps || 0)}fps</span>`
        + (!h.noCam && st.poseHz && st.poseHz < 12 ? '<br>카메라 인식이 느려요. 라켓은 폰으로 바로 움직이니 괜찮지만, 몸 이동은 조금 늦을 수 있어요' : '');
    }
  }
  if (app.mode === 'online') {
    const r = net.remote;
    $('#remoteState').textContent = !r ? '상대 연결 끊김' : app.remoteReady ? '상대: 준비 완료' : '상대: 준비 중';
    if (r && app.lastRemoteReadySent !== allReady) { r.send('ready', { ready: allReady }); app.lastRemoteReadySent = allReady; }
    if (r && allReady && app.remoteReady && !r.guest && !app.starting) {
      app.starting = 1;
      r.send('start', { firstServer: 0, ...shared() });
      startGame(0);
    }
    $('#prepHint').textContent = allReady ? (app.remoteReady ? '시작합니다' : '상대가 준비되면 시작해요') : '폰으로 QR을 찍어 연결한 뒤, 카메라 앞에서 몸이 잘 따라 움직이는지 확인하세요';
  } else if (allReady && !app.starting) {
    app.starting = 1;
    startGame(0);
  }
  // 카메라 미리보기
  const ctx = $('#camView').getContext('2d');
  if (noCamNow()) { ctx.fillStyle = '#111'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); return; }
  drawPreview(ctx, tracker, app.local.map((i) => PLAYER_COLORS[i].css).concat(['#fff']), app.mode === 'local' ? 2 : 1);
}

// ---------- 경기 ----------
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) { /* 지원 안 함 */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && app.game) keepAwake(); });
function startGame(firstServer, bestOf) {
  app.lastRemoteReadySent = null;
  const guest = app.mode === 'online' && net.remote && net.remote.guest;
  app.bestOf = bestOf || (guest ? app.remoteBestOf || 1 : app.settings.bestOf);
  const help = guest ? app.remoteHelp || 'strong' : app.settings.help;
  app.ability = guest ? !!app.remoteAbility : !!app.settings.ability;
  app.abVer = -1;
  sendPhones({ type: 'abil', view: null });
  keepAwake();
  for (const i of app.local) humans[i].lockDepth();
  app.game = new Game({
    mode: app.mode, humans, net, localIndex: app.localIndex, planner, firstServer, bestOf: app.bestOf, level: app.settings.level, help, ability: app.ability,
    onEvent: (e) => {
      if (e.type === 'point' || e.type === 'rally') sendPhones({ type: 'score', score: e.score || app.game.match.score });
      if (e.type === 'over') {
        sfx.over(app.mode !== 'online' || e.winner === app.localIndex);
        sfx.applause(1);
        saveResult(e.winner);
        showOver(e);
      }
      if (e.type === 'point' && !e.res.let) {
        if (!app.game.match.over) (e.res.gameWon >= 0 ? sfx.game() : sfx.point());
        sfx.applause(e.great ? 0.85 : 0.3);
        Records.rally(e.rallyHits, app.mode);
      }
      if (e.type === 'bounce') sfx.bounce(e.speed);
      if (e.type === 'floor') sfx.floor(e.speed);
      if (e.type === 'net') sfx.net(e.speed);
      if (e.type === 'murmur') sfx.murmur();
      if (e.type === 'replay') sendPhones({ type: 'replay', on: e.on });
      if (e.type === 'hit' && !app.ability && app.local.includes(e.who) && app.game.kind[e.who] === 'human') Records.hit(e.speed, e.spin, app.mode); // 능력 탁구 타구는 기록 안 함
      if (e.type === 'fx' && e.p) { scene3d.impact(e.p, 16); if (e.id === 'wall' || e.id === 'body') sfx.hit(12); }
      if (e.type === 'fx') showAbilFx(e);
      if (e.type === 'fx' && e.id === 'fire') { scene3d.burst(e.p, [0, 0, e.who === 0 ? -1 : 1]); fxFlash(0.7); }
      if (e.type === 'fx' && e.id === 'clone') fxFlash(0.35);
      if (e.type === 'fx' && e.id === 'meteorHit') { const r = 1 - e.who; if (app.local.includes(r)) scene3d.shakeAmt(r, 1); scene3d.impact(e.p, 18); }
      if (e.type === 'fx' && e.id === 'charge') fxGlowPulse[e.who] = 1;
      if (e.type === 'cine') startCine(e);
      if (e.type === 'judge' && e.combo >= 10 && (e.grade === 'PERFECT' || e.grade === 'GREAT')) fxEdge();
      if (e.type === 'picked' || e.type === 'arm') sfx.point();
      if (e.type === 'judge' && app.local.includes(e.who)) showJudge(e);
      if (e.type === 'hit') {
        sfx.hit(e.power);
        scene3d.impact(e.p, e.power);
        // 내가(이 화면의 사람) 친 공: 라켓 폰에서 소리+진동, 세게 치면 내 화면 흔들림
        if (app.local.includes(e.who) && app.game.kind[e.who] === 'human') {
          net.sendPhone(slotOf(e.who), { type: 'hit', power: Math.round(e.power * 10) / 10 });
          scene3d.shake(e.who, e.power);
        }
      }
    },
  });
  show('hud');
  $('#splitLine').hidden = app.mode !== 'local';
  $('#hud').classList.toggle('two', app.mode === 'local');
  for (const i of [0, 1]) $(`#judge${i}`).hidden = true;
  sendPhones({ type: 'screen', screen: 'game' });
  sendPhones({ type: 'score', score: [0, 0] });
}
function saveResult(w) {
  const sx = app.ability ? '-ab' : ''; // 능력 탁구는 따로 기록
  if (app.mode === 'cpu') Records.result(`cpu-${app.settings.level}${sx}`, w === 0 ? 1 : 0, w === 0 ? 0 : 1);
  else if (app.mode === 'local') Records.result(`local${sx}`, w === 0 ? 1 : 0, w === 1 ? 1 : 0);
  else if (app.mode === 'online') Records.result(`online${sx}`, w === app.localIndex ? 1 : 0, w === app.localIndex ? 0 : 1);
}
function name(i) {
  if (!app.game) return `${i + 1}P`;
  if (app.game.kind[i] === 'cpu') return 'CPU';
  if (app.mode === 'online') return i === app.localIndex ? `나 (${i + 1}P)` : `상대 (${i + 1}P)`;
  return `${i + 1}P`;
}
// ---------- 연출 ----------
const fxGlowPulse = [0, 0];
function fxFlash(k) {
  const el = $('#flash');
  el.style.transition = 'none'; el.style.opacity = String(k);
  void el.offsetWidth;
  el.style.transition = 'opacity .28s ease-out'; el.style.opacity = '0';
}
function fxEdge() {
  const el = $('#edgeGlow');
  el.classList.remove('on'); void el.offsetWidth; el.classList.add('on');
}
let barsTimer = 0;
function fxBars(sec) {
  const L = $('#fxl');
  L.classList.add('bars');
  document.body.classList.add('cinema');
  clearTimeout(barsTimer);
  barsTimer = setTimeout(() => { L.classList.remove('bars'); document.body.classList.remove('cinema'); }, sec * 1000);
}
function startCine(e) {
  if (e.bars) fxBars(e.dur);
  if (e.kind === 'clone' || e.kind === 'fire') sfx.whoosh();
  if (e.kind === 'rewind') {
    const L = $('#fxl');
    $('#vhs .vhs-label').innerHTML = `${icon('rewind')}<b>되감기</b>`;
    L.classList.add('vhs');
    $('#gl').style.filter = 'grayscale(1) contrast(1.15) brightness(0.92)';
    setTimeout(() => { L.classList.remove('vhs'); $('#gl').style.filter = ''; }, e.dur * 1000);
  }
}
// 컷인 진행: w = 공으로 다가간 정도(0~1), dolly = 머무는 동안 더 다가감
function cineView(g) {
  const c = g.cine;
  if (!c || !c.cam || g.online) return null;
  const tin = 0.15, tout = 0.16, hold = Math.max(0.01, c.dur - tin - tout);
  const ease = (u) => u * u * (3 - 2 * u);
  const w = c.t < tin ? ease(c.t / tin) : c.t > c.dur - tout ? ease(Math.max(0, (c.dur - c.t) / tout)) : 1;
  return { w, dolly: Math.min(1, Math.max(0, (c.t - tin) / hold)), ball: g.world.ball.p.slice(), vel: g.world.ball.v.slice() };
}
// 매치 포인트: 다음 점수로 경기가 끝나는 사람이 있으면 서브 전에 한 번
function matchPointOf(m) {
  for (const i of [0, 1]) {
    const need = Math.ceil(m.bestOf / 2);
    if (m.games[i] === need - 1 && m.score[i] >= m.pointsToWin - 1 && m.score[i] - m.score[1 - i] >= 1) return i;
  }
  return -1;
}
function checkMatchPoint(g) {
  const m = g.match;
  if (g.state !== 'play' || m.phase !== 'hold') return;
  const key = `${m.games}|${m.score}`;
  if (app.mpKey === key) return;
  app.mpKey = key;
  const i = matchPointOf(m);
  if (i < 0) return;
  $('#mpBand span').textContent = name(i);
  const L = $('#fxl');
  L.classList.remove('mp'); void L.offsetWidth; L.classList.add('mp');
  fxBars(2.1);
  sfx.sting();
  setTimeout(() => L.classList.remove('mp'), 2200);
}
// 능력이 발동하면 판정 도장 아래에 아이콘 + 이름 띠 (중계 화면의 자막처럼)
const FX_NAME = { hitchStop: ['hitch', '멈칫!'], kickTurn: ['kick', '꺾였다!'], charge: ['banzai', '충전 완료'], slow: ['slow'], rewind: ['rewind', '되감기!'] };
const abFxTimers = [0, 0];
function showAbilFx(e) {
  const [id, label] = FX_NAME[e.id] || [e.id];
  if (!ABIL[id]) return;
  const who = e.who, el = $(`#abFx${who}`);
  if (!el) return;
  el.style.left = app.mode === 'local' ? (who === 0 ? '25%' : '75%') : '50%';
  el.className = `abfx ${ABIL[id].kind}`;
  el.innerHTML = `${icon(id)}<b>${label || ABIL[id].name}</b><span>${app.mode === 'cpu' && who === 1 ? 'CPU' : name(who)}</span>`;
  el.hidden = false;
  clearTimeout(abFxTimers[who]);
  abFxTimers[who] = setTimeout(() => { el.hidden = true; }, 1300);
  sfx.abil(id);
}
// 타이밍 판정 도장: 그 사람 화면 위쪽 가운데. EARLY/LATE는 GREAT·GOOD·BAD 밑에, 콤보는 2부터 오른쪽에
const judgeTimers = [0, 0];
function showJudge(e) {
  const el = $(`#judge${e.who}`);
  const split = app.mode === 'local';
  el.style.left = split ? (e.who === 0 ? '25%' : '75%') : '50%';
  const late = e.dt != null && e.dt < 0, ms = e.dt != null ? Math.round(Math.abs(e.dt)) : null;
  const side = e.grade !== 'PERFECT' && ms != null && e.grade !== 'MISS'
    ? `<b class="${late ? 'late' : 'early'}">${late ? 'LATE' : 'EARLY'}</b><span>${ms}ms</span>`
    : e.noSwing ? '<span>안 휘두름</span>' : e.grade === 'MISS' ? '<span>헛스윙</span>' : '';
  el.className = `judge ${e.grade}`;
  el.innerHTML = `<div class="jw">${e.grade}</div>${side ? `<div class="sub">${side}</div>` : ''}`
    + (e.combo >= 2 ? `<div class="combo"><b class="num">${e.combo}</b><span>콤보</span></div>` : '');
  el.hidden = false;
  void el.offsetWidth; // 다시 그려서 등장 움직임을 처음부터
  el.classList.add('go');
  clearTimeout(judgeTimers[e.who]);
  judgeTimers[e.who] = setTimeout(() => { el.classList.add('out'); judgeTimers[e.who] = setTimeout(() => { el.hidden = true; }, 260); }, 620);
  sfx.judge(e.grade, e.combo);
  if (app.game && app.game.kind[e.who] === 'human') net.sendPhone(slotOf(e.who), { type: 'judge', grade: e.grade, combo: e.combo });
}
function updateHud() {
  const g = app.game;
  const m = g.match;
  // 중계 점수 표: 선수마다 한 줄 (색 탭 · 이름 · 서브 공 · 게임 수 · 점수). 앞선 쪽 점수 칸은 노랑
  const row = (i) => `<div class="sr${m.score[i] > m.score[1 - i] ? ' lead' : ''}" style="--pc:${PLAYER_COLORS[i].css}"><i class="tab"></i><span class="nm">${name(i)}</span>`
    + `<span class="srv ${m.server === i && g.state !== 'over' ? '' : 'off'}"></span>${m.bestOf > 1 ? `<span class="gm">${m.games[i]}</span>` : '<span></span>'}<b class="pt">${m.score[i]}</b></div>`;
  const html = row(0) + row(1);
  const sc = $('#score');
  if (sc.dataset.h !== html) { sc.dataset.h = html; sc.innerHTML = html; }
  const msg = $('#msg');
  msg.textContent = g.message;
  msg.classList.toggle('big', g.state === 'countdown');
  const warn = $('#warn');
  // 리플레이·점수 연출 중에 폰이 끊겼으면 그때는 멈추지 않았으니, 경기로 돌아오는 순간 멈춤
  if (g.mode !== 'online' && (g.state === 'play' || g.state === 'countdown') && app.local.some((i) => g.kind[i] === 'human' && !net.phones.get(slotOf(i)))) { g.pausedFrom = g.state; g.state = 'paused'; }
  if (g.state === 'paused') {
    const lost = app.local.filter((i) => !net.phones.get(slotOf(i)));
    warn.hidden = false;
    if (lost.length) {
      const url = net.phoneUrl(slotOf(lost[0]));
      if (warn.dataset.url !== url) { warn.dataset.url = url; warn.innerHTML = `${lost[0] + 1}P 폰 연결이 끊겼어요<br><small class="muted">QR을 다시 찍으면 이어서 해요</small><br><img src="${qrImg(url)}">`; }
    } else {
      warn.hidden = true;
      warn.dataset.url = '';
      g.state = g.pausedFrom || 'play';
    }
  } else warn.hidden = true;
  updateAbilityHud(g);
  // 카메라 가장자리/밖 경고 (그 사람 화면 쪽에)
  const nowS = performance.now() / 1000;
  for (const i of [0, 1]) {
    const el = document.getElementById(`edge${i}`);
    const h = humans[i];
    const mine = app.local.includes(i) && g.state !== 'replay' && g.state !== 'over';
    const lost = mine && h.cam && nowS - (h.lastSeen || 0) > Math.max(0.5, 2.5 / Math.max(1, h.status.poseHz)); // 느린 기기는 더 기다림
    const edge = mine && (lost ? h.lastEdge || 0 : h.status.edge);
    const on = mine && (lost || !!edge);
    el.hidden = !on;
    if (!on) continue;
    const split = app.mode === 'local';
    el.style.left = split && i === 1 ? '50%' : '0';
    el.style.right = split && i === 0 ? '50%' : '0';
    // 화면 왼쪽 끝(edge -1)에 찍힘 = 사람이 자기 오른쪽으로 너무 감 → 왼쪽으로
    const mid = !lost && h.status.edgeMid;
    const t = mid ? (edge < 0 ? '← 옆 사람과 너무 가까워요' : '옆 사람과 너무 가까워요 →') : edge < 0 ? '← 안으로' : edge > 0 ? '안으로 →' : '카메라 안으로';
    const sp = el.firstChild;
    if (sp.textContent !== t) sp.textContent = t;
  }
}
// 능력 탁구: 화면 양옆 능력 목록, 카드 고르기 창, 폰에 상태 보내기
function updateAbilityHud(g) {
  const ab = g.ab;
  for (const i of [0, 1]) $(`#abHud${i}`).hidden = !ab;
  $('#draftBox').hidden = !(ab && g.state === 'pick');
  if (!ab || app.abVer === ab.ver) return;
  app.abVer = ab.ver;
  for (const i of [0, 1]) {
    // 폰에서 고른 능력(sel)은 노란 테두리: 폰을 안 보고도 TV에서 뭘 고른 건지 보임
    const sel = app.abSel && app.abSel[i];
    $(`#abHud${i}`).innerHTML = ab.owned[i].map((o) => {
      const d = ABIL[o.id];
      const st = ab.armed[i] === o.id ? 'on' : o.cd > 0 ? 'cd' : '';
      const wait = o.cd > 0 ? (d.once ? '<em>다 씀</em>' : `<em>${o.cd}</em>`) : ab.armed[i] === 'banzai' && o.id === 'banzai' && !ab.charged[i] ? '<em>두 팔 들기</em>' : '';
      return `<span class="${d.kind} ${st}${sel === o.id ? ' sel' : ''}">${icon(o.id)}${d.name}${wait}</span>`;
    }).join('');
  }
  const pk = ab.pick;
  if (pk && g.state === 'pick') {
    const remote = g.kind[pk.who] === 'remote';
    const human = g.kind[pk.who] === 'human';
    $('#draftBox').innerHTML = `<h3>${remote ? '상대가 능력을 고르는 중' : `${name(pk.who)} 능력 고르기`} <small class="muted">${human ? '폰이나 여기서 고르세요' : ''}</small></h3>`
      + (pk.cards ? `<div class="cards">${pk.cards.map((id) => `<button class="${ABIL[id].kind}" data-pick="${id}" ${human ? '' : 'disabled'}>${icon(id, 'ico big')}<i>${KIND_NAME[ABIL[id].kind]}</i><b>${ABIL[id].name}</b><small>${ABIL[id].desc}</small></button>`).join('')}</div>` : '');
    $('#draftBox').querySelectorAll('[data-pick]').forEach((b) => { b.onclick = () => g.abPick(pk.who, b.dataset.pick); });
  }
  for (const i of app.local) net.sendPhone(slotOf(i), { type: 'abil', view: g.abView(i) });
}
function showOver(e) {
  const w = e.winner;
  $('#overTitle').textContent = app.mode === 'online' ? (w === app.localIndex ? '승리!' : '패배') : `${name(w)} 승리!`;
  // 이긴 마네킹의 한마디 (춤추면서 약 올림)
  const T = ['약 오르지~?', '메롱~ 엉덩이나 보시지', '이게 실력 차이야', '다음엔 좀 치고 와', '엉덩이로 쳐도 이기겠다', '공 어디 갔게~?'];
  $('#overTaunt').textContent = `“${T[Math.floor(Math.random() * T.length)]}”`;
  $('#overScore').textContent = e.games && app.bestOf > 1 ? `게임 ${e.games[0]} : ${e.games[1]}` : `${e.score[0]} : ${e.score[1]}`;
  const guest = app.mode === 'online' && net.remote && net.remote.guest;
  $('#againBtn').hidden = guest;
  $('#overNote').textContent = guest ? '방장이 다시 시작할 수 있어요' : '';
  setTimeout(() => { if (app.game && app.game.state === 'over') show('over'); }, 1200);
}
$('#againBtn').onclick = () => {
  if (app.mode === 'online') {
    if (!net.remote) return toMenu();
    net.remote.send('start', { firstServer: 0, ...shared() });
  }
  startGame(0);
};

// ---------- 메뉴 배경: 천천히 도는 카메라 + 서 있는 마네킹 ----------
const idleArm = [];
function idleView(t) {
  for (const i of [0, 1]) {
    const side = i === 0 ? 1 : -1;
    const body = [side * 0.15 * Math.sin(t * 0.5 + i), 0, side * (HL + 0.6)];
    const p = [body[0] + side * 0.2, 0.98 + 0.02 * Math.sin(t * 1.3 + i), side * (HL + 0.28)];
    const q = side > 0 ? [0, 1, 0, 0] : [0, 0, 0, 1];
    scene3d.avatars[i].update(proceduralJoints({ side, body, paddle: { p, q }, armState: (idleArm[i] ||= {}) }));
    scene3d.setPaddle(i, p, q);
  }
  scene3d.setBall([0.2 * Math.sin(t), TABLE.H + 0.25 + Math.abs(Math.sin(t * 2.6)) * 0.3, 0.6 * Math.sin(t * 0.9)], null, 0, true);
}

// ---------- 매 프레임 ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.12, Math.max(0.001, (now - last) / 1000)); // 온라인 동기화를 위해 실제 시간과 맞춤 (탭 전환 같은 큰 공백만 자름)
  last = now;
  app.fps = app.fps ? app.fps * 0.95 + (1 / dt) * 0.05 : 1 / dt;
  // 카메라 자세
  if (tracker.ok && !noCamNow() && (app.screen === 'prep' || app.screen === 'hud' || app.screen === 'over')) {
    const r = tracker.update();
    if (r) {
      const asg = tracker.lastAsg = assign(r.poses, app.local.length, tracker.asgPrev ||= [], now / 1000);
      app.local.forEach((i, k) => {
        if (asg[k]) humans[i].onPose(asg[k], r.tCam, tracker.aspect);
        else humans[i].status.body = false;
      });
    }
  }
  const lead = Math.min(0.06, TUNE.leadFrames / Math.max(20, app.fps || 60)); // 화면에 보이기까지의 지연
  for (const i of app.local) {
    humans[i].lead = lead;
    humans[i].updatePhone(now, net.phones.get(slotOf(i)), net);
    humans[i].update(now);
  }
  const views = [];
  if (!((app.screen === 'hud' || app.screen === 'over') && app.game)) {
    scene3d.setBallFx(null);
    scene3d.setClock(null);
    for (const i of [0, 1]) scene3d.avatars[i].setGlow(0);
    for (const i of [0, 1]) { scene3d.setPaddleScale(i, 1); scene3d.setWall(i, false); scene3d.setTwins(i, false); }
    $('#hud').classList.remove('slowmo');
  }
  if (app.screen === 'prep') {
    updatePrep(now);
    scene3d.setBall([0, -5, 0], null, 0, false);
    for (const i of [0, 1]) {
      const on = app.local.includes(i);
      scene3d.avatars[i].update(on ? humans[i].joints : null);
      scene3d.setPaddle(i, humans[i].paddle.p, humans[i].paddle.q, on && !!humans[i].joints);
    }
    const H = window.innerHeight, W = window.innerWidth;
    for (const i of app.local) {
      const el = document.getElementById(`stage${i}`);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      const h = humans[i];
      const center = h.cam ? [h.cam.root[0], 1, h.cam.root[2]] : null;
      views.push({ mirror: true, player: i, center, rect: [b.left / W, (H - b.bottom) / H, b.width / W, b.height / H] });
    }
  } else if ((app.screen === 'hud' || app.screen === 'over') && app.game) {
    const g = app.game;
    g.update(now, dt);
    const live = g.view();
    if (g.state !== 'replay') g.record(live);
    const rf = g.state === 'replay' ? g.replayFrame() : null;
    const v = rf || live;
    for (const i of [0, 1]) {
      scene3d.avatars[i].update(v.avatars[i]);
      if (v.paddles[i]) scene3d.setPaddle(i, v.paddles[i].p, v.paddles[i].q); else scene3d.setPaddle(i, [0, 0, 0], [0, 0, 0, 1], false);
    }
    // 능력 효과 (리플레이에선 안 보임)
    const fx = !rf && g.fx;
    const cv = !rf && cineView(g);
    const bp = g.world.ball.p;
    scene3d.setBallFx(fx ? {
      opacity: fx.ghost ? 0.06 : 1, fire: fx.kind === 'fire',
      decoys: fx.decoys && fx.decoys.map((smp) => {
        const k = Math.round((g.world.t - fx.t0) / 0.01);
        if (k >= smp.length) return null;
        const p = smp[k].p, s = cv && g.cine.kind === 'clone' ? 1 + 2.2 * cv.w : 1; // 컷인 동안 쪼개짐을 크게 보여 줌
        return [bp[0] + (p[0] - bp[0]) * s, bp[1] + (p[1] - bp[1]) * s, bp[2] + (p[2] - bp[2]) * s];
      }),
    } : null);
    // 멈칫 공: 멈춘 동안 시계 바늘이 한 바퀴
    scene3d.setClock(!rf && fx && fx.kind === 'hitch' && fx.hold > 0 ? bp : null, fx && fx.hold > 0 ? 1 - fx.hold / HITCH_HOLD : 0);
    // 만세 필살기: 두 팔을 드는 동안 몸에 빛이 차오르고, 충전되면 번쩍
    for (const i of [0, 1]) {
      fxGlowPulse[i] = Math.max(0, fxGlowPulse[i] - dt * 2.5);
      const ab = g.ab, on = !rf && ab && ab.armed[i] === 'banzai';
      const lv = on ? (ab.charged[i] ? 0.55 + 0.12 * Math.sin(now / 160) : Math.min(1, ab.chargeT[i] / 0.25) * 0.8) : 0;
      scene3d.avatars[i].setGlow(lv + fxGlowPulse[i] * 1.6);
    }
    for (const i of [0, 1]) {
      scene3d.setPaddleScale(i, rf ? 1 : g.padScale(i));
      scene3d.setWall(i, !rf && !!(g.ab && g.ab.wall[i]));
      scene3d.setTwins(i, !rf && !!(g.ab && g.ab.twins[i]), (humans[i] && humans[i].right) || [1, 0, 0]);
    }
    $('#hud').classList.toggle('slowmo', !rf && g.timeScale < 1);
    const rw = !rf && g.cine && g.cine.kind === 'rewind' && g.cine.path && g.cine.path.length > 1 ? g.cine : null;
    if (rf) scene3d.setBall(rf.ball, rf.w, dt * (g.replay.t < g.replay.slowFrom ? REPLAY.fast : REPLAY.slow), true);
    else if (rw) {
      // 흑백 되감기: 지나온 길을 거꾸로
      const P = rw.path, u = Math.min(1, rw.t / (rw.dur * 0.9)), f = (1 - u) * (P.length - 1), k = Math.floor(f), a = P[k], b = P[Math.min(P.length - 1, k + 1)];
      scene3d.setBall(a.map((x, j) => x + (b[j] - x) * (f - k)), g.world.ball.w, -dt * 3, true);
    } else scene3d.setBall(g.world.ball.p, g.world.ball.w, dt * g.effSpeed, true);
    // 메테오: 공이 높이 뜨면 살짝 올려다봄 (부드럽게)
    const lookT = fx && fx.kind === 'meteor' && !fx.done ? Math.min(1, Math.max(0, (bp[1] - 1.25) / 0.8)) : 0;
    app.lookUp = (app.lookUp || 0) + (lookT - (app.lookUp || 0)) * Math.min(1, dt * 6);
    const viewOf = (i, rect) => ({
      ...(humans[i].view === 'fp' ? { player: i, rect, fp: true, eye: humans[i].eye() } : { player: i, rect, rootX: g.rootX(i) }),
      fog: !!(g.ab && g.ab.fog[1 - i]), lookUp: i !== (fx && fx.by) ? app.lookUp : 0,
    });
    if (rf) views.push({ replay: true, ball: rf.ball, rect: [0, 0, 1, 1] }); // 리플레이는 옆에서 보는 중계 시점
    else if (g.state === 'over' && g.match.winner >= 0) {
      // 경기 끝: 이긴 마네킹이 진 사람 쪽에 엉덩이를 대고 흔들며 놀림 (비트에 맞춰)
      const wi = g.match.winner, side = wi === 0 ? 1 : -1, live = v.avatars[wi];
      app.heroT = (app.heroT || 0) + dt;
      const d = (app.dance ||= danceSetup(side, live ? live.hip : [0, 0.9, side * (TABLE.L / 2 + 0.65)]));
      if (app.heroT >= TWERK.start) sfx.grooveStart(TWERK.bpm);
      sfx.grooveTick();
      const gt = sfx.grooveTime();
      const tw = twerkJoints({ root: d.root, face: d.face, t: gt ?? app.heroT - TWERK.start, hand: (humans[wi] && humans[wi].hand) || 'R' });
      const w = danceWeight(app.heroT);
      scene3d.avatars[wi].update(blendJoints(live, tw.J, w));
      const lp = v.paddles[wi], bp2 = blendPaddle(lp, tw.paddle, w);
      scene3d.setPaddle(wi, bp2.p, bp2.q);
      // 가로: 카드가 왼쪽이라 마네킹은 오른쪽에 / 세로: 카드가 아래 절반이라 마네킹은 위쪽에
      const wide = innerWidth / innerHeight >= 1.25;
      const cam = wide ? { dist: TWERK.camDist, drop: 0.45, shift: 0.6 } : { dist: TWERK.camDist + 0.5, drop: 1.33, shift: 0 };
      views.push({ hero: { center: [d.root[0], 1.0, d.root[2]], angle: d.a0 + 0.3 * Math.sin(app.heroT * 0.35), lift: 0.25, ...cam }, rect: [0, 0, 1, 1] });
    } else if (cv) {
      // 컷인: 화면 하나로 (내 시점에서 공으로 다가갔다 돌아옴)
      const vi = app.local.includes(g.cine.who) ? g.cine.who : app.local[0];
      views.push({ ...viewOf(vi, [0, 0, 1, 1]), cine: cv });
    } else if (app.mode === 'local') views.push(viewOf(0, [0, 0, 0.5, 1]), viewOf(1, [0.5, 0, 0.5, 1]));
    else views.push(viewOf(app.mode === 'online' ? app.localIndex : 0, [0, 0, 1, 1]));
    if (g.state !== 'over') { app.heroT = 0; app.dance = null; sfx.grooveStop(); }
    checkMatchPoint(g);
    if (app.screen === 'hud') updateHud();
    $('#splitLine').hidden = app.mode !== 'local' || !!rf || !!cv || g.state === 'over';
  } else {
    sfx.grooveStop();
    app.dance = null;
    const t = now / 1000;
    idleView(t);
    views.push({ orbit: t, rect: [0, 0, 1, 1] });
  }
  scene3d.render(views, dt);
  scene3d.adapt(dt);
  window.__fingpong.frames = (window.__fingpong.frames || 0) + 1;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
