/* Чат: текст и картинки (drag-drop), реакции, меню, лайтбокс-галерея. */
import { state } from './state.js';
import { $, el, escapeHtml, toast } from './ui.js';

const REACTIONS = ['❤️', '🔥', '😢', '👻', '👍', '👎', '🤬', '🤯', '🎉', '💩', '🤮', '🐳', '🍌', '💅', '😌', '😈', '❤️‍🔥'];
let editingId = null, menuTargetId = null, lbIndex = 0;

export function initChat() {
  const form = $('#chat-form'), input = $('#chat-input');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim(); if (!text) return;
    if (editingId) { state.socket.emit('chat:edit', { id: editingId, text }); stopEditing(); }
    else state.socket.emit('chat:send', { text });
    input.value = '';
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && editingId) { stopEditing(); input.value = ''; } });

  initDragDrop();
  initLightbox();
  buildReactionBar();
  document.addEventListener('click', closeMenus);
  document.addEventListener('scroll', closeMenus, true);
}

/* ---------- Перетаскивание картинок ---------- */
function initDragDrop() {
  const ov = $('#drop-overlay');
  let depth = 0;
  const isFile = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!isFile(e) || !inRoom()) return; e.preventDefault(); depth++; ov.classList.add('show'); });
  window.addEventListener('dragover', (e) => { if (isFile(e) && inRoom()) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (!isFile(e)) return; depth = Math.max(0, depth - 1); if (depth === 0) ov.classList.remove('show'); });
  window.addEventListener('drop', (e) => {
    if (!inRoom()) return;
    if (isFile(e)) e.preventDefault();
    depth = 0; ov.classList.remove('show');
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) sendImage(file);
  });
}
const inRoom = () => $('#screen-room').classList.contains('active');

function sendImage(file) {
  const reader = new FileReader();
  reader.onload = () => resizeImage(reader.result, 1280, (dataUrl) => {
    if (dataUrl.length > 2300000) { toast('Картинка слишком большая', 'bad'); return; }
    state.socket.emit('chat:image', { src: dataUrl });
  });
  reader.readAsDataURL(file);
}
function resizeImage(src, maxDim, cb) {
  const img = new Image();
  img.onload = () => {
    let { width: w, height: h } = img;
    if (w > maxDim || h > maxDim) { const k = Math.min(maxDim / w, maxDim / h); w = Math.round(w * k); h = Math.round(h * k); }
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    cb(c.toDataURL('image/jpeg', 0.82));
  };
  img.onerror = () => toast('Не удалось прочитать картинку', 'bad');
  img.src = src;
}

/* ---------- Рендер ---------- */
export function renderAllMessages(messages) { const box = $('#chat-messages'); box.innerHTML = ''; (messages || []).forEach(addMessage); scrollChat(); }

export function addMessage(msg) {
  const box = $('#chat-messages');
  const mine = msg.authorId === state.self.id;
  const wrap = el('div', `msg ${mine ? 'mine' : ''}`);
  wrap.dataset.id = msg.id; wrap.dataset.type = msg.type || 'text';
  const body = msg.type === 'image'
    ? `<img class="msg-image" src="${msg.src}" alt="изображение" />`
    : `<div class="msg-text">${escapeHtml(msg.text)}</div>`;
  wrap.innerHTML = `
    <div class="msg-bubble">
      ${mine ? '' : `<div class="msg-author">${escapeHtml(msg.authorName)}</div>`}
      ${body}
      <div class="msg-meta">${time(msg.ts)}${msg.edited ? ' · изменено' : ''}</div>
    </div>
    <div class="msg-reactions"></div>`;
  if (msg.type === 'image') {
    const img = wrap.querySelector('.msg-image');
    img.addEventListener('click', () => openLightbox(img.src));
    img.addEventListener('load', scrollChat);
  }
  attachInteractions(wrap, msg);
  renderReactions(wrap, msg.reactions || []);
  box.appendChild(wrap);
  scrollChat();
}

function attachInteractions(wrap, msg) {
  wrap.querySelector('.msg-bubble').addEventListener('mouseenter', () => showReactionBar(wrap, msg.id));
  wrap.addEventListener('contextmenu', (e) => { if (msg.authorId !== state.self.id) return; e.preventDefault(); openMenu(e.clientX, e.clientY, msg.id, msg.type === 'image'); });
  let lp;
  wrap.addEventListener('touchstart', (e) => {
    lp = setTimeout(() => { const t = e.touches[0]; if (msg.authorId === state.self.id) openMenu(t.clientX, t.clientY, msg.id, msg.type === 'image'); else showReactionBar(wrap, msg.id, true); }, 460);
  }, { passive: true });
  wrap.addEventListener('touchend', () => clearTimeout(lp));
  wrap.addEventListener('touchmove', () => clearTimeout(lp));
}

export function editMessage(id, text) { const w = msgEl(id); if (!w) return; const t = w.querySelector('.msg-text'); if (t) t.textContent = text; const m = w.querySelector('.msg-meta'); if (m && !/изменено/.test(m.textContent)) m.textContent += ' · изменено'; }
export function deleteMessage(id) { const w = msgEl(id); if (!w) return; w.style.transition = 'opacity .2s, transform .2s'; w.style.opacity = '0'; w.style.transform = 'scale(.92)'; setTimeout(() => w.remove(), 200); }
export function updateReactions(id, reactions) { const w = msgEl(id); if (w) renderReactions(w, reactions); }

function renderReactions(wrap, reactions) {
  const box = wrap.querySelector('.msg-reactions'); box.innerHTML = '';
  const groups = {};
  reactions.forEach((r) => { (groups[r.emoji] = groups[r.emoji] || []).push(r.name); });
  Object.entries(groups).forEach(([emoji, names]) => {
    const byMe = reactions.some((r) => r.emoji === emoji && r.userId === state.self.id);
    const chip = el('div', `reaction ${byMe ? 'by-me' : ''}`, `${emoji}<span class="cnt">${names.length}</span>`);
    chip.addEventListener('click', (e) => { e.stopPropagation(); state.socket.emit('chat:react', { id: wrap.dataset.id, emoji }); });
    chip.addEventListener('mouseenter', () => showWho(chip, reactions));
    chip.addEventListener('mouseleave', hideWhoSoon);
    box.appendChild(chip);
  });
}
let whoTimer;
function showWho(anchor, reactions) {
  clearTimeout(whoTimer);
  const who = $('#reaction-who'); who.innerHTML = '';
  reactions.forEach((r) => who.appendChild(el('div', 'rw-row', `<span class="rw-emoji">${r.emoji}</span><span>${escapeHtml(r.name)}</span>`)));
  who.classList.add('open');
  const rect = anchor.getBoundingClientRect();
  who.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - who.offsetWidth - 8)) + 'px';
  who.style.top = Math.max(8, rect.top - who.offsetHeight - 6) + 'px';
  who.onmouseenter = () => clearTimeout(whoTimer); who.onmouseleave = hideWhoSoon;
}
function hideWhoSoon() { whoTimer = setTimeout(() => $('#reaction-who').classList.remove('open'), 220); }

function buildReactionBar() {
  const bar = $('#reaction-bar'); bar.innerHTML = '';
  REACTIONS.forEach((emoji) => { const b = el('button', '', emoji); b.addEventListener('click', (e) => { e.stopPropagation(); if (menuTargetId) state.socket.emit('chat:react', { id: menuTargetId, emoji }); closeMenus(); }); bar.appendChild(b); });
}
let hideBar;
function showReactionBar(wrap, id, force = false) {
  const bar = $('#reaction-bar'); menuTargetId = id;
  const rect = wrap.querySelector('.msg-bubble').getBoundingClientRect();
  bar.classList.add('open');
  const bw = bar.offsetWidth || 290;
  bar.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - bw - 10)) + 'px';
  bar.style.top = Math.max(8, rect.top - bar.offsetHeight - 6) + 'px';
  clearTimeout(hideBar);
  if (!force) { wrap.addEventListener('mouseleave', () => { hideBar = setTimeout(() => bar.classList.remove('open'), 250); }, { once: true }); bar.onmouseenter = () => clearTimeout(hideBar); bar.onmouseleave = () => bar.classList.remove('open'); }
}

function openMenu(x, y, id, isImage) {
  closeMenus(); menuTargetId = id;
  const menu = $('#msg-menu'); const editBtn = menu.querySelector('[data-action="edit"]'); editBtn.style.display = isImage ? 'none' : '';
  menu.classList.add('open');
  menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + 'px';
  editBtn.onclick = (e) => { e.stopPropagation(); startEditing(menuTargetId); closeMenus(); };
  menu.querySelector('[data-action="delete"]').onclick = (e) => { e.stopPropagation(); state.socket.emit('chat:delete', { id: menuTargetId }); closeMenus(); };
}
function startEditing(id) { const w = msgEl(id); if (!w) return; const t = w.querySelector('.msg-text'); if (!t) return; editingId = id; const i = $('#chat-input'); i.value = t.textContent; i.placeholder = 'Изменение… (Esc — отмена)'; i.focus(); }
function stopEditing() { editingId = null; $('#chat-input').placeholder = 'Сообщение…'; }
function closeMenus() { $('#msg-menu').classList.remove('open'); $('#reaction-bar').classList.remove('open'); }

/* ---------- Лайтбокс-галерея ---------- */
function allImages() { return [...document.querySelectorAll('#chat-messages .msg-image')].map((i) => i.src); }
function openLightbox(src) { const imgs = allImages(); lbIndex = Math.max(0, imgs.indexOf(src)); showLb(imgs); $('#lightbox').classList.add('open'); }
function showLb(imgs) {
  imgs = imgs || allImages();
  if (!imgs.length) { $('#lightbox').classList.remove('open'); return; }
  lbIndex = (lbIndex + imgs.length) % imgs.length;
  $('#lightbox-img').src = imgs[lbIndex];
  const many = imgs.length > 1;
  $('#lb-prev').style.display = many ? '' : 'none';
  $('#lb-next').style.display = many ? '' : 'none';
}
function initLightbox() {
  const lb = $('#lightbox');
  lb.addEventListener('click', (e) => { if (e.target === lb) lb.classList.remove('open'); });
  $('#lb-prev').addEventListener('click', (e) => { e.stopPropagation(); lbIndex--; showLb(); });
  $('#lb-next').addEventListener('click', (e) => { e.stopPropagation(); lbIndex++; showLb(); });
  $('#lb-download').addEventListener('click', (e) => { e.stopPropagation(); const a = document.createElement('a'); a.href = $('#lightbox-img').src; a.download = `vibe-${Date.now()}.jpg`; a.click(); });
  document.addEventListener('keydown', (e) => {
    if (!lb.classList.contains('open')) return;
    if (e.key === 'Escape') lb.classList.remove('open');
    else if (e.key === 'ArrowLeft') { lbIndex--; showLb(); }
    else if (e.key === 'ArrowRight') { lbIndex++; showLb(); }
  });
}

const msgEl = (id) => document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
function scrollChat() { const b = $('#chat-messages'); b.scrollTop = b.scrollHeight; }
function time(ts) { return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
