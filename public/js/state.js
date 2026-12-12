export const state = {
  supabaseClient: null,
  currentSession: null,
  currentUserId: 'default',
  isGenerating: false,
  historial: [],
  stravaClientIdGlobal: '',
  pendingStravaCode: new URLSearchParams(window.location.search).get('code') || null
};

export function vibrar(ms = 14) {
  try {
    if (navigator.vibrate) navigator.vibrate(ms);
  } catch (e) {}
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function setEstadoGenerando(activo) {
  state.isGenerating = activo;
  const userInput = document.getElementById('userInput');
  const sendBtn = document.getElementById('sendBtn');
  const micBtn = document.getElementById('micBtn');

  if (userInput) userInput.disabled = activo;
  if (sendBtn) sendBtn.disabled = activo;
  if (micBtn) micBtn.disabled = activo;
  document.querySelectorAll('.chip, #planMode').forEach((btn) => {
    btn.disabled = activo;
  });
}

export function actualizarEstadoConexion(estado) {
  const dot = document.querySelector('.status-dot');
  if (!dot) return;
  dot.classList.toggle('online', estado === 'online');
}

export function marcarStravaConectadoUI(conectado) {
  const btn = document.getElementById('stravaBtn');
  if (!btn || !conectado) return;
  btn.classList.add('connected');
  btn.title = 'Strava conectado';
}

export function agregarMensajeChat(html, { tipo = 'assistant', esError = false } = {}) {
  const chatBox = document.getElementById('chat-box');
  if (!chatBox) return;
  const div = document.createElement('div');
  div.className = 'message ' + tipo;
  if (esError) div.setAttribute('role', 'alert');
  div.innerHTML = html;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
  
  return div;
}
