import { randomUUID } from 'node:crypto'
import { extraerPlanificacion } from './llmProvider.js'
import { planTasks } from './planner.js'
import { reconciliarDesdeGoogle, sincronizarHaciaGoogle } from './tasksSync.js'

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
  const {estado, resumen} = await reconciliarDesdeGoogle(deps.supabaseClient, userId, contexto.tareasGoogleActuales)
  const existingTasks = estado.filter(row => row.estado !== 'deleted').map(tareaParaPlanificar)
  // extraerPlanificacion calls minimizarContextoPlanificacion before contacting a provider.
  const input = await extraerPlanificacion(mensaje, {...contexto, existingTasks}, deps.llm)
  if (input.error) return {diff: null, cambiosExternos: resumen, questions: [], conflicts: [], providerUsed: null, error: input.error}

  // Imported Google tasks can have a date but no duration. A preview must not invent one.
  for (const task of existingTasks) {
    if (task.status === 'pending' && !task.estimated_minutes_per_unit) {
      input.dudas_criticas.push('¿Cuántos minutos necesitas para «' + task.title + '»?')
    }
  }
  const diff = {...planTasks(input), plan_id: randomUUID(), user_id: userId}
  return {diff, cambiosExternos: resumen, questions: diff.questions, conflicts: diff.conflicts, providerUsed: input.providerUsed}
}

/** Call only after confirmation, with the original preview (including its plan_id). */
export async function aplicarPropuestaPlan({userId, diffPlan, deps}) {
  if (!diffPlan?.plan_id || diffPlan.user_id !== userId) throw new Error('La propuesta no corresponde al usuario')
  if (diffPlan.questions.length || diffPlan.conflicts.length) throw new Error('La propuesta tiene dudas o conflictos pendientes')
  return sincronizarHaciaGoogle(deps.supabaseClient, userId, diffPlan, deps.ejecutarAccionGoogleFn)
}
