import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { POST } from '../api/supabase-health.js'

const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
const schedule = config.schedules['supabase-health']

function dispatch() {
  return POST(new Request('https://fixture.invalid/api/supabase-health', {
    method: 'POST',
    headers: {
      'ce-specversion': '1.0',
      'ce-type': 'com.vercel.schedule.v1beta',
      'ce-source': '/schedules/test',
      'ce-id': 'run-1',
      'ce-vssscheduleid': 'schedule-1',
      'ce-vssschedulename': 'supabase-health',
      'ce-vssnamespace': 'default',
      'ce-vssscheduledat': '2026-12-13T08:00:00Z',
      'ce-vssschedulesource': 'static',
      'ce-vssexpression': schedule.schedule,
    },
  }))
}

function fixture(t, fetch) {
  const env = process.env
  process.env = {SUPABASE_URL:'https://fixture.invalid', SUPABASE_KEY:'test-key'}
  t.after(() => { process.env = env })
  return t.mock.method(globalThis,'fetch',fetch)
}

test('Vercel reserva una función privada cada ocho horas UTC y conserva la API de chat', () => {
  assert.deepEqual(schedule,{schedule:'0 */8 * * *',timezone:'UTC',function:'api/supabase-health'})
  const target = config.functions[schedule.function + '.js']
  assert.deepEqual(target.experimentalTriggers,[{type:'schedule/v1beta'}])
  assert.ok(target.maxDuration > 5)
  assert.equal(config.functions['api/index.js'].maxDuration,300)
})

test('una petición sin metadatos de Schedules no consulta Supabase', async t => {
  const request = fixture(t,assert.fail)
  const response = await POST(new Request('https://fixture.invalid/api/supabase-health',{method:'POST'}))
  assert.equal(response.status,400)
  assert.equal(request.mock.callCount(),0)
})

test('cada ejecución hace una sola consulta sin descargar ni modificar filas, incluso si se repite', async t => {
  const request = fixture(t,async () => new Response(null,{status:200}))
  for (const key of ['test-key','server-test-key']) {
    if (key === 'server-test-key') process.env.SUPABASE_SERVICE_ROLE_KEY = key
    const result = await dispatch()
    assert.equal(result.status,200)
    assert.equal(await result.text(),'')
    const [url,options] = request.mock.calls.at(-1).arguments
    assert.equal(String(url),'https://fixture.invalid/rest/v1/tasks_state?select=id&id=is.null&limit=1')
    assert.equal(options.method,'HEAD')
    assert.equal(options.body,undefined)
    assert.equal(options.headers.apikey,key)
    assert.equal(options.redirect,'error')
    assert.equal(options.cache,'no-store')
    assert.ok(options.signal instanceof AbortSignal)
  }
  assert.equal(request.mock.callCount(),2)
})

test('una configuración incompleta o insegura falla antes de enviar credenciales', async t => {
  const request = fixture(t,assert.fail)
  process.env.SUPABASE_URL = 'http://fixture.invalid'
  await assert.rejects(dispatch(),/sin configurar/)
  process.env.SUPABASE_URL = 'https://fixture.invalid'
  delete process.env.SUPABASE_KEY
  await assert.rejects(dispatch(),/sin configurar/)
  assert.equal(request.mock.callCount(),0)
})

test('los fallos llegan a Schedules sin revelar claves, cuerpos de error ni detalles de red', async t => {
  const request = fixture(t,async () => new Response('datos privados',{status:403}))
  await assert.rejects(dispatch(),{message:'Comprobación de Supabase fallida (HTTP 403).'})
  request.mock.mockImplementation(async () => { throw new Error('test-key') })
  await assert.rejects(dispatch(),{message:'Error de conexión con Supabase.'})
  const timeout = t.mock.method(AbortSignal,'timeout',() => AbortSignal.abort())
  request.mock.mockImplementation(async (_,options) => options.signal.throwIfAborted())
  await assert.rejects(dispatch(),{message:'Supabase no respondió en 5 s.'})
  assert.equal(timeout.mock.calls[0].arguments[0],5000)
})
