import { supabase } from '../config/clients.js';

const DRIVE_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const DOC_MIME = 'application/vnd.google-apps.document';
const ROOT_FOLDER_NAME = 'Jarvis';

function normalizar(texto) {
  return (texto || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

const palabrasVacias = new Set('a al ante bajo con contra de del desde durante el en entre hacia hasta la las lo los o para por que receta recetas sin sobre su sus un una unos unas y'.split(' '));

function palabrasDelTitulo(texto) {
  return [...new Set((normalizar(texto).match(/[\p{L}\p{N}]+/gu) ?? []).filter(palabra => !palabrasVacias.has(palabra)))];
}

function coincidenciasDeLectura(notas, titulo) {
  const consulta = normalizar(titulo);
  if (!consulta) return [];
  const exactas = notas.filter(nota => normalizar(nota.titulo) === consulta);
  if (exactas.length) return exactas;

  const buscadas = palabrasDelTitulo(titulo);
  if (!buscadas.length) return [];
  const puntuadas = notas.flatMap(nota => {
    const palabras = palabrasDelTitulo(nota.titulo);
    const posiciones = buscadas.map(palabra => palabras.indexOf(palabra));
    if (posiciones.includes(-1)) return [];
    const enOrden = posiciones.every((posicion, i) => i === 0 || posicion > posiciones[i-1]);
    return [{nota,puntos:Number(enOrden) + buscadas.length / palabras.length}];
  });
  if (!puntuadas.length) return consulta.length >= 3 ? notas.filter(nota => normalizar(nota.titulo).includes(consulta)) : [];
  const maximo = Math.max(...puntuadas.map(({puntos}) => puntos));
  return puntuadas.filter(({puntos}) => puntos === maximo).map(({nota}) => nota);
}

function escaparHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function inlineMdAHtml(linea) {
  return escaparHtml(linea)
    .replace(/\*\*([^*]+)\*\*/g, (_, t) => '<strong>' + t + '</strong>')
    .replace(/\*([^*]+)\*/g, (_, t) => '<em>' + t + '</em>')
    .replace(/`([^`]+)`/g, (_, t) => '<code>' + t + '</code>');
}

function bloqueNumeradoTieneSubcontenido(lineas, inicioIdx) {
  let vioOtroNumero = false;
  let vioSubcontenido = false;
  for (let i = inicioIdx + 1; i < lineas.length; i++) {
    const t = lineas[i].trim();
    if (!t) continue;
    if (/^#{1,3}\s+/.test(t) || /^-{3,}$/.test(t)) break;
    if (/^\d+\.\s+/.test(t)) {
      if (vioSubcontenido) return true;
      vioOtroNumero = true;
      continue;
    }
    if (t.startsWith('- ') || t.startsWith('* ') || t.startsWith('• ')) {
      vioSubcontenido = true;
      if (vioOtroNumero) return true;
      continue;
    }
    vioSubcontenido = true;
  }
  return vioSubcontenido;
}

function markdownAHtml(md) {
  const lineas = String(md || '').split('\n');
  const html = [];
  let enUl = false;
  let enOl = false;
  let ultimoNumOl = 0;
  let usarPasosParrafo = null;

  function cerrarListas() {
    if (enUl) { html.push('</ul>'); enUl = false; }
    if (enOl) { html.push('</ol>'); enOl = false; }
  }

  for (let i = 0; i < lineas.length; i++) {
    const trimmed = lineas[i].trim();
    if (!trimmed) continue;

    if (/^-{3,}$/.test(trimmed)) {
      cerrarListas();
      ultimoNumOl = 0;
      usarPasosParrafo = null;
      html.push('<hr>');
      continue;
    }
    if (trimmed.startsWith('### ')) {
      cerrarListas();
      ultimoNumOl = 0;
      usarPasosParrafo = null;
      html.push('<h3>' + inlineMdAHtml(trimmed.slice(4)) + '</h3>');
      continue;
    }
    if (trimmed.startsWith('## ')) {
      cerrarListas();
      ultimoNumOl = 0;
      usarPasosParrafo = null;
      html.push('<h2>' + inlineMdAHtml(trimmed.slice(3)) + '</h2>');
      continue;
    }
    if (trimmed.startsWith('# ')) {
      cerrarListas();
      ultimoNumOl = 0;
      usarPasosParrafo = null;
      html.push('<h1>' + inlineMdAHtml(trimmed.slice(2)) + '</h1>');
      continue;
    }

    const matchNum = trimmed.match(/^(\d+)\.\s+(.+)/);
    if (matchNum) {
      if (enUl) { html.push('</ul>'); enUl = false; }
      if (usarPasosParrafo === null) {
        usarPasosParrafo = bloqueNumeradoTieneSubcontenido(lineas, i);
      }
      let num = parseInt(matchNum[1], 10);
      if (num === 1 && ultimoNumOl > 0) {
        num = ultimoNumOl + 1;
      }
      ultimoNumOl = num;

      if (usarPasosParrafo) {
        if (enOl) { html.push('</ol>'); enOl = false; }
        html.push('<p><strong>' + num + '.</strong> ' + inlineMdAHtml(matchNum[2]) + '</p>');
      } else {
        if (!enOl) { html.push('<ol>'); enOl = true; }
        html.push('<li>' + inlineMdAHtml(matchNum[2]) + '</li>');
      }
      continue;
    }

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ') || trimmed.startsWith('• ')) {
      if (enOl) { html.push('</ol>'); enOl = false; }
      if (!enUl) { html.push('<ul>'); enUl = true; }
      html.push('<li>' + inlineMdAHtml(trimmed.slice(2).trim()) + '</li>');
      continue;
    }

    cerrarListas();
    html.push('<p>' + inlineMdAHtml(trimmed) + '</p>');
  }

  cerrarListas();
  return '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>' + html.join('\n') + '</body></html>';
}

function construirMultipart(metadata, contenidoHtml) {
  const boundary = 'jarvis_doc_' + Date.now();
  const body = [
    '--' + boundary,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    '--' + boundary,
    'Content-Type: text/html; charset=UTF-8',
    '',
    contenidoHtml,
    '--' + boundary + '--'
  ].join('\r\n');

  return {
    body,
    contentType: 'multipart/related; boundary=' + boundary
  };
}

async function renovarTokenGoogleSilencioso(userId, refreshTokenDirecto) {
  try {
    let refreshToken = refreshTokenDirecto;

    if (!refreshToken && userId) {
      const { data } = await supabase
        .from('user_google_tokens')
        .select('refresh_token')
        .eq('user_id', userId)
        .single();
      if (data && data.refresh_token) refreshToken = data.refresh_token;
    }

    if (!refreshToken || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return null;
    }

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID.trim(),
        client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
        refresh_token: refreshToken.trim(),
        grant_type: 'refresh_token'
      })
    });

    const data = await res.json();
    if (res.ok && data.access_token) return data.access_token;
    return null;
  } catch (e) {
    console.error('Error renovando token Drive:', e.message);
    return null;
  }
}

export async function ejecutarAccionDrive(accion, args, googleTokenInicial, userId = null, googleRefreshToken = null, notaExacta = false) {
  let activeToken = googleTokenInicial;
  let tokenRenovadoEnEstaLlamada = null;

  if (!activeToken) {
    activeToken = await renovarTokenGoogleSilencioso(userId, googleRefreshToken);
    tokenRenovadoEnEstaLlamada = activeToken;
  }

  if (!activeToken) {
    return {
      ok: false,
      error: 'Falta vincular Google Drive. Cierra sesión y vuelve a entrar con Google.'
    };
  }

  async function dFetch(url, options = {}, esperarTexto = false) {
    const buildHeaders = () => {
      const h = Object.assign({ 'Authorization': 'Bearer ' + activeToken }, options.headers || {});
      if (!h['Content-Type'] && options.body && typeof options.body === 'string') {
        h['Content-Type'] = 'application/json';
      }
      return h;
    };

    let res = await fetch(url, Object.assign({}, options, { headers: buildHeaders() }));

    if (res.status === 401) {
      const nuevo = await renovarTokenGoogleSilencioso(userId, googleRefreshToken);
      if (nuevo) {
        activeToken = nuevo;
        tokenRenovadoEnEstaLlamada = nuevo;
        res = await fetch(url, Object.assign({}, options, { headers: buildHeaders() }));
      } else {
        throw new Error('GOOGLE_TOKEN_EXPIRED');
      }
    }

    if (res.status === 204) return esperarTexto ? '' : {};

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const msg = (errData && errData.error && errData.error.message) || ('Error Drive API (' + res.status + ')');
      if (res.status === 403 && /insufficient|scope|drive/i.test(msg)) {
        throw new Error('Faltan permisos de Google Drive. Pulsa Cerrar sesión y vuelve a entrar con Google para conceder acceso.');
      }
      throw new Error(msg);
    }

    return esperarTexto ? await res.text() : await res.json().catch(() => ({}));
  }

  async function obtenerOCrearCarpetaRaiz(permitirCrear) {
    const q = "mimeType='" + FOLDER_MIME + "' and name='" + ROOT_FOLDER_NAME + "' and 'root' in parents and trashed=false";
    const res = await dFetch(DRIVE_BASE + '/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&pageSize=5');
    if (res.files && res.files.length > 0) return res.files[0];
    if (!permitirCrear) return null;

    return await dFetch(DRIVE_BASE + '/files?fields=id,name', {
      method: 'POST',
      body: JSON.stringify({
        name: ROOT_FOLDER_NAME,
        mimeType: FOLDER_MIME
      })
    });
  }

  async function listarSubcarpetas(rootId) {
    const q = "mimeType='" + FOLDER_MIME + "' and '" + rootId + "' in parents and trashed=false";
    const res = await dFetch(
      DRIVE_BASE + '/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&orderBy=name&pageSize=100'
    );
    return res.files || [];
  }

  async function obtenerOCrearSubcarpeta(rootId, nombreCarpeta) {
    const limpio = String(nombreCarpeta || '').trim();
    if (!limpio || normalizar(limpio) === normalizar(ROOT_FOLDER_NAME) || normalizar(limpio) === 'raiz') {
      return { id: rootId, name: ROOT_FOLDER_NAME };
    }

    const subcarpetas = await listarSubcarpetas(rootId);
    const existente = subcarpetas.find(c => normalizar(c.name) === normalizar(limpio));
    if (existente) return existente;

    return await dFetch(DRIVE_BASE + '/files?fields=id,name', {
      method: 'POST',
      body: JSON.stringify({
        name: limpio,
        mimeType: FOLDER_MIME,
        parents: [rootId]
      })
    });
  }

  async function listarIndiceNotas(rootId, carpetaFiltro = '') {
    const subcarpetas = await listarSubcarpetas(rootId);
    const todasCarpetas = [{ id: rootId, name: 'General' }].concat(subcarpetas);
    const carpetaPedida = normalizar(carpetaFiltro).replace(/^jarvis\s*\/\s*/, '');
    const carpetas = carpetaPedida ? todasCarpetas.filter(carpeta => normalizar(carpeta.name) === carpetaPedida) : todasCarpetas;

    const cargas = await Promise.all(
      carpetas.map(async (carpeta) => {
        const q = "mimeType='" + DOC_MIME + "' and '" + carpeta.id + "' in parents and trashed=false";
        const res = await dFetch(
          DRIVE_BASE + '/files?q=' + encodeURIComponent(q) + '&fields=files(id,name,webViewLink,modifiedTime,parents)&orderBy=modifiedTime desc&pageSize=100'
        );
        return (res.files || []).map(f => ({
          id: f.id,
          titulo: f.name,
          carpeta: carpeta.name,
          carpetaId: carpeta.id,
          url: f.webViewLink || ('https://docs.google.com/document/d/' + f.id + '/edit'),
          modificada: f.modifiedTime ? f.modifiedTime.substring(0, 10) : '',
          parents: f.parents || [carpeta.id]
        }));
      })
    );

    return {
      carpetas: subcarpetas.map(c => c.name),
      notas: cargas.flat()
    };
  }

  function limpiarMarkdownExportadoDrive(md) {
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
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function exportarDocAMarkdown(fileId) {
    try {
      const md = await dFetch(
        DRIVE_BASE + '/files/' + encodeURIComponent(fileId) + '/export?mimeType=text%2Fmarkdown',
        {},
        true
      );
      return limpiarMarkdownExportadoDrive(md);
    } catch (e) {
      const txt = await dFetch(
        DRIVE_BASE + '/files/' + encodeURIComponent(fileId) + '/export?mimeType=text%2Fplain',
        {},
        true
      );
      return String(txt || '').trim();
    }
  }

  function buscarNotaEnIndice(notas, tituloBuscado, carpetaFiltro = '') {
    const q = normalizar(tituloBuscado);
    const cFiltro = normalizar(carpetaFiltro);
    if (notaExacta) {
      const exactas = notas.filter(n => normalizar(n.titulo) === q && (!cFiltro || normalizar(n.carpeta) === cFiltro));
      return exactas.length === 1 ? exactas[0] : null;
    }
    const candidatas = cFiltro
      ? notas.filter(n => normalizar(n.carpeta).includes(cFiltro))
      : notas;

    const pool = candidatas.length > 0 ? candidatas : notas;
    return (
      pool.find(n => normalizar(n.titulo) === q) ||
      pool.find(n => normalizar(n.titulo).includes(q)) ||
      pool.find(n => q.includes(normalizar(n.titulo)) && normalizar(n.titulo).length >= 3) ||
      null
    );
  }

  try {
    const root = await obtenerOCrearCarpetaRaiz(!notaExacta && accion !== 'leer_nota_drive');
    if (!root) return {ok:false,error:'No encontré la carpeta Jarvis en Drive.'};

    if (accion === 'listar_notas_drive') {
      const indice = await listarIndiceNotas(root.id);
      const filtro = normalizar(args.carpeta || '');
      const filtradas = filtro
        ? indice.notas.filter(n => normalizar(n.carpeta).includes(filtro))
        : indice.notas;

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        carpeta_raiz: ROOT_FOLDER_NAME,
        carpetas: indice.carpetas,
        total: filtradas.length,
        notas: filtradas.map(n => ({
          titulo: n.titulo,
          carpeta: n.carpeta,
          modificada: n.modificada,
          url: n.url
        }))
      };
    }

    if (accion === 'leer_nota_drive') {
      const titulo = args.titulo || args.search_title;
      const {notas} = await listarIndiceNotas(root.id,args.carpeta);
      const coincidencias = notaExacta ? notas.filter(nota => normalizar(nota.titulo) === normalizar(titulo)) :
        coincidenciasDeLectura(notas,titulo);
      if (coincidencias.length !== 1) {
        const opciones = coincidencias.slice(0,4).map(nota => `«${nota.titulo}» (${nota.carpeta})`).join(', ');
        return {
          ok: false,
          _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
          error: opciones ? `Encontré varias notas que coinciden: ${opciones}. Indica el título o la carpeta.` :
            notaExacta ? 'No encontré una nota con ese título exacto.' : `No encontré una nota que coincida con «${titulo || ''}».`
        };
      }

      const [match] = coincidencias;
      const contenido = await exportarDocAMarkdown(match.id);

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        titulo: match.titulo,
        carpeta: match.carpeta,
        url: match.url,
        contenido_markdown: contenido,
        _docPreview: {
          id: match.id,
          titulo: match.titulo,
          carpeta: match.carpeta,
          url: match.url,
          modificada: match.modificada,
          contenido: contenido
        }
      };
    }

    if (accion === 'crear_nota_drive') {
      const titulo = String(args.titulo || '').trim();
      const contenido = String(args.contenido || '').trim();
      if (!titulo) return { ok: false, error: 'Falta el título de la nota.' };

      const carpetaDestino = await obtenerOCrearSubcarpeta(root.id, args.carpeta || '');
      const html = markdownAHtml(contenido);
      const mp = construirMultipart(
        {
          name: titulo,
          mimeType: DOC_MIME,
          parents: [carpetaDestino.id]
        },
        html
      );

      const creada = await dFetch(
        DRIVE_UPLOAD_BASE + '/files?uploadType=multipart&fields=id,name,webViewLink,modifiedTime',
        {
          method: 'POST',
          headers: { 'Content-Type': mp.contentType },
          body: mp.body
        }
      );

      const urlDoc = creada.webViewLink || ('https://docs.google.com/document/d/' + creada.id + '/edit');
      const nombreCarpeta = carpetaDestino.id === root.id ? 'General' : carpetaDestino.name;

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        mensaje: 'Nota "' + creada.name + '" creada en Jarvis/' + nombreCarpeta,
        titulo: creada.name,
        carpeta: nombreCarpeta,
        url: urlDoc,
        _docPreview: {
          id: creada.id,
          titulo: creada.name,
          carpeta: nombreCarpeta,
          url: urlDoc,
          modificada: creada.modifiedTime ? creada.modifiedTime.substring(0, 10) : '',
          contenido: contenido
        }
      };
    }

    if (accion === 'editar_nota_drive') {
      const indice = await listarIndiceNotas(root.id);
      const match = buscarNotaEnIndice(indice.notas, args.titulo || args.search_title, args.carpeta || '');
      if (!match) {
        return { ok: false, error: 'No encontré la nota "' + (args.titulo || args.search_title || '') + '" para editar.' };
      }

      const modo = normalizar(args.modo || 'reemplazar');
      let contenidoFinal = String(args.contenido || '').trim();

      if (modo === 'anadir' || modo === 'añadir' || modo === 'append') {
        const previo = await exportarDocAMarkdown(match.id);
        contenidoFinal = previo ? (previo + '\n\n' + contenidoFinal) : contenidoFinal;
      }

      const nuevoTitulo = String(args.nuevo_titulo || '').trim() || match.titulo;
      const html = markdownAHtml(contenidoFinal);
      const mp = construirMultipart({ name: nuevoTitulo }, html);

      const actualizada = await dFetch(
        DRIVE_UPLOAD_BASE + '/files/' + encodeURIComponent(match.id) + '?uploadType=multipart&fields=id,name,webViewLink,modifiedTime',
        {
          method: 'PATCH',
          headers: { 'Content-Type': mp.contentType },
          body: mp.body
        }
      );

      const urlDoc = actualizada.webViewLink || match.url;

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        mensaje: 'Nota "' + actualizada.name + '" actualizada en ' + match.carpeta,
        titulo: actualizada.name,
        carpeta: match.carpeta,
        url: urlDoc,
        _docPreview: {
          id: actualizada.id,
          titulo: actualizada.name,
          carpeta: match.carpeta,
          url: urlDoc,
          modificada: actualizada.modifiedTime ? actualizada.modifiedTime.substring(0, 10) : '',
          contenido: contenidoFinal
        }
      };
    }

    if (accion === 'organizar_nota_drive') {
      const indice = await listarIndiceNotas(root.id,notaExacta ? args.carpeta : '');
      const match = buscarNotaEnIndice(indice.notas, args.titulo || args.search_title,notaExacta ? args.carpeta : '');
      if (!match) {
        return { ok: false, error: 'No encontré la nota "' + (args.titulo || args.search_title || '') + '" para mover.' };
      }

      const carpetaDestino = notaExacta && normalizar(args.nueva_carpeta) === normalizar(match.carpeta)
        ? {id:match.carpetaId,name:match.carpeta}
        : await obtenerOCrearSubcarpeta(root.id, args.nueva_carpeta);
      const nuevoTitulo = String(args.nuevo_titulo || '').trim() || match.titulo;
      const removeParents = (match.parents || [match.carpetaId]).join(',');

      let urlPatch = DRIVE_BASE + '/files/' + encodeURIComponent(match.id) + '?fields=id,name,webViewLink';
      if (carpetaDestino.id !== match.carpetaId) {
        urlPatch += '&addParents=' + encodeURIComponent(carpetaDestino.id) + '&removeParents=' + encodeURIComponent(removeParents);
      }

      const movida = await dFetch(urlPatch, {
        method: 'PATCH',
        body: JSON.stringify({ name: nuevoTitulo })
      });

      const nombreCarpeta = carpetaDestino.id === root.id ? 'General' : carpetaDestino.name;
      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        mensaje: 'Nota "' + movida.name + '" movida de "' + match.carpeta + '" a "' + nombreCarpeta + '"',
        titulo: movida.name,
        carpeta_anterior: match.carpeta,
        carpeta_nueva: nombreCarpeta,
        url: movida.webViewLink || match.url
      };
    }

    if (accion === 'borrar_nota_drive') {
      const indice = await listarIndiceNotas(root.id,notaExacta ? args.carpeta : '');
      const match = buscarNotaEnIndice(indice.notas, args.titulo || args.search_title, args.carpeta || '');
      if (!match) {
        return { ok: false, error: 'No encontré la nota "' + (args.titulo || args.search_title || '') + '".' };
      }

      await dFetch(DRIVE_BASE + '/files/' + encodeURIComponent(match.id), {
        method: 'PATCH',
        body: JSON.stringify({ trashed: true })
      });

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        mensaje: 'Nota "' + match.titulo + '" enviada a la papelera de Drive',
        titulo: match.titulo,
        carpeta: match.carpeta
      };
    }

    return { ok: false, error: 'Acción de Drive no reconocida: ' + accion };
  } catch (err) {
    console.error('❌ Error Drive API (' + accion + '):', err.message);
    return {
      ok: false,
      error: err.message
    };
  }
}
