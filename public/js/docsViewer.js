import { vibrar, escapeHtml } from './state.js';

function esLineaSeparadora(texto) {
  const s = texto.replace(/\s+/g, '');
  if (s.length < 3) return false;
  return (
    s.split('-').join('') === '' ||
    s.split('*').join('') === '' ||
    s.split('_').join('') === ''
  );
}

function limpiarEscapesGoogleDocs(md) {
  return String(md || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((linea) => {
      const trim = linea.trim();
      if (trim && trim.replace(/^>+/, '').trim() === '') return '';
      if (/^>+\s+/.test(trim)) {
        const sinCita = trim.replace(/^>+\s+/, '');
        if (/^[-•*]\s/.test(sinCita) || /^\*{0,2}\d+\\?\./.test(sinCita)) {
          return sinCita;
        }
      }
      return linea;
    })
    .join('\n')
    .replace(/\\([.\-()*_#[\]!+~])/g, (_, ch) => ch)
    .trim();
}

function renderizarMarkdownDoc(mdCrudo) {
  const limpio = limpiarEscapesGoogleDocs(mdCrudo);
  if (!limpio) return '<p class="doc-empty">Documento vacío.</p>';

  const lineas = limpio.split('\n');
  const out = [];
  let enUl = false;
  let ultimoNumOl = 0;

  function cerrarUl() {
    if (enUl) { out.push('</ul>'); enUl = false; }
  }

  for (const raw of lineas) {
    const t = raw.trim();
    if (!t) {
      cerrarUl();
      continue;
    }
    if (esLineaSeparadora(t)) {
      cerrarUl();
      ultimoNumOl = 0;
      out.push('<hr class="doc-hr">');
      continue;
    }
    if (t.startsWith('### ')) {
      cerrarUl();
      ultimoNumOl = 0;
      out.push('<h3 class="doc-h3">' + inlineDocHtml(t.slice(4)) + '</h3>');
      continue;
    }
    if (t.startsWith('## ')) {
      cerrarUl();
      ultimoNumOl = 0;
      out.push('<h2 class="doc-h2">' + inlineDocHtml(t.slice(3)) + '</h2>');
      continue;
    }
    if (t.startsWith('# ')) {
      cerrarUl();
      ultimoNumOl = 0;
      out.push('<h1 class="doc-h1">' + inlineDocHtml(t.slice(2)) + '</h1>');
      continue;
    }

    if (/^>\s+/.test(t)) {
      cerrarUl();
      out.push('<blockquote class="doc-quote">' + inlineDocHtml(t.replace(/^>+\s*/, '')) + '</blockquote>');
      continue;
    }

    const matchCheck = t.match(/^[-*]\s+\[( |x|X)\]\s+(.+)/);
    if (matchCheck) {
      if (!enUl) { out.push('<ul class="doc-ul doc-checklist">'); enUl = true; }
      const marcada = matchCheck[1].toLowerCase() === 'x';
      out.push(
        '<li class="doc-check-item' + (marcada ? ' checked' : '') + '">' +
        '<span class="doc-check-box">' + (marcada ? '✓' : '') + '</span>' +
        '<span>' + inlineDocHtml(matchCheck[2]) + '</span></li>'
      );
      continue;
    }

    if (/^[-•*]\s+/.test(t)) {
      if (!enUl) { out.push('<ul class="doc-ul">'); enUl = true; }
      out.push('<li>' + inlineDocHtml(t.replace(/^[-•*]\s+/, '')) + '</li>');
      continue;
    }

    let matchNum = t.match(/^(\d+)\.\s+(.+)/) || t.match(/^\*\*(\d+)\.\*\*\s+(.+)/);
    let todoEnNegrita = false;
    if (!matchNum && t.startsWith('**') && t.endsWith('**')) {
      const sinAst = t.slice(2, -2).trim();
      const mBold = sinAst.match(/^(\d+)\.\s+(.+)/);
      if (mBold) {
        matchNum = mBold;
        todoEnNegrita = true;
      }
    }

    if (matchNum) {
      cerrarUl();
      let num = parseInt(matchNum[1], 10);
      if (num === 1 && ultimoNumOl > 0) {
        num = ultimoNumOl + 1;
      }
      ultimoNumOl = num;
      const cuerpoPaso = todoEnNegrita ? ('**' + matchNum[2] + '**') : matchNum[2];

      out.push(
        '<div class="doc-step">' +
        '<span class="doc-step-num">' + num + '.</span>' +
        '<div class="doc-step-text">' + inlineDocHtml(cuerpoPaso) + '</div>' +
        '</div>'
      );
      continue;
    }

    cerrarUl();
    out.push('<p class="doc-p">' + inlineDocHtml(t) + '</p>');
  }

  cerrarUl();
  return out.join('');
}

function inlineDocHtml(texto) {
  return escapeHtml(texto)
    .replace(/`([^`\n]+)`/g, (_, t) => '<span class="nothing-badge">' + t + '</span>')
    .replace(/\*\*([^*]+)\*\*/g, (_, t) => '<strong>' + t + '</strong>')
    .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, (_, t) => '<em>' + t + '</em>');
}

function asegurarModalDoc() {
  let modal = document.getElementById('doc-viewer-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'doc-viewer-modal';
  modal.className = 'modal-overlay';
  modal.innerHTML = [
    '<div class="modal-card doc-modal-card">',
    '  <div class="doc-modal-header">',
    '    <div class="doc-modal-title-group">',
    '      <span class="doc-folder-pill" id="docModalFolder"></span>',
    '      <div class="doc-modal-title" id="docModalTitle"></div>',
    '    </div>',
    '    <div class="doc-card-actions">',
    '      <a class="doc-action-btn" id="docModalExternal" target="_blank" rel="noopener noreferrer" title="Abrir en Google Docs">',
    '        <span>Docs</span>',
    '        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    '      </a>',
    '      <button class="btn-secondary" id="docModalCloseBtn" style="padding: 4px 10px;">✕</button>',
    '    </div>',
    '  </div>',
    '  <div class="doc-modal-body doc-prose" id="docModalBody"></div>',
    '</div>'
  ].join('\n');

  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.style.display = 'none';
  });
  modal.querySelector('#docModalCloseBtn')?.addEventListener('click', () => {
    modal.style.display = 'none';
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display === 'flex') {
      modal.style.display = 'none';
    }
  });

  document.body.appendChild(modal);
  return modal;
}

export function abrirDocEnModal(doc) {
  vibrar(10);
  const modal = asegurarModalDoc();
  modal.querySelector('#docModalFolder').textContent = (doc.carpeta || 'GENERAL').toUpperCase();
  modal.querySelector('#docModalTitle').textContent = doc.titulo || 'Documento';
  modal.querySelector('#docModalExternal').href = doc.url || 'https://drive.google.com';
  modal.querySelector('#docModalBody').innerHTML = renderizarMarkdownDoc(doc.contenido);
  modal.style.display = 'flex';
}

export function adjuntarDocCards(msgEl, docs) {
  if (!msgEl || !Array.isArray(docs) || docs.length === 0) return;

  const wrap = document.createElement('div');
  wrap.className = 'doc-cards-wrap';

  docs.forEach((doc) => {
    const card = document.createElement('div');
    card.className = 'doc-card';

    const header = document.createElement('div');
    header.className = 'doc-card-header';
    header.innerHTML = [
      '<div class="doc-card-meta">',
      '  <span class="doc-folder-pill">' + escapeHtml((doc.carpeta || 'GENERAL').toUpperCase()) + '</span>',
      '  <span class="doc-card-title">' + escapeHtml(doc.titulo || 'Documento') + '</span>',
      '</div>',
      '<div class="doc-card-actions">',
      '  <button type="button" class="doc-action-btn" data-expand="true" title="Leer a pantalla completa">',
      '    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
      '    <span>Expandir</span>',
      '  </button>',
      '  <a class="doc-action-btn" href="' + escapeHtml(doc.url || 'https://drive.google.com') + '" target="_blank" rel="noopener noreferrer" title="Abrir en Google Docs">',
      '    <span>Docs</span>',
      '    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
      '  </a>',
      '</div>'
    ].join('\n');

    header.querySelector('[data-expand]')?.addEventListener('click', () => abrirDocEnModal(doc));

    const body = document.createElement('div');
    body.className = 'doc-card-body doc-prose';
    body.innerHTML = renderizarMarkdownDoc(doc.contenido);

    card.appendChild(header);
    card.appendChild(body);
    wrap.appendChild(card);
  });

  msgEl.appendChild(wrap);
}