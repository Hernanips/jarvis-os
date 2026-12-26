import test from 'node:test'
import assert from 'node:assert/strict'
import {planTasks} from '../src/services/planner.js'

const now = '2026-12-09T08:00:00+01:00'
const day = '2026-12-09'
const item = (id, quantity, extra = {}) => ({id, quantity, estimated_minutes_per_unit: 30,
  estimated: true, due_date: '2026-12-15', dependencies: [], ...extra})
const run = input => planTasks({now, ...input})
const block = (start, end) => ({start: day + 'T' + start + ':00+01:00', end: day + 'T' + end + ':00+01:00'})
function checkIntervals(rows) {
  const sorted = rows.toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))
  for (let i = 1; i < sorted.length; i++) assert.ok(Date.parse(sorted[i-1].end) <= Date.parse(sorted[i].start))
}

test('cinco unidades atómicas con duración, estimación y reparto equilibrado', () => {
  const input = {newItems: [item('repaso', 5)]}
  const diff = run(input)
  assert.deepEqual(run(input), diff)
  assert.deepEqual(diff.toCreate.map(r => r.unit), ['1/5','2/5','3/5','4/5','5/5'])
  assert.equal(new Set(diff.toCreate.map(r => r.start.slice(0, 10))).size, 5)
  for (const r of diff.toCreate) {
    assert.equal(Date.parse(r.end) - Date.parse(r.start), 30 * 60000)
    assert.equal(r.estimated, true)
  }
})

test('tres TA de 45 minutos conservan el orden cronológico al repartirse entre viernes y sábado', () => {
  const diff = run({now:'2026-12-11T08:00:00+01:00',
    newItems:[item('ta',3,{estimated_minutes_per_unit:45,due_date:null})],
    config:{dayEnd:'10:30',endDate:'2026-12-12'}})
  const chronological = diff.toCreate.toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))
  assert.deepEqual(diff.conflicts,[])
  assert.deepEqual(chronological.map(r => [r.id, r.unit, r.start]), [
    ['ta/1','1/3','2026-12-11T08:00:00.000Z'],
    ['ta/2','2/3','2026-12-11T08:45:00.000Z'],
    ['ta/3','3/3','2026-12-12T08:00:00.000Z'],
  ])
  checkIntervals(chronological)
})

test('veinte unidades desordenadas conservan cada origen y cada ID', () => {
  const items = [item('tema-c', 7), item('tema-a', 4), item('tema-b', 9)]
  const diff = run({newItems: items})
  assert.equal(diff.toCreate.length, 20)
  assert.equal(new Set(diff.toCreate.map(r => r.id)).size, 20)
  for (const i of items) assert.equal(diff.toCreate.filter(r => r.source_id === i.id).length, i.quantity)
  assert.deepEqual(diff.conflicts, [])
  checkIntervals(diff.toCreate)
})

test('treinta unidades de tres asignaturas respetan sus entregas y el margen elegido', () => {
  const items = ['11','13','15'].map((d, i) => item('asignatura-' + i, 10, {due_date: '2026-12-' + d}))
  const diff = run({newItems: items, config: {leadDays: 2}})
  assert.equal(diff.toCreate.length, 30)
  for (const i of items) {
    const units = diff.toCreate.filter(r => r.source_id === i.id).toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))
    assert.deepEqual(units.map(r => r.unit), Array.from({length:10}, (_, index) => (index + 1) + '/10'))
  }
  for (const r of diff.toCreate) {
    const target = Date.parse(r.due_date + 'T23:59:00+01:00') - 2 * 86400000
    assert.ok(Date.parse(r.end) <= target)
  }
  checkIntervals(diff.toCreate)
})

test('replanifica solo las dos pendientes vencidas y conserva el resto', () => {
  const old = {start: '2026-12-08T10:00:00+01:00', end: '2026-12-08T10:30:00+01:00'}
  const existingTasks = ['hecha','pendiente-a','pendiente-b'].map((id, i) => ({
    id, ...old, status: i ? 'pending' : 'completed',
  }))
  existingTasks.push({id: 'otra', status: 'pending', ...block('09:00','10:00')})
  const before = structuredClone(existingTasks)
  const diff = run({existingTasks, replanTaskIds:['pendiente-a','pendiente-b']})
  assert.deepEqual(existingTasks, before)
  assert.deepEqual(diff.unchanged, [before[0], before[3]])
  assert.deepEqual(diff.toMove.map(r => r.id), ['pendiente-a','pendiente-b'])
  assert.ok(diff.toMove.every(r => Date.parse(r.start) >= Date.parse(now)))
  checkIntervals([...diff.toMove, before[3]])
})

test('una pendiente seleccionada sin duración no impide crear y se respetan las reservas ajenas', () => {
  const existingTasks = [
    {id:'sin-minutos',status:'pending',estimated_minutes_per_unit:null},
    {id:'reservada',status:'pending',...block('09:00','10:00')},
  ]
  const diff = run({existingTasks,replanTaskIds:['sin-minutos'],newItems:[item('nueva',1,{preferred_date:day})]})
  assert.deepEqual(diff.unchanged,existingTasks)
  assert.deepEqual(diff.questions,[])
  assert.deepEqual(diff.toMove,[])
  assert.equal(diff.toCreate.length,1)
  checkIntervals([existingTasks[1],diff.toCreate[0]])
})

test('el corte nocturno incluye exactamente las 21:00 de Madrid', () => {
  for (const hour of [21, 22]) {
    const diff = run({now: day + 'T' + hour + ':00:00+01:00', newItems: [item('tema', 1)],
      config: {dayEnd: '23:59'}})
    assert.equal(diff.toCreate[0].start, '2026-12-10T08:00:00.000Z')
  }
})

test('solo una tarea pedida expresamente usa el jueves evitado y respeta las clases', () => {
  const thursday = '2026-12-10'
  const diff = run({newItems:[
    item('repaso',1,{preferred_date:thursday,due_date:thursday}),
    item('expresa',1,{preferred_date:thursday,due_date:thursday,allowExcludedDay:true}),
  ], config:{excludedWeekdays:[4],weeklyBusy:[{weekday:4,start:'09:00',end:'12:00'}]}})
  assert.deepEqual(diff.conflicts,[])
  assert.equal(diff.toCreate.find(t => t.source_id === 'repaso').start,'2026-12-09T08:00:00.000Z')
  assert.equal(diff.toCreate.find(t => t.source_id === 'expresa').start,thursday+'T11:00:00.000Z')
})

test('reservar una franja concreta no permite pisar Google Calendar ni una rutina privada', () => {
  const tuesday = '2026-12-15'
  const task = item('p',1,{title:'Porfolio',work_date:tuesday,work_start:'09:00',work_end:'14:00',estimated_minutes_per_unit:120})
  const config = {weeklyBusy:[{weekday:2,start:'08:30',end:'14:00'},{weekday:2,start:'11:00',end:'14:00'}],
    classHours:['2/08:30/14:00'],dedicated:[{sources:['p'],day:tuesday,start:'09:00',end:'14:00'}]}
  const busyBlocks = [{start:tuesday+'T09:00:00+01:00',end:tuesday+'T10:30:00+01:00'}]
  const result = run({newItems:[task],config,busyBlocks})
  assert.equal(result.toCreate.length,0)
  assert.equal(result.conflicts[0].missingMinutes,90)
})

test('descuenta clases, exámenes y entrenos aunque se solapen', () => {
  const busyBlocks = [block('09:00','12:00'), block('11:30','13:30'), block('16:00','18:00')]
  const diff = run({busyBlocks, newItems: [item('ejercicio', 5, {due_date: day, estimated_minutes_per_unit: 60})]})
  assert.equal(diff.toCreate.length, 5)
  for (const r of diff.toCreate) for (const busy of busyBlocks) {
    assert.ok(Date.parse(r.end) <= Date.parse(busy.start) || Date.parse(r.start) >= Date.parse(busy.end))
  }
  checkIntervals(diff.toCreate)
})

test('una franja obligatoria agotada devuelve el déficit dentro de esa franja', () => {
  const monday = '2026-12-14'
  const diff = run({newItems:[item('fichas',1,{work_date:monday,work_start:'15:00',work_end:'21:00',
    due_date:'2026-12-18',estimated_minutes_per_unit:150})],busyBlocks:[
    {start:monday+'T16:00:00+01:00',end:monday+'T21:00:00+01:00'},
  ]})
  assert.deepEqual(diff.toCreate,[])
  assert.deepEqual(diff.conflicts,[{id:'fichas/1',reason:'capacity',requiredMinutes:150,missingMinutes:90,missingHours:1.5}])
})

test('el día y la franja pueden fijarse por separado, también durante el horario de verano', () => {
  const day = '2027-06-14'
  const diff = run({now:'2027-06-12T08:00:00+02:00',config:{endDate:day},
    newItems:[item('visita',1,{work_date:day,due_date:null}),item('estudio',1,{work_start:'16:00',work_end:'18:00',due_date:null})]})
  assert.deepEqual(diff.conflicts,[])
  assert.equal(diff.toCreate.find(t => t.source_id === 'visita').start,day+'T07:00:00.000Z')
  assert.equal(diff.toCreate.find(t => t.source_id === 'estudio').start,'2027-06-12T14:00:00.000Z')
})

test('cuarenta horas en doce disponibles dejan exactamente veintiocho de déficit', () => {
  const diff = run({newItems: [item('examen', 40, {estimated_minutes_per_unit: 60, due_date: '2026-12-11'})],
    config: {maxDailyMinutes: 240}})
  assert.equal(diff.toCreate.length, 12)
  assert.equal(diff.conflicts.length, 28)
  assert.equal(diff.conflicts.reduce((sum, c) => sum + c.missingHours, 0), 28)
})

test('la ambigüedad devuelve las preguntas sin proponer escrituras', () => {
  const preguntas = ['¿Qué día entregas el trabajo?']
  const diff = run({dudas_criticas: preguntas, newItems: [item('trabajo', 1, {due_date: null})]})
  assert.deepEqual(diff.questions, preguntas)
  assert.deepEqual(diff.summary, {toCreate: 0, toMove: 0, unchanged: 0, conflicts: 0, questions: 1})
})

test('dependencias de un grupo y ciclos', () => {
  const diff = run({newItems: [item('repasar', 1, {dependencies: ['leer']}), item('leer', 2),
    item('a', 1, {dependencies: ['b']}), item('b', 1, {dependencies: ['a']})]})
  const repaso = diff.toCreate.find(r => r.source_id === 'repasar')
  assert.ok(diff.toCreate.filter(r => r.source_id === 'leer').every(r => r.end <= repaso.start))
  assert.deepEqual(diff.conflicts.map(c => c.reason), ['dependency', 'dependency'])
})

test('identifica huecos fragmentados aunque sumen la duración pedida', () => {
  const diff = run({busyBlocks: [block('09:30','10:30')], config: {dayEnd: '11:00'},
    newItems: [item('examen', 1, {due_date: day, estimated_minutes_per_unit: 60})]})
  assert.equal(diff.conflicts[0].reason, 'fragmentation')
  assert.equal(diff.conflicts[0].missingHours, 0)
  assert.equal(diff.toCreate.length, 0)
})

test('solo el trabajo flexible aprovecha huecos cortos y sus dependientes esperan al último bloque', () => {
  const task = item('entrega',1,{title:'Montaje',estimated_minutes_per_unit:240,due_date:day})
  const busyBlocks = [block('10:00','11:00'),block('12:00','13:00'),block('14:00','15:00')]
  const config = {dayEnd:'16:30',endDate:day}
  const after = item('enviar',1,{estimated_minutes_per_unit:30,due_date:day,dependencies:['entrega/1']})
  const diff = run({newItems:[task,after],busyBlocks,config})
  assert.deepEqual(diff.conflicts,[])
  const sessions = diff.toCreate.filter(t => t.source_id === task.id)
  assert.equal(sessions.reduce((sum,t) => sum+t.estimated_minutes_per_unit,0),240)
  assert.ok(sessions.every(t => busyBlocks.every(b => Date.parse(t.end)<=Date.parse(b.start) || Date.parse(t.start)>=Date.parse(b.end))))
  const delivery = diff.toCreate.find(t => t.source_id === after.id)
  assert.deepEqual(delivery.dependencies,[sessions.at(-1).id])
  assert.ok(delivery.start >= sessions.at(-1).end)
  for (const flags of [{fixedSlot:true},{splittable:false},{work_date:day,work_start:'09:00',work_end:'16:30'}]) {
    const fixed = run({newItems:[{...task,...flags}],busyBlocks,config})
    assert.deepEqual(fixed.toCreate,[])
    assert.equal(fixed.conflicts[0].reason,'fragmentation')
    assert.equal(fixed.conflicts[0].title,'Montaje')
  }
})
