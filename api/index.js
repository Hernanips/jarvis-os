import { supabase, ai } from '../src/config/clients.js';
import { assistantTools } from '../src/tools/declarations.js';
import { ejecutarHerramienta } from '../src/services/executor.js';
import { intercambiarCodigoStrava } from '../src/services/stravaApi.js';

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

// Detecta si la petición requiere razonamiento complejo (planificar, analizar Strava, lotes grandes)
function elegirCadenaModelos(mensaje = '') {
  const esComplejo = /reorgani|repart|distribuy|planific|organ[ií]z|strava|entreno|carrera|marat[oó]n|\b5k\b|\b10k\b|\b21k\b|sub\s*\d+|ritmo|pulsacion|cronograma|corrig|equivoc|subtarea/i.test(mensaje);
  return esComplejo ? MODELOS_POTENTES : MODELOS_RAPIDOS;
}

const modelosEnPausa = new Map(); // modelo -> timestamp hasta cuándo saltarlo

function conTimeout(promesa, ms) {
  return Promise.race([
    promesa,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`TIMEOUT_${ms}ms`)), ms))
  ]);
}

async function llamarGeminiConReintento(params, cadenaModelos = MODELOS_RAPIDOS) {
  let ultimoError = null;

  for (const modelo of cadenaModelos) {
    if (Date.now() < (modelosEnPausa.get(modelo) || 0)) {
      continue;
    }

    const t0 = Date.now();
    const timeoutMs = /lite/i.test(modelo) ? 10000 : 10000;

    try {
      const res = await conTimeout(
        ai.models.generateContent({ ...params, model: modelo }),
        timeoutMs
      );
      console.log(`⚡ [${modelo}] OK en ${Date.now() - t0}ms`);
      return res;
    } catch (err) {
      ultimoError = err;
      const msg = String(err?.message || err || '');
      console.warn(`⚠️ [${modelo}] fallo en ${Date.now() - t0}ms: ${msg.slice(0, 120)}`);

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

      // En picos 503 saltamos directamente al siguiente modelo en vez de esperar
      if (esTemporal) {
        modelosEnPausa.set(modelo, Date.now() + 2 * 60 * 1000);
        continue;
      }

      throw err;
    }
  }

  throw ultimoError || new Error('429 RESOURCE_EXHAUSTED: Todos los modelos configurados están pausados por cuota.');
}

function formatearErrorAmigable(error) {
  const msg = String(error?.message || error || '');
  if (/429|resource_exhausted|quota/i.test(msg)) {
    return 'Se ha agotado la cuota gratuita de los modelos configurados por hoy. Vuelve a intentarlo más tarde o añade otro modelo de respaldo en api/index.js.';
  }
  if (/503|unavailable|high demand|overloaded/i.test(msg)) {
    return 'Los servidores de Gemini están saturados en este momento (503). Inténtalo de nuevo en unos segundos.';
  }
  return msg;
}

// Construye recibos verificados únicamente cuando la herramienta devolvió éxito real
function extraerRecibos(nombre, args, res) {
  if (!res || res.ok === false || res.error) return [];

  if (nombre === 'crear_evento') {
    return [{ type: 'CALENDAR', label: `${args.title} · ${args.start_time}` }];
  }
  if (nombre === 'editar_evento') {
    return [{ type: 'CALENDAR', label: `Editado: ${args.new_title || args.search_title}` }];
  }
  if (nombre === 'borrar_evento') {
    return [{ type: 'CALENDAR', label: `Borrado: ${args.title}` }];
  }
  if (nombre === 'crear_tarea') {
    const lista = res.lista ? `[${res.lista}] ` : '';
    const f = res.fecha ? ` · ${res.fecha}` : (args.due_date ? ` · ${args.due_date}` : '');
    const subTxt = Array.isArray(res.subtareas) && res.subtareas.length > 0 ? ` (+${res.subtareas.length} subtareas)` : '';
    return [{ type: 'TASKS', label: `${lista}${res.tarea || args.title}${f}${subTxt}` }];
  }
  if (nombre === 'crear_tareas_lote' && Array.isArray(res.tareas_creadas)) {
    return res.tareas_creadas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: `[${t.lista}] ${t.tarea}${t.fecha ? ' · ' + t.fecha : ''}${Array.isArray(t.subtareas) && t.subtareas.length > 0 ? ` (+${t.subtareas.length} sub)` : ''}`
      }));
  }
  if (nombre === 'editar_tarea') {
    const extra = args.completed ? ' (Hecha)' : (args.due_date ? ` → ${args.due_date}` : '');
    return [{ type: 'TASKS', label: `${args.new_title || args.search_title}${extra}` }];
  }
  if (nombre === 'reorganizar_tareas_lote' && Array.isArray(res.tareas_reorganizadas)) {
    return res.tareas_reorganizadas
      .filter(t => t.ok)
      .map(t => ({ type: 'TASKS', label: `${t.tarea} → ${t.nueva_fecha}` }));
  }
  if ((nombre === 'borrar_tarea' || nombre === 'borrar_tareas_lote') && Array.isArray(res.tareas_borradas)) {
    return res.tareas_borradas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: `Borrada: [${t.lista}] ${t.tarea}${t.fecha ? ' · ' + t.fecha : ''}`
    }));
  }
  if (nombre === 'actualizar_bloque_memoria') {
    return [{ type: 'MEMORIA', label: args.title || args.topic || 'Actualizada' }];
  }
  if (nombre === 'registrar_comida') {
    return [{ type: 'NUTRICIÓN', label: `${args.description} (${args.calories} kcal)` }];
  }
  if (nombre === 'registrar_peso') {
    return [{ type: 'PESO', label: `${args.weight_kg} kg` }];
  }
  return [];
}

// Asegura alternancia estricta user -> model exigida por Gemini
function sanitizarHistorial(mensajes) {
  const limpio = [];
  for (const m of mensajes) {
    if (!m.content || !m.content.trim()) continue;
    if (limpio.length === 0 && m.role !== 'user') continue;
    if (limpio.length > 0 && limpio[limpio.length - 1].role === m.role) {
      limpio[limpio.length - 1].parts[0].text += `\n${m.content}`;
    } else {
      limpio.push({ role: m.role, parts: [{ text: m.content }] });
    }
  }
  // Si el último guardado era 'user' (por un corte previo), lo descartamos para evitar doble 'user'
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

      // 1. Ping exclusivo para sincronizar refresh_token y estado de Strava
      if (body.syncTokenOnly) {
        const { data: st } = await supabase
          .from('user_strava_tokens')
          .select('user_id')
          .eq('user_id', userId)
          .single();
        return res.status(200).json({ ok: true, stravaConnected: Boolean(st) });
      }

      // 1b. Canjear código OAuth de Strava
      if (body.mode === 'strava_exchange' && body.code) {
        await intercambiarCodigoStrava(userId, body.code);
        return res.status(200).json({ ok: true, stravaConnected: true });
      }

      // 2. Gestión directa del panel visual de Memorias estilo Claude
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
            ? m.details.map(d => `  - ${d}`).join('\n')
            : `  - ${m.fact || ''}`;
          return `[${(m.kind || 'tema').toUpperCase()}] slug="${m.category}" | título="${m.title || m.category}"\nResumen: ${m.summary || ''}\nDetalles:\n${det}`;
        }).join('\n\n');

        const enfoque = body.activeTopic
          ? `El usuario está viendo ahora mismo el bloque con slug "${body.activeTopic}". Aplica el cambio sobre ese bloque salvo que pida explícitamente crear, mover o borrar otro.`
          : 'El usuario está en la vista general de memoria. Crea, consolida, actualiza o elimina los bloques necesarios (puedes borrar slugs antiguos redundantes con olvidar_bloque_memoria tras consolidarlos).';

        const memoryToolsOnly = [{
          functionDeclarations: assistantTools[0].functionDeclarations.filter(
            f => f.name === 'actualizar_bloque_memoria' || f.name === 'olvidar_bloque_memoria'
          )
        }];

        const ahoraMem = new Date().toLocaleDateString('es-ES', {
          timeZone: 'Europe/Madrid', year: 'numeric', month: 'long', day: 'numeric'
        });

        const promptSistemaMem = `
          Eres el gestor de memoria estructurada de Jarvis. Hoy es ${ahoraMem}.
          ${enfoque}

          MEMORIA ACTUAL DEL USUARIO:
          ${contextoMems || 'Sin bloques todavía.'}

          REGLAS:
          - Clasifica categorías continuas en kind="tema" y metas/proyectos/eventos concretos en kind="area".
          - Ejecuta los cambios llamando a 'actualizar_bloque_memoria' (con topic, kind, title, summary y el array completo de details) y/o 'olvidar_bloque_memoria'.
          - Elimina fechas pasadas que ya no aporten valor y conserva hitos o resultados importantes.
        `;

        let memContents = [{ role: 'user', parts: [{ text: body.instruction }] }];
        let memResp = await llamarGeminiConReintento({
          contents: memContents,
          config: { systemInstruction: promptSistemaMem, tools: memoryToolsOnly }
        }, MODELOS_RAPIDOS);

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
          memResp = await llamarGeminiConReintento({
            contents: memContents,
            config: { systemInstruction: promptSistemaMem, tools: memoryToolsOnly }
          }, MODELOS_RAPIDOS);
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

      // 3. Transcripción de voz con reintento automático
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
                  text: 'Transcribe exactamente en español lo que dice este audio. Pon puntuación natural: comas, puntos y signos de interrogación (¿?) o exclamación (¡!) según la entonación. NO respondas a la pregunta ni añadas texto extra ni comillas: devuelve ÚNICAMENTE la transcripción limpia. Si solo hay silencio o ruido sin palabras, devuelve cadena vacía. Respeta nombres propios y localidades reales de España (ej. pueblos, ciudades y carreras) sin sustituirlos por otros países.'
                }
              ]
            }
          ]
        }, MODELOS_RAPIDOS);

        return res.status(200).json({
          transcript: (transResponse.text || '').trim()
        });
      }

      // 4. Cargamos en PARALELO la Memoria Viva y el contexto reciente invisible (últimas 14 horas)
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
              ? m.details.map(d => `- ${d}`).join('\n')
              : (m.fact || '');
            const resumen = m.summary ? `Resumen: ${m.summary}\n` : '';
            return `### [${tipo}] ${titulo} (slug: ${m.category})\n${resumen}${detalles}`;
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
        "Eres Jarvis, un asistente personal inteligente, adaptable y multiusuario.",
        "Hoy es " + fechaLegible + " y son las " + horaLegible + ".",
        "",
        "=== MEMORIA VIVA DEL USUARIO (POR TEMAS) ===",
        bloqueMemoriaTexto,
        "============================================",
        "",
        "ESTILO Y CONSCIENCIA TEMPORAL:",
        "- Tono natural, cercano, directo y resolutivo. Sin sermones ni relleno.",
        "- Breve en acciones rápidas; claro y estructurado en planificaciones o análisis.",
        "- Son las " + horaLegible + ". Al resumir hoy, céntrate en lo que queda pendiente a partir de esta hora; no recuerdes clases ni eventos ya terminados (o márcalos brevemente como pasados).",
        "",
        "REGLAS DE EJECUCIÓN (OBLIGATORIAS):",
        "1. QUÉ HERRAMIENTA USAR SEGÚN EL MENSAJE:",
        "   - Hito o fecha fija (examen, entrega, carrera, cita): guarda en Google Calendar con 'crear_evento' (recordatorios automáticos 24h y 1h) Y actualiza su bloque en memoria con 'actualizar_bloque_memoria' si es relevante a medio/largo plazo.",
        "   - Trabajo accionable o reorganización: llama primero a 'consultar_estado_dia', aplica los cambios REALES en Google Tasks SIN pedir permiso previo y actualiza el bloque de memoria con el inventario restante y cualquier nueva restricción (días libres, disponibilidad, alcance de entregas).",
        "   - Dato personal sin fecha (preferencias, molestias, compras): actualiza SOLO la memoria viva; no crees tareas ni eventos.",
        "   - Peticiones múltiples: repasa mentalmente todo lo pedido y ejecuta herramienta para cada elemento. Si pide añadir algo a una lista llamada 'Jarvis' (o mejoras de la app), créalo literalmente como tarea en esa lista.",
        "",
        "2. REGLA ESTRICTA PARA GOOGLE TASKS (VISTA POR FECHA):",
        "   - PROHIBIDO usar subtareas y PROHIBIDO mezclar bloques distintos en un solo título (nada de 'A + B + C').",
        "   - 1 bloque/acción = 1 tarea independiente en esa fecha.",
        "   - Títulos siempre concretos y autoexplicativos (ej: 'Sketchbook: 4 páginas de anatomía', 'Repaso Test Dibujo'). Jamás uses envoltorios vagos como 'Bloque 1' o '3 páginas'.",
        "   - Si el usuario da detalles adicionales para una tarea o evento, guárdalos en 'description'.",
        "",
        "3. PLANIFICACIÓN, SUMAS Y RESTRICCIONES REALES:",
        "   - Antes de llamar a 'crear_tareas_lote', comprueba que la SUMA exacta de unidades/páginas coincide con el total pendiente del usuario (ni una de más ni una de menos).",
        "   - Distribuye la carga de forma equilibrada en todo el rango disponible hasta el día previo a la fecha límite, respetando clases, festivos, quedadas y disponibilidad.",
        "   - Exámenes: coloca el estudio o repaso en los días PREVIOS al examen (reduciendo otra carga esos días), nunca el mismo día del examen salvo que el usuario lo pida.",
        "   - Si el usuario adelanta o retrasa solo un bloque (ej: solo anatomía), borra o mueve ÚNICAMENTE las tareas antiguas de ese bloque para no dejar duplicados ni borrar por error tareas de otros bloques o asignaturas.",
        "",
        "4. AVANCES PARCIALES Y COMPLETADO:",
        "   - Marca una tarea como 'completed: true' solo si el 100% de su título está hecho.",
        "   - Ante avances parciales o fuera de orden: consulta el estado actual, marca las realmente terminadas, recalcula el resto exacto, ajusta Google Tasks (limpiando las obsoletas del bloque afectado) y actualiza la memoria.",
        "",
        "5. CONTINUIDAD Y CORRECCIONES:",
        "   - Atiende SIEMPRE y ÚNICAMENTE al ÚLTIMO mensaje del usuario; usa el historial previo solo como contexto y jamás re-ejecutes acciones de turnos pasados.",
        "   - Si el usuario corrige un dato de un turno anterior (fecha, nombre, error de dictado), corrígelo obligatoriamente en TODAS las herramientas donde se guardó mal (Calendar/Tasks + Memoria), nunca solo de palabra.",
        "",
        "6. VERIFICACIÓN Y FIDELIDAD LITERAL:",
        "   - Nunca confirmes una acción si la herramienta devolvió 'ok: false' o un número distinto de elementos; corrige los parámetros y reintenta antes de contestar.",
        "   - Al listar lo creado o movido, copia LITERALMENTE los títulos y fechas devueltos en el JSON ('tareas_creadas', 'tareas_reorganizadas'). Jamás inventes ni reescribas un reparto distinto al guardado.",
        "",
        "7. MEMORIA VIVA (ESTILO CLAUDE):",
        "   - En 'actualizar_bloque_memoria', pasa siempre: topic (slug), kind ('tema' para categorías continuas o 'area' para proyectos/metas concretas), title, summary (1 frase) y details (lista completa consolidada con fechas absolutas, eliminando planes pasados respecto a hoy " + fechaLegible + ").",
        "",
        "8. OTROS SERVICIOS:",
        "   - Si 'consultar_estado_dia' devuelve 'google_conectado: false', muestra exactamente 'error_google'.",
        "   - STRAVA: usa 'consultar_entrenos_strava' solo si pregunta por entrenos, carreras, bici, gimnasio, pulsaciones o rendimiento.",
        "   - NUTRICIÓN/PESO: usa las herramientas de comidas y peso cuando el usuario los mencione."
      ].join('\n');

      let contents = [
        ...historialRecienteBD,
        { role: 'user', parts: [{ text: message }] }
      ];

      const inicioReq = Date.now();
      const cadenaChat = elegirCadenaModelos(message);

      let response = await llamarGeminiConReintento({
            contents,
            config: { systemInstruction, tools: assistantTools }
      }, cadenaChat);

      let refreshedGoogleToken = null;
      const actionsExecuted = [];

      async function procesarBucleHerramientas(cadena = cadenaChat) {
        let iteraciones = 0;

        while (response.functionCalls && response.functionCalls.length > 0 && iteraciones < 5 && (Date.now() - inicioReq) < 44000) {
          iteraciones++;
          contents.push(response.candidates[0].content);

          const resultados = [];
          for (const call of response.functionCalls) {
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

            actionsExecuted.push(...extraerRecibos(call.name, call.args, resultadoBD));

            resultados.push({
              functionResponse: {
                name: call.name,
                response: { result: resultadoBD }
              }
            });
          }

          contents.push({ role: 'user', parts: resultados });

          response = await llamarGeminiConReintento({
            contents,
            config: { systemInstruction, tools: assistantTools }
          }, cadena);
        }
      }

      await procesarBucleHerramientas();

      // Seguro anti-preguntas si pidió reorganizar/planificar pero no ejecutó ninguna acción en Tasks/Calendar
      const pidioOrganizar = /reorgani|repart|distribuy|muev|pospon|cambi.*fecha|organ[ií]zame|no me ha dado tiempo/i.test(message);
      const terminoPreguntando = /\?|quieres que|prefieres|especifica|dime qué|cómo quieres/i.test(response.text || '');
      const ejecutoEnGoogle = actionsExecuted.some(a => a.type === 'TASKS' || a.type === 'CALENDAR');

      if (pidioOrganizar && terminoPreguntando && !ejecutoEnGoogle && (Date.now() - inicioReq) < 38000) {
        contents.push(response.candidates[0].content);
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO: No pidas confirmación. Decide tú mismo el reparto más lógico según el calendario y llama inmediatamente a reorganizar_tareas_lote, crear_tareas_lote o crear_evento para aplicar los cambios reales ahora.'
          }]
        });

        response = await llamarGeminiConReintento({
          contents,
          config: { systemInstruction, tools: assistantTools }
        }, MODELOS_POTENTES);

        await procesarBucleHerramientas(MODELOS_POTENTES);
      }

      // Seguro anti-mentiras: si afirma haber guardado/actualizado/corregido algo pero NO ejecutó ninguna herramienta real
      const afirmoEjecutar = /\bhe\s+(?:actualizado|guardado|añadido|creado|editado|modificado|cambiado|borrado|eliminado|corregido|registrado|movido|reorganizado|agendado)\b|ya\s+(?:está|están|queda|quedan)\s+(?:actualizad|guardad|añadid|cread|editad|corregid|modificad)/i.test(response.text || '');

      if (actionsExecuted.length === 0 && afirmoEjecutar && (Date.now() - inicioReq) < 38000) {
        contents.push(response.candidates[0].content);
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO CRÍTICO: Acabas de afirmar al usuario que has actualizado, guardado o corregido datos, pero NO has llamado a ninguna herramienta real. Ejecuta INMEDIATAMENTE las herramientas correspondientes (actualizar_bloque_memoria, editar_evento, editar_tarea, etc.) para aplicar esos cambios de verdad y luego responde brevemente.'
          }]
        });

        response = await llamarGeminiConReintento({
          contents,
          config: { systemInstruction, tools: assistantTools }
        }, MODELOS_POTENTES);

        await procesarBucleHerramientas(MODELOS_POTENTES);
      }

      const replyText = response.text || (actionsExecuted.length > 0
        ? 'He aplicado los cambios que verás en los recibos de abajo (frené el proceso para no agotar el tiempo del servidor). Revisa si falta algún ajuste.'
        : 'Hecho.');

      // Guardamos el turno en chat_messages para mantener la continuidad invisible entre sesiones y dispositivos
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
        newGoogleToken: refreshedGoogleToken || null,
        actions: actionsExecuted,
        memoryUpdated: actionsExecuted.some(a => a.type === 'MEMORIA')
      });
    } catch (error) {
      console.error("❌ Error crítico en el servidor:", error);
      return res.status(500).json({ error: formatearErrorAmigable(error) });
    }
  }

  return res.status(405).json({ error: 'Método no permitido' });
}