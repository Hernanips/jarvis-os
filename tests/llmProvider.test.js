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
  priority:'medium', dependencies:['otra']}], replanTaskIds:['otra'], dudas_criticas:[]}
const answer = (provider, content = extraction) => ({ok:true, json: async () => provider === 'gemini' ?
  {candidates:[{content:{parts:[{text:JSON.stringify(content)}]}}]} :
  {choices:[{message:{content:JSON.stringify(content)}}]}})

test('proyecta únicamente los campos permitidos en todos los niveles', () => {
  const clean = minimizarContextoPlanificacion({...context, mensaje:mensaje + ' token=' + secret})
  assert.ok(!JSON.stringify(clean).includes(secret))
  assert.deepEqual(clean.tablaCalendario, ['2026-12-09'])
  assert.deepEqual(clean.busyBlocks, [{start:context.busyBlocks[0].start, end:context.busyBlocks[0].end}])
  assert.deepEqual(clean.tareasPendientes, [{id:'otra',title:'Repasar',due_date:null}])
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

for (const cause of ['429','timeout','network']) {
  test('un único respaldo tras ' + cause, async () => {
    let calls = 0, firstSignal
    const result = await extraerPlanificacion(mensaje, context, {env, timeoutMs:20, fetch: async (url, init) => {
      calls++
      assert.ok(!init.body.includes(secret))
      if (calls === 1) {
        firstSignal = init.signal
        if (cause === 'timeout') return new Promise(() => {})
        if (cause === 'network') throw new TypeError(secret)
        return {ok:false,status:429}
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
  const result = await extraerPlanificacion(mensaje, context, {env, fetch: async () => {
    calls++
    if (calls === 1) return {ok:false,status:503}
    throw new Error(secret)
  }})
  assert.equal(calls, 2)
  assert.deepEqual(result, {error:{code:'EXTRACTION_FAILED', attempts:[
    {provider:'gemini',code:'HTTP_503',detail:'El proveedor devolvió HTTP 503.'}, {provider:'groq',code:'NETWORK'}]}})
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
