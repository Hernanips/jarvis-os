import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { planTasks } from '../src/services/planner.js'
import { reconciliarDesdeGoogle, sincronizarHaciaGoogle } from '../src/services/tasksSync.js'

const user = randomUUID()
const local = {id: randomUUID(), user_id: user, google_task_id: 'g1', titulo: 'Historia',
  lista: 'clases', estado: 'pending', fecha_planificada: '2026-12-09', fecha_limite: '2026-12-18',
  inicio_planificado: '2026-12-09T08:00:00.000Z', creacion_pendiente: false, updated_at: '1'}
const remote = {id: 'g1', title: 'Historia', lista: 'clases', due: '2026-12-09T00:00:00Z', status: 'needsAction'}

function database(initial = [local]) {
  const records = structuredClone(initial)
  let version = 1
  function from(name) {
    assert.equal(name, 'tasks_state')
    const filters = []
    let update, insert, unique, single = false, limit = Infinity
    return {
      select() { return this },
      eq(key, value) { filters.push(r => r[key] === value); return this },
      gt(key, value) { filters.push(r => r[key] > value); return this },
      limit(n) { limit = n; return this },
      order(key) { assert.equal(key, 'id'); return this },
      maybeSingle() { single = true; return this },
      upsert(row, options) { insert = row; unique = options.onConflict.split(','); return this },
      update(patch) { update = patch; return this },
      then(resolve, reject) {
        try {
          let found = records.filter(r => filters.every(f => f(r))).sort((a,b) => a.id.localeCompare(b.id)).slice(0,limit)
          if (insert) {
            found = []
            if (!records.some(r => unique.every(k => r[k] === insert[k]))) {
              const row = {id: randomUUID(), estado: 'pending', updated_at: String(++version), ...insert}
              records.push(row)
              found.push(row)
            }
          }
          if (update) for (const r of found) Object.assign(r, update, {updated_at: String(++version)})
          if (single) assert.ok(found.length <= 1)
          resolve({data: structuredClone(single ? found[0] ?? null : found), error: null})
        } catch (error) { reject(error) }
      },
    }
  }
  return {from, records}
}

test('completar en el móvil actualiza solo al propietario y la segunda lectura no cambia nada', async () => {
  const other = {...local, id: randomUUID(), user_id: randomUUID()}
  const db = database([local, other])
  const snapshot = [{...remote, status: 'completed'}]
  const {estado, resumen} = await reconciliarDesdeGoogle(db, user, snapshot)
  assert.equal(estado.length, 1)
  assert.equal(estado[0].estado, 'completed')
  assert.deepEqual(resumen.cambios[0].cambios, {estado: 'completed'})
  assert.deepEqual(db.records[1], other)
  assert.equal((await reconciliarDesdeGoogle(db, user, snapshot)).resumen.total, 0)
})

test('mover o quitar la fecha desde Google conserva la entrega académica', async () => {
  const db = database()
  for (const day of ['2026-12-11', null]) {
    const {estado} = await reconciliarDesdeGoogle(db, user, [{...remote, due: day && day + 'T00:00:00Z'}])
    assert.equal(estado[0].fecha_planificada, day)
    assert.equal(estado[0].inicio_planificado, null)
    assert.equal(estado[0].fecha_limite, local.fecha_limite)
  }
})

test('solo una lectura completa o una baja explícita permite detectar borrados', async () => {
  for (const snapshot of [[], {tasks: [{id:'g1', deleted:true}], complete:false}]) {
    const db = database()
    await reconciliarDesdeGoogle(db, user, {tasks:[], complete:false})
    assert.equal(db.records[0].estado, 'pending')
    await reconciliarDesdeGoogle(db, user, snapshot)
    assert.equal(db.records[0].estado, 'deleted')
  }
})

function approved() {
  return planTasks({now:'2026-12-10T08:00:00+01:00',
    existingTasks:[{id:local.id, title:local.titulo, status:'pending', estimated_minutes_per_unit:30}],
    newItems:[{id:'tema', title:'Repasar tema', quantity:1, estimated_minutes_per_unit:30}]})
}

test('aplicar el diff real dos veces emite un POST y un PATCH por ID', async () => {
  const db = database(), calls = [], diff = approved()
  assert.equal(diff.toCreate.length, 1)
  assert.equal(diff.toMove.length, 1)
  async function google(action, args) {
    calls.push(action)
    if (action === 'crear_tarea') return {id:'g2'}
    assert.equal(args.google_task_id, local.google_task_id)
    assert.equal(args.due_date, '2026-12-10')
    return {ok:true}
  }
  await sincronizarHaciaGoogle(db, user, diff, google)
  await sincronizarHaciaGoogle(db, user, diff, google)
  assert.deepEqual(calls.sort(), ['actualizar_tarea_por_id','crear_tarea'])
  assert.deepEqual(db.records.map(r => r.google_task_id).sort(), ['g1','g2'])
})

test('si Google crea la tarea y se pierde la respuesta, la reconciliación recupera su ID', async () => {
  const db = database([]), diff = {...approved(), toMove:[]}
  let task, posts = 0
  async function google(action, args) {
    assert.equal(action, 'crear_tarea')
    posts++
    task = {id:'g2', title:args.title, notes:args.description, due:args.due_date}
    throw Object.assign(new Error('respuesta perdida'), {status:503})
  }
  await assert.rejects(sincronizarHaciaGoogle(db, user, diff, google), /respuesta perdida/)
  await assert.rejects(sincronizarHaciaGoogle(db, user, diff, google), /sin confirmar/)
  await reconciliarDesdeGoogle(db, user, [task])
  await sincronizarHaciaGoogle(db, user, diff, google)
  assert.equal(posts, 1)
  assert.equal(db.records.length, 1)
  assert.equal(db.records[0].google_task_id, 'g2')
})
