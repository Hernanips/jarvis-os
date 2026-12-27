import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {database} from './helpers/tasksDatabase.js'
import {taskInstructions} from '../src/services/taskActions.js'

const original = 'Ya he ordenado el escritorio y borra la tarea de revisar los cables.'
const first = 'Ordenar el escritorio'
const second = 'Revisar los cables'
const calls = [
  {name:'editar_tarea',args:{search_title:first,completed:true}},
  {name:'borrar_tarea',args:{query:second}},
]

test('una conjunción dentro del título no desencadena varias operaciones',() => {
  for (const message of ['Borra la tarea de comprar pan y leche','Tacha Revisar luces y cables']) {
    assert.equal(taskInstructions(message),null)
  }
})

test('órdenes combinadas en el chat con Google y Supabase simulados',async t => {
  const env = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    VERCEL:'1', SUPABASE_URL:'https://fixture.invalid', SUPABASE_KEY:'test', SUPABASE_SERVICE_ROLE_KEY:'test',
    LLM_PRIMARY_PROVIDER:'gemini',GEMINI_LITE_MODEL:'test',GEMINI_API_KEY:'test'}
  for (const [k,v] of Object.entries(env)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => old === undefined ? delete process.env[k] : process.env[k] = old)
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  const userId = 'user-fixture'
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  let db,work,writes,fail,requested,modelCount
  t.beforeEach(() => {
    work = [{id:'desk',title:first},{id:'wire',title:second},{id:'similar',title:second+' del monitor'}]
    db = database(work.map(row => ({id:'db-'+row.id,google_task_id:row.id,titulo:row.title,user_id:userId,
      lista:'home',estado:'pending',updated_at:'1'})))
    writes = []
    requested = calls
    modelCount = 0
    fail = ''
  })
  t.mock.method(supabase,'from',name => name === 'chat_messages' ? {insert:async () => ({error:null})} : db.from(name))
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const {hostname,pathname} = new URL(url)
    if (hostname === 'generativelanguage.googleapis.com') {
      modelCount++
      assert.doesNotMatch(options.body,/del monitor/)
      return Response.json({candidates:[{content:{parts:requested.map(functionCall => ({functionCall}))}}]})
    }
    assert.equal(hostname,'tasks.googleapis.com')
    if (pathname.endsWith('/users/@me/lists')) return Response.json({items:[{id:'home',title:'Mis tareas'}]})
    if (options.method === 'GET') return Response.json({items:work.map(t => ({...t,status:'needsAction'}))})
    const id = pathname.split('/').at(-1)
    writes.push([options.method,id])
    if (fail === id) return new Response(null,{status:403})
    if (options.method === 'DELETE') return new Response(null,{status:204})
    assert.deepEqual(JSON.parse(options.body),{status:'completed'})
    return Response.json({id,status:'completed'})
  })
  async function send(message) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const data = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google'},body:{message}},res)
    assert.equal(res.code,200)
    return data
  }
  for (const message of [original,'Elimina Revisar los cables y da por hecha Ordenar el escritorio',
    'Tacha la tarea de ordenar el escritorio. Después, borra Revisar los cables.']) {
    await t.test(message,async () => {
      const data = await send(message)
      assert.deepEqual(writes,[['PATCH','desk'],['DELETE','wire']])
      assert.deepEqual(db.records.map(row => row.estado),['completed','deleted','pending'])
      assert.equal(data.actions.length,2)
      assert.match(data.reply,/Completada.*Ordenar el escritorio/)
      assert.match(data.reply,/Borrada.*Revisar los cables/)
    })
  }
  const indirect = 'Ordenar el escritorio ya está listo y elimina la tarea de revisar los cables.'
  await t.test('el modelo reconoce la acción implícita y el servidor resuelve los títulos',async () => {
    await send(indirect)
    assert.equal(modelCount,1)
    assert.deepEqual(writes,[['PATCH','desk'],['DELETE','wire']])
  })
  await t.test('si el modelo omite una orden o inventa un destino no se ejecuta la otra',async () => {
    for (const batch of [[calls[0]],[calls[0],{name:'borrar_tarea',args:{query:second+' del monitor'}}]]) {
      requested = batch
      assert.match((await send(indirect)).reply,/No he cambiado/)
      assert.deepEqual(writes,[])
    }
  })
  await t.test('una tarea repetida o ausente impide iniciar el conjunto',async () => {
    work.push({id:'other',title:second})
    assert.match((await send(original)).reply,/Confirma/)
    work = work.slice(0,1)
    assert.match((await send(original)).reply,/No he encontrado/)
    assert.deepEqual(writes,[])
  })
  await t.test('un fallo parcial solo devuelve el recibo realmente confirmado',async () => {
    fail = 'wire'
    const data = await send(original)
    assert.equal(data.actions.length,1)
    assert.match(data.reply,/Google no confirmó.*Revisar los cables/)
    assert.deepEqual(db.records.map(row => row.estado),['completed','pending','pending'])
  })
  await t.test('no se borra si falla la primera operación o el mensaje es hipotético',async () => {
    assert.deepEqual(taskInstructions('Si he ordenado el escritorio y borra Revisar los cables',calls),[])
    assert.deepEqual(taskInstructions('No he ordenado el escritorio y borra Revisar los cables',calls),[])
    fail = 'desk'
    const data = await send(original)
    assert.deepEqual(data.actions,[])
    assert.match(data.reply,/Sin intentar.*Revisar los cables/)
    assert.deepEqual(writes,[['PATCH','desk']])
  })
})
