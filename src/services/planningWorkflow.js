import { randomUUID } from 'node:crypto'
import { extraerPlanificacion } from './llmProvider.js'
import { planTasks } from './planner.js'
import { reconciliarDesdeGoogle, sincronizarHaciaGoogle } from './tasksSync.js'

function nombreCanonico(title) {
  return typeof title === 'string' ? title.trim().normalize('NFC').toLocaleLowerCase('es') : ''
}

async function prepararOperacionesGoogle(diff, catalog, deps) {
  const byName = new Map(), byId = new Map()
  for (const list of catalog) {
    byId.set(list.id, list.title)
    const key = nombreCanonico(list.title)
    if (key) byName.set(key, byName.has(key) ? null : list)
  }
  const getList = task => byName.get(nombreCanonico(task.lista))
  let fallback = byName.get('mis tareas')
  if (!fallback && catalog.length && diff.toCreate.some(task => !getList(task))) {
    fallback = await deps.leerListaPredeterminada?.()
  }
  for (const task of diff.toCreate) {
    const destination = getList(task) ?? fallback
    // Keep the approved ID in the signed diff for the later serverless apply.
    task.lista = destination?.id ?? null
    task.lista_nombre = destination?.title ?? byId.get(task.lista) ?? null
    const suffix = task.unit && !task.unit.endsWith('/1') ? ' (' + task.unit + ')' : ''
    if (suffix && !task.title.endsWith(suffix)) task.title += suffix
  }
  for (const task of diff.toMove) task.lista_nombre = byId.get(task.lista) ?? null
}

function tareaParaPlanificar(row) {
  const task = {
    id: row.id, google_task_id: row.google_task_id, title: row.titulo, status: row.estado,
    lista: row.lista, asignatura: row.asignatura, estimated_minutes_per_unit: row.minutos_estimados,
    estimated: row.estimated, due_date: row.fecha_limite, preferred_date: row.fecha_planificada,
    priority: row.prioridad ?? 'medium', dependencies: row.dependencias ?? [],
  }
  // tasks_state stores priority as text, including numeric planner priorities.
  if (typeof task.priority === 'string' && task.priority.trim() && Number.isFinite(Number(task.priority))) {
    task.priority = Number(task.priority)
  }
  if (row.inicio_planificado && row.minutos_estimados > 0) {
    task.start = row.inicio_planificado
    task.end = new Date(Date.parse(task.start) + row.minutos_estimados * 60000).toISOString()
  }
  return task
}

/**
 * contexto.tareasGoogleActuales follows reconciliarDesdeGoogle's snapshot contract.
 * The caller supplies calendar/time context and a user-scoped Supabase client.
 * deps.llm accepts the same injected dependencies as extraerPlanificacion.
 */
export async function prepararPropuestaPlan({mensaje, userId, contexto, deps}) {
  const {tareasGoogleActuales, ...calendarContext} = contexto
  const [snapshot, memorias] = await Promise.all([
    reconciliarDesdeGoogle(deps.supabaseClient, userId, tareasGoogleActuales),
    deps.supabaseClient.from('user_memories').select('category,title,summary,details,fact')
      .eq('user_id',userId).order('updated_at',{ascending:false}).limit(25),
  ])
  if (memorias.error) throw new Error('No se pudo leer la memoria de planificación.')
  const {estado, resumen} = snapshot
  const catalog = tareasGoogleActuales.lists ?? []
  const names = new Map(catalog.map(list => [list.id,list.title]))
  const existingTasks = estado.filter(row => row.estado !== 'deleted').map(row => ({
    ...tareaParaPlanificar(row), lista_nombre:names.get(row.lista) ?? null,
  }))
  // The extractor projects task labels and resolves references back to these rows locally.
  const input = await extraerPlanificacion(mensaje, {...calendarContext, existingTasks,
    memorias:memorias.data ?? [], listasGoogle:catalog.map(list => list.title)}, deps.llm)
  if (input.error) return {diff: null, cambiosExternos: resumen, questions: [], conflicts: [], providerUsed: null, error: input.error}

  const diff = {...planTasks(input), plan_id: randomUUID(), user_id: userId}
  await prepararOperacionesGoogle(diff, catalog, deps)
  return {diff, cambiosExternos: resumen, questions: diff.questions, conflicts: diff.conflicts, providerUsed: input.providerUsed}
}

/** Call only after confirmation, with the original preview (including its plan_id). */
export async function aplicarPropuestaPlan({userId, diffPlan, deps}) {
  if (!diffPlan?.plan_id || diffPlan.user_id !== userId) throw new Error('La propuesta no corresponde al usuario')
  if (diffPlan.questions.length || diffPlan.conflicts.length) throw new Error('La propuesta tiene dudas o conflictos pendientes')
  return sincronizarHaciaGoogle(deps.supabaseClient, userId, diffPlan, deps.ejecutarAccionGoogleFn)
}
