/* Общий стейт и константы. */

export const AVATARS = [
  'linear-gradient(135deg,#7c6cff 0%,#5ac8fa 100%)',
  'linear-gradient(135deg,#ff8fb1 0%,#a583ff 100%)',
  'linear-gradient(135deg,#34d8a8 0%,#7bdff0 100%)',
  'linear-gradient(135deg,#5ac8fa 0%,#7af0d6 100%)',
  'linear-gradient(135deg,#ffb07a 0%,#ff8fa3 100%)',
  'linear-gradient(135deg,#ffd479 0%,#ff9ec4 100%)',
  'linear-gradient(135deg,#8aa3ff 0%,#b9e0ff 100%)',
  'linear-gradient(135deg,#c08bff 0%,#ff9ecf 100%)',
  'linear-gradient(135deg,#48e0b0 0%,#5ac8fa 100%)',
  'linear-gradient(135deg,#ff7a9d 0%,#ffb37a 100%)',
];

// Русские названия тем (акцент c1/c2 + тонировка фона t1/t2 в styles.css)
export const THEMES = [
  { id: 'aurora',  name: 'Аврора',  sw: 'linear-gradient(135deg,#8b7bff,#5ac8fa)' },
  { id: 'dusk',    name: 'Сумерки', sw: 'linear-gradient(135deg,#ff8fb1,#b18cff)' },
  { id: 'forest',  name: 'Лес',     sw: 'linear-gradient(135deg,#34d8a8,#9be36d)' },
  { id: 'ocean',   name: 'Океан',   sw: 'linear-gradient(135deg,#4fb8ff,#7af0d6)' },
  { id: 'ember',   name: 'Угли',    sw: 'linear-gradient(135deg,#ffae6a,#ff8f9c)' },
  { id: 'sunset',  name: 'Закат',   sw: 'linear-gradient(135deg,#ffb36b,#ff7eb3)' },
  { id: 'grape',   name: 'Виноград',sw: 'linear-gradient(135deg,#b07bff,#ff8fd0)' },
  { id: 'mint',    name: 'Мята',    sw: 'linear-gradient(135deg,#5fe0c0,#74d6ff)' },
  { id: 'rose',    name: 'Роза',    sw: 'linear-gradient(135deg,#ff9aa8,#ffc59a)' },
  { id: 'sky',     name: 'Небо',    sw: 'linear-gradient(135deg,#6aa8ff,#9be0ff)' },
  { id: 'gold',    name: 'Золото',  sw: 'linear-gradient(135deg,#ffd479,#ffae6a)' },
  { id: 'mono',    name: 'Графит',  sw: 'linear-gradient(135deg,#cdd3e0,#9aa3b8)' },
];

export const state = {
  socket: null,
  self: { id: null, name: '', avatar: '0' },
  room: { code: '', hostId: null, admins: [], participants: [], video: null, messages: [] },
};

export function isPhoto(avatar) {
  return typeof avatar === 'string' && (avatar.startsWith('data:') || avatar.startsWith('http'));
}
export function applyAvatar(node, avatar) {
  if (isPhoto(avatar)) {
    node.style.backgroundImage = `url("${avatar}")`;
    node.style.backgroundSize = 'cover';
    node.style.backgroundPosition = 'center';
    node.classList.add('has-photo');
  } else {
    const idx = parseInt(avatar, 10);
    node.style.backgroundImage = 'none';
    node.style.background = AVATARS[idx] || AVATARS[0];
    node.classList.remove('has-photo');
  }
}
export function initial(name) { return (name || '?').trim().charAt(0).toUpperCase() || '?'; }
export const isVeronisa = (name) => String(name || '').trim().toLowerCase().includes('веронися');

export const isHost = (id) => state.room.hostId === id;
export const isAdmin = (id) => state.room.hostId === id; // единственный админ — хост
export const amAdmin = () => isAdmin(state.self.id);
export const amHost = () => isHost(state.self.id);
export const participant = (id) => state.room.participants.find((p) => p.id === id);
