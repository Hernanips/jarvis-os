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
    '- "soloConsulta": boolean. Pon true si el usuario pide VER, LISTAR o CONSULTAR información (aunque mencione que luego hará cambios, ej: "dime las tareas que tengo porque vamos a reorganizarlas"). Pon false si ordena crear, editar, marcar como hecha, borrar o reorganizar AHORA, o si responde afirmativamente ("sí", "claramente", "hazlo") o da el detalle completo tras haber dicho que iba a reorganizar.',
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

  // Si en modo think agotó tokens pensando sin emitir texto ni tools, reintentamos directo sin think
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