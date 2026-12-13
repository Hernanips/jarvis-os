import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

const table = 'tasks_state'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const madridDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' })

async function data(query) {
  const result = await query
  if (result.error) throw result.error
  return result.data
}

function rows(db, userId) {
  if (!userId) throw new Error('Falta userId')
  return db.from(table).select('*').eq('user_id', userId)
}

async function readAll(db, userId) {
  const result = []
  for (;;) {
    let query = rows(db, userId).order('id').limit(200)
    if (result.length) query = query.gt('id', result.at(-1).id)
    const page = await data(query)
    if (!page.length) return result
    result.push(...page)
  }
}

async function update(db, row, patch) {
  const next = await data(db.from(table).update(patch).eq('user_id', row.user_id)
    .eq('id', row.id).eq('updated_at', row.updated_at).select('*').maybeSingle())
  if (!next) throw new Error('La tarea cambió durante la sincronización. Reconcilia antes de reintentar.')
  return next
}

function changes(row, desired) {
  return Object.fromEntries(Object.entries(desired).filter(([key, value]) =>
    JSON.stringify(row[key] ?? null) !== JSON.stringify(value)))
}

function marker(id) { return '[jarvis-task:' + id + ']' }

function creationNotes(row) {
  const details = []
  if (row.fecha_limite) details.push('Entrega: ' + row.fecha_limite)
  if (row.minutos_estimados > 0) details.push('Estimado: ' + row.minutos_estimados + ' min')
  return [details.join(' · '), marker(row.id)].filter(Boolean).join('\n\n')
}

/**
 * An array represents a FULL snapshot of all lists/pages including completed
 * and hidden tasks. For partial reads pass {tasks, complete:false}. Explicit
 * tombstones are honored in either mode. Enrich raw tasks with lista (list ID).
 * Google due represents the planned Madrid day; the academic deadline is local.
 */
export async function reconciliarDesdeGoogle(db, userId, snapshot) {
  const tasks = Array.isArray(snapshot) ? snapshot : snapshot?.tasks
  if (!Array.isArray(tasks)) throw new TypeError('Se esperaba una colección de tareas')
  const complete = Array.isArray(snapshot) || snapshot.complete === true
  const seen = new Set()
  for (const task of tasks) {
    if (!task.id || seen.has(task.id)) throw new Error('ID de Google vacío o duplicado')
    seen.add(task.id)
  }
  const initial = await readAll(db, userId)
  const byGoogle = new Map(initial.filter(r => r.google_task_id).map(r => [r.google_task_id, r]))
  const claimed = new Map(initial.filter(r => r.creacion_pendiente).map(r => [r.id, r]))
  const cambios = []
  async function record(row, desired) {
    const patch = changes(row, desired)
    if (!Object.keys(patch).length) return
    const updated = await update(db, row, patch)
    cambios.push({id: row.id, google_task_id: updated.google_task_id, title: updated.titulo, cambios: patch})
  }
  for (const task of tasks) {
    let row = byGoogle.get(task.id)
    const claimId = task.notes?.match(/^\[jarvis-task:([a-f0-9-]+)\]$/m)?.[1]
    if (!row && claimId) row = claimed.get(claimId)
    if (row) claimed.delete(row.id)
    if (task.deleted) {
      if (row) await record(row, {estado: 'deleted', google_task_id: task.id, creacion_pendiente: false})
      continue
    }
    const day = task.due?.slice(0, 10) ?? null
    const desired = {titulo: task.title, estado: task.status === 'completed' ? 'completed' : 'pending',
      fecha_planificada: day, google_task_id: task.id, creacion_pendiente: false}
    if (typeof desired.titulo !== 'string') throw new Error('Falta el título de la tarea de Google')
    if (task.lista != null) desired.lista = task.lista
    if (row) {
      if (row.fecha_planificada !== day) desired.inicio_planificado = null
      await record(row, desired)
    } else {
      const imported = await data(db.from(table).upsert({...desired, user_id: userId},
        {onConflict: 'user_id,google_task_id', ignoreDuplicates: true}).select('*').maybeSingle())
      if (imported) cambios.push({id: imported.id, google_task_id: task.id, title: imported.titulo, importada: true})
    }
  }
  if (complete) {
    for (const row of byGoogle.values()) {
      if (!seen.has(row.google_task_id)) await record(row, {estado: 'deleted'})
    }
  }
  return {estado: await readAll(db, userId), resumen: {total: cambios.length, cambios}}
}

// Planner atom IDs may be strings such as "tema/1". Scope those identities
// by user and plan. Reuse plan_id across retries of the same approved diff.
function internalId(userId, planId, id) {
  if (typeof id !== 'string' || !id) throw new Error('Falta el ID estable del planificador')
  if (uuid.test(id)) return id
  const bytes = createHash('sha256').update(JSON.stringify([userId, planId, id])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex')
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join('-')
}

function status(err) { return Number(err.status ?? err.response?.status ?? err.code) }
async function google(fn, action, args) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await fn(action, args)
      if (result?.ok === false) throw Object.assign(new Error('Google rechazó la operación'), {status: result.status})
      return result
    } catch (error) {
      const code = status(error)
      // An ambiguous POST must be reconciled by its marker before another creation.
      if (attempt === 3 || !(code === 429 || (code === 503 && action === 'actualizar_tarea_por_id'))) throw error
      await sleep(250 * 2 ** attempt)
    }
  }
}

function plannedFields(task, row, planId) {
  const start = task.start ? new Date(task.start) : null
  return {
    titulo: task.titulo ?? task.title ?? row?.titulo ?? task.source_id ?? task.id,
    lista: task.lista ?? task.category ?? row?.lista ?? null,
    asignatura: task.asignatura ?? row?.asignatura ?? null,
    fecha_planificada: start ? madridDate.format(start) : task.fecha_planificada ?? row?.fecha_planificada ?? null,
    inicio_planificado: start ? start.toISOString() : row?.inicio_planificado ?? null,
    fecha_limite: task.due_date ?? row?.fecha_limite ?? null,
    minutos_estimados: task.estimated_minutes_per_unit ?? row?.minutos_estimados ?? null,
    estimated: task.estimated ?? row?.estimated ?? true,
    dependencias: task.dependencies ?? row?.dependencias ?? [],
    prioridad: String(task.priority ?? row?.prioridad ?? 'medium'),
    plan_id: planId ?? row?.plan_id ?? null,
  }
}

/**
 * Call only after approval. ID-based adapter contract:
 * crear_tarea({title,lista,due_date,description}) returns {id} and stores the
 * description marker on its own line. actualizar_tarea_por_id({google_task_id,lista,
 * title,due_date}) patches that task in its current list, including null due.
 * The adapter must throw on failure. Never match a title or recreate on 404.
 */
export async function sincronizarHaciaGoogle(db, userId, diff, fn) {
  if (diff.questions?.length) throw new Error('El plan contiene dudas pendientes')
  const work = [
    ...diff.toCreate.map(task => ({task})), ...diff.toMove.map(task => ({task, move:true})),
    ...(diff.toUpdate ?? []).map(task => ({task, edit:true})),
    ...(diff.toComplete ?? []).map(task => ({task, edit:true, complete:true})),
  ]
  const ids = new Set(), remoteIds = new Set()
  for (const entry of work) {
    entry.planId = entry.task.plan_id ?? diff.plan_id ?? null
    entry.id = internalId(userId, entry.planId, entry.task.id)
    const gid = entry.task.google_task_id
    if (entry.edit && !gid) throw new Error('Falta el ID de Google de la tarea que se quiere actualizar')
    if (ids.has(entry.id) || (gid && remoteIds.has(gid))) throw new Error('Tarea duplicada en el diff')
    ids.add(entry.id)
    if (gid) remoteIds.add(gid)
  }
  const approvedIds = new Map(work.map(({task,id}) => [task.id,id]))
  async function apply({task, move, edit, complete, planId, id}) {
    let row = await data(rows(db, userId).eq('id', id).maybeSingle())
    if (task.google_task_id && row?.google_task_id && task.google_task_id !== row.google_task_id)
      throw new Error('Identidad de Google incompatible')
    if (!row && task.google_task_id) row = await data(rows(db, userId).eq('google_task_id', task.google_task_id).maybeSingle())
    if (!row && move && !task.google_task_id) throw new Error('No existe la tarea que se quiere mover')
    if (edit && (!row || row.google_task_id !== task.google_task_id)) throw new Error('La tarea ya no está vinculada')
    if (complete) {
      if (row.estado !== 'pending') return row
      await google(fn,'actualizar_tarea_por_id',{lista:row.lista,google_task_id:row.google_task_id,completed:true})
      return update(db,row,{estado:'completed',plan_id:planId ?? row.plan_id})
    }
    const fields = plannedFields(task, row, planId)
    if (task.dependencies?.length) fields.dependencias = task.dependencies.map(ref => approvedIds.get(ref) ?? ref)
    const args = {title: fields.titulo, lista: fields.lista, due_date: fields.fecha_planificada}
    if (!row) {
      if (task.google_task_id) {
        await google(fn, 'actualizar_tarea_por_id', {...args, google_task_id: task.google_task_id})
      }
      // Reserve before POST. Only the successful inserter may create remotely.
      row = await data(db.from(table).upsert({id, user_id: userId, ...fields,
        google_task_id: task.google_task_id ?? null, creacion_pendiente: !task.google_task_id},
        {onConflict: 'id', ignoreDuplicates: true}).select('*').maybeSingle())
      if (!row) throw new Error('Reserva concurrente. Reconcilia y reintenta.')
      if (row.google_task_id) return row
    } else {
      if (row.estado !== 'pending') return row
      if (row.creacion_pendiente) throw new Error('Creación sin confirmar. Reconcilia con Google antes de reintentar.')
      const gid = row.google_task_id ?? task.google_task_id
      if (gid) {
        if (row.lista && fields.lista !== row.lista) throw new Error('Cambio de lista no admitido por PATCH')
        const patch = changes(row, {...fields, google_task_id: gid})
        if (!Object.keys(patch).length) return row
        if (edit && !('fecha_planificada' in patch)) delete args.due_date
        if (!row.google_task_id || ['titulo','fecha_planificada'].some(key => key in patch))
          await google(fn, 'actualizar_tarea_por_id', {...args, google_task_id: gid})
        return update(db, row, patch)
      }
      row = await update(db, row, {...fields, creacion_pendiente: true})
    }
    let result
    try {
      result = await google(fn, 'crear_tarea', {...args, description: creationNotes(row)})
    } catch (error) {
      // A definitive client rejection means no task was created.
      if ([400,401,403,404,429].includes(status(error))) await update(db, row, {creacion_pendiente: false})
      throw error
    }
    if (!result?.id) throw new Error('Alta sin ID confirmado. Reconcilia con Google.')
    return update(db, row, {google_task_id: result.id, creacion_pendiente: false})
  }
  const result = []
  for (let i = 0; i < work.length; i += 5) {
    const batch = await Promise.allSettled(work.slice(i, i + 5).map(apply))
    for (const entry of batch) {
      if (entry.status === 'rejected') throw entry.reason
      result.push(entry.value)
    }
  }
  return result
}
