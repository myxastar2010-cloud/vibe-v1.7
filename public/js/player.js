/* Интерактивный браузер.
   Админ: iframe-браузер (открывает ссылки, листает) + захват его области (Region
   Capture) и трансляция всем. Зритель: только видео-окно с трансляцией админа. */
import { state, amAdmin } from './state.js';
import { $, toast } from './ui.js';

let capStream = null; // локальный захват (только у админа)

export function initPlayer() {
  $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
  initOverlay();
}

function normalize(u) { if (!u) return ''; return /^https?:\/\//i.test(u) ? u : 'https://' + u; }
export function toUrl(raw) { return normalize(String(raw || '').trim()); }

/* ---------- Браузер админа (iframe) ---------- */
export function openSite(url) {
  const mount = $('#player-mount');
  mount.innerHTML = '';
  $('#screen-video').style.display = 'none';
  const f = document.createElement('iframe');
  f.src = url; f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-read; clipboard-write'; f.allowFullscreen = true; f.referrerPolicy = 'no-referrer';
  mount.appendChild(f);
  $('#viewport').classList.add('has-content');
  $('#browser-lock').hidden = true;
}

/* ---------- Захват области браузера (Region Capture) ---------- */
export async function startCapture() {
  try {
    capStream = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 1920 } }, audio: true });
  } catch { toast('Трансляция отменена', ''); return null; }
  const vt = capStream.getVideoTracks()[0];
  // Обрезаем поток ровно до области мини-браузера (Chrome/Edge). Иначе — вся вкладка.
  try {
    if (self.CropTarget && typeof vt.cropTo === 'function') {
      const target = await self.CropTarget.fromElement($('#player-mount'));
      await vt.cropTo(target);
    } else {
      toast('Браузер не поддерживает обрезку — видна вся вкладка. Лучше Chrome/Edge.', '');
    }
  } catch {}
  vt.addEventListener('ended', () => window.dispatchEvent(new Event('cast-ended')));
  return capStream;
}
export function stopCapture() { if (capStream) capStream.getTracks().forEach((t) => { try { t.stop(); } catch {} }); capStream = null; }
export function captureActive() { return !!capStream; }

/* ---------- Применение состояния от сервера ---------- */
export function applyVideoSet(video) {
  state.room.video = video;
  const sv = $('#screen-video'); const mount = $('#player-mount'); const vp = $('#viewport');
  if (video && video.kind === 'screen') {
    vp.classList.add('has-content');
    if (amAdmin()) { sv.style.display = 'none'; } // админ видит свой iframe
    else { mount.innerHTML = ''; sv.style.display = 'block'; $('#browser-lock').hidden = true; } // зритель — видео-окно
  } else {
    mount.innerHTML = ''; sv.srcObject = null; sv.style.display = 'none'; vp.classList.remove('has-content');
  }
}

/* ---------- Просмотр трансляции (у зрителей) ---------- */
export function setScreenStream(stream) {
  const sv = $('#screen-video');
  if (!stream) { sv.srcObject = null; sv.style.display = 'none'; return; }
  if (sv.srcObject !== stream) sv.srcObject = stream;
  sv.muted = false; sv.style.display = 'block';
  $('#viewport').classList.add('has-content');
  sv.play().catch(() => {});
}

/* ---------- Полный экран + панель ---------- */
function toggleFullscreen() { const vp = $('#viewport'); if (!document.fullscreenElement) { vp.requestFullscreen?.().catch(() => {}); vp.classList.add('fs'); armCatch(); revealPanel(); } else { document.exitFullscreen?.(); exitFs(); } }
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) exitFs(); else { $('#viewport').classList.add('fs'); armCatch(); revealPanel(); } });
function exitFs() { const vp = $('#viewport'); vp.classList.remove('fs', 'idle'); $('#fs-panel').classList.remove('show'); }
export function isFullscreen() { return $('#viewport').classList.contains('fs'); }

let idleTimer;
function armCatch() { const c = $('#fs-catch'); if (c) c.style.pointerEvents = 'auto'; }
function revealPanel() {
  const vp = $('#viewport'); if (!vp.classList.contains('fs')) return;
  vp.classList.remove('idle'); $('#fs-panel').classList.add('show');
  const c = $('#fs-catch'); if (c) c.style.pointerEvents = 'none';
  clearTimeout(idleTimer); idleTimer = setTimeout(() => { vp.classList.add('idle'); $('#fs-panel').classList.remove('show'); armCatch(); }, 5000);
}
function initOverlay() {
  const c = $('#fs-catch');
  if (c) { c.addEventListener('pointermove', revealPanel); c.addEventListener('pointerdown', revealPanel); c.addEventListener('touchstart', revealPanel, { passive: true }); }
  document.addEventListener('pointermove', () => { if (isFullscreen() && $('#fs-panel').classList.contains('show')) revealPanel(); }, { passive: true });
  const bl = $('#browser-lock'); if (bl) bl.addEventListener('pointermove', revealPanel, { passive: true });
}
