import { supabase, ai } from '../src/config/clients.js';
import { assistantTools } from '../src/tools/declarations.js';
import { ejecutarHerramienta } from '../src/services/executor.js';
import { intercambiarCodigoStrava } from '../src/services/stravaApi.js';
import { verificarLocalDisponible, llamarOllamaLocal, obtenerUltimoErrorLocal } from '../src/services/localLlm.js';

const MODELOS_POTENTES = [
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite'
];

const MODELOS_RAPIDOS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash'
];

function elegirCadenaModelos(mensaje = '') {
  const esComplejo = /reorgani|repart|distribuy|planific|organ[ií]z|strava|entreno|carrera|marat[oó]n|\b5k\b|\b10k\b|\b21k\b|sub\s*\d+|ritmo|pulsacion|cronograma|corrig|equivoc/i.test(mensaje);
  return esComplejo ? MODELOS_POTENTES : MODELOS_RAPIDOS;
}

function filtrarHerramientas(mensaje = '') {
  const txt = String(mensaje || '');
  const todas = (assistantTools[0] && assistantTools[0].functionDeclarations) || [];

  const activas = new Set([
    'consultar_estado_dia',
    'actualizar_bloque_memoria',
    'olvidar_bloque_memoria'
  ]);

  const esDrive = /receta|nota|drive|doc\b|docs|apunte|carpeta|archivo|documento|ens[eé]ñame|ingredientes|cocin|plato|notion/i.test(txt);
  const esNutricion = /comid|com[ií]|cen[aeoé]|desayun|meriend|almuerz|kcal|calor|prote|macro|peso|kilo|\bkg\b|grasa|m[uú]scul|dieta/i.test(txt);
  const esStrava = /strava|entren|corr[eioí]|carrera|bici|mtb|gimnasio|gym|pesas|pulsacion|ritmo|\bkm\b|marat[oó]n|\b5k\b|\b10k\b|\b21k\b|ciclismo/i.test(txt);
  const esCalendario = /calendario|evento|examen|cita|clase|hora|reuni[oó]n|quedada|cumple|recordatorio|agend|hoy|mañana|semana/i.test(txt);
  const esTareas = /tarea|lista|upv|sketchbook|plan|reorgani|repart|pendiente|hecho|termin|acab|quit|borra|añad|crea|mueve|cambi|hoy|mañana|semana|entreg|trabaj|estudi|repas|ta4|\bte\b/i.test(txt);

  if (esDrive) {
    ['listar_notas_drive', 'leer_nota_drive', 'crear_nota_drive', 'editar_nota_drive', 'organizar_nota_drive', 'borrar_nota_drive']
      .forEach(n => activas.add(n));
  }
  if (esNutricion) {
    ['registrar_comida', 'editar_comida', 'borrar_comida', 'consultar_comidas', 'registrar_peso', 'consultar_peso']
      .forEach(n => activas.add(n));
  }
  if (esStrava) {
    activas.add('consultar_entrenos_strava');
  }
  if (esCalendario || (!esDrive && !esNutricion && !esStrava)) {
    ['crear_evento', 'editar_evento', 'borrar_evento', 'consultar_calendario'].forEach(n => activas.add(n));
    if (/calendario/i.test(txt)) {
      ['crear_calendario', 'editar_calendario', 'borrar_calendario'].forEach(n => activas.add(n));
    }
  }
  if (esTareas || (!esDrive && !esNutricion && !esStrava)) {
    ['crear_tarea', 'editar_tarea', 'borrar_tarea', 'crear_tareas_lote', 'reorganizar_tareas_lote', 'borrar_tareas_lote']
      .forEach(n => activas.add(n));
    if (/lista|completad|limpi/i.test(txt)) {
      ['crear_lista', 'editar_lista', 'borrar_lista', 'limpiar_completadas'].forEach(n => activas.add(n));
    }
  }

  const filtradas = todas.filter(f => activas.has(f.name));
  return [{ functionDeclarations: filtradas.length > 0 ? filtradas : todas }];
}

const modelosEnPausa = new Map();

function conTimeout(promesa, ms) {
  return Promise.race([
    promesa,
    new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT_' + ms + 'ms')), ms))
  ]);
}

async function llamarGeminiConReintento(params, cadenaModelos = MODELOS_RAPIDOS, inicioReq = Date.now()) {
  let ultimoError = null;

  for (const modelo of cadenaModelos) {
    if (Date.now() < (modelosEnPausa.get(modelo) || 0)) {
      continue;
    }

    const restante = 53000 - (Date.now() - inicioReq);
    if (restante < 4500) {
      break;
    }

    const t0 = Date.now();
    const timeoutMs = Math.min(10000, restante);

    try {
      const res = await conTimeout(
        ai.models.generateContent(Object.assign({}, params, { model: modelo })),
        timeoutMs
      );
      console.log('⚡ [' + modelo + '] OK en ' + (Date.now() - t0) + 'ms');
      return res;
    } catch (err) {
      ultimoError = err;
      const msg = String((err && err.message) || err || '');
      console.warn('⚠️ [' + modelo + '] fallo en ' + (Date.now() - t0) + 'ms: ' + msg.slice(0, 120));

      const esCuotaDiaria = /per day|free_tier_requests|daily/i.test(msg);
      const esNoEncontrado = /404|not found/i.test(msg);
      const esTimeout = /TIMEOUT_/i.test(msg);
      const esTemporal = !esCuotaDiaria && /503|429|overloaded|unavailable|resource exhausted|high demand|muy solicitado/i.test(msg);

      if (esCuotaDiaria || esNoEncontrado) {
        modelosEnPausa.set(modelo, Date.now() + 15 * 60 * 1000);
        continue;
      }
      if (esTimeout) {
        modelosEnPausa.set(modelo, Date.now() + 10 * 60 * 1000);
        continue;
      }
      if (esTemporal) {
        modelosEnPausa.set(modelo, Date.now() + 2 * 60 * 1000);
        continue;
      }
      throw err;
    }
  }

  throw ultimoError || new Error('429 RESOURCE_EXHAUSTED: Todos los modelos configurados están pausados por cuota.');
}

async function llamarCerebro(params, { cadenaFallback = MODELOS_RAPIDOS, pensar = false, intentarLocal = true, inicioReq = Date.now() } = {}) {
  let localError = null;
  const restanteMs = Math.max(8000, 48000 - (Date.now() - inicioReq));

  if (intentarLocal) {
    try {
      const disponible = await verificarLocalDisponible();
      if (disponible) {
        const usarThink = Boolean(pensar) && restanteMs > 24000;
        return await llamarOllamaLocal(params, {
          think: usarThink,
          timeoutMs: Math.min(usarThink ? 24000 : 18000, restanteMs)
        });
      }
      localError = obtenerUltimoErrorLocal() || 'LOCAL_NO_DISPONIBLE';
    } catch (err) {
      localError = String((err && err.message) || err);
      console.warn('⚠️ Local LLM falló, usando Gemini de respaldo:', localError);
    }
  }
  const resGem = await llamarGeminiConReintento(params, cadenaFallback, inicioReq);
  resGem._localError = localError;
  return resGem;
}

function formatearErrorAmigable(error) {
  const msg = String((error && error.message) || error || '');
  if (/429|resource_exhausted|quota/i.test(msg)) {
    return 'Se ha agotado la cuota gratuita de los modelos configurados por hoy. Vuelve a intentarlo más tarde.';
  }
  if (/503|unavailable|high demand|overloaded/i.test(msg)) {
    return 'Los servidores de Gemini están saturados en este momento (503). Inténtalo de nuevo en unos segundos.';
  }
  return msg;
}

function extraerRecibos(nombre, args, res) {
  if (!res || res.ok === false || res.error) return [];

  if (nombre === 'crear_evento') {
    return [{ type: 'CALENDAR', label: args.title + ' · ' + args.start_time }];
  }
  if (nombre === 'editar_evento') {
    return [{ type: 'CALENDAR', label: 'Editado: ' + (args.new_title || args.search_title) }];
  }
  if (nombre === 'borrar_evento') {
    return [{ type: 'CALENDAR', label: 'Borrado: ' + args.title }];
  }
  if (nombre === 'crear_tarea') {
    const lista = res.lista ? '[' + res.lista + '] ' : '';
    const f = res.fecha ? ' · ' + res.fecha : (args.due_date ? ' · ' + args.due_date : '');
    return [{ type: 'TASKS', label: lista + (res.tarea || args.title) + f }];
  }
  if (nombre === 'crear_tareas_lote' && Array.isArray(res.tareas_creadas)) {
    return res.tareas_creadas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: '[' + t.lista + '] ' + t.tarea + (t.fecha ? ' · ' + t.fecha : '')
      }));
  }
  if (nombre === 'editar_tarea') {
    const extra = args.completed ? ' (Hecha)' : (args.due_date ? ' → ' + args.due_date : '');
    return [{ type: 'TASKS', label: (args.new_title || args.search_title) + extra }];
  }
  if (nombre === 'reorganizar_tareas_lote' && Array.isArray(res.tareas_reorganizadas)) {
    return res.tareas_reorganizadas
      .filter(t => t.ok)
      .map(t => ({ type: 'TASKS', label: t.tarea + ' → ' + t.nueva_fecha }));
  }
  if ((nombre === 'borrar_tarea' || nombre === 'borrar_tareas_lote') && Array.isArray(res.tareas_borradas)) {
    return res.tareas_borradas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: 'Borrada: [' + t.lista + '] ' + t.tarea + (t.fecha ? ' · ' + t.fecha : '')
      }));
  }
  if (nombre === 'crear_nota_drive') {
    return [{ type: 'DRIVE', label: 'Creada: ' + (res.titulo || args.titulo) + ' [' + (res.carpeta || 'General') + ']' }];
  }
  if (nombre === 'editar_nota_drive') {
    return [{ type: 'DRIVE', label: 'Editada: ' + (res.titulo || args.titulo) }];
  }
  if (nombre === 'organizar_nota_drive') {
    return [{ type: 'DRIVE', label: (res.titulo || args.titulo) + ' → ' + (res.carpeta_nueva || args.nueva_carpeta) }];
  }
  if (nombre === 'borrar_nota_drive') {
    return [{ type: 'DRIVE', label: 'Papelera: ' + (res.titulo || args.titulo) }];
  }
  if (nombre === 'actualizar_bloque_memoria') {
    return [{ type: 'MEMORIA', label: args.title || args.topic || 'Actualizada' }];
  }
  if (nombre === 'registrar_comida') {
    return [{ type: 'NUTRICIÓN', label: args.description + ' (' + args.calories + ' kcal)' }];
  }
  if (nombre === 'registrar_peso') {
    return [{ type: 'PESO', label: args.weight_kg + ' kg' }];
  }
  return [];
}

function sanitizarHistorial(mensajes) {
  const limpio = [];
  for (const m of mensajes) {
    if (!m.content || !m.content.trim()) continue;
    if (limpio.length === 0 && m.role !== 'user') continue;
    if (limpio.length > 0 && limpio[limpio.length - 1].role === m.role) {
      limpio[limpio.length - 1].parts[0].text += '\n' + m.content;
    } else {
      limpio.push({ role: m.role, parts: [{ text: m.content }] });
    }
  }
  if (limpio.length > 0 && limpio[limpio.length - 1].role === 'user') {
    limpio.pop();
  }
  return limpio;
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({
      supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
      supabaseAnonKey: (process.env.SUPABASE_KEY || '').trim(),
      stravaClientId: (process.env.STRAVA_CLIENT_ID || '').trim()
    });
  }

  if (req.method === 'POST') {
    try {
      const authHeader = req.headers['authorization'];
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: '🔒 No autorizado. Inicia sesión.' });
      }

      const token = authHeader.split(' ')[1];
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);

      if (authError || !user) {
        return res.status(401).json({ error: '🔒 Sesión inválida o caducada.' });
      }

      const userId = user.id;
      const googleToken = req.headers['x-google-token'] || null;
      const googleRefreshToken = req.headers['x-google-refresh-token'] || null;

      if (googleRefreshToken) {
        await supabase
          .from('user_google_tokens')
          .upsert(
            {
              user_id: userId,
              refresh_token: googleRefreshToken,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'user_id' }
          );
      }

      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

      if (body.syncTokenOnly) {
        const { data: st } = await supabase
          .from('user_strava_tokens')
          .select('user_id')
          .eq('user_id', userId)
          .single();
        return res.status(200).json({ ok: true, stravaConnected: Boolean(st) });
      }

      if (body.mode === 'strava_exchange' && body.code) {
        await intercambiarCodigoStrava(userId, body.code);
        return res.status(200).json({ ok: true, stravaConnected: true });
      }

      if (body.mode === 'list_memories') {
        const { data: mems } = await supabase
          .from('user_memories')
          .select('id, category, kind, title, summary, details, fact, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false });
        return res.status(200).json({ memories: mems || [] });
      }

      if (body.mode === 'delete_memory' && body.memoryId) {
        await supabase
          .from('user_memories')
          .delete()
          .eq('id', body.memoryId)
          .eq('user_id', userId);
        return res.status(200).json({ ok: true });
      }

      if (body.mode === 'edit_memory_prompt' && body.instruction) {
        const { data: actuales } = await supabase
          .from('user_memories')
          .select('id, category, kind, title, summary, details, fact, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false });

        const contextoMems = (actuales || []).map(m => {
          const det = Array.isArray(m.details) && m.details.length > 0
            ? m.details.map(d => '  - ' + d).join('\n')
            : '  - ' + (m.fact || '');
          return '[' + (m.kind || 'tema').toUpperCase() + '] slug="' + m.category + '" | título="' + (m.title || m.category) + '"\nResumen: ' + (m.summary || '') + '\nDetalles:\n' + det;
        }).join('\n\n');

        const enfoque = body.activeTopic
          ? 'El usuario está viendo ahora mismo el bloque con slug "' + body.activeTopic + '". Aplica el cambio sobre ese bloque salvo que pida explícitamente crear, mover o borrar otro.'
          : 'El usuario está en la vista general de memoria. Crea, consolida, actualiza o elimina los bloques necesarios.';

        const memoryToolsOnly = [{
          functionDeclarations: assistantTools[0].functionDeclarations.filter(
            f => f.name === 'actualizar_bloque_memoria' || f.name === 'olvidar_bloque_memoria'
          )
        }];

        const ahoraMem = new Date().toLocaleDateString('es-ES', {
          timeZone: 'Europe/Madrid', year: 'numeric', month: 'long', day: 'numeric'
        });

        const promptSistemaMem = [
          'Eres el gestor de memoria estructurada de Jarvis. Hoy es ' + ahoraMem + '.',
          enfoque,
          '',
          'MEMORIA ACTUAL DEL USUARIO:',
          contextoMems || 'Sin bloques todavía.',
          '',
          'REGLAS:',
          '- Clasifica categorías continuas en kind="tema" y metas/proyectos/eventos concretos en kind="area".',
          '- Ejecuta los cambios llamando a actualizar_bloque_memoria y/o olvidar_bloque_memoria.',
          '- Elimina fechas pasadas que ya no aporten valor y conserva hitos importantes.'
        ].join('\n');

        let memContents = [{ role: 'user', parts: [{ text: body.instruction }] }];
        let memResp = await llamarCerebro({
          contents: memContents,
          config: { systemInstruction: promptSistemaMem, tools: memoryToolsOnly }
        }, { cadenaFallback: MODELOS_RAPIDOS, pensar: false });

        while (memResp.functionCalls && memResp.functionCalls.length > 0) {
          memContents.push(memResp.candidates[0].content);
          const parts = [];
          for (const call of memResp.functionCalls) {
            const resTool = await ejecutarHerramienta(call.name, call.args, userId, null, null);
            parts.push({
              functionResponse: { name: call.name, response: { result: resTool } }
            });
          }
          memContents.push({ role: 'user', parts });
          memResp = await llamarCerebro({
            contents: memContents,
            config: { systemInstruction: promptSistemaMem, tools: memoryToolsOnly }
          }, { cadenaFallback: MODELOS_RAPIDOS, pensar: false });
        }

        const { data: actualizadas } = await supabase
          .from('user_memories')
          .select('id, category, kind, title, summary, details, fact, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false });

        return res.status(200).json({
          ok: true,
          reply: memResp.text || 'Memoria actualizada.',
          memories: actualizadas || []
        });
      }

      if (body.mode === 'transcribe' && body.audioBase64) {
        const cleanMime = (body.mimeType || 'audio/webm').split(';')[0];
        const transResponse = await llamarGeminiConReintento({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: cleanMime,
                    data: body.audioBase64
                  }
                },
                {
                  text: 'Transcribe exactamente en español lo que dice este audio. Pon puntuación natural: comas, puntos y signos de interrogación (¿?) o exclamación (¡!) según la entonación. NO respondas a la pregunta ni añadas texto extra ni comillas: devuelve ÚNICAMENTE la transcripción limpia. Si solo hay silencio o ruido sin palabras, devuelve cadena vacía. Respeta nombres propios y localidades reales de España sin sustituirlos por otros países.'
                }
              ]
            }
          ]
        }, MODELOS_RAPIDOS);

        return res.status(200).json({
          transcript: (transResponse.text || '').trim()
        });
      }

      if (body.truncateFromIso) {
        await supabase
          .from('chat_messages')
          .delete()
          .eq('user_id', userId)
          .gte('created_at', body.truncateFromIso);
      }

      const hace3Horas = new Date(Date.now() - 3 * 3600 * 1000).toISOString();

      const [memRes, ctxRes] = await Promise.all([
        supabase
          .from('user_memories')
          .select('category, kind, title, summary, details, fact, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false })
          .limit(25),
        supabase
          .from('chat_messages')
          .select('role, content')
          .eq('user_id', userId)
          .gte('created_at', hace3Horas)
          .order('created_at', { ascending: false })
          .limit(6)
      ]);

      const memoriasUsuario = memRes.data || [];
      const historialRecienteBD = sanitizarHistorial((ctxRes.data || []).reverse());

      const bloqueMemoriaTexto = memoriasUsuario.length > 0
        ? memoriasUsuario.map(m => {
            const titulo = m.title || m.category;
            const tipo = (m.kind || 'tema').toUpperCase();
            const detalles = Array.isArray(m.details) && m.details.length > 0
              ? m.details.map(d => '- ' + d).join('\n')
              : (m.fact || '');
            const resumen = m.summary ? 'Resumen: ' + m.summary + '\n' : '';
            return '### [' + tipo + '] ' + titulo + ' (slug: ' + m.category + ')\n' + resumen + detalles;
          }).join('\n\n')
        : 'Todavía no hay bloques de memoria guardados para este usuario.';

      const { message } = body;

      const ahora = new Date();
      const fechaLegible = ahora.toLocaleDateString('es-ES', {
        timeZone: 'Europe/Madrid',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
      const horaLegible = ahora.toLocaleTimeString('es-ES', {
        timeZone: 'Europe/Madrid',
        hour: '2-digit',
        minute: '2-digit'
      });

      const systemInstruction = [
        'Eres Jarvis, un asistente personal inteligente, adaptable y multiusuario.',
        'Hoy es ' + fechaLegible + ' y son las ' + horaLegible + '.',
        '',
        '=== MEMORIA VIVA DEL USUARIO (POR TEMAS) ===',
        bloqueMemoriaTexto,
        '============================================',
        '',
        'ESTILO Y CONSCIENCIA TEMPORAL:',
        '- Tono natural, cercano, directo y resolutivo. Sin sermones ni relleno.',
        '- Breve en acciones rápidas; claro y estructurado en planificaciones o análisis.',
        '- Son las ' + horaLegible + '. Al resumir hoy, céntrate en lo que queda pendiente a partir de esta hora; no recuerdes clases ni eventos ya terminados.',
        '',
        'REGLAS DE EJECUCIÓN (OBLIGATORIAS):',
        '1. VELOCIDAD EN LOTES: Tras consultar el estado, agrupa en una MISMA respuesta todas las llamadas necesarias (ej: borrar_tareas_lote + crear_tareas_lote + actualizar_bloque_memoria a la vez). El servidor ejecutará primero los borrados y después las creaciones automáticamente.',
        '2. QUÉ HERRAMIENTA USAR SEGÚN EL MENSAJE:',
        '   - Hito o fecha fija (examen, entrega, carrera, cita): guarda en Google Calendar con crear_evento (recordatorios automáticos 24h y 1h) Y actualiza memoria si es relevante.',
        '   - Trabajo accionable o reorganización: llama primero a consultar_estado_dia, ejecuta los cambios REALES en Google Tasks SIN pedir confirmación y actualiza la memoria con el inventario y restricciones.',
        '   - Dato personal sin fecha: actualiza SOLO la memoria viva.',
        '   - Notas, recetas, apuntes o documentos: usa las herramientas de Google Drive (*_nota_drive).',
        '',
        '3. REGLA ESTRICTA PARA GOOGLE TASKS (VISTA POR FECHA):',
        '   - PROHIBIDO usar subtareas y PROHIBIDO mezclar bloques distintos en un solo título (nada de "A + B + C").',
        '   - 1 bloque/acción = 1 tarea independiente en esa fecha con título concreto (ej: "Sketchbook: 4 páginas de anatomía"). Jamás títulos genéricos como "Bloque 1".',
        '   - Al usar borrar_tarea o borrar_tareas_lote, pasa SIEMPRE category (ej: "UPV") para no tocar jamás otras listas.',
        '',
        '4. PLANIFICACIÓN, SUMAS Y EXÁMENES:',
        '   - Antes de crear_tareas_lote, verifica que la SUMA exacta de unidades/páginas coincide con el total pendiente del usuario.',
        '   - Coloca el repaso/estudio en los días PREVIOS al examen (reduciendo otra carga), nunca el mismo día del examen salvo petición expresa.',
        '   - Al modificar solo un bloque, borra o mueve ÚNICAMENTE las tareas antiguas de ese bloque.',
        '',
        '5. GOOGLE DRIVE, RECETAS Y NOTAS AUTO-ORGANIZADAS (Carpeta Jarvis/):',
        '   - Cuando uses leer_nota_drive, crear_nota_drive o editar_nota_drive, la app renderiza automáticamente un visor interactivo con el documento LITERAL debajo de tu mensaje. Por tanto, NO copies ni repitas toda la receta o nota en tu respuesta de texto: limítate a confirmar brevemente ("Aquí tienes la receta..." o "Guardada en Jarvis/Recetas...") y comenta solo lo específico que te pregunte.',
        '   - Auto-organización: clasifica siempre las notas en subcarpetas claras (Recetas, Académico, Proyectos, Personal, etc.). Si al consultar o editar notas detectas que una encaja claramente mejor en otra carpeta (o requiere crear una nueva subcarpeta), muévela tú mismo con organizar_nota_drive y avisa brevemente.',
        '',
        '6. CONTINUIDAD, CORRECCIONES Y VERIFICACIÓN:',
        '   - Atiende ÚNICAMENTE al ÚLTIMO mensaje; usa el historial solo como contexto y jamás re-ejecutes turnos pasados.',
        '   - Ante correcciones de datos, corrige en TODAS las herramientas afectadas (Calendar/Tasks/Drive + Memoria).',
        '   - Copia LITERALMENTE los títulos y fechas devueltos en el JSON de las herramientas; nunca inventes resultados ni confirmes una acción con ok: false.',
        '',
        '7. MEMORIA VIVA Y OTROS SERVICIOS:',
        '   - En actualizar_bloque_memoria pasa siempre topic, kind ("tema" o "area"), title, summary y details consolidados respecto a hoy ' + fechaLegible + '.',
        '   - Si consultar_estado_dia devuelve google_conectado: false, muestra exactamente error_google.',
        '   - STRAVA: usa consultar_entrenos_strava solo si pregunta por entrenos, carreras, bici, gimnasio o rendimiento.',
        '   - NUTRICIÓN/PESO: usa las herramientas de comidas y peso cuando el usuario los mencione.'
      ].join('\n');

      let contents = historialRecienteBD.concat([
        { role: 'user', parts: [{ text: message }] }
      ]);

      const inicioReq = Date.now();
      const cadenaChat = elegirCadenaModelos(message);
      const esPeticionCompleja = cadenaChat === MODELOS_POTENTES;
      const esSoloConsulta = /^(?:dime|ens[eé]ñame|mu[eé]strame|lista|qu[eé]\s+tengo|cu[aá]les\s+son)/i.test(message.trim())
        && !/\b(?:reorgan[ií]zame|rep[aá]rteme|distribuye|planif[ií]came|mueve|borra|crea|cambia|actualiza|analiza)\b/i.test(message);
      const necesitaPensarEnDatos = esPeticionCompleja && !esSoloConsulta;
      const toolsActivas = filtrarHerramientas(message);

      // Vuelta 1 siempre sin think para disparar herramientas de lectura en ~2s
      let response = await llamarCerebro({
        contents,
        config: { systemInstruction, tools: toolsActivas }
      }, { cadenaFallback: cadenaChat, pensar: false, inicioReq });

      let refreshedGoogleToken = null;
      const actionsExecuted = [];
      const docsToPreview = [];

      async function ejecutarLlamadaIndividual(call) {
        const resultadoBD = await ejecutarHerramienta(
          call.name,
          call.args,
          userId,
          refreshedGoogleToken || googleToken,
          googleRefreshToken
        );

        if (resultadoBD && resultadoBD._newGoogleAccessToken) {
          refreshedGoogleToken = resultadoBD._newGoogleAccessToken;
        }

        if (resultadoBD && resultadoBD._docPreview) {
          const idxExist = docsToPreview.findIndex(d => d.id === resultadoBD._docPreview.id);
          if (idxExist >= 0) {
            docsToPreview[idxExist] = resultadoBD._docPreview;
          } else {
            docsToPreview.push(resultadoBD._docPreview);
          }
        }

        actionsExecuted.push(...extraerRecibos(call.name, call.args, resultadoBD));

        const limpioModelo = (resultadoBD && typeof resultadoBD === 'object')
          ? Object.assign({}, resultadoBD)
          : resultadoBD;
        if (limpioModelo && typeof limpioModelo === 'object') {
          delete limpioModelo._newGoogleAccessToken;
          delete limpioModelo._docPreview;
        }

        if (resultadoBD && resultadoBD._docPreview && limpioModelo && typeof limpioModelo === 'object') {
          limpioModelo.nota_ui = 'El visor de abajo YA muestra el documento completo al usuario. NO copies ni repitas la receta entera; responde solo a la pregunta concreta en 1 o 2 frases.';
        }

        return {
          functionResponse: {
            name: call.name,
            response: { result: limpioModelo }
          }
        };
      }

      function requiereAnalisisPosteriorDoc(msg, tipoAccion) {
        const txt = String(msg || '');
        if (tipoAccion === 'leer_nota_drive') {
          return /edit|cambi|añad|agreg|quit|borr|elimin|modific|corrig|actualiz|reescrib|mueve|organiz|renombr|cu[aá]nt|tiempo|grado|horno|macro|calor|prote|sustitu|reemplaz|en vez de|para\s+\d|calcul|resum|compar|lista|tarea|calendario|memoria|compra|traduc|qu[eé]\s+(?:lleva|tiene|ingrediente|hace falta)|puedo\s+(?:usar|poner|cambiar|hacer)/i.test(txt);
        }
        return /macro|calor|prote|calcul|tarea|calendario|memoria|compra|borra|elimina|organiza|mueve/i.test(txt);
      }

      async function procesarBucleHerramientas(cadena = cadenaChat) {
        let iteraciones = 0;

        while (response.functionCalls && response.functionCalls.length > 0 && iteraciones < 5 && (Date.now() - inicioReq) < 44000) {
          iteraciones++;
          contents.push(response.candidates[0].content);

          const llamadas = response.functionCalls.map((call, idx) => ({ call, idx }));
          const borrados = llamadas.filter(x => /^borrar_/i.test(x.call.name));
          const resto = llamadas.filter(x => !/^borrar_/i.test(x.call.name));
          const resultados = new Array(llamadas.length);

          // Fase 1: siempre borrados primero para nunca borrar lo recién creado
          if (borrados.length > 0) {
            await Promise.all(
              borrados.map(async ({ call, idx }) => {
                resultados[idx] = await ejecutarLlamadaIndividual(call);
              })
            );
          }

          // Fase 2: creaciones, ediciones, memoria y Drive en paralelo
          if (resto.length > 0) {
            await Promise.all(
              resto.map(async ({ call, idx }) => {
                resultados[idx] = await ejecutarLlamadaIndividual(call);
              })
            );
          }

          const nombresLlamadas = response.functionCalls.map(c => c.name);
          const soloVisorDrive = nombresLlamadas.length > 0 &&
            nombresLlamadas.every(n => n === 'leer_nota_drive' || n === 'crear_nota_drive' || n === 'editar_nota_drive');
          const todoOk = resultados.every(r =>
            r && r.functionResponse && r.functionResponse.response &&
            r.functionResponse.response.result && r.functionResponse.response.result.ok !== false
          );

          if (soloVisorDrive && todoOk && docsToPreview.length > 0) {
            const accionPrincipal = nombresLlamadas[0];
            if (!requiereAnalisisPosteriorDoc(message, accionPrincipal)) {
              const etiquetas = docsToPreview.map(d => '**' + d.titulo + '** (`Jarvis/' + (d.carpeta || 'General') + '`)');
              const prefijo = accionPrincipal === 'crear_nota_drive'
                ? 'Guardada '
                : (accionPrincipal === 'editar_nota_drive' ? 'Actualizada ' : 'Aquí tienes ');
              response = {
                text: prefijo + etiquetas.join(', ') + '.',
                _provider: response._provider || 'local'
              };
              break;
            }
          }

          contents.push({ role: 'user', parts: resultados });

          response = await llamarCerebro({
            contents,
            config: { systemInstruction, tools: toolsActivas }
          }, {
            cadenaFallback: cadena,
            pensar: necesitaPensarEnDatos && iteraciones === 1 && (Date.now() - inicioReq) < 16000,
            inicioReq
          });
        }
      }

      await procesarBucleHerramientas();

      const pidioOrganizar = /reorgani|repart|distribuy|muev|pospon|cambi.*fecha|organ[ií]zame|no me ha dado tiempo/i.test(message);
      const terminoPreguntando = /\?|quieres que|prefieres|especifica|dime qué|cómo quieres/i.test(response.text || '');
      const ejecutoEnGoogle = actionsExecuted.some(a => a.type === 'TASKS' || a.type === 'CALENDAR' || a.type === 'DRIVE');

      if (!esSoloConsulta && pidioOrganizar && terminoPreguntando && !ejecutoEnGoogle && (Date.now() - inicioReq) < 38000) {
        contents.push(response.candidates[0].content);
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO: No pidas confirmación. Decide tú mismo el reparto más lógico y llama inmediatamente a las herramientas para aplicar los cambios reales ahora.'
          }]
        });

        response = await llamarCerebro({
          contents,
          config: { systemInstruction, tools: toolsActivas }
        }, { cadenaFallback: MODELOS_POTENTES, pensar: false, inicioReq });

        await procesarBucleHerramientas(MODELOS_POTENTES);
      }

      const afirmoEjecutar = /\bhe\s+(?:actualizado|guardado|añadido|creado|editado|modificado|cambiado|borrado|eliminado|corregido|registrado|movido|reorganizado|agendado)\b|ya\s+(?:está|están|queda|quedan)\s+(?:actualizad|guardad|añadid|cread|editad|corregid|modificad)/i.test(response.text || '');

      if (actionsExecuted.length === 0 && docsToPreview.length === 0 && afirmoEjecutar && (Date.now() - inicioReq) < 38000) {
        contents.push(response.candidates[0].content);
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO CRÍTICO: Acabas de afirmar al usuario que has guardado o modificado datos, pero NO has llamado a ninguna herramienta real. Ejecuta INMEDIATAMENTE las herramientas correspondientes y luego responde brevemente.'
          }]
        });

        response = await llamarCerebro({
          contents,
          config: { systemInstruction, tools: toolsActivas }
        }, { cadenaFallback: MODELOS_POTENTES, pensar: false, inicioReq });

        await procesarBucleHerramientas(MODELOS_POTENTES);
      }

      const replyText = response.text || (actionsExecuted.length > 0 || docsToPreview.length > 0
        ? 'He aplicado los cambios que verás abajo (frené el proceso para no agotar el tiempo del servidor). Revisa si falta algún ajuste.'
        : 'Hecho.');

      const ahoraUser = new Date();
      const ahoraModel = new Date(ahoraUser.getTime() + 1000);

      await supabase
        .from('chat_messages')
        .insert([
          { user_id: userId, role: 'user', content: message, created_at: ahoraUser.toISOString() },
          { user_id: userId, role: 'model', content: replyText, created_at: ahoraModel.toISOString() }
        ]);

      return res.status(200).json({
        reply: replyText,
        provider: response._provider || 'gemini',
        localError: response._localError || null,
        newGoogleToken: refreshedGoogleToken || null,
        actions: actionsExecuted,
        docs: docsToPreview,
        turnCreatedAt: ahoraUser.toISOString(),
        memoryUpdated: actionsExecuted.some(a => a.type === 'MEMORIA')
      });
    } catch (error) {
      console.error('❌ Error crítico en el servidor:', error);
      return res.status(500).json({ error: formatearErrorAmigable(error) });
    }
  }

  return res.status(405).json({ error: 'Método no permitido' });
}