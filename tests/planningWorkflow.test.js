import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { aplicarPropuestaPlan, prepararPropuestaPlan } from '../src/services/planningWorkflow.js'
import { database } from './helpers/tasksDatabase.js'

const item = {id: 'unidad', title: 'Traducir el texto', quantity: 1, estimated_minutes_per_unit: 30,
  estimated: false, due_date: '2026-12-10', preferred_date: null, priority: 'medium', dependencies: []}

function scenario({newItems = [item], dudas_criticas = []} = {}) {
  const userId = randomUUID()
  const rows = ['Historia', 'Inglés'].map((titulo, i) => ({
    id: randomUUID(), user_id: userId, google_task_id: 'g' + i, titulo, estado: 'pending',
    lista: 'clases', fecha_planificada: '2026-12-09', minutos_estimados: 30, updated_at: '1',
    inicio_planificado: '2026-12-09T08:00:00Z', creacion_pendiente: false,
  }))
  const google = rows.map((r, i) => ({id:r.google_task_id, title:r.titulo, due:r.fecha_planificada,
    status:i === 0 ? 'completed' : 'needsAction', lista:r.lista}))
  const db = database(rows), writes = []
  const contexto = {now:'2026-12-10T08:00:00+01:00', tareasGoogleActuales:structuredClone(google),
    memoria:'PRIVADO', existingTasks:[{id:'obsoleta', status:'pending'}]}
  const deps = {
    supabaseClient: db,
    llm: {
      esperar:async () => {},
      env: {LLM_PRIMARY_PROVIDER:'gemini', GEMINI_MODEL:'simulado', GEMINI_API_KEY:'prueba',
        LLM_FALLBACK_PROVIDER:'groq', GROQ_MODEL:'simulado', GROQ_API_KEY:'prueba'},
      async fetch(url, {body}) {
        assert.equal(db.records[0].estado, 'completed')
        assert.doesNotMatch(body, /Historia|PRIVADO|obsoleta/)
        assert.match(body, /Inglés/)
        if (new URL(url).hostname === 'generativelanguage.googleapis.com') return {ok:false, status:429}
        assert.ok(!body.includes(rows[1].id))
        return {ok:true, json:async () => ({choices:[{message:{content:JSON.stringify({newItems, dudas_criticas, replanTaskIds:['p1']})}}]})}
      },
    },
    async ejecutarAccionGoogleFn(action, args) {
      writes.push({action, ...args})
      if (action === 'crear_tarea') {
        const id = randomUUID()
        google.push({id, title:args.title, due:args.due_date, status:'needsAction'})
        return {id}
      }
      assert.equal(action, 'actualizar_tarea_por_id')
      const task = google.find(r => r.id === args.google_task_id)
      assert.equal(task.status, 'needsAction')
      task.due = args.due_date
      return {ok:true}
    },
  }
  return {google, db, writes, rows,
    prepare: () => prepararPropuestaPlan({mensaje:'Planifica la traducción y reprograma Inglés', userId, contexto, deps}),
    apply: diffPlan => aplicarPropuestaPlan({userId, diffPlan, deps})}
}

test('la previsualización reconcilia primero y solo la aprobación escribe en Google', async () => {
  const s = scenario()
  const before = structuredClone(s.google)
  const proposal = await s.prepare()
  assert.equal(proposal.providerUsed, 'groq')
  assert.equal(proposal.cambiosExternos.total, 1)
  assert.equal(proposal.cambiosExternos.cambios[0].cambios.estado, 'completed')
  assert.deepEqual(proposal.diff.unchanged.map(r => r.id), [s.rows[0].id])
  assert.deepEqual(proposal.diff.toMove.map(r => r.id), [s.rows[1].id])
  assert.equal(proposal.diff.toCreate.length, 1)
  assert.deepEqual(s.google, before)
  assert.deepEqual(s.writes, [])
  await s.apply(proposal.diff)
  assert.equal(s.writes.length, 2)
  assert.equal(s.writes.filter(w => w.action === 'crear_tarea').length, 1)
  assert.equal(s.writes.find(w => w.action === 'actualizar_tarea_por_id').google_task_id, 'g1')
  assert.deepEqual(s.google[0], before[0])
})

test('una segunda aprobación de la misma propuesta conserva los IDs y no repite escrituras', async () => {
  const s = scenario()
  const {diff} = await s.prepare()
  await s.apply(diff)
  const saved = structuredClone(s.db.records)
  await s.apply(JSON.parse(JSON.stringify(diff)))
  assert.equal(s.writes.length, 2)
  assert.equal(s.google.length, 3)
  assert.deepEqual(s.db.records, saved)
})

for (const kind of ['dudas', 'sobrecarga']) {
  test(kind + ' impide aplicar incluso si hay cambios parciales', async () => {
    const s = scenario(kind === 'dudas' ? {dudas_criticas:['¿La fecha de entrega es el 10 o el 12?']} :
      {newItems:[{...item, estimated_minutes_per_unit:1440}]})
    const proposal = await s.prepare()
    if (kind === 'dudas') assert.deepEqual(proposal.questions, ['¿La fecha de entrega es el 10 o el 12?'])
    else {
      assert.ok(proposal.conflicts[0].missingHours > 0)
      assert.equal(proposal.diff.toMove.length, 1)
    }
    await assert.rejects(s.apply(proposal.diff), /pendientes/)
    assert.deepEqual(s.writes, [])
  })
}
