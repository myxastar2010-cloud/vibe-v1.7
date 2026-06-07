/**
 * Vibe — сервер совместного просмотра.
 * Комнаты, единственный админ (хост), чат (текст+картинки), синхрон видео/сайта,
 * WebRTC-сигналинг (голос/камера). Пасхалка-тег для «Веронися».
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { customAlphabet } = require('nanoid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 3e6 });

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const genCode = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);
const rooms = new Map();

function makeRoom(code) {
  return {
    code, hostId: null, order: [], participants: new Map(),
    messages: [], video: { url: '', kind: 'none', playing: false, time: 0, rate: 1, sharerId: null, updatedAt: Date.now() },
    seq: 0,
  };
}
const publicParticipant = (p) => ({ id: p.id, name: p.name, avatar: p.avatar, mic: p.mic, cam: p.cam, muted: p.muted, tag: p.tag });
const roomState = (room) => ({
  code: room.code, hostId: room.hostId,
  participants: room.order.map((id) => room.participants.get(id)).filter(Boolean).map(publicParticipant),
  messages: room.messages, video: room.video,
});
function broadcastParticipants(room) {
  io.to(room.code).emit('participants:update', {
    hostId: room.hostId,
    participants: room.order.map((id) => room.participants.get(id)).filter(Boolean).map(publicParticipant),
  });
}
const isAdmin = (room, id) => room && room.hostId === id; // единственный админ — хост
const sanitizeName = (n) => (String(n || 'Гость').trim().slice(0, 24) || 'Гость');
const sanitizeAvatar = (a) => String(a ?? '0').slice(0, 300000);
const isVeronisa = (name) => String(name || '').trim().toLowerCase().includes('веронися');
const sanitizeTag = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 14);

io.on('connection', (socket) => {
  socket.data.roomCode = null;
  const currentRoom = () => (socket.data.roomCode ? rooms.get(socket.data.roomCode) : null);

  function leaveRoom() {
    const room = currentRoom();
    if (!room) return;
    const wasHost = room.hostId === socket.id;
    const wasSharer = room.video.kind === 'screen' && room.video.sharerId === socket.id;
    room.participants.delete(socket.id);
    room.order = room.order.filter((id) => id !== socket.id);
    socket.leave(room.code);
    socket.data.roomCode = null;
    socket.to(room.code).emit('rtc:peer-left', { id: socket.id });
    if (room.participants.size === 0) { rooms.delete(room.code); return; }
    if (wasSharer) { room.video = { url: '', kind: 'none', playing: false, time: 0, rate: 1, sharerId: null, updatedAt: Date.now() }; io.to(room.code).emit('video:set', room.video); }
    if (wasHost) room.hostId = room.order[0] || null; // админом станет следующий
    broadcastParticipants(room);
  }

  function joinPayload(name, avatar) {
    const tag = isVeronisa(name) ? 'Веронися 💜' : '';
    return { id: socket.id, name: sanitizeName(name), avatar: sanitizeAvatar(avatar), mic: false, cam: false, muted: false, tag };
  }

  socket.on('room:create', ({ name, avatar } = {}, ack) => {
    leaveRoom();
    let code = genCode(); while (rooms.has(code)) code = genCode();
    const room = makeRoom(code); rooms.set(code, room);
    const p = joinPayload(name, avatar);
    room.participants.set(socket.id, p); room.order.push(socket.id); room.hostId = socket.id;
    socket.join(code); socket.data.roomCode = code;
    if (typeof ack === 'function') ack({ ok: true, self: publicParticipant(p), state: roomState(room) });
    broadcastParticipants(room);
  });

  socket.on('room:join', ({ code, name, avatar } = {}, ack) => {
    const key = String(code || '').trim().toUpperCase();
    const room = rooms.get(key);
    if (!room) { if (typeof ack === 'function') ack({ ok: false, error: 'Комната не найдена' }); return; }
    leaveRoom();
    const p = joinPayload(name, avatar);
    room.participants.set(socket.id, p); room.order.push(socket.id);
    if (!room.hostId) room.hostId = socket.id;
    socket.join(room.code); socket.data.roomCode = room.code;
    const peers = room.order.filter((id) => id !== socket.id);
    if (typeof ack === 'function') ack({ ok: true, self: publicParticipant(p), state: roomState(room), peers });
    broadcastParticipants(room);
  });

  // ---------- ЧАТ ----------
  function newMsg(extra) {
    const r = currentRoom(); const a = r.participants.get(socket.id);
    return Object.assign({ id: `${r.code}-${++r.seq}`, authorId: socket.id, authorName: a?.name || 'Гость', avatar: a?.avatar || '0', ts: Date.now(), edited: false, reactions: [] }, extra);
  }
  socket.on('chat:send', ({ text } = {}) => {
    const room = currentRoom(); if (!room) return;
    const clean = String(text || '').slice(0, 2000).trim(); if (!clean) return;
    const msg = newMsg({ type: 'text', text: clean });
    room.messages.push(msg); if (room.messages.length > 200) room.messages.shift();
    io.to(room.code).emit('chat:new', msg);
  });
  socket.on('chat:image', ({ src } = {}) => {
    const room = currentRoom(); if (!room) return;
    const s = String(src || ''); if (!s.startsWith('data:image/') || s.length > 2400000) return;
    const msg = newMsg({ type: 'image', src: s });
    room.messages.push(msg); if (room.messages.length > 200) room.messages.shift();
    io.to(room.code).emit('chat:new', msg);
  });
  socket.on('chat:edit', ({ id, text } = {}) => {
    const room = currentRoom(); if (!room) return;
    const msg = room.messages.find((m) => m.id === id);
    if (!msg || msg.authorId !== socket.id || msg.type === 'image') return;
    const clean = String(text || '').slice(0, 2000).trim(); if (!clean) return;
    msg.text = clean; msg.edited = true; io.to(room.code).emit('chat:edited', { id, text: clean });
  });
  socket.on('chat:delete', ({ id } = {}) => {
    const room = currentRoom(); if (!room) return;
    const idx = room.messages.findIndex((m) => m.id === id); if (idx === -1) return;
    const msg = room.messages[idx];
    if (msg.authorId !== socket.id && !isAdmin(room, socket.id)) return;
    room.messages.splice(idx, 1); io.to(room.code).emit('chat:deleted', { id });
  });
  socket.on('chat:react', ({ id, emoji } = {}) => {
    const room = currentRoom(); if (!room) return;
    const msg = room.messages.find((m) => m.id === id); if (!msg) return;
    const e = String(emoji || '').slice(0, 12); if (!e) return;
    const name = room.participants.get(socket.id)?.name || 'Гость';
    const ex = msg.reactions.find((r) => r.userId === socket.id);
    if (ex && ex.emoji === e) msg.reactions = msg.reactions.filter((r) => r.userId !== socket.id);
    else if (ex) { ex.emoji = e; ex.name = name; }
    else msg.reactions.push({ userId: socket.id, name, emoji: e });
    io.to(room.code).emit('chat:reaction', { id, reactions: msg.reactions });
  });

  // ---------- АДМИН (только хост) ----------
  socket.on('admin:kick', ({ targetId } = {}) => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id) || targetId === room.hostId) return;
    const t = io.sockets.sockets.get(targetId); if (t) t.emit('kicked', { reason: 'Вас исключили из комнаты' });
    room.participants.delete(targetId); room.order = room.order.filter((id) => id !== targetId);
    if (t) { t.leave(room.code); t.data.roomCode = null; }
    socket.to(room.code).emit('rtc:peer-left', { id: targetId }); broadcastParticipants(room);
  });
  socket.on('admin:setCode', ({ code } = {}, ack) => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id)) return;
    const next = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    if (!next || rooms.has(next)) { if (typeof ack === 'function') ack({ ok: false, error: 'Код занят' }); return; }
    rooms.delete(room.code); const old = room.code; room.code = next; rooms.set(next, room);
    for (const id of room.order) { const s = io.sockets.sockets.get(id); if (s) { s.leave(old); s.join(next); s.data.roomCode = next; } }
    io.to(next).emit('room:code-changed', { code: next });
    if (typeof ack === 'function') ack({ ok: true, code: next });
  });

  // ---------- МИНИ-БРАУЗЕР / ВИДЕО ----------
  socket.on('video:set', ({ url, kind } = {}) => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id)) return;
    room.video = { url: String(url || '').slice(0, 2000), kind: kind || 'site', playing: false, time: 0, rate: 1, sharerId: null, updatedAt: Date.now() };
    io.to(room.code).emit('video:set', room.video);
  });
  socket.on('video:state', ({ playing, time, rate } = {}) => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id)) return;
    room.video.playing = !!playing; room.video.time = Number(time) || 0; room.video.rate = Number(rate) || 1; room.video.updatedAt = Date.now();
    socket.to(room.code).emit('video:state', room.video);
  });

  // ---------- ТРАНСЛЯЦИЯ ЭКРАНА (флаг; поток идёт по WebRTC) ----------
  socket.on('screen:start', () => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id)) return;
    room.video = { url: '', kind: 'screen', playing: false, time: 0, rate: 1, sharerId: socket.id, updatedAt: Date.now() };
    io.to(room.code).emit('video:set', room.video);
  });
  socket.on('screen:stop', () => {
    const room = currentRoom(); if (!room || !isAdmin(room, socket.id)) return;
    if (room.video.kind === 'screen' && room.video.sharerId === socket.id) {
      room.video = { url: '', kind: 'none', playing: false, time: 0, rate: 1, sharerId: null, updatedAt: Date.now() };
      io.to(room.code).emit('video:set', room.video);
    }
  });

  // ---------- МЕДИА / ПРОФИЛЬ ----------
  socket.on('media:state', ({ mic, cam, muted } = {}) => {
    const room = currentRoom(); if (!room) return;
    const p = room.participants.get(socket.id); if (!p) return;
    if (typeof mic === 'boolean') p.mic = mic;
    if (typeof cam === 'boolean') p.cam = cam;
    if (typeof muted === 'boolean') p.muted = muted;
    broadcastParticipants(room);
  });
  socket.on('speaking', ({ speaking } = {}) => {
    const room = currentRoom(); if (!room) return;
    socket.to(room.code).emit('speaking', { id: socket.id, speaking: !!speaking });
  });
  socket.on('profile:update', ({ name, avatar, tag } = {}) => {
    const room = currentRoom(); if (!room) return;
    const p = room.participants.get(socket.id); if (!p) return;
    if (name !== undefined) { p.name = sanitizeName(name); if (!isVeronisa(p.name)) p.tag = ''; else if (!p.tag) p.tag = 'Веронися 💜'; }
    if (avatar !== undefined) p.avatar = sanitizeAvatar(avatar);
    if (tag !== undefined && isVeronisa(p.name)) p.tag = sanitizeTag(tag);
    broadcastParticipants(room);
  });

  // ---------- WebRTC ----------
  socket.on('rtc:signal', ({ targetId, data } = {}) => { if (targetId && data) io.to(targetId).emit('rtc:signal', { fromId: socket.id, data }); });

  socket.on('disconnect', () => leaveRoom());
  socket.on('room:leave', () => leaveRoom());
});

server.listen(PORT, () => console.log(`Vibe запущен на http://localhost:${PORT}`));
