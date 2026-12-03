const OLLAMA_NUM_CTX = 24576;

function normalizarSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const k of Object.keys(schema)) {
    const v = schema[k];
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      out.properties = {};
      for (const propKey of Object.keys(v)) {
        out.properties[propKey] = normalizarSchema(v[propKey]);
      }
    } else if (k === 'items' && v && typeof v === 'object') {
      out.items = normalizarSchema(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function convertirToolsAOllama(tools) {
  if (!Array.isArray(tools)) return [];
  const out = [];
  for (const grupo of tools) {
    const decls = (grupo && grupo.functionDeclarations) || [];
    for (const f of decls) {
      out.push({
        type: 'function',
        function: {
          name: f.name,
          description: f.description || '',
          parameters: normalizarSchema(f.parameters || { type: 'object', properties: {} })
        }
      });
    }
  }
  return out;
}

function convertirContentsAOllama(contents, systemInstruction) {
  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }

  for (const item of contents || []) {
    const parts = Array.isArray(item.parts) ? item.parts : [];

    if (item.role === 'user') {
      const toolResponses = parts.filter(p => p && p.functionResponse);
      const textParts = parts.filter(p => p && typeof p.text === 'string' && p.text.trim());

      for (const p of toolResponses) {
        const resp = p.functionResponse.response;
        const payload = (resp && resp.result !== undefined) ? resp.result : resp;
        messages.push({
          role: 'tool',
          tool_name: p.functionResponse.name,
          content: typeof payload === 'string' ? payload : JSON.stringify(payload || {})
        });
      }

      if (textParts.length > 0) {
        messages.push({
          role: 'user',
          content: textParts.map(p => p.text).join('\n')
        });
      }
    } else if (item.role === 'model') {
      const textParts = parts.filter(p => p && typeof p.text === 'string' && p.text.trim());
      const fcParts = parts.filter(p => p && p.functionCall);

      const msg = {
        role: 'assistant',
        content: textParts.map(p => p.text).join('\n')
      };

      if (fcParts.length > 0) {
        msg.tool_calls = fcParts.map(p => ({
          function: {
            name: p.functionCall.name,
            arguments: p.functionCall.args || {}
          }
        }));
      }
      messages.push(msg);
    }
  }

  return messages;
}

async function fetchConTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

function obtenerHeadersLocal() {
  const headers = { 'Content-Type': 'application/json' };
  const apiKey = (process.env.LOCAL_LLM_KEY || '').trim();
  if (apiKey) headers['x-jarvis-key'] = apiKey;
  return headers;
}

export async function clasificarPeticionConContexto(mensaje, historial = [], { timeoutMs = 15000 } = {}) {
  const baseUrl = (process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const model = (process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b').trim();

  const ultimos = (historial || []).slice(-2).map(m => {
    const rol = m.role === 'model' ? 'Jarvis' : 'Usuario';
    const txt = (m.parts || []).map(p => p.text || '').join(' ').replace(/\s+/g, ' ').trim();
    return rol + ': ' + txt.slice(0, 350);
  }).join('\n');

  const promptRouter = [
    'Eres un clasificador ultrarrápido de peticiones para un asistente personal. Devuelve SOLO JSON válido sin explicaciones.',
    'Campos obligatorios:',
    '- "soloConsulta": boolean. Pon true si el usuario pide VER, LISTAR o CONSULTAR información (aunque mencione que luego hará cambios, ej: "dime las tareas que tengo porque vamos a reorganizarlas"). Pon false si ordena crear, editar, marcar como hecha, borrar o reorganizar AHORA, o si responde afirmativamente ("sí", "claramente", "hazlo") o da el detalle completo de lo que le queda pendiente para organizar su agenda.',
    '- "compleja": boolean. Pon true SOLO cuando soloConsulta sea false Y toque reorganizar/planificar varios días o tareas en lote, procesar un volcado largo con múltiples asignaturas/entregas para cuadrar agenda, o analizar entrenos de Strava en profundidad. Pon false para consultas, listar tareas, completar 1-2 tareas, Drive/recetas, comidas, peso o charla normal.',
    '- "dominios": array con los dominios necesarios de esta lista exacta: ["tasks", "calendar", "drive", "nutricion", "strava"].',
    '  * IMPORTANTE: "nutricion" es SOLO para lo que COME EL PROPIO USUARIO, calorías, macros o su peso. Dar de comer a mascotas ("ya le di de comer a los peces"), sacar al perro o completar cualquier hábito/recado es SIEMPRE "tasks" (con soloConsulta=false).',
    '',
    'Responde exclusivamente con: {"compleja": false, "soloConsulta": false, "dominios": ["tasks"]}'
  ].join('\n');

  const userPrompt = (ultimos ? 'CONTEXTO RECIENTE:\n' + ultimos + '\n\n' : '') +
    'MENSAJE ACTUAL:\n' + String(mensaje || '').slice(0, 2500);

  try {
    const t0 = Date.now();
    const res = await fetchConTimeout(
      baseUrl + '/api/chat',
      {
        method: 'POST',
        headers: obtenerHeadersLocal(),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: promptRouter },
            { role: 'user', content: userPrompt }
          ],
          stream: false,
          think: false,
          format: 'json',
          keep_alive: '30m',
          options: {
            num_ctx: OLLAMA_NUM_CTX,
            temperature: 0,
            num_predict: 96
          }
        })
      },
      timeoutMs
    );

    if (!res.ok) return null;
    const data = await res.json();
    const raw = String((data.message && data.message.content) || '')
      .replace(/```json|```/gi, '')
      .trim();
    const parsed = JSON.parse(raw);

    const validos = new Set(['tasks', 'calendar', 'drive', 'nutricion', 'strava']);
    const dominios = Array.isArray(parsed.dominios)
      ? parsed.dominios.map(d => String(d).toLowerCase()).filter(d => validos.has(d))
      : [];

    console.log('🧭 [ROUTER] ' + (Date.now() - t0) + 'ms -> compleja=' + Boolean(parsed.compleja) + ' consulta=' + Boolean(parsed.soloConsulta) + ' dominios=' + JSON.stringify(dominios));

    return {
      compleja: Boolean(parsed.compleja),
      soloConsulta: Boolean(parsed.soloConsulta),
      dominios
    };
  } catch (e) {
    console.warn('⚠️ Router local falló, usando heurística:', (e && e.message) || e);
    return null;
  }
}

export async function extraerInventarioPeticion(
  mensaje,
  { tablaCalendario = '', memoria = '', listasTasks = [], eventosCalendar = {}, avisoHorario = '' } = {},
  { timeoutMs = 45000 } = {}
) {
  const baseUrl = (process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const model = (process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b').trim();

  const promptExtractor = [
    'Eres un extractor exhaustivo de planificación a partir de mensajes de voz desordenados en español. Devuelve SOLO JSON válido sin texto extra.',
    'Tu misión es NO DEJARTE NI UN SOLO ELEMENTO mencionado por el usuario, resolviendo autocorrecciones del audio.',
    '',
    'REGLAS CRÍTICAS:',
    '1. El usuario suele hablar de forma natural y desordenada (sin nombrar listas ni separar tareas de eventos). Deduce la lista de Tasks objetivo comparando con las listas disponibles (ej: si habla de asignaturas/entregas/UPV -> "UPV").',
    '2. Extrae CADA bloque pendiente por separado en "items_pendientes": dibujos/páginas (con su cantidad_total numérica exacta), actividades/modelos, trabajos grupales, trabajos individuales, transcripciones de audios, estudio para exámenes, preparación de apuntes y entregas que aún requieran trabajo.',
    '3. Si algo tiene una parte hecha y otra pendiente (ej: "tengo los diagramas por escenas, faltan los fondos"), mete SOLO la parte pendiente ("Fondos") con su fecha_limite.',
    '4. Si algo ya está completamente hecho (ej: "la entrega del día 8 ya está hecha"), ponlo en "items_ya_hechos_descartar" y NO en "items_pendientes".',
    '5. Si menciona una actividad a medias dentro de un total (ej: "me quedan 7 libres aunque llevo 1 a mitad"), pon cantidad_total: 7 e indícalo en notas ("1 en curso + 6 nuevos").',
    '6. Para "eventos_nuevos_calendar": revisa "EVENTOS YA EN CALENDAR". Si un examen/entrega/carrera ya figura ahí (aunque con nombre parecido), NO lo incluyas (deja el array vacío si todos los hitos ya existen). Solo añade hitos genuinamente nuevos y, si son de una asignatura, usa el horario real de clase de la MEMORIA (jamás inventes 09:00).',
    '',
    'ESQUEMA JSON EXACTO:',
    '{',
    '  "lista_tasks_objetivo": "UPV",',
    '  "reemplazar_lista_completa": true,',
    '  "dias_libres": ["YYYY-MM-DD"],',
    '  "restricciones": ["string"],',
    '  "items_pendientes": [',
    '    {',
    '      "asignatura": "string",',
    '      "descripcion": "string concreta",',
    '      "cantidad_total": 1,',
    '      "unidad": "páginas|modelos|trabajos|sesiones|tarea",',
    '      "fecha_limite": "YYYY-MM-DD o null",',
    '      "dia_preferido": "YYYY-MM-DD o null",',
    '      "notas": "string opcional"',
    '    }',
    '  ],',
    '  "items_ya_hechos_descartar": ["string"],',
    '  "eventos_nuevos_calendar": []',
    '}'
  ].join('\n');

  const userContent = [
    avisoHorario,
    '',
    'TABLA CALENDARIO:',
    tablaCalendario,
    '',
    'LISTAS DE GOOGLE TASKS DISPONIBLES: ' + JSON.stringify(listasTasks),
    'EVENTOS YA EN CALENDAR: ' + JSON.stringify(eventosCalendar),
    '',
    'MEMORIA DEL USUARIO (horarios de clase y contexto):',
    String(memoria || '').slice(0, 3500),
    '',
    'MENSAJE DEL USUARIO (transcripción de voz o texto):',
    String(mensaje || '')
  ].join('\n');

  try {
    const t0 = Date.now();
    const res = await fetchConTimeout(
      baseUrl + '/api/chat',
      {
        method: 'POST',
        headers: obtenerHeadersLocal(),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: promptExtractor },
            { role: 'user', content: userContent }
          ],
          stream: false,
          think: false,
          format: 'json',
          keep_alive: '30m',
          options: {
            num_ctx: OLLAMA_NUM_CTX,
            temperature: 0,
            num_predict: 2048
          }
        })
      },
      timeoutMs
    );

    if (!res.ok) return null;
    const data = await res.json();
    const raw = String((data.message && data.message.content) || '')
      .replace(/```json|```/gi, '')
      .trim();
    const parsed = JSON.parse(raw);

    const nItems = Array.isArray(parsed.items_pendientes) ? parsed.items_pendientes.length : 0;
    console.log('📋 [EXTRACTOR] ' + (Date.now() - t0) + 'ms -> ' + nItems + ' ítems pendientes, lista=' + (parsed.lista_tasks_objetivo || '?'));
    return parsed;
  } catch (e) {
    console.warn('⚠️ Extractor falló, continuando directo:', (e && e.message) || e);
    return null;
  }
}

export async function auditarPlanEjecutado(
  inventario,
  tareasCreadas = [],
  { hoyIso = '', horaNum = 12, tablaCalendario = '' } = {},
  { timeoutMs = 35000 } = {}
) {
  const baseUrl = (process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const model = (process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b').trim();

  const promptAuditor = [
    'Eres un auditor estricto de planificación. Compara el INVENTARIO PENDIENTE del usuario contra las TAREAS REALMENTE CREADAS en Google Tasks.',
    'Devuelve SOLO JSON válido con este formato exacto:',
    '{"ok": true, "problemas": [], "instrucciones_correccion": ""}',
    '',
    'Comprueba punto por punto:',
    '1. COBERTURA: ¿Falta algún ítem de items_pendientes sin crear? (ej: figuras, fondos, transcribir audios, estudiar examen, preparar apuntes, trabajos individuales/grupales, TE, etc.).',
    '2. SUMAS EXACTAS: Para cada ítem con cantidad_total > 1 (ej: 6 anatomía, 7 libres, 9 perspectiva, 5 modelos TA4), suma los números de las tareas creadas para ese bloque. Si falta aunque sea 1 página/unidad, repórtalo exactamente (ej: "Perspectiva suma 6 páginas y deben ser 9: faltan 3 páginas").',
    '3. FECHAS LÍMITE Y DÍAS PREFERIDOS: ¿Alguna tarea quedó DESPUÉS de su fecha_limite? ¿Alguna con dia_preferido quedó en otro día?',
    '4. HORARIO HOY: Si horaNum >= 21, no debe haber tareas de trabajo puestas en hoyIso.',
    '5. Si TODO cumple (o las diferencias son mínimas de redacción sin faltar ítems ni unidades ni pasarse de fecha), devuelve {"ok": true, "problemas": [], "instrucciones_correccion": ""}.',
    '6. Si falta algo o hay fechas mal, pon "ok": false, enumera cada fallo concreto en "problemas" y redacta en "instrucciones_correccion" exactamente qué tareas crear o mover (sin borrar las que ya están bien).'
  ].join('\n');

  const userContent = [
    'HOY: ' + hoyIso + ' (hora actual: ' + horaNum + ':00)',
    'CALENDARIO:\n' + tablaCalendario,
    '',
    'INVENTARIO PENDIENTE DEL USUARIO:',
    JSON.stringify(inventario, null, 2),
    '',
    'TAREAS REALMENTE CREADAS EN GOOGLE TASKS:',
    JSON.stringify(tareasCreadas, null, 2)
  ].join('\n');

  try {
    const t0 = Date.now();
    const res = await fetchConTimeout(
      baseUrl + '/api/chat',
      {
        method: 'POST',
        headers: obtenerHeadersLocal(),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: promptAuditor },
            { role: 'user', content: userContent }
          ],
          stream: false,
          think: false,
          format: 'json',
          keep_alive: '30m',
          options: {
            num_ctx: OLLAMA_NUM_CTX,
            temperature: 0,
            num_predict: 1024
          }
        })
      },
      timeoutMs
    );

    if (!res.ok) return null;
    const data = await res.json();
    const raw = String((data.message && data.message.content) || '')
      .replace(/```json|```/gi, '')
      .trim();
    const parsed = JSON.parse(raw);

    const problemas = Array.isArray(parsed.problemas) ? parsed.problemas.filter(Boolean) : [];
    const ok = Boolean(parsed.ok) && problemas.length === 0;
    console.log('🔎 [AUDITOR] ' + (Date.now() - t0) + 'ms -> ok=' + ok + ' (' + problemas.length + ' problemas)');

    return {
      ok,
      problemas,
      instrucciones_correccion: String(parsed.instrucciones_correccion || '').trim()
    };
  } catch (e) {
    console.warn('⚠️ Auditor falló:', (e && e.message) || e);
    return null;
  }
}

export async function llamarOllamaLocal(params, { think = false, timeoutMs = 240000 } = {}) {
  const baseUrl = (process.env.LOCAL_LLM_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const model = (process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b').trim();

  const config = params.config || {};
  const messages = convertirContentsAOllama(params.contents, config.systemInstruction);
  const tools = convertirToolsAOllama(config.tools);

  async function ejecutarPeticion(conThink) {
    const payload = {
      model,
      messages,
      stream: false,
      think: Boolean(conThink),
      keep_alive: '30m',
      options: {
        num_ctx: OLLAMA_NUM_CTX,
        temperature: conThink ? 0.35 : 0.2,
        num_predict: conThink ? 12288 : 4096
      }
    };

    if (tools.length > 0) {
      payload.tools = tools;
    }

    const t0 = Date.now();
    const res = await fetchConTimeout(
      baseUrl + '/api/chat',
      {
        method: 'POST',
        headers: obtenerHeadersLocal(),
        body: JSON.stringify(payload)
      },
      timeoutMs
    );

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error('OLLAMA_HTTP_' + res.status + ': ' + errTxt.slice(0, 180));
    }

    const data = await res.json();
    const msg = data.message || {};
    const thinkingLen = String(msg.thinking || '').length;
    const textoLimpio = String(msg.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<think>[\s\S]*/gi, '')
      .trim();

    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const functionCalls = rawCalls
      .filter(c => c && c.function && c.function.name)
      .map(c => {
        let args = c.function.arguments || {};
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch (e) { args = {}; }
        }
        return { name: c.function.name, args };
      });

    console.log(
      '🖥️ [LOCAL ' + model + (conThink ? ' +think' : '') + '] OK en ' + (Date.now() - t0) +
      'ms (' + functionCalls.length + ' tools, reason=' + (data.done_reason || 'stop') +
      ', chars=' + textoLimpio.length + ', think=' + thinkingLen + ')'
    );

    return { textoLimpio, functionCalls };
  }

  let { textoLimpio, functionCalls } = await ejecutarPeticion(think);

  if (think && !textoLimpio && functionCalls.length === 0) {
    console.warn('⚠️ [LOCAL] Respuesta vacía en modo think. Reintentando sin think...');
    ({ textoLimpio, functionCalls } = await ejecutarPeticion(false));
  }

  const modelParts = [];
  if (textoLimpio) modelParts.push({ text: textoLimpio });
  for (const fc of functionCalls) {
    modelParts.push({ functionCall: { name: fc.name, args: fc.args } });
  }
  if (modelParts.length === 0) modelParts.push({ text: '' });

  return {
    text: textoLimpio,
    functionCalls: functionCalls.length > 0 ? functionCalls : undefined,
    candidates: [{ content: { role: 'model', parts: modelParts } }],
    _provider: 'local'
  };
}

export async function transcribirAudioLocal(audioBase64, mimeType = 'audio/webm', { timeoutMs = 60000 } = {}) {
  const whisperUrl = (process.env.WHISPER_URL || 'http://127.0.0.1:11436').trim().replace(/\/+$/, '');

  const t0 = Date.now();
  const res = await fetchConTimeout(
    whisperUrl + '/',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64, mimeType })
    },
    timeoutMs
  );

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error('WHISPER_HTTP_' + res.status + ': ' + errTxt.slice(0, 140));
  }

  const data = await res.json();
  console.log('🎙️ [WHISPER ' + (data.model || '') + '/' + (data.device || '') + '] OK en ' + (Date.now() - t0) + 'ms');

  return {
    transcript: String(data.transcript || '').trim(),
    provider: 'local'
  };
}