/* Точка входа: лобби, сокет, участники, камеры, мини-браузер, меню. */
import { state, applyAvatar, isPhoto, initial, isHost, isAdmin, amHost, amAdmin } from './state.js';
import { $, $all, el, escapeHtml, toast, showScreen, copy } from './ui.js';
import { loadPrefs, initSettings, buildAvatars, selectAvatar } from './settings.js';
import { initChat, renderAllMessages, addMessage, editMessage, deleteMessage, updateReactions } from './chat.js';
import { initPlayer, applyVideoSet, isFullscreen, setScreenStream, openSite, startCapture, stopCapture, captureActive, toUrl } from './player.js';
import * as rtc from './webrtc.js';
import { BACKEND_URL } from './config.js';

const speaking = new Set();
let rafPending = false, everJoined = false, joinedInfo = null;

init();

// Каждый шаг инициализации изолирован: сбой одного (например, нет элемента
// в разметке) не должен ломать остальное — особенно создание/вход в комнату.
function safe(fn, name) { try { fn(); } catch (e) { console.error('init:' + name, e); } }
function init() {
  safe(loadPrefs, 'prefs'); safe(initSettings, 'settings'); safe(initChat, 'chat'); safe(initPlayer, 'player');
  safe(setupLobby, 'lobby'); safe(setupRoomControls, 'controls');
  rtc.setRemoteChangeHandler(scheduleRender);
  rtc.setLocalSpeakingHandler((sp) => setSpeaking(state.self.id, sp));
  // Зрители показывают трансляцию админа; свой же захват себе не показываем (админ видит свой iframe).
  rtc.setScreenHandler((stream, peerId) => { if (peerId === state.self.id) return; setScreenStream(stream); });
  window.addEventListener('cast-ended', () => { rtc.stopScreenBroadcast(); stopCapture(); updateShareBtn(); });
  // Вернулись во вкладку/приложение — мгновенно восстанавливаем связь
  document.addEventListener('visibilitychange', () => { if (!document.hidden && everJoined && state.socket && !state.socket.connected) { try { state.socket.connect(); } catch {} } });
  window.addEventListener('online', () => { if (everJoined && state.socket && !state.socket.connected) { try { state.socket.connect(); } catch {} } });
  safe(maybeAutoRejoin, 'rejoin');
}

/* Сохранение сессии: после перезагрузки/сворачивания возвращаемся в ту же комнату */
function saveSession() { try { sessionStorage.setItem('vibe_session', JSON.stringify(joinedInfo)); } catch {} }
function clearSession() { try { sessionStorage.removeItem('vibe_session'); } catch {} }
function maybeAutoRejoin() {
  let saved = null; try { saved = JSON.parse(sessionStorage.getItem('vibe_session') || 'null'); } catch {}
  if (saved && saved.code && saved.name) {
    state.self.name = saved.name; if (saved.avatar) state.self.avatar = saved.avatar;
    connect(() => state.socket.emit('room:join', { code: saved.code, name: saved.name, avatar: saved.avatar }, onJoinAck));
  }
}

/* ====================== ЛОББИ ====================== */
function setupLobby() {
  const nameInput = $('#input-name'); nameInput.value = state.self.name || '';
  buildAvatars($('#avatar-presets'), (idx) => { state.self.avatar = String(idx); try { localStorage.setItem('avatar', state.self.avatar); } catch {} selectAvatar($('#avatar-presets'), idx); });
  selectAvatar($('#avatar-presets'), isPhoto(state.self.avatar) ? -1 : (parseInt(state.self.avatar, 10) || 0));
  const preCode = new URLSearchParams(location.search).get('room'); if (preCode) $('#input-code').value = preCode.toUpperCase();
  $('#btn-create').addEventListener('click', () => act('create'));
  $('#btn-join').addEventListener('click', () => act('join'));
  $('#input-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') act('join'); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(preCode ? 'join' : 'create'); });
}
function validName() { const name = $('#input-name').value.trim(); if (!name) { showLobbyError('Введите имя'); $('#input-name').focus(); return null; } state.self.name = name; try { localStorage.setItem('name', name); } catch {} return name; }
function showLobbyError(msg) { const e = $('#lobby-error'); e.className = 'lobby-error'; e.textContent = msg || ''; }
function showConnecting() { const e = $('#lobby-error'); e.className = 'lobby-error ok'; e.innerHTML = '<span class="spin"></span> Подключение к серверу…'; }
function backendError() { showLobbyError(BACKEND_URL ? `Не удаётся подключиться к серверу (${BACKEND_URL}).` : 'Нет сервера: запустите бэкенд (GITHUB-RENDER.md) и впишите адрес в config.js → BACKEND_URL.'); }

function act(kind) {
  const name = validName(); if (!name) return;
  if (kind === 'join') { const code = $('#input-code').value.trim().toUpperCase(); if (!code) { showLobbyError('Введите код комнаты'); return; } connect(() => state.socket.emit('room:join', { code, name, avatar: state.self.avatar }, onJoinAck)); }
  else connect(() => state.socket.emit('room:create', { name, avatar: state.self.avatar }, onJoinAck));
}

/* ====================== СОКЕТ ====================== */
let connecting = false;
function connect(then) {
  if (state.socket && state.socket.connected) { then(); return; }
  if (connecting) return;
  if (typeof io === 'undefined') { showLobbyError('Не загрузилась библиотека Socket.IO.'); return; }
  connecting = true; showConnecting();
  const opts = { transports: ['websocket', 'polling'], timeout: 9000, reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 800 };
  const s = BACKEND_URL ? io(BACKEND_URL, opts) : io(opts);
  state.socket = s;
  let ok = false;
  const fail = setTimeout(() => { if (!ok) { connecting = false; backendError(); } }, 9500);
  s.on('connect', () => {
    state.self.id = s.id;
    if (everJoined && joinedInfo) { s.emit('room:join', joinedInfo, onJoinAck); return; } // переподключение
    ok = true; connecting = false; clearTimeout(fail); showLobbyError(''); then();
  });
  s.on('connect_error', () => { if (!ok) { connecting = false; clearTimeout(fail); backendError(); } });

  s.on('participants:update', (d) => { state.room.hostId = d.hostId; state.room.participants = d.participants; renderParticipants(); renderTopbarRoles(); });
  s.on('chat:new', onChatNew);
  s.on('chat:edited', ({ id, text }) => editMessage(id, text));
  s.on('chat:deleted', ({ id }) => deleteMessage(id));
  s.on('chat:reaction', ({ id, reactions }) => updateReactions(id, reactions));
  s.on('video:set', applyVideoSet);
  s.on('room:code-changed', ({ code }) => { state.room.code = code; if (joinedInfo) joinedInfo.code = code; $('#room-code-value').textContent = code; toast('Код комнаты обновлён', 'good'); });
  s.on('speaking', ({ id, speaking: sp }) => setSpeaking(id, sp));
  s.on('rtc:signal', ({ fromId, data }) => rtc.handleSignal(fromId, data));
  s.on('rtc:peer-left', ({ id }) => { rtc.removePeer(id); speaking.delete(id); });
  s.on('kicked', ({ reason }) => { clearSession(); everJoined = false; joinedInfo = null; leaveToLobby(reason || 'Вы покинули комнату'); });
  s.on('disconnect', () => { if (everJoined) toast('Связь прервалась, переподключаемся…', 'bad'); });
}

function onJoinAck(res) {
  if (!res || !res.ok) { clearSession(); if (everJoined) { everJoined = false; joinedInfo = null; leaveToLobby(res?.error || 'Комната недоступна'); } else showLobbyError(res?.error || 'Не удалось войти'); return; }
  connecting = false; state.self.id = state.socket.id;
  Object.assign(state.room, { code: res.state.code, hostId: res.state.hostId, participants: res.state.participants, video: res.state.video, messages: res.state.messages || [] });
  everJoined = true; joinedInfo = { code: state.room.code, name: state.self.name, avatar: state.self.avatar }; saveSession();
  showLobbyError('');
  enterRoom();
  if (res.peers && res.peers.length) res.peers.forEach((id) => rtc.ensurePeer(id));
}
function enterRoom() {
  showScreen('screen-room'); document.body.setAttribute('data-mobile-view', 'stage');
  $('#room-code-value').textContent = state.room.code;
  renderParticipants(); renderTopbarRoles(); renderAllMessages(state.room.messages || []);
  if (state.room.video && state.room.video.url) applyVideoSet(state.room.video);
}

/* ====================== УЧАСТНИКИ / КАМЕРЫ ====================== */
function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; renderParticipants(); }); }
const streamFor = (p) => (p.id === state.self.id ? rtc.localUserStream() : rtc.remoteStreams.get(p.id));
const hasVideo = (s) => !!(s && s.getVideoTracks && s.getVideoTracks().length && s.getVideoTracks().some((t) => t.readyState === 'live'));

function renderParticipants() {
  const list = $('#people-list'); if (!list) return;
  list.innerHTML = ''; $('#people-count').textContent = state.room.participants.length;
  const extra = $('#extra-cams'); extra.innerHTML = ''; let inlineCams = 0;
  state.room.participants.forEach((p) => {
    const withCam = p.cam && hasVideo(streamFor(p)); const inline = withCam && inlineCams < 2; if (inline) inlineCams++;
    list.appendChild(personRow(p, inline ? 'cam' : ''));
    if (withCam && !inline) extra.appendChild(camTile(p, 'ec-tile'));
  });
  extra.hidden = extra.children.length === 0; renderFsPeople();
}
function badges(p) {
  let h = '';
  if (isHost(p.id)) h += '<span class="badge-admin">Админ</span>';
  if (p.tag) h += `<span class="badge-tag">${escapeHtml(p.tag)}</span>`;
  return h;
}
function personRow(p, camMode) {
  const row = el('div', 'person'); row.dataset.id = p.id; const me = p.id === state.self.id;
  const av = el('div', `p-avatar ${speaking.has(p.id) ? 'speaking' : ''}`); av.dataset.id = p.id; applyAvatar(av, p.avatar); if (!isPhoto(p.avatar)) av.textContent = initial(p.name);
  const main = el('div', 'p-main'); const line = el('div', 'p-line');
  line.innerHTML = `<span class="p-name-txt">${escapeHtml(p.name)}</span>${me ? '<span class="you">(вы)</span>' : ''}${badges(p)}${micStatus(p.mic)}${p.muted ? deafIc() : ''}`;
  main.appendChild(line); if (camMode === 'cam') main.appendChild(camTile(p, 'p-cam', true));
  row.appendChild(av); row.appendChild(main);
  if (!me) {
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); openPersonMenu(e.clientX, e.clientY, p); });
    let lp; row.addEventListener('touchstart', (e) => { const t = e.touches[0]; lp = setTimeout(() => openPersonMenu(t.clientX, t.clientY, p), 460); }, { passive: true }); row.addEventListener('touchend', () => clearTimeout(lp)); row.addEventListener('touchmove', () => clearTimeout(lp));
  }
  return row;
}
function camTile(p, cls, noName) {
  const me = p.id === state.self.id; const tile = el('div', `${cls} ${me ? 'self' : ''} ${speaking.has(p.id) ? 'speaking' : ''}`); tile.dataset.id = p.id;
  const v = document.createElement('video'); v.autoplay = true; v.playsInline = true; v.muted = true; v.srcObject = streamFor(p); tile.appendChild(v);
  if (!noName) tile.appendChild(el('div', 'pc-name', escapeHtml(p.name) + (me ? ' (вы)' : ''))); return tile;
}
function renderFsPeople() {
  const box = $('#fs-people'); if (!box) return; box.innerHTML = '';
  const anyCam = state.room.participants.some((p) => p.cam && hasVideo(streamFor(p))); box.classList.toggle('tall', anyCam);
  state.room.participants.forEach((p) => {
    const me = p.id === state.self.id; const cam = p.cam && hasVideo(streamFor(p));
    const wrap = el('div', 'fs-person'); const ava = el('div', `fs-ava ${cam ? 'cam' : ''} ${me ? 'self' : ''} ${speaking.has(p.id) ? 'speaking' : ''}`); ava.dataset.id = p.id;
    if (cam) { const v = document.createElement('video'); v.autoplay = true; v.playsInline = true; v.muted = true; v.srcObject = streamFor(p); ava.appendChild(v); }
    else { applyAvatar(ava, p.avatar); if (!isPhoto(p.avatar)) ava.textContent = initial(p.name); }
    wrap.appendChild(ava); wrap.appendChild(el('div', 'fs-name', escapeHtml(p.name))); box.appendChild(wrap);
  });
}
function setSpeaking(id, sp) {
  if (sp) speaking.add(id); else speaking.delete(id);
  $all(`[data-id="${CSS.escape(id)}"]`).forEach((n) => { if (['p-avatar', 'p-cam', 'ec-tile', 'fs-ava'].some((c) => n.classList.contains(c))) n.classList.toggle('speaking', sp); });
}
function micStatus(on) { return on ? `<svg viewBox="0 0 24 24" class="ic st-ic mic-on"><path d="M12 14a3 3 0 003-3V6a3 3 0 00-6 0v5a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.9V21h2v-3.1A7 7 0 0019 11z"/></svg>` : `<svg viewBox="0 0 24 24" class="ic st-ic mic-off"><path d="M15 11V6a3 3 0 00-5.9-.8L15 11zM5 11H7a5 5 0 007.1 4.5l1.5 1.5A7 7 0 0113 17.9V21h-2v-3.1A7 7 0 015 11zM3 4l17 17-1.3 1.3L3 5.3z"/></svg>`; }
function deafIc() { return `<svg viewBox="0 0 24 24" class="ic st-ic deaf"><path d="M12 3a7 7 0 00-7 7v5a3 3 0 003 3h1v-7H7v-1a5 5 0 0110 0v1h-2v7h1a3 3 0 003-3v-5a7 7 0 00-7-7zM3 3l18 18-1.3 1.3L1.7 4.3z"/></svg>`; }

/* ====================== КОНТЕКСТНОЕ МЕНЮ УЧАСТНИКА ====================== */
function openPersonMenu(x, y, p) {
  closePersonMenu(); const menu = $('#person-menu'); menu.innerHTML = '';
  const head = el('div', 'pm-head'); const ava = el('div', 'pm-ava'); applyAvatar(ava, p.avatar); if (!isPhoto(p.avatar)) ava.textContent = initial(p.name); head.appendChild(ava); head.appendChild(el('div', 'pm-name', escapeHtml(p.name))); menu.appendChild(head);
  if (amAdmin() && !isHost(p.id)) { menu.appendChild(menuBtn('✕ Исключить', () => { if (confirm(`Исключить ${p.name}?`)) state.socket.emit('admin:kick', { targetId: p.id }); }, true)); menu.appendChild(el('div', 'menu-sep')); }
  const cur = Math.round(rtc.getPeerVolume(p.id) * 100); const row = el('div', 'vol-row');
  row.innerHTML = `<label>Громкость <span class="vv">${cur}%</span></label><input type="range" min="0" max="200" step="5" value="${cur}" />`;
  const range = row.querySelector('input'); range.addEventListener('input', () => { rtc.setPeerVolume(p.id, range.value / 100); row.querySelector('.vv').textContent = range.value + '%'; }); range.addEventListener('click', (e) => e.stopPropagation()); menu.appendChild(row);
  menu.classList.add('open'); menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 8) + 'px'; menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + 'px';
}
function menuBtn(label, onClick, danger) { const b = el('button', danger ? 'danger' : '', escapeHtml(label)); b.onclick = (e) => { e.stopPropagation(); onClick(); closePersonMenu(); }; return b; }
function closePersonMenu() { $('#person-menu').classList.remove('open'); }
document.addEventListener('click', (e) => { if (!e.target.closest('#person-menu')) closePersonMenu(); });
document.addEventListener('scroll', closePersonMenu, true);

/* ====================== РОЛИ ====================== */
function renderTopbarRoles() {
  document.body.classList.toggle('not-admin', !amAdmin());
  let btn = $('#btn-edit-code');
  if (amAdmin()) { if (!btn) { btn = el('button', 'icon-btn'); btn.id = 'btn-edit-code'; btn.title = 'Изменить код'; btn.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7a1 1 0 000-1.4l-2.3-2.3a1 1 0 00-1.4 0l-1.8 1.8 3.75 3.75L20.7 7z"/></svg>'; btn.onclick = changeCode; const head = $('.side-head'); head.insertBefore(btn, head.querySelector('#btn-settings')); } }
  else if (btn) btn.remove();
}
function changeCode() { const next = prompt('Новый код комнаты (буквы и цифры):', state.room.code); if (!next) return; state.socket.emit('admin:setCode', { code: next }, (res) => { if (!res || !res.ok) toast(res?.error || 'Не удалось сменить код', 'bad'); }); }

/* ====================== ЧАТ ====================== */
function onChatNew(msg) {
  addMessage(msg); if (msg.authorId === state.self.id) return;
  if (isFullscreen()) showFsMsg(msg);
  if (window.matchMedia('(max-width: 820px)').matches && document.body.getAttribute('data-mobile-view') !== 'chat') $('#chat-badge').hidden = false;
}
let fsMsgTimer;
function showFsMsg(msg) { const n = $('#fs-msg'); n.innerHTML = `<div class="fm-author">${escapeHtml(msg.authorName)}</div><div class="fm-text">${msg.type === 'image' ? '📷 изображение' : escapeHtml(msg.text)}</div>`; n.classList.add('show'); clearTimeout(fsMsgTimer); fsMsgTimer = setTimeout(() => n.classList.remove('show'), 4500); }

/* ====================== УПРАВЛЕНИЕ ====================== */
function setupRoomControls() {
  $('#room-code-chip').addEventListener('click', async () => { if (await copy(state.room.code)) toast('Код скопирован', 'good'); });
  $('#btn-copy-link').addEventListener('click', async () => { const link = `${location.origin}/?room=${encodeURIComponent(state.room.code)}`; if (await copy(link)) toast('Ссылка скопирована', 'good'); });
  $('#btn-leave').addEventListener('click', () => { clearSession(); everJoined = false; joinedInfo = null; if (state.socket) state.socket.emit('room:leave'); leaveToLobby('Вы вышли из комнаты'); });
  $('#btn-mic').addEventListener('click', toggleMic); $('#btn-cam').addEventListener('click', toggleCam); $('#btn-deafen').addEventListener('click', toggleDeafen);
  $('#fs-mic').addEventListener('click', toggleMic); $('#fs-cam').addEventListener('click', toggleCam); $('#fs-deafen').addEventListener('click', toggleDeafen);
  $('#btn-share').addEventListener('click', toggleShare);
  $('#url-form').addEventListener('submit', async (e) => {
    e.preventDefault(); if (!amAdmin()) return;
    const url = toUrl($('#url-input').value); if (!url) return;
    openSite(url);
    if (!rtc.isSharing()) { const st = await startCapture(); if (st) rtc.startScreenBroadcast(st); }
    updateShareBtn();
  });
  document.addEventListener('keydown', (e) => { if (!$('#screen-room').classList.contains('active')) return; const tag = document.activeElement?.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA') return; if (['v', 'V', 'м', 'М'].includes(e.key)) { e.preventDefault(); toggleMic(); } });
  $all('.mnav-btn').forEach((b) => b.addEventListener('click', () => { const view = b.dataset.view; document.body.setAttribute('data-mobile-view', view); $all('.mnav-btn').forEach((x) => x.classList.toggle('active', x === b)); if (view === 'chat') $('#chat-badge').hidden = true; }));
}
async function toggleMic() { const st = await rtc.toggleMic(); setBtns(['#btn-mic', '#fs-mic'], st.mic); }
async function toggleCam() { const st = await rtc.toggleCam(); setBtns(['#btn-cam', '#fs-cam'], st.cam); }
function toggleDeafen() { rtc.resumeAudio(); const on = rtc.setDeafened(!rtc.isDeafened()); $('#btn-deafen').classList.toggle('active', on); $('#fs-deafen').classList.toggle('active', on); }
async function toggleShare() { if (!amAdmin()) return; if (rtc.isSharing()) { rtc.stopScreenBroadcast(); stopCapture(); } else { const st = await startCapture(); if (st) rtc.startScreenBroadcast(st); } updateShareBtn(); }
function updateShareBtn() { const on = rtc.isSharing(); const b = $('#btn-share'); if (!b) return; b.textContent = on ? 'Остановить' : 'Транслировать'; b.classList.toggle('btn-primary', on); b.classList.toggle('btn-ghost', !on); }
function setBtns(sels, on) { sels.forEach((s) => animBtn($(s), on)); }
function animBtn(btn, on) { if (!btn) return; btn.classList.toggle('on', on); btn.classList.toggle('off', !on); btn.classList.remove('anim'); void btn.offsetWidth; btn.classList.add('anim'); }

function leaveToLobby(msg) {
  rtc.closeAll(); state.room = { code: '', hostId: null, admins: [], participants: [], video: null, messages: [] }; speaking.clear();
  setBtns(['#btn-mic', '#fs-mic'], false); setBtns(['#btn-cam', '#fs-cam'], false);
  $('#btn-deafen').classList.remove('active'); $('#fs-deafen').classList.remove('active');
  rtc.stopScreenBroadcast(); stopCapture(); setScreenStream(null); updateShareBtn();
  document.body.classList.remove('not-admin'); showScreen('screen-lobby'); if (msg) toast(msg, ''); history.replaceState(null, '', location.pathname);
}
