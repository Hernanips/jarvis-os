import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { crearGoogleTasksAdapter } from '../src/services/googleTasksAdapter.js'
import { prepararPropuestaPlan, aplicarPropuestaPlan } from '../src/services/planningWorkflow.js'
import { database } from './helpers/tasksDatabase.js'

const userId = randomUUID()
const response = (data, status = 200) => ({ok:status >= 200 && status < 300, status, json:async () => data})
const adapter = options => crearGoogleTasksAdapter({userId, accessToken:'mock-access', ...options})
const listPath = '/tasks/v1/users/@me/lists'

test('recorre todas las páginas de listas y tareas conservando IDs, fechas y bajas', async () => {
  const updated = '2026-12-10T09:30:00Z'
  const calls = []
  const deps = adapter({fetch:async url => {
    const {pathname, searchParams} = new URL(url)
    const page = searchParams.get('pageToken')
    calls.push([pathname, page])
    if (pathname === listPath) return response(page ? {items:[{id:'L2',title:'Clase'}]} :
      {items:[{id:'L1',title:'Clase'}],nextPageToken:'l+2'})
    if (pathname.endsWith('/L2/tasks')) return response({})
    assert.equal(searchParams.get('showHidden'), 'true')
    assert.equal(searchParams.get('showDeleted'), 'true')
    assert.equal(searchParams.get('showCompleted'), 'true')
    return response(page ? {items:[{id:'T2',deleted:true}]} : {items:[{id:'T1',title:'Repasar',
      status:'completed',due:'2026-12-11T00:00:00Z',updated,notes:'Estimado: 20 min\n\n[jarvis-task:abc]'}],nextPageToken:'t/2'})
  }})
  const {tasks, lists, complete} = await deps.leerTareasGoogle()
  assert.equal(complete, true)
  assert.deepEqual(lists, [{id:'L1',title:'Clase'}, {id:'L2',title:'Clase'}])
  assert.equal(calls.length, 5)
  assert.deepEqual(calls.map(c => c[1]), [null,'l+2',null,'t/2',null])
  assert.deepEqual(tasks.map(t => [t.google_task_id,t.list_id,t.lista,t.estado]), [
    ['T1','L1','L1','completed'], ['T2','L1','L1','deleted']])
  assert.deepEqual([tasks[0].titulo,tasks[0].fecha_planificada,tasks[0].updated], ['Repasar','2026-12-11',updated])
  assert.equal(tasks[0].notes,'[jarvis-task:abc]')
})

test('reintenta tras 429 y renueva tras 401 con el refresh token del usuario', async () => {
  const waits = [], auth = [], query = []
  const supabaseClient = {from(table) { query.push(table); return this },
    select(fields) { query.push(fields); return this }, eq(key,value) { query.push(key,value); return this },
    async single() { return {data:{refresh_token:'mock-refresh'}} }}
  const deps = adapter({supabaseClient, env:{GOOGLE_CLIENT_ID:'mock-client',GOOGLE_CLIENT_SECRET:'mock-secret'},
    esperar:async ms => waits.push(ms), fetch:async (url, init) => {
      if (new URL(url).hostname === 'oauth2.googleapis.com') {
        assert.equal(init.body.get('grant_type'),'refresh_token')
        assert.equal(init.body.get('refresh_token'),'mock-refresh')
        return response({access_token:'mock-renewed'})
      }
      auth.push(init.headers.Authorization)
      return response({items:[]}, [429,401,200][auth.length - 1])
    }})
  await deps.leerTareasGoogle()
  assert.deepEqual(auth,['Bearer mock-access','Bearer mock-access','Bearer mock-renewed'])
  assert.deepEqual(waits,[400])
  assert.deepEqual(query,['user_google_tokens','refresh_token','user_id',userId])
})

test('PATCH directo por IDs y POST con el marcador y el ID devuelto por Google', async () => {
  const calls = []
  const deps = adapter({fetch:async (url, init) => {
    calls.push([init.method,new URL(url).pathname,JSON.parse(init.body)])
    return response({id:'new'})
  }})
  const patch = await deps.ejecutarAccionGoogleFn('actualizar_tarea_por_id',
    {lista:'L/1',google_task_id:'T/1',title:'Mismo título',due_date:null})
  const create = await deps.ejecutarAccionGoogleFn('crear_tarea',
    {lista:'L/1',title:'Mismo título',description:'[jarvis-task:abc]',due_date:'2026-12-11'})
  assert.deepEqual(calls, [
    ['PATCH','/tasks/v1/lists/L%2F1/tasks/T%2F1',{title:'Mismo título',due:null}],
    ['POST','/tasks/v1/lists/L%2F1/tasks',{title:'Mismo título',due:'2026-12-11T00:00:00.000Z',notes:'[jarvis-task:abc]'}],
  ])
  assert.equal(patch.google_task_id,'T/1')
  assert.deepEqual(create,{ok:true,id:'new',google_task_id:'new',list_id:'L/1'})
})

test('backoff acotado ante 500/502/503 y ninguna repetición de un alta ambigua', async () => {
  const waits = [], failures = [500,502,503,503]
  const deps = adapter({esperar:async ms => waits.push(ms),fetch:async () => response({},failures.shift())})
  await assert.rejects(deps.leerTareasGoogle(), {status:503})
  assert.deepEqual(waits,[400,800,1600])
  let posts = 0
  const ambiguous = adapter({fetch:async () => { posts++; return response({},503) }})
  await assert.rejects(ambiguous.ejecutarAccionGoogleFn('crear_tarea',{lista:'L',title:'Nueva'}), {status:503})
  assert.equal(posts,1)
})

test('el workflow reconcilia una baja de pendientes y aplica una sola alta aun con dos aprobaciones', async () => {
  const local = {id:randomUUID(),user_id:userId,google_task_id:'old',titulo:'Historia',lista:'L',
    estado:'pending',minutos_estimados:30,updated_at:'1'}
  const db = database([local]), writes = []
  const text = JSON.stringify({dudas_criticas:[],newItems:[
    {id:'tema',title:'Repasar',quantity:1,estimated_minutes_per_unit:20,estimated:true}]})
  const deps = adapter({supabaseClient:db, llm:{
    env:{GEMINI_MODEL:'simulado',GEMINI_API_KEY:'fixture'},
    fetch:async () => response({candidates:[{content:{parts:[{text}]}}]}),
  }, fetch:async (url, init) => {
    const {pathname} = new URL(url)
    if (init.method === 'POST') {
      assert.equal(pathname,'/tasks/v1/lists/L/tasks')
      writes.push(JSON.parse(init.body))
      return response({id:'created'})
    }
    if (pathname === listPath) return response({items:[{id:'L',title:'Clases'}]})
    if (pathname === listPath + '/@default') return response({id:'L',title:'Clases'})
    assert.equal(pathname,'/tasks/v1/lists/L/tasks')
    return response({items:[{id:'old',title:'Historia',status:'completed'}]})
  }})
  const contexto = {now:'2026-12-10T08:00:00+01:00', tareasGoogleActuales:await deps.leerTareasGoogle()}
  const {diff} = await prepararPropuestaPlan({userId,mensaje:'Añade repaso',contexto,deps})
  assert.deepEqual(writes,[])
  assert.equal(diff.unchanged[0].status,'completed')
  assert.equal(diff.toCreate.length,1)
  assert.equal(diff.toCreate[0].lista,'L')
  assert.equal(diff.toCreate[0].lista_nombre,'Clases')
  for (let i=0; i<2; i++) await aplicarPropuestaPlan({userId,diffPlan:diff,deps})
  assert.equal(writes.length,1)
  assert.match(writes[0].notes,/^Estimado: 20 min\n\n\[jarvis-task:[a-f0-9-]+\]$/)
  assert.deepEqual(db.records.map(r => r.google_task_id),['old','created'])
})
