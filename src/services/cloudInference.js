import { withMemory } from './persistentMemory.js'

export const safeFault = Symbol('provider fault')
export function fault(code, retryable = false, detail) {
  return Object.assign(new Error(code), {code, retryable, detail, [safeFault]:true})
}

export function httpFault(status) {
  return fault('HTTP_' + status, status === 413 || status === 429 || (status >= 500 && status < 600))
}

export function envValue(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  const quote = text[0]
  return text.length >= 2 && (quote === '"' || quote === "'") && text.endsWith(quote)
    ? text.slice(1, -1).trim() : text
}

export function normalizarProveedor(value) {
  return envValue(value).toLowerCase()
}

function geminiModel(env, lite) {
  const plan = envValue(env.GEMINI_MODEL).replace(/^models\//, '')
  const light = envValue(env.GEMINI_LITE_MODEL).replace(/^models\//, '')
  return (lite ? [light, plan] : [plan, light]).find(id => /^[\w.-]+$/.test(id)) ?? ''
}

export function cloudConfig(provider, env, lite = false) {
  const gemini = provider === 'gemini'
  const keyName = gemini ? 'GEMINI_API_KEY' : 'GROQ_API_KEY'
  const modelName = gemini ? 'GEMINI_MODEL' : 'GROQ_MODEL'
  const key = envValue(env[keyName])
  const model = gemini ? geminiModel(env, lite) : envValue(env[modelName])
  const issues = []
  if (!key) issues.push('Falta ' + keyName)
  else if (!/^[\x21-\x7e]+$/.test(key) || /["']/.test(key)) issues.push(keyName + ' tiene un valor no válido')
  if (!model && !envValue(env[modelName])) issues.push('Falta ' + modelName)
  else if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(model)) issues.push(modelName + ' tiene un valor no válido')
  return {provider, model, key, issues, lite}
}

export const usesReasoning = ({model,omitReasoning}) => /(?:^|\/)gpt-oss-/i.test(model) && !omitReasoning

function conversationalText(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || /[{}]|```|^\s*\[|\[object Object\]/i.test(text)) return ''
  try { JSON.parse(text); return '' } catch { return text }
}

// El transporte no conoce las integraciones del usuario. Solo entrega el
// mensaje proyectado por el llamante al proveedor y modelo configurados.
export function postCloud({provider,model,key},body,signal,fetchFn = fetch) {
  const gemini = provider === 'gemini'
  const url = gemini ? 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent'
    : 'https://api.groq.com/openai/v1/chat/completions'
  const headers = gemini ? {'x-goog-api-key':key} : {Authorization:'Bearer ' + key}
  return fetchFn(url,{method:'POST',redirect:'error',signal,body,headers:{...headers,'Content-Type':'application/json'}})
}

// Rechazar salidas incompletas antes de entregar una sola orden al ejecutor.
function parseAnswer(data,gemini,interpretacion) {
  const candidate = data?.candidates?.[0], choice = data?.choices?.[0]
  const reason = gemini ? candidate?.finishReason : choice?.finish_reason
  if (reason && !(gemini ? ['STOP'] : ['stop','tool_calls']).includes(reason)) {
    throw fault('INVALID_RESPONSE',true,['length','MAX_TOKENS'].includes(reason) ? 'truncada' : 'incompleta')
  }
  const parts = (candidate?.content?.parts ?? []).filter(part => part && !part.thought)
  const content = gemini ? parts.map(part => part.text).join('') : choice?.message?.content
  const text = conversationalText(content)
  const calls = gemini ? parts.filter(part => part.functionCall).map(part => part.functionCall) :
    (choice?.message?.tool_calls ?? []).map(({function:fn}) => ({name:fn?.name,args:JSON.parse(fn?.arguments ?? '{}')}))
  if (calls.some(call => typeof call.name !== 'string' || !call.name.trim() || (call.args !== undefined &&
      (!call.args || typeof call.args !== 'object' || Array.isArray(call.args))))) throw fault('INVALID_RESPONSE',true)
  // Algunos modelos responden con el objeto de clasificación en el texto.
  // Solo se admite un objeto entero y pasa por el mismo validador sin permisos.
  if (interpretacion && !calls.length && typeof content === 'string') {
    const json = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1')
    if (json.startsWith('{')) {
      const args = JSON.parse(json)
      if (typeof args.destino === 'string') calls.push({name:'orientar_peticion',args})
    }
  }
  return {text,calls}
}

function proveedoresRapidos(env, interpretacion) {
  if (interpretacion) {
    // Esta decisión nunca debe gastar la cuota del modelo de planificación.
    const groq = cloudConfig('groq',env)
    const lite = cloudConfig('gemini',{GEMINI_LITE_MODEL:env.GEMINI_LITE_MODEL,GEMINI_API_KEY:env.GEMINI_API_KEY},true)
    return [groq,lite].filter(config => !config.issues.length)
  }
  const configured = [env.LLM_PRIMARY_PROVIDER,env.LLM_FALLBACK_PROVIDER].map(normalizarProveedor)
    .filter(provider => provider === 'gemini' || provider === 'groq')
  return [...new Set([...configured,'gemini','groq'])].map(provider => cloudConfig(provider,env,true)).filter(config => !config.issues.length)
}

function esquemaOpenAI(schema = {type:'OBJECT',properties:{}}) {
  const {type,description,properties,items,...rest} = schema
  return {...rest,type:type.toLowerCase(), ...(properties && {properties:Object.fromEntries(
    Object.entries(properties).map(([field,value]) => [field,esquemaOpenAI(value)])
  )}), ...(items && {items:esquemaOpenAI(items)})}
}

// Trim whole, lower-ranked facts before reserving Groq tokens. Never truncate the user's question.
function serializeWithMemory(body, facts = []) {
  const system = body.systemInstruction?.parts[0] ?? body.messages[0]
  const field = body.systemInstruction ? 'text' : 'content'
  const base = system[field]
  for (let count = facts.length; count >= 0; count--) {
    system[field] = withMemory(base,facts.slice(0,count))
    const serialized = JSON.stringify(body)
    if (body.systemInstruction || !count || Buffer.byteLength(serialized) + body.max_completion_tokens + 256 < 8000) return serialized
  }
}

export async function consultaRapida(instrucciones, mensaje, deps, tools) {
  const configs = proveedoresRapidos(deps.env ?? process.env,deps.interpretacion)
  if (!configs.length) throw fault('QUICK_CONFIGURATION',false,'Configura la clave y el modelo de Gemini o Groq.')
  let failure
  for (const config of configs) {
    const {provider,model} = config
    const gemini = provider === 'gemini'
    const body = gemini ? {systemInstruction:{parts:[{text:instrucciones}]},contents:[{role:'user',parts:[{text:mensaje}]}]}
      : {model,messages:[{role:'system',content:instrucciones},{role:'user',content:mensaje}],max_completion_tokens:deps.maxTokens ?? 1000}
    if (!gemini && usesReasoning(config)) body.reasoning_effort = 'low'
    if (tools) {
      if (deps.interpretacion) {
        if (gemini) {
          body.toolConfig = {functionCallingConfig:{mode:'ANY'}}
          body.generationConfig = {temperature:0}
        } else {
          body.tool_choice = 'required'
          body.temperature = 0
        }
      }
      body.tools = gemini ? tools : tools[0].functionDeclarations.map(({name,description,parameters}) => ({
        type:'function',function:{name,description:description?.slice(0,120),parameters:esquemaOpenAI(parameters)},
      }))
      if (!gemini && Buffer.byteLength(JSON.stringify(body)) > 5750) {
        // Conservar nombres, parámetros, mensaje y margen de memoria incluso
        // cuando se ofrecen herramientas de más de un módulo.
        for (const {function:fn} of body.tools) {
          if (fn.name !== 'orientar_peticion') delete fn.description
        }
        const remaining = 7999 - Buffer.byteLength(JSON.stringify(body)) - 256
        if (remaining >= 400) body.max_completion_tokens = Math.min(remaining,body.max_completion_tokens)
      }
    }
    const started = performance.now()
    try {
      const serialized = serializeWithMemory(body,deps.memory)
      if (!gemini) {
        const budget = Buffer.byteLength(serialized) + body.max_completion_tokens + 256
        if (budget >= 8000 || (deps.reserveGroq && !await deps.reserveGroq(budget))) throw fault('HTTP_429',true,'presupuesto')
      }
      const signal = AbortSignal.timeout(deps.timeoutMs ?? 25000)
      const response = await postCloud(config,serialized,signal,deps.fetch)
      if (!response.ok) throw httpFault(response.status)
      const {text,calls} = parseAnswer(await response.json(),gemini,deps.interpretacion)
      if (tools) {
        if (!calls.length && !text) throw fault('INVALID_RESPONSE',true,'vacia')
        if (deps.acceptCalls && !deps.acceptCalls(calls)) throw fault('INVALID_RESPONSE',true,'llamada')
        deps.onAttempt?.({provider,result:'OK',durationMs:Math.round(performance.now()-started)})
        return {provider,calls,text}
      }
      if (calls.length || !text || deps.accept && !deps.accept(text)) throw fault('INVALID_RESPONSE',true)
      return {provider,text}
    } catch (error) {
      failure = error?.[safeFault] ? error : error instanceof SyntaxError ? fault('INVALID_RESPONSE',true,'json') :
        error?.name === 'TimeoutError' || error?.name === 'AbortError' ? fault('TIMEOUT',true) : fault('QUICK_NETWORK',true)
      deps.onAttempt?.({provider,result:failure.code,reason:failure.detail,durationMs:Math.round(performance.now()-started)})
      // Una incompatibilidad de la llamada estructurada o una clave rechazada
      // no impiden usar el otro proveedor. No se repite una escritura.
      if (!failure.retryable && !(deps.interpretacion && failure.code.startsWith('HTTP_4'))) throw failure
    }
  }
  throw failure
}

export async function transcribirAudio(audioBase64, mime, deps = {}) {
  const env = deps.env ?? process.env
  const key = envValue(env.GROQ_API_KEY)
  const model = envValue(env.GROQ_STT_MODEL)
  if (!key || !model) throw fault('STT_CONFIGURATION')
  const extensions = {'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'m4a','audio/mpeg':'mp3',
    'audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac','audio/m4a':'m4a'}
  const type = typeof mime === 'string' ? mime.split(';')[0] : ''
  if (!Object.hasOwn(extensions,type) || typeof audioBase64 !== 'string' || !audioBase64.length) throw fault('INVALID_AUDIO')
  const form = new FormData()
  form.set('file', new Blob([Buffer.from(audioBase64,'base64')],{type}), 'audio.' + extensions[type])
  form.set('model',model)
  form.set('language','es')
  let res
  try {
    res = await (deps.fetch ?? fetch)('https://api.groq.com/openai/v1/audio/transcriptions',
      {method:'POST',redirect:'error',headers:{Authorization:'Bearer ' + key},body:form,signal:AbortSignal.timeout(45000)})
  } catch {
    throw fault('STT_NETWORK')
  }
  if (!res.ok) throw httpFault(res.status)
  const text = (await res.json().catch(() => null))?.text
  if (typeof text !== 'string' || !text.trim()) throw fault('INVALID_TRANSCRIPT')
  return {transcript:text.trim(),provider:'groq'}
}
