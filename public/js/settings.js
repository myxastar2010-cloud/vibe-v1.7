/* Настройки: имя, аватар (градиент/фото), устройства, тема, особый тег. */
import { state, AVATARS, THEMES, applyAvatar, isPhoto, isVeronisa } from './state.js';
import { $, el, openModal, closeModal, toast } from './ui.js';

const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

export function loadPrefs() {
  document.documentElement.setAttribute('data-theme', LS.get('theme', 'aurora'));
  state.self.name = LS.get('name', '');
  state.self.avatar = LS.get('avatar', '0');
}

export function initSettings() {
  $('#btn-settings').addEventListener('click', openSettings);
  document.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => closeModal('settings-modal')));
  $('#settings-modal').addEventListener('click', (e) => { if (e.target.id === 'settings-modal') closeModal('settings-modal'); });

  buildAvatars($('#set-avatars'), (idx) => setAvatar(String(idx)));
  buildThemes();

  $('#set-name').addEventListener('input', (e) => {
    const v = e.target.value.trim().slice(0, 24);
    state.self.name = v; LS.set('name', v);
    if (state.socket) state.socket.emit('profile:update', { name: v });
    updateTagSection();
  });
  $('#set-mic').addEventListener('change', (e) => LS.set('micId', e.target.value));
  $('#set-cam').addEventListener('change', (e) => LS.set('camId', e.target.value));
  $('#btn-upload-photo').addEventListener('click', () => $('#photo-input').click());
  $('#photo-input').addEventListener('change', onPhotoChosen);
  $('#btn-remove-photo').addEventListener('click', () => setAvatar('0'));

  $('#set-tag').addEventListener('input', (e) => {
    const v = e.target.value.replace(/\s+/g, ' ').slice(0, 14);
    e.target.value = v; LS.set('tag', v);
    if (state.socket) state.socket.emit('profile:update', { tag: v });
  });
}

function setAvatar(avatar) { state.self.avatar = avatar; LS.set('avatar', avatar); if (state.socket) state.socket.emit('profile:update', { avatar }); refreshAvatarUI(); }
function refreshAvatarUI() {
  const idx = isPhoto(state.self.avatar) ? -1 : (parseInt(state.self.avatar, 10) || 0);
  const presets = $('#set-avatars'); if (presets) selectAvatar(presets, idx);
  const lobby = $('#avatar-presets'); if (lobby) selectAvatar(lobby, idx);
  const prev = $('#set-photo-preview'); if (prev) applyAvatar(prev, state.self.avatar);
  const rm = $('#btn-remove-photo'); if (rm) rm.hidden = !isPhoto(state.self.avatar);
}
function updateTagSection() {
  const sec = $('#tag-section'); if (!sec) return;
  sec.hidden = !isVeronisa(state.self.name);
  if (!sec.hidden) $('#set-tag').value = LS.get('tag', '');
}

function onPhotoChosen(e) {
  const file = e.target.files && e.target.files[0]; e.target.value = '';
  if (!file) return; if (!file.type.startsWith('image/')) { toast('Это не изображение', 'bad'); return; }
  const reader = new FileReader();
  reader.onload = () => resizeToDataUrl(reader.result, 160, (dataUrl) => { if (dataUrl.length > 280000) { toast('Фото слишком большое', 'bad'); return; } setAvatar(dataUrl); toast('Аватар обновлён', 'good'); });
  reader.readAsDataURL(file);
}
function resizeToDataUrl(src, size, cb) {
  const img = new Image();
  img.onload = () => { const c = document.createElement('canvas'); c.width = size; c.height = size; const ctx = c.getContext('2d'); const side = Math.min(img.width, img.height); ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size); cb(c.toDataURL('image/jpeg', 0.78)); };
  img.onerror = () => toast('Не удалось прочитать фото', 'bad'); img.src = src;
}

function openSettings() { $('#set-name').value = state.self.name; refreshAvatarUI(); updateTagSection(); selectTheme(document.documentElement.getAttribute('data-theme')); populateDevices(); openModal('settings-modal'); }

export function buildAvatars(container, onPick) {
  container.innerHTML = '';
  AVATARS.forEach((grad, i) => { const chip = el('div', 'avatar-chip'); chip.style.background = grad; chip.dataset.idx = i; chip.addEventListener('click', () => onPick(i)); container.appendChild(chip); });
}
export function selectAvatar(container, idx) { [...container.children].forEach((c) => c.classList.toggle('selected', +c.dataset.idx === idx)); }

function buildThemes() {
  const picker = $('#theme-picker'); picker.innerHTML = '';
  THEMES.forEach((t) => { const sw = el('div', 'theme-swatch', `<span>${t.name}</span>`); sw.style.background = t.sw; sw.dataset.id = t.id; sw.addEventListener('click', () => { document.documentElement.setAttribute('data-theme', t.id); LS.set('theme', t.id); selectTheme(t.id); }); picker.appendChild(sw); });
}
function selectTheme(id) { const p = $('#theme-picker'); if (p) [...p.children].forEach((c) => c.classList.toggle('selected', c.dataset.id === id)); }

async function populateDevices() {
  try { const d = await navigator.mediaDevices.enumerateDevices(); fill($('#set-mic'), d.filter((x) => x.kind === 'audioinput'), LS.get('micId', ''), 'Микрофон'); fill($('#set-cam'), d.filter((x) => x.kind === 'videoinput'), LS.get('camId', ''), 'Камера'); } catch {}
}
function fill(sel, devices, current, label) {
  sel.innerHTML = '';
  if (!devices.length) { sel.appendChild(el('option', '', 'Доступ появится после разрешения')); return; }
  devices.forEach((d, i) => { const o = el('option', '', d.label || `${label} ${i + 1}`); o.value = d.deviceId; if (d.deviceId === current) o.selected = true; sel.appendChild(o); });
}
