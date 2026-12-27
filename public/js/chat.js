import { fetchApi, formatearErrorApi } from './apiClient.js';
import {
  state,
  vibrar,
  escapeHtml,
  setEstadoGenerando,
  agregarMensajeChat
} from './state.js';
import { cargarConfigYAuth, obtenerSesionActiva } from './auth.js';
import { estaGrabando, finalizarAudioYTranscribir } from './voice.js';
import { abrirModalMemorias } from './memory.js';
import { leerSiActivo, hablarTexto, detenerVoz } from './tts.js';
import { adjuntarDocCards } from './docsViewer.js';
import { continuarPlan, esPropuestaPlan, mostrarSiEsPropuesta } from './planCard.js';

function headersApi(session) {
  return {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + session.access_token,
    'X-Google-Token': session.provider_token || localStorage.getItem('jarvis_google_token') || '',
    'X-Google-Refresh-Token': session.provider_refresh_token || localStorage.getItem('jarvis_google_refresh_token') || ''
  };
}

async function aplicarPlan(planId) {
  const session = await obtenerSesionActiva();
  if (!session) throw new Error('Inicia sesión para continuar.');
  const res = await fetchApi({ method:'POST', headers:headersApi(session),
    body:JSON.stringify({ mode:'plan_apply', planId }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw Object.assign(new Error(formatearErrorApi(data.error,res.status)), {status:res.status});
  return data;
}

export function ajustarAlturaInput() {
  const userInput = document.getElementById('userInput');
  if (!userInput) return;

  if (!userInput.value) {
    userInput.style.height = '24px';
    userInput.style.overflowY = 'hidden';
    return;
  }
  userInput.style.height = 'auto';
  const sh = Math.max(24, userInput.scrollHeight);
  userInput.style.height = Math.min(sh, 132) + 'px';
  userInput.style.overflowY = sh > 132 ? 'auto' : 'hidden';
}

function formatearLinea(linea) {
  // El código se muestra literalmente, sin interpretar etiquetas ni énfasis dentro de él.
  return escapeHtml(linea).split(/(`[^`]+`)/g).map((parte, i) => {
    if (i % 2) return '<code class="nothing-badge">' + parte.slice(1, -1) + '</code>';
    return parte
      .replace(/~~(.*?)~~/g, '<del>$1</del>')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
      .replace(/\[PENDIENTE\]/gi, '<span class="nothing-badge pending">PENDIENTE</span>')
      .replace(/\[HECHA\]/gi, '<span class="nothing-badge done">HECHA</span>')
      .replace(/(\b\d+(?:[.,]\d+)?\s*(?:kcal|g\b|kg\b))/gi, '<span class="nothing-badge">$1</span>');
  }).join('');
}

function formatearTexto(texto) {
  const bloques = [];
  const parrafo = [];
  let codigo = null;
  function cerrarParrafo() {
    if (parrafo.length) bloques.push('<p>' + parrafo.join('<br>') + '</p>');
    parrafo.length = 0;
  }
  function cerrarCodigo() {
    bloques.push('<pre><code>' + escapeHtml(codigo.join('\n')) + '</code></pre>');
    codigo = null;
  }
  for (const linea of String(texto || '').split(/\r?\n/)) {
    const t = linea.trim();
    if (t.startsWith('```')) {
      cerrarParrafo();
      if (codigo) cerrarCodigo();
      else codigo = [];
    } else if (codigo) {
      codigo.push(linea);
    } else if (!t) {
      cerrarParrafo();
    } else if (/^-{3,}$/.test(t)) {
      cerrarParrafo();
      bloques.push('<hr class="msg-divider">');
    } else if (/^#{1,6}\s+/.test(t)) {
      cerrarParrafo();
      bloques.push('<div class="msg-heading">' + formatearLinea(t.replace(/^#{1,6}\s+/, '')) + '</div>');
    } else if (/^[-•*]\s+/.test(t)) {
      cerrarParrafo();
      bloques.push('<div class="msg-list-item"><span class="msg-bullet">▪</span><span>' +
        formatearLinea(t.slice(1).trim()) + '</span></div>');
    } else {
      parrafo.push(formatearLinea(linea));
    }
  }
  cerrarParrafo();
  if (codigo) cerrarCodigo();
  return bloques.join('');
}

function renderizarRecibosHtml(acciones) {
  if (!Array.isArray(acciones) || acciones.length === 0) return '';

  const chipsHtml = acciones.map(a => {
    const tipoLower = (a.type || '').toLowerCase();
    const esMem = tipoLower === 'memoria';
    const chip = `<span class="receipt-dot ${escapeHtml(tipoLower)}"></span><span class="receipt-type">${escapeHtml(a.type)}</span><span>${escapeHtml(a.label)}</span>`;
    return esMem
      ? `<button type="button" class="receipt-chip clickable" data-open-memory="true">${chip}</button>`
      : `<div class="receipt-chip">${chip}</div>`;
  }).join('');

  if (acciones.length <= 4) {
    return `<div class="action-receipts">${chipsHtml}</div>`;
  }

  let creadas = 0, borradas = 0, movidas = 0, hechas = 0, cal = 0, mem = 0, otras = 0;
  const tiposPresentes = new Set();

  acciones.forEach(a => {
    const t = (a.type || '').toUpperCase();
    const lbl = String(a.label || '');
    tiposPresentes.add(t.toLowerCase());

    if (t === 'TASKS') {
      if (/^Borrada:/i.test(lbl)) borradas++;
      else if (/→/.test(lbl)) movidas++;
      else if (/\(Hecha\)/i.test(lbl)) hechas++;
      else creadas++;
    } else if (t === 'CALENDAR') {
      cal++;
    } else if (t === 'MEMORIA') {
      mem++;
    } else {
      otras++;
    }
  });

  const partes = [];
  if (creadas) partes.push(`${creadas} ${creadas === 1 ? 'creada' : 'creadas'}`);
  if (movidas) partes.push(`${movidas} ${movidas === 1 ? 'movida' : 'movidas'}`);
  if (hechas) partes.push(`${hechas} ${hechas === 1 ? 'hecha' : 'hechas'}`);
  if (borradas) partes.push(`${borradas} ${borradas === 1 ? 'borrada' : 'borradas'}`);
  if (cal) partes.push(`${cal} ${cal === 1 ? 'evento' : 'eventos'}`);
  if (mem) partes.push('memoria');
  if (otras) partes.push(`${otras} ${otras === 1 ? 'registro' : 'registros'}`);

  const dotsHtml = [...tiposPresentes]
    .map(t => `<span class="receipt-dot ${escapeHtml(t)}"></span>`)
    .join('');

  return `
    <div class="action-receipts">
      <details class="receipts-accordion">
        <summary class="receipts-summary">
          <span class="receipts-summary-left">
            <span class="receipts-summary-dots">${dotsHtml}</span>
            <span class="receipts-summary-title">${acciones.length} ACCIONES</span>
            <span>· ${partes.join(' · ')}</span>
          </span>
          <svg class="receipts-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </summary>
        <div class="receipts-accordion-body">${chipsHtml}</div>
      </details>
    </div>
  `;
}

export function enviarRapido(texto) {
  if (state.isGenerating) return;
  vibrar(12);
  const userInput = document.getElementById('userInput');
  if (!userInput) return;
  userInput.value = texto;
  ajustarAlturaInput();
  enviarMensaje();
}

function botonCopiar(texto) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-copy-btn';
  btn.title = 'Copiar mensaje';
  btn.ariaLabel = btn.title;
  btn.innerHTML = iconoMensaje('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>');
  btn.addEventListener('click', async () => {
    const ok = await copiarTextoPortapapeles(texto);
    mostrarToastCopiado(ok ? 'COPIADO' : 'NO SE PUDO COPIAR');
  });
  return btn;
}

function iconoMensaje(paths) {
  return '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
}

function adjuntarPieMensaje(msgEl, textoCrudo) {
  if (!msgEl) return null;
  const bar = document.createElement('div');
  bar.className = 'msg-tts-bar';

  bar.appendChild(botonCopiar(textoCrudo));

  let btn = null;
  if ('speechSynthesis' in window) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'msg-tts-btn';
    btn.title = 'Escuchar mensaje';
    btn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>';
    btn.addEventListener('click', () => hablarTexto(textoCrudo, btn));
    bar.appendChild(btn);
  }

  if (bar.children.length > 0) {
    msgEl.appendChild(bar);
  }
  return btn;
}

let toastTimer = null;

function mostrarToastCopiado(texto = 'COPIADO') {
  let toast = document.getElementById('jarvis-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'jarvis-toast';
    toast.className = 'jarvis-toast';
    toast.setAttribute('role', 'status');
    document.body.appendChild(toast);
  }
  toast.textContent = texto;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
  }, 1400);
}

async function copiarTextoPortapapeles(texto) {
  const limpio = String(texto || '').trim();
  if (!limpio) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(limpio);
      return true;
    }
  } catch (e) {}

  try {
    const aux = document.createElement('textarea');
    aux.value = limpio;
    aux.setAttribute('readonly', '');
    aux.style.position = 'fixed';
    aux.style.opacity = '0';
    document.body.appendChild(aux);
    aux.select();
    const ok = document.execCommand('copy');
    aux.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

function habilitarCopiaAlMantener(msgEl) {
  if (!msgEl || msgEl.dataset.copyBound === '1') return;
  msgEl.dataset.copyBound = '1';

  let timer = null;
  let startX = 0;
  let startY = 0;
  let copiadoReciente = false;

  const cancelar = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  msgEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (msgEl.classList.contains('editing')) return;
    if (e.target.closest('button, a, textarea, input')) return;

    startX = e.clientX;
    startY = e.clientY;
    cancelar();

    timer = setTimeout(async () => {
      timer = null;
      const texto = msgEl.dataset.rawText || msgEl.innerText || '';
      const ok = await copiarTextoPortapapeles(texto);
      if (!ok) return;

      copiadoReciente = true;
      setTimeout(() => { copiadoReciente = false; }, 700);

      vibrar(20);
      try { window.getSelection()?.removeAllRanges(); } catch (err) {}

      msgEl.classList.remove('copied-flash');
      void msgEl.offsetWidth;
      msgEl.classList.add('copied-flash');
      setTimeout(() => msgEl.classList.remove('copied-flash'), 450);

      mostrarToastCopiado('COPIADO');
    }, 520);
  });

  msgEl.addEventListener('pointermove', (e) => {
    if (!timer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) {
      cancelar();
    }
  });

  msgEl.addEventListener('pointerup', cancelar);
  msgEl.addEventListener('pointercancel', cancelar);
  msgEl.addEventListener('pointerleave', cancelar);

  msgEl.addEventListener('contextmenu', (e) => {
    if (copiadoReciente) e.preventDefault();
  });
}

function pintarContenidoUsuario(msgEl, textoCrudo) {
  msgEl.classList.remove('editing');
  msgEl.innerHTML = '';

  const textDiv = document.createElement('div');
  textDiv.className = 'msg-user-text';
  textDiv.innerHTML = escapeHtml(textoCrudo).replace(/\n/g, '<br>');

  const bar = document.createElement('div');
  bar.className = 'msg-user-bar';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'msg-edit-btn';
  editBtn.title = 'Editar mensaje';
  editBtn.ariaLabel = editBtn.title;
  editBtn.innerHTML = iconoMensaje('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>');
  editBtn.addEventListener('click', () => abrirEditorMensajeUsuario(msgEl));

  bar.appendChild(botonCopiar(textoCrudo));
  bar.appendChild(editBtn);
  msgEl.appendChild(textDiv);
  msgEl.appendChild(bar);
}

function abrirEditorMensajeUsuario(msgEl) {
  if (state.isGenerating || msgEl.classList.contains('editing')) return;
  vibrar(10);

  const textoOriginal = msgEl.dataset.rawText || '';
  msgEl.classList.add('editing');
  msgEl.innerHTML = '';

  const ta = document.createElement('textarea');
  ta.className = 'msg-edit-textarea';
  ta.value = textoOriginal;

  const autoResize = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(220, Math.max(40, ta.scrollHeight)) + 'px';
  };
  ta.addEventListener('input', autoResize);

  const actions = document.createElement('div');
  actions.className = 'msg-edit-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'msg-edit-cancel';
  cancelBtn.textContent = 'Cancelar';
  cancelBtn.addEventListener('click', () => pintarContenidoUsuario(msgEl, textoOriginal));

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'msg-edit-save';
  saveBtn.textContent = 'Reenviar';

  const confirmarEdicion = () => {
    const nuevoTexto = ta.value.trim();
    if (!nuevoTexto) {
      pintarContenidoUsuario(msgEl, textoOriginal);
      return;
    }

    const turnIdx = parseInt(msgEl.dataset.turnIndex || '0', 10);
    const serverTs = msgEl.dataset.serverCreatedAt || null;

    while (msgEl.nextSibling) {
      msgEl.nextSibling.remove();
    }
    msgEl.remove();

    state.historial = state.historial.slice(0, Math.max(0, turnIdx * 2));
    enviarMensaje(nuevoTexto, { truncateFromIso: serverTs });
  };

  saveBtn.addEventListener('click', confirmarEdicion);

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      pintarContenidoUsuario(msgEl, textoOriginal);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      const esMovil = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (!esMovil) {
        e.preventDefault();
        confirmarEdicion();
      }
    }
  });

  actions.appendChild(cancelBtn);
  actions.appendChild(saveBtn);
  msgEl.appendChild(ta);
  msgEl.appendChild(actions);

  autoResize();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

export async function enviarMensaje(textoOEvento = null, opciones = {}) {
  if (state.isGenerating) return;

  const textoForzado = (typeof textoOEvento === 'string') ? textoOEvento : null;

  if (!textoForzado && estaGrabando()) {
    await finalizarAudioYTranscribir();
  }

  const userInput = document.getElementById('userInput');
  const chatBox = document.getElementById('chat-box');
  const authModal = document.getElementById('auth-modal');
  if (!userInput || !chatBox) return;

  const text = (textoForzado !== null ? textoForzado : userInput.value).trim();
  if (!text) return;
  const planMode = document.getElementById('planMode');
  const manual = planMode.getAttribute('aria-pressed') === 'true';
  const continuation = !manual && continuarPlan(state.historial,text);
  const preview = manual || Boolean(continuation);
  const request = continuation || text;
  const revise = (asPlan = true) => {
    planMode.setAttribute('aria-pressed', String(asPlan));
    userInput.value = request;
    ajustarAlturaInput();
    userInput.focus();
  };
  const previewError = (reason = 'No se pudo preparar la propuesta.') => {
    const el = agregarMensajeChat(escapeHtml(reason) + ' ');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'msg-edit-save';
    retry.textContent = 'Volver a pedirla';
    retry.addEventListener('click', () => revise());
    el.appendChild(retry);
  };

  vibrar(14);
  detenerVoz();
  if (textoForzado === null) {
    userInput.value = '';
    ajustarAlturaInput();
  }

  if (!state.supabaseClient) {
    await cargarConfigYAuth();
  }

  const sesionActiva = await obtenerSesionActiva();
  if (!sesionActiva) {
    if (authModal) authModal.style.display = 'flex';
    return;
  }

  const loadingId = 'loading-' + Date.now();
  const turnIndexActual = Math.floor(state.historial.length / 2);
  let userMsgEl = null;
  setEstadoGenerando(true);

  try {
    userMsgEl = agregarMensajeChat('', { tipo: 'user' });
    if (userMsgEl) {
      userMsgEl.dataset.rawText = text;
      userMsgEl.dataset.turnIndex = String(turnIndexActual);
      pintarContenidoUsuario(userMsgEl, text);
      habilitarCopiaAlMantener(userMsgEl);
    }

    const loadingDiv = document.createElement('div');
    loadingDiv.className = 'typing';
    loadingDiv.id = loadingId;
    loadingDiv.innerHTML = '<span></span><span></span><span></span>';
    chatBox.appendChild(loadingDiv);
    chatBox.scrollTop = chatBox.scrollHeight;

    const payloadBody = preview ? {mode:'plan_preview', message:request} : { message: text, history: state.historial };
    if (opciones && opciones.truncateFromIso) {
      payloadBody.truncateFromIso = opciones.truncateFromIso;
    }

    const res = await fetchApi({
      method: 'POST',
      headers: headersApi(sesionActiva),
      body: JSON.stringify(payloadBody)
    });

    document.getElementById(loadingId)?.remove();
    const data = await res.json().catch(() => ({}));

    if (data.newGoogleToken) {
      localStorage.setItem('jarvis_google_token', data.newGoogleToken);
    }

    if (res.status === 401) {
      agregarMensajeChat(escapeHtml(formatearErrorApi(data.error,res.status)), { esError: true });
      if (authModal) authModal.style.display = 'flex';
      return;
    }

    if (!res.ok || data.error) {
      const msgError = formatearErrorApi(data.error,res.status);
      if (preview || esPropuestaPlan(data)) { previewError(msgError); return; }
      agregarMensajeChat(escapeHtml(msgError), { esError: true });
      return;
    }

    if (userMsgEl && data.turnCreatedAt) {
      userMsgEl.dataset.serverCreatedAt = data.turnCreatedAt;
    }
    const previous = state.historial.at(-1);
    if (previous?.aclaracionPlan) delete previous.aclaracionPlan;

    const aviso = data.memoryWarning ? '<p role="status">' + escapeHtml(data.memoryWarning) + '</p>' : '';
    const recibosHtml = aviso + renderizarRecibosHtml(data.actions);
    const model = {role:'model',parts:[{text:data.reply || ''}]};
    function remember(input) {
      state.historial.push({role:'user',parts:[{text:input}]},model);
      if (state.historial.length > 10) state.historial = state.historial.slice(-10);
    }
    const questions = data.questions ?? data.diff?.questions ?? [];
    const handlers = {
      apply:aplicarPlan, revise,
      acceptDraft(card) {
        model.parts[0].text = 'Borrador aceptado en el chat, sin cambios en Google.\n'+data.reply;
        card.dataset.rawText = data.reply;
        habilitarCopiaAlMantener(card);
        adjuntarPieMensaje(card,data.reply);
      },
      reviseDraft() {
        model.parts[0].text = 'Borrador en edición.';
        revise(false);
      },
      discardDraft() { model.parts[0].text = 'Borrador descartado.'; },
      clarify() {
        if (state.historial.at(-1) !== model) { revise(); return; }
        model.aclaracionPlan = 'responder';
        planMode.setAttribute('aria-pressed','false');
        userInput.focus();
      },
      dismiss() { delete model.aclaracionPlan; }
    };
    if (mostrarSiEsPropuesta(data, () => agregarMensajeChat(recibosHtml), handlers, preview)) {
      if (data.interpretacion) {
        model.parts[0].text = 'Borrador por revisar.\n'+data.reply;
        remember(text);
      } else if (questions.length) {
        model.parts[0].text = questions.join('\n');
        model.aclaracionPlan = true;
        remember(request);
      }
      planMode.setAttribute('aria-pressed', 'false');
      return;
    }
    const reply = data.reply || data.error || 'Sin respuesta del servidor.';

    vibrar(10);
    const msgEl = agregarMensajeChat(formatearTexto(reply) + recibosHtml);
    if (msgEl) {
      msgEl.dataset.rawText = reply;
      habilitarCopiaAlMantener(msgEl);
    }
    adjuntarDocCards(msgEl, data.docs);
    const btnVoz = adjuntarPieMensaje(msgEl, reply);
    leerSiActivo(reply, btnVoz);

    model.parts[0].text = reply;
    // Una respuesta sobre una nota puede omitir su título. Nunca copiamos el cuerpo de la tarjeta.
    if (data.docs?.length === 1) {
      const { titulo, carpeta } = data.docs[0];
      model.referencia = { tipo: 'nota', titulo, carpeta };
    } else if (data.referencia) {
      model.referencia = data.referencia;
    }
    remember(text);
  } catch (err) {
    document.getElementById(loadingId)?.remove();
    if (preview) previewError();
    else agregarMensajeChat('Error de conexión: ' + escapeHtml(err.message), { esError: true });
  } finally {
    setEstadoGenerando(false);
    chatBox.scrollTop = chatBox.scrollHeight;
  }
}

export function initChat() {
  const userInput = document.getElementById('userInput');
  const chatBox = document.getElementById('chat-box');
  const planMode = document.getElementById('planMode');
  planMode?.addEventListener('click', () => {
    if (state.isGenerating) return;
    if (userInput.value.trim() || estaGrabando()) {
      planMode.setAttribute('aria-pressed', 'true');
      enviarMensaje();
    } else {
      planMode.setAttribute('aria-pressed', String(planMode.getAttribute('aria-pressed') !== 'true'));
      userInput.focus();
    }
  });

  userInput?.addEventListener('input', ajustarAlturaInput);
  userInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const esMovil = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (!esMovil) {
        e.preventDefault();
        enviarMensaje();
      }
    }
  });

  document.getElementById('sendBtn')?.addEventListener('click', enviarMensaje);

  chatBox?.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-memory]')) {
      abrirModalMemorias();
    }
  });

  // Captura el toggle del acordeón de recibos para vibración háptica sin ontoggle inline
  chatBox?.addEventListener('toggle', (e) => {
    if (e.target.matches('details.receipts-accordion')) vibrar(8);
  }, true);
}
