let localPausadoHasta = 0;
let ultimoErrorLocal = null;

export function obtenerUltimoErrorLocal() {
  return ultimoErrorLocal;
}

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

export async function verificarLocalDisponible() {
  const baseUrl = (process.env.LOCAL_LLM_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.LOCAL_LLM_KEY || '').trim();

  if (!baseUrl || !apiKey) {
    ultimoErrorLocal = 'FALTAN_VARS_VERCEL';
    return false;
  }
  if (Date.now() < localPausadoHasta) {
    ultimoErrorLocal = 'LOCAL_EN_PAUSA_60S';
    return false;
  }

  try {
    const res = await fetchConTimeout(
      baseUrl + '/api/tags',
      { method: 'GET', headers: { 'x-jarvis-key': apiKey } },
      2500
    );
    if (!res.ok) {
      ultimoErrorLocal = 'PING_HTTP_' + res.status;
      localPausadoHasta = Date.now() + 60 * 1000;
      return false;
    }
    ultimoErrorLocal = null;
    return true;
  } catch (e) {
    ultimoErrorLocal = 'PING_ERR_' + ((e && e.message) || e);
    localPausadoHasta = Date.now() + 60 * 1000;
    return false;
  }
}

export async function llamarOllamaLocal(params, { think = false, timeoutMs = 28000 } = {}) {
  const baseUrl = (process.env.LOCAL_LLM_URL || '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.LOCAL_LLM_KEY || '').trim();
  const model = (process.env.LOCAL_LLM_MODEL || 'qwen3.5:9b').trim();

  if (!baseUrl || !apiKey) {
    ultimoErrorLocal = 'LOCAL_LLM_NOT_CONFIGURED';
    throw new Error('LOCAL_LLM_NOT_CONFIGURED');
  }

  const config = params.config || {};
  const messages = convertirContentsAOllama(params.contents, config.systemInstruction);
  const tools = convertirToolsAOllama(config.tools);

  const payload = {
    model,
    messages,
    stream: false,
    think: Boolean(think),
    keep_alive: '30m',
    options: {
      num_ctx: 16384,
      temperature: think ? 0.35 : 0.25,
      num_predict: 2048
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
      headers: {
        'Content-Type': 'application/json',
        'x-jarvis-key': apiKey
      },
      body: JSON.stringify(payload)
    },
    timeoutMs
  );

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    if (res.status >= 500 || res.status === 403) {
      localPausadoHasta = Date.now() + 60 * 1000;
    }
    ultimoErrorLocal = 'LOCAL_LLM_HTTP_' + res.status;
    throw new Error('LOCAL_LLM_HTTP_' + res.status + ': ' + errTxt.slice(0, 140));
  }

  const data = await res.json();
  const msg = data.message || {};
  const textoLimpio = String(msg.content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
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

  const modelParts = [];
  if (textoLimpio) modelParts.push({ text: textoLimpio });
  for (const fc of functionCalls) {
    modelParts.push({ functionCall: { name: fc.name, args: fc.args } });
  }
  if (modelParts.length === 0) modelParts.push({ text: '' });

  ultimoErrorLocal = null;
  console.log('🖥️ [LOCAL ' + model + (think ? ' +think' : '') + '] OK en ' + (Date.now() - t0) + 'ms (' + functionCalls.length + ' tools)');

  return {
    text: textoLimpio,
    functionCalls: functionCalls.length > 0 ? functionCalls : undefined,
    candidates: [{ content: { role: 'model', parts: modelParts } }],
    _provider: 'local'
  };
}