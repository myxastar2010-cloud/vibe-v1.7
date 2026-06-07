/* WebRTC mesh: голос (HQ Opus), камера, трансляция экрана.
   Мгновенный тогл (track.enabled), громкость до 200% (Web Audio gain), заглушение. */
import { state } from './state.js';
import { toast } from './ui.js';

const ICE = { iceServers: [ { urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' } ] };
const DEFAULT_VOL = 0.5;
const MAX_VOL = 2;

const peers = new Map();                 // id -> { pc, polite, makingOffer, ignoreOffer, screenId }
export const remoteStreams = new Map();  // id -> { user, screen }
const volumes = new Map();               // id -> 0..MAX_VOL
const audioOut = new Map();              // id -> { el, src, gain }

let userStream = null, micTrack = null, camTrack = null, screenStream = null;
let deafened = false, busyMic = false, busyCam = false, screenPeerId = null;
let audioCtx = null;
const local = { mic: false, cam: false, sharing: false };

let onRemoteChange = () => {}, onLocalSpeaking = () => {}, onScreen = () => {};
export function setRemoteChangeHandler(fn) { onRemoteChange = fn; }
export function setLocalSpeakingHandler(fn) { onLocalSpeaking = fn; }
export function setScreenHandler(fn) { onScreen = fn; }
export function localState() { return { ...local }; }
export function localUserStream() { return userStream; }
export function isSharing() { return local.sharing; }
export function isDeafened() { return deafened; }
export const MAX_VOLUME = MAX_VOL;

function ctx() { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); return audioCtx; }
export function resumeAudio() { try { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); } catch {} }
async function ensureUserStream() { if (!userStream) userStream = new MediaStream(); return userStream; }

/* ---------- Микрофон / камера (мгновенно) ---------- */
export async function toggleMic() {
  resumeAudio();
  if (busyMic) return local;
  if (micTrack) { micTrack.enabled = !micTrack.enabled; local.mic = micTrack.enabled; }
  else {
    busyMic = true;
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: prefAudio() }); micTrack = s.getAudioTracks()[0]; const st = await ensureUserStream(); st.addTrack(micTrack); for (const { pc } of peers.values()) pc.addTrack(micTrack, st); local.mic = true; startSpeaking(micTrack); }
    catch { toast('Нет доступа к микрофону', 'bad'); } finally { busyMic = false; }
  }
  state.socket.emit('media:state', { mic: local.mic });
  return local;
}
export async function toggleCam() {
  resumeAudio();
  if (busyCam) return local;
  if (camTrack) { camTrack.enabled = !camTrack.enabled; local.cam = camTrack.enabled; }
  else {
    busyCam = true;
    try { const s = await navigator.mediaDevices.getUserMedia({ video: prefVideo() }); camTrack = s.getVideoTracks()[0]; const st = await ensureUserStream(); st.addTrack(camTrack); for (const { pc } of peers.values()) pc.addTrack(camTrack, st); local.cam = true; }
    catch { toast('Нет доступа к камере', 'bad'); } finally { busyCam = false; }
  }
  state.socket.emit('media:state', { cam: local.cam });
  onRemoteChange();
  return local;
}

/* ---------- Трансляция (готовый поток приходит из player: захват области браузера) ---------- */
export function startScreenBroadcast(stream) {
  resumeAudio();
  if (local.sharing || !stream) return local;
  screenStream = stream;
  for (const t of screenStream.getTracks()) for (const { pc } of peers.values()) pc.addTrack(t, screenStream);
  local.sharing = true; broadcastStreamInfo(); state.socket.emit('screen:start'); onScreen(screenStream, state.self.id);
  return local;
}
export function stopScreenBroadcast() {
  if (screenStream) { for (const t of screenStream.getTracks()) { for (const { pc } of peers.values()) { const s = pc.getSenders().find((x) => x.track === t); if (s) try { pc.removeTrack(s); } catch {} } } }
  screenStream = null; local.sharing = false; broadcastStreamInfo(); state.socket.emit('screen:stop'); onScreen(null, null);
  return local;
}

/* ---------- Соединения ---------- */
export function ensurePeer(id) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection(ICE);
  const entry = { pc, polite: state.self.id > id, makingOffer: false, ignoreOffer: false, screenId: null };
  peers.set(id, entry); remoteStreams.set(id, { user: new MediaStream(), screen: new MediaStream() });
  if (userStream) for (const t of userStream.getTracks()) pc.addTrack(t, userStream);
  if (screenStream) for (const t of screenStream.getTracks()) pc.addTrack(t, screenStream);
  pc.onnegotiationneeded = async () => {
    try { entry.makingOffer = true; const offer = await pc.createOffer(); offer.sdp = mungeOpus(offer.sdp); await pc.setLocalDescription(offer); signal(id, { description: pc.localDescription, streams: streamInfo() }); }
    catch {} finally { entry.makingOffer = false; }
  };
  pc.onicecandidate = ({ candidate }) => { if (candidate) signal(id, { candidate }); };
  pc.ontrack = (ev) => { routeTrack(id, ev.track, ev.streams && ev.streams[0]); onRemoteChange(); };
  return entry;
}
// Экран и камера различаются СТРОГО по id потока (msid), а не по факту «идёт ли трансляция».
function routeTrack(id, track, stream) {
  const entry = peers.get(id); const rs = remoteStreams.get(id); if (!rs) return;
  const isScreen = !!(stream && entry.screenId && stream.id === entry.screenId);
  const target = isScreen ? rs.screen : rs.user;
  if (!target.getTracks().includes(track)) target.addTrack(track);
  if (isScreen) { screenPeerId = id; onScreen(rs.screen, id); }
  else if (track.kind === 'audio') attachAudio(id, rs.user);
  track.onended = () => { try { rs.user.removeTrack(track); } catch {} try { rs.screen.removeTrack(track); } catch {} if (id === screenPeerId && rs.screen.getTracks().length === 0) { screenPeerId = null; onScreen(null, null); } onRemoteChange(); };
}

/* ---------- Аудио с усилением (>100%) ---------- */
function attachAudio(id, stream) {
  // keep-alive элемент (нужен в Chrome, иначе WebAudio не звучит для удалённого потока)
  let a = document.getElementById('audio-' + id);
  if (!a) { a = document.createElement('audio'); a.id = 'audio-' + id; a.autoplay = true; a.muted = true; a.style.display = 'none'; document.body.appendChild(a); }
  if (a.srcObject !== stream) a.srcObject = stream;
  a.play && a.play().catch(() => {});
  try {
    if (!audioOut.has(id)) {
      const c = ctx(); const src = c.createMediaStreamSource(stream); const gain = c.createGain();
      src.connect(gain); gain.connect(c.destination);
      audioOut.set(id, { el: a, src, gain });
    }
    audioOut.get(id).gain.gain.value = effVol(id);
  } catch { a.muted = false; a.volume = Math.min(1, effVol(id)); } // запасной путь
}
const effVol = (id) => (deafened ? 0 : (volumes.has(id) ? volumes.get(id) : DEFAULT_VOL));
function applyVol(id) { const o = audioOut.get(id); if (o) o.gain.gain.value = effVol(id); else { const a = document.getElementById('audio-' + id); if (a) { a.muted = deafened; a.volume = Math.min(1, effVol(id)); } } }

export function setPeerVolume(id, vol) { volumes.set(id, Math.max(0, Math.min(MAX_VOL, vol))); applyVol(id); }
export function getPeerVolume(id) { return volumes.has(id) ? volumes.get(id) : DEFAULT_VOL; }
export function setDeafened(on) { deafened = !!on; for (const id of remoteStreams.keys()) applyVol(id); state.socket.emit('media:state', { muted: deafened }); return deafened; }

/* ---------- Сигналинг (perfect negotiation + HQ Opus) ---------- */
function signal(targetId, data) { state.socket.emit('rtc:signal', { targetId, data }); }
function streamInfo() { return { screen: screenStream ? screenStream.id : null }; }
function broadcastStreamInfo() { for (const id of peers.keys()) signal(id, { streams: streamInfo() }); }
function mungeOpus(sdp) {
  try {
    const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/); if (!m) return sdp;
    const pt = m[1]; const re = new RegExp('a=fmtp:' + pt + ' ([^\\r\\n]*)');
    if (re.test(sdp)) return sdp.replace(re, (full, p) => { let q = p; if (!/maxaveragebitrate/.test(q)) q += ';maxaveragebitrate=128000'; if (!/stereo/.test(q)) q += ';stereo=1'; if (!/useinbandfec/.test(q)) q += ';useinbandfec=1'; return 'a=fmtp:' + pt + ' ' + q; });
    return sdp.replace(new RegExp('(a=rtpmap:' + pt + ' opus/48000/2)'), '$1\r\na=fmtp:' + pt + ' maxaveragebitrate=128000;stereo=1;useinbandfec=1');
  } catch { return sdp; }
}
export async function handleSignal(fromId, data) {
  const entry = ensurePeer(fromId); const { pc } = entry;
  try {
    if (data.streams) entry.screenId = data.streams.screen || null;
    if (data.description) {
      const collision = data.description.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
      entry.ignoreOffer = !entry.polite && collision; if (entry.ignoreOffer) return;
      await pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') { const ans = await pc.createAnswer(); ans.sdp = mungeOpus(ans.sdp); await pc.setLocalDescription(ans); signal(fromId, { description: pc.localDescription, streams: streamInfo() }); }
    } else if (data.candidate) { try { await pc.addIceCandidate(data.candidate); } catch (e) { if (!entry.ignoreOffer) throw e; } }
  } catch {}
}
export function removePeer(id) {
  const entry = peers.get(id); if (entry) { try { entry.pc.close(); } catch {} peers.delete(id); }
  remoteStreams.delete(id); volumes.delete(id);
  const o = audioOut.get(id); if (o) { try { o.src.disconnect(); o.gain.disconnect(); } catch {} audioOut.delete(id); }
  const a = document.getElementById('audio-' + id); if (a) a.remove();
  if (id === screenPeerId) { screenPeerId = null; onScreen(null, null); }
  onRemoteChange();
}

/* ---------- Детектор речи ---------- */
let speakingNow = false;
function startSpeaking(track) {
  try {
    const c = ctx(); const src = c.createMediaStreamSource(new MediaStream([track])); const an = c.createAnalyser(); an.fftSize = 512; src.connect(an);
    const data = new Uint8Array(an.frequencyBinCount);
    const loop = () => {
      const active = micTrack && micTrack.enabled;
      if (!active) { if (speakingNow) { speakingNow = false; state.socket.emit('speaking', { speaking: false }); onLocalSpeaking(false); } requestAnimationFrame(loop); return; }
      an.getByteFrequencyData(data); const vol = data.reduce((a, b) => a + b, 0) / data.length; const sp = vol > 16;
      if (sp !== speakingNow) { speakingNow = sp; state.socket.emit('speaking', { speaking: sp }); onLocalSpeaking(sp); }
      requestAnimationFrame(loop);
    };
    loop();
  } catch {}
}

function prefAudio() { const id = ls('micId'); const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, sampleRate: 48000 }; return id ? Object.assign({ deviceId: { exact: id } }, base) : base; }
function prefVideo() { const id = ls('camId'); return id ? { deviceId: { exact: id }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 } }; }
function ls(k) { try { return localStorage.getItem(k); } catch { return null; } }

export function closeAll() {
  for (const { pc } of peers.values()) try { pc.close(); } catch {}
  peers.clear(); remoteStreams.clear(); volumes.clear();
  for (const o of audioOut.values()) { try { o.src.disconnect(); o.gain.disconnect(); } catch {} } audioOut.clear();
  document.querySelectorAll('audio[id^="audio-"]').forEach((a) => a.remove());
  if (userStream) userStream.getTracks().forEach((t) => t.stop());
  if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
  userStream = screenStream = null; micTrack = camTrack = null; local.mic = local.cam = local.sharing = false; deafened = false; screenPeerId = null;
}
