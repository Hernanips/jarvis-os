import test from 'node:test'
import assert from 'node:assert/strict'
import {extraerPlanificacion, minimizarContextoPlanificacion} from '../src/services/llmProvider.js'
import {planTasks} from '../src/services/planner.js'

const now = '2026-12-09T08:00:00+01:00'
const env = {LLM_PRIMARY_PROVIDER: 'gemini', LLM_FALLBACK_PROVIDER: 'groq',
  GEMINI_MODEL: 'mock-primary', GROQ_MODEL: 'mock-backup', GEMINI_API_KEY: 'key-one', GROQ_API_KEY: 'key-two'}
const mensaje = 'Reprograma Repasar antes de mis dos ejercicios de historia de diez minutos cada uno.'
const secret = 'dato-privado-de-prueba'
const context = {now, historial: [secret], tokens: {refresh: secret}, drive: [{notes: secret}], peso: secret,
  tablaCalendario: '- 2026-12-09 = miércoles (HOY)\n' + secret,
  busyBlocks: [{start: '2026-12-09T09:00:00+01:00', end: '2026-12-09T10:00:00+01:00', title: secret}],
  existingTasks: [{id:'otra', status:'pending', title:'Repasar', estimated_minutes_per_unit:10, notes:secret},
    {id:'hecha', status:'completed', title:secret}],
  config: {cutoff: '21:00', informe: secret}}
const extraction = {newItems: [{id:'ejercicio', title:'Ejercicio de historia', quantity:2,
  estimated_minutes_per_unit:10, estimated:false, due_date:'2026-12-10', preferred_date:null,
  priority:'medium', lista:null, asignatura:null, dependencies:['otra']}], replanTaskIds:['otra'], dudas_criticas:[]}
const answer = (provider, content = extraction) => ({ok:true, json: async () => provider === 'gemini' ?
  {candidates:[{content:{parts:[{text:JSON.stringify(content)}]}}]} :
  {choices:[{message:{content:JSON.stringify(content)}}]}})

test('proyecta únicamente los campos permitidos en todos los niveles', () => {
  const clean = minimizarContextoPlanificacion({...context, mensaje:mensaje + ' token=' + secret})
  assert.ok(!JSON.stringify(clean).includes(secret))
  assert.deepEqual(clean.tablaCalendario, ['2026-12-09'])
  assert.deepEqual(clean.busyBlocks, [{start:context.busyBlocks[0].start, end:context.busyBlocks[0].end}])
  assert.deepEqual(clean.tareasPendientes, [{id:'otra',title:'Repasar',lista:null,due_date:null,preferred_date:null}])
  assert.deepEqual(clean.config, {cutoff:'21:00'})
})

test('la extracción de Gemini se pasa directamente a planTasks', async () => {
  let calls = 0
  const result = await extraerPlanificacion(mensaje, context, {env, fetch: async (url, init) => {
    calls++
    assert.match(url, /mock-primary:generateContent$/)
    assert.equal(init.headers['x-goog-api-key'], env.GEMINI_API_KEY)
    assert.ok(!init.body.includes(secret))
    return answer('gemini')
  }})
  assert.equal(calls, 1)
  assert.deepEqual(result.newItems, extraction.newItems)
  const diff = planTasks(result)
  assert.equal(diff.toCreate.length, 2)
  assert.deepEqual(diff.conflicts, [])
  assert.equal(diff.unchanged[0].id, 'hecha')
  assert.ok(diff.toCreate.every(r => r.start >= diff.toMove[0].end))
})

test('mantiene dudas bloqueantes en español y elimina las preguntas sobre datos opcionales', async () => {
  const result = await extraerPlanificacion(mensaje,context,{
    env, fetch:async () => answer('gemini',{...extraction,dudas_criticas:[
      '¿Cuál es la `priority` de Historia?',
      '¿Qué `preferred_date` prefieres?',
      'La `due_date` 2026-02-31 no existe. ¿Qué día querías indicar?',
      '¿Cuál es la `quantity` correcta, 3 o 4?',
      '¿Cuál es la `estimated_minutes_per_unit`? No puedo inferirla.',
    ]}),
  })
  assert.deepEqual(planTasks(result).questions,[
    'La fecha de entrega 2026-02-31 no existe. ¿Qué día querías indicar?',
    '¿Cuál es la cantidad correcta, 3 o 4?',
  ])
})

test('normaliza selectores, claves y modelos pegados con comillas y CR', async () => {
  const calls = []
  const result = await extraerPlanificacion(mensaje, context, {
    env:{LLM_PRIMARY_PROVIDER:' " GEMINI " \r', LLM_FALLBACK_PROVIDER:" ' GrOq ' \r",
      GEMINI_MODEL:" ' models/mock-primary ' \r", GEMINI_API_KEY:' " key-one " \r',
      GEMINI_PLAN_TIMEOUT_MS:" ' 45000 ' \r", GROQ_MODEL:' " mock-backup " \r', GROQ_API_KEY:" ' key-two ' \r"},
    esperar:async () => {},
    fetch:async (url, init) => {
      calls.push(new URL(url).hostname)
      if (calls.length <= 2) {
        assert.match(url, /mock-primary:generateContent$/)
        assert.equal(init.headers['x-goog-api-key'], env.GEMINI_API_KEY)
        return {ok:false,status:503}
      }
      assert.equal(init.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY)
      assert.equal(JSON.parse(init.body).model, env.GROQ_MODEL)
      return answer('groq')
    },
  })
  assert.deepEqual(calls, ['generativelanguage.googleapis.com','generativelanguage.googleapis.com','api.groq.com'])
  assert.equal(result.providerUsed,'groq')
})

test('planifica con el único proveedor completo aunque el selector o timeout estén mal configurados', async () => {
  const gemini = {GEMINI_API_KEY:env.GEMINI_API_KEY,GEMINI_MODEL:env.GEMINI_MODEL}
  const groq = {GROQ_API_KEY:env.GROQ_API_KEY,GROQ_MODEL:env.GROQ_MODEL}
  for (const [provider, settings] of [
    ['gemini',{...gemini, LLM_PRIMARY_PROVIDER:'gemini', LLM_FALLBACK_PROVIDER:'errata', GEMINI_PLAN_TIMEOUT_MS:'inválido'}],
    ['gemini',{...gemini, LLM_PRIMARY_PROVIDER:'groq', GROQ_MODEL:env.GROQ_MODEL}],
    ['groq',{...groq, LLM_PRIMARY_PROVIDER:'gemini', LLM_FALLBACK_PROVIDER:'groq', GEMINI_API_KEY:env.GEMINI_API_KEY}],
    ['groq',groq],
  ]) {
    const calls = []
    const result = await extraerPlanificacion(mensaje, context, {env:settings, fetch:async url => {
      calls.push(new URL(url).hostname)
      return answer(provider)
    }})
    assert.equal(result.providerUsed,provider)
    assert.deepEqual(calls,[provider === 'gemini' ? 'generativelanguage.googleapis.com' : 'api.groq.com'])
  }
})

test('INVALID_CONFIGURATION identifica variables sin devolver ningún valor de entorno', async () => {
  const result = await extraerPlanificacion(mensaje, context, {
    env:{LLM_PRIMARY_PROVIDER:secret, GEMINI_API_KEY:env.GEMINI_API_KEY, GEMINI_MODEL:' "" \r',
      GROQ_API_KEY:env.GROQ_API_KEY, GROQ_MODEL:'modelo privado'},
    fetch:async () => assert.fail('No debe contactar a un proveedor incompleto'),
  })
  assert.deepEqual(result.error, {code:'INVALID_CONFIGURATION',attempts:[],detail:
    'LLM_PRIMARY_PROVIDER tiene un valor no válido. Falta GEMINI_MODEL. GROQ_MODEL tiene un valor no válido.'})
  const serialized = JSON.stringify(result)
  for (const value of [secret, env.GEMINI_API_KEY, env.GROQ_API_KEY, 'modelo privado']) {
    assert.ok(!serialized.includes(value))
  }
})

for (const cause of ['502','timeout','network']) {
  test('un único respaldo tras ' + cause, async () => {
    let calls = 0, firstSignal
    const result = await extraerPlanificacion(mensaje, context, {env, timeoutMs:20, fetch: async (url, init) => {
      calls++
      assert.ok(!init.body.includes(secret))
      if (calls === 1) {
        firstSignal = init.signal
        if (cause === 'timeout') return new Promise(() => {})
        if (cause === 'network') throw new TypeError(secret)
        return {ok:false,status:502}
      }
      assert.equal(new URL(url).hostname, 'api.groq.com')
      assert.equal(JSON.parse(init.body).model, env.GROQ_MODEL)
      assert.equal(init.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY)
      return answer('groq')
    }})
    assert.equal(calls, 2)
    assert.deepEqual(result.newItems, extraction.newItems)
    if (cause === 'timeout') assert.ok(firstSignal.aborted)
  })
}

test('dos fallos devuelven diagnósticos sin filtrar excepciones de red', async () => {
  let calls = 0
  const result = await extraerPlanificacion(mensaje, context, {env, esperar:async () => {}, fetch: async () => {
    calls++
    if (calls <= 2) return {ok:false,status:503}
    throw new Error(secret)
  }})
  assert.equal(calls, 3)
  const unavailable = {provider:'gemini',code:'HTTP_503',detail:'El proveedor devolvió HTTP 503.'}
  assert.deepEqual(result, {error:{code:'EXTRACTION_FAILED', attempts:[unavailable,unavailable,{provider:'groq',code:'NETWORK'}]}})
})

test('GPT-OSS usa el contrato JSON estricto y conserva solo el diagnóstico saneado del 400', async () => {
  let body
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (url,init) => {
      body = JSON.parse(init.body)
      return Response.json({error:{message:'Invalid schema. Headers: Authorization: Bearer ' + env.GROQ_API_KEY,
        failed_generation:secret}}, {status:400})
    },
  })
  assert.deepEqual(Object.keys(body).sort(),['max_completion_tokens','messages','model','response_format'])
  assert.equal(body.model,'openai/gpt-oss-120b')
  assert.match(body.messages[0].content,/JSON/)
  assert.equal(body.response_format.type,'json_schema')
  const {strict,schema} = body.response_format.json_schema
  assert.equal(strict,true)
  for (const object of [schema,schema.properties.newItems.items]) {
    assert.equal(object.additionalProperties,false)
    assert.deepEqual(object.required,Object.keys(object.properties))
  }
  assert.deepEqual(result.error.attempts,[{provider:'groq',code:'HTTP_400',detail:'Invalid schema.'}])
})

test('Gemini prueba Lite tras 503 y Groq recupera un 400 de esquema con JSON objeto dentro de la cuota', async () => {
  const calls = [], reservations = [], waits = []
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,GEMINI_LITE_MODEL:'models/lite',GROQ_MODEL:'openai/gpt-oss-120b'},
    esperar:async ms => waits.push(ms),
    reserveGroq:async amount => {
      reservations.push(amount)
      return reservations.length !== 2
    },
    fetch:async (url,init) => {
      if (url.includes('generativelanguage')) {
        calls.push(url.split('/').at(-1))
        return Response.json({error:{message:'high demand'}},{status:503})
      }
      const {response_format, messages} = JSON.parse(init.body)
      calls.push(response_format.type)
      assert.match(messages[0].content,/JSON con newItems, replanTaskIds, restricciones y dudas_criticas/)
      if (response_format.type === 'json_schema') return Response.json({
        error:{code:'json_validate_failed',message:'Failed to validate JSON',failed_generation:secret},
      },{status:400})
      return answer('groq',extraction)
    },
  })
  assert.deepEqual(calls,['mock-primary:generateContent','lite:generateContent','json_schema','json_object'])
  assert.equal(result.providerUsed,'groq')
  assert.deepEqual(result.newItems,extraction.newItems)
  assert.ok(reservations.every(amount => amount < 8000))
  assert.equal(reservations[1],reservations[2])
  assert.equal(waits.length,1)
  assert.ok(waits[0] >= 60000)
})

test('un error de autenticación o un ítem inválido termina en el primer intento', async () => {
  for (const response of [{ok:false,status:401}, answer('gemini', {newItems:[{}], dudas_criticas:[]})]) {
    let calls = 0
    const result = await extraerPlanificacion(mensaje, context, {env, fetch: async () => { calls++; return response }})
    assert.equal(calls, 1)
    assert.ok(result.error)
  }
})

test('el modo local delega la extracción y conserva las dudas críticas', async () => {
  const questions = ['¿Cuántos ejercicios quedan?']
  const result = await extraerPlanificacion(mensaje, context, {
    env:{LLM_PRIMARY_PROVIDER:'local', LOCAL_LLM_MODEL:'mock-local'},
    llamarOllamaLocal: async (params, options) => {
      assert.equal(options.think, false)
      assert.ok(!JSON.stringify(params).includes(secret))
      return {text:JSON.stringify({newItems:[], dudas_criticas:questions})}
    },
  })
  assert.deepEqual(planTasks(result).questions, questions)
})
