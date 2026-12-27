import { randomUUID } from 'node:crypto'
import { extraerPlanificacion } from './llmProvider.js'
import { planificarCambios } from './replanning.js'
import { reconciliarDesdeGoogle, sincronizarHaciaGoogle } from './tasksSync.js'
import { resolverProgreso, progresoDirecto, numero, valor } from './taskProgress.js'
import { readTurnMemory } from './persistentMemory.js'
import { instant } from './googleCalendarAdapter.js'

function nombreCanonico(title) {
  return typeof title === 'string' ? title.trim().normalize('NFC').toLocaleLowerCase('es') : ''
}

const plain = text => nombreCanonico(text).normalize('NFD').replace(/\p{Diacritic}/gu,'').replace(/\bportfolio\b/g,'porfolio')
const weekdays = ['domingo','lunes','martes','miercoles','jueves','viernes','sabado']
const stopWords = new Set(['entrega','entregas','fecha','limite','deadline','proyecto','ficha','fichas','practica','practicas',
  'ejercicio','ejercicios','tema','temas','hacer','realizar','preparar','del','las','los','para','una','con'])
const topicWords = text => (text.match(/[a-z]{3,}/g) ?? []).filter(w => !stopWords.has(w))

// Keep assignment numbers tied to their noun: the 14 in a date is not a ficha number.
function assignment(text) {
  const ref = /\b(ficha|practica|ejercicio|tema|ta)s?\s+(\d+(?:\s*(?:y|e|,|\/)\s*(?:(?:la|el)\s+)?(?:\1s?\s+)?\d+)*)\b/.exec(text)
  return ref && {kind:ref[1],numbers:ref[2].match(/\d+/g)}
}

function covers(candidate, requested) {
  return candidate?.kind === requested.kind && requested.numbers.every(n => candidate.numbers.includes(n))
}

function workInDictation(message, now) {
  const today = new Date(now).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const midnight = new Date(today+'T00:00:00Z')
  const periods = {manana:['06:00','14:00'],tarde:['15:00','21:00'],noche:['21:00','23:59']}
  const windows = [], reserved = []
  const nextDay = day => {
    const relative = ['hoy','manana','pasado manana'].indexOf(day)
    const offset = relative >= 0 ? relative : (weekdays.indexOf(day)-midnight.getUTCDay()+7)%7
    return new Date(midnight.getTime()+offset*86400000).toISOString().slice(0,10)
  }
  const text = plain(message)
  const breakBeforeDay = /\s+(?=el (?:domingo|lunes|martes|miercoles|jueves|viernes|sabado) (?:por|de) la (?:manana|tarde|noche) (?:no quiero|no puedo|sin tareas|quiero (?:dejarlo|reservarlo|guardarlo))\b)/g
  for (const clause of text.replace(breakBeforeDay,';').split(/[,.;!?\n]+|\s+(?:bueno|en realidad|perdon|ahi es verdad|(?:no )?espera(?:te)?|me corrijo)\b/)) {
    const ref = assignment(clause)
    const period = /\b(?:por|de) la (manana|tarde|noche)\b/.exec(clause)
    const timeText = period ? clause.replace(period[0],'') : clause
    const days = timeText.match(/\b(?:domingo|lunes|martes|miercoles|jueves|viernes|sabado|hoy|pasado manana|manana)\b/g) ?? []
    if (days.length > 1 || (!days.length && !period)) continue
    const window = {}
    if (days.length) {
      const day = days[0]
      // Dates qualified by an explicit day of the month belong to the structured extractor.
      if (new RegExp('\\b'+day+'\\s+(?:dia\\s+)?\\d+\\b').test(timeText)) continue
      window.work_date = nextDay(day)
    }
    if (window.work_date && period && /\b(?:no quiero (?:hacer nada|tareas)|no puedo trabajar|sin tareas)\b/.test(clause)) {
      const [start,end] = periods[period[1]].map(hour => new Date(instant(window.work_date+'T'+hour)).toISOString())
      reserved.push({start,end})
      continue
    }
    if (/\b(?:entrega(?:r|s)?|antes de|a partir de|desde|plazo|vence|no quiero|no puedo)\b/.test(clause) ||
        /\bpara el (?:domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b/.test(clause) && !period) continue
    // Let the extractor keep a more precise spoken clock time.
    if (period && !/\b(?:a las?|\d{1,2}:\d{2})\b/.test(clause)) [window.work_start,window.work_end] = periods[period[1]]
    const target = /\b(?:dejarlo|reservarlo|guardarlo) (?:solo |exclusivamente )?para (.+)/.exec(clause)
    windows.push({ref,window,terms:new Set(topicWords(target?.[1] ?? clause)),target:Boolean(target)})
  }
  const due = new RegExp('\\b(?:dibujos|laminas|paginas) [^.;!?]{1,80}? para el ('+weekdays.join('|')+')\\b(?!\\s+\\d)','g')
  const deadlines = [...text.matchAll(due)].map(([description,day]) => ({terms:topicWords(description),date:nextDay(day)}))
  const duration = new RegExp('\\bdedicar '+numero+' (horas?|minutos?) a (?:\\w+ )?(?:el |la |mi )?(\\w{4,})\\b','g')
  const durations = [...text.matchAll(duration)].map(([,value,unit,term]) => ({term,minutes:valor(value)*(unit.startsWith('hora') ? 60 : 1)}))
  const tomorrow = /^(?:organizame|planifica(?:me)?|reparte(?:me)?) para manana\b/.test(text) &&
    !/\b(?:entrega\w*|limite|vence|plazo|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/.test(text)
  return {windows,reserved,deadlines,durations,tomorrow:tomorrow && nextDay('manana')}
}

// Calendar titles stay on the server. Use the date only when the deliverable is identifiable.
function applyCalendarConstraints(input, message, entregas) {
  const spoken = workInDictation(message,input.now)
  const dedicated = new Map()
  const deadlines = entregas.map(({title,date}) => {
    const label = plain(title)
    return {ref:assignment(label),terms:topicWords(label),date}
  })
  const apply = task => {
    const title = plain(task.title)
    const ref = assignment(title)
    const terms = new Set(topicWords(title+' '+plain(task.asignatura)))
    const candidates = deadlines.filter(d => {
      if (ref && d.ref) return covers(d.ref,ref) &&
        (!d.terms.length || !terms.size || d.terms.some(term => terms.has(term)))
      return !ref && !d.ref && d.terms.length && d.terms.every(term => terms.has(term))
    })
    const dates = new Set(candidates.map(d => d.date))
    const titleWords = topicWords(title)
    const windowsForTask = spoken.windows.filter(w => ref ? covers(w.ref,ref) :
      !w.ref && titleWords.length && (w.target ? w.terms.size && [...w.terms].every(word => terms.has(word)) : titleWords.every(word => w.terms.has(word))) &&
      (!input.replanDates[task.id] || !w.window.work_date || w.window.work_date === input.replanDates[task.id]))
    const result = {...task}
    if (spoken.tomorrow && task.status !== 'pending') {
      result.work_date = spoken.tomorrow
      if (result.due_date === spoken.tomorrow) result.due_date = null
    }
    const duration = spoken.durations.filter(d => d.minutes > 0 && d.minutes <= 1440 && titleWords.includes(d.term))
    if (duration.length === 1 && task.quantity === 1 &&
        input.newItems.filter(t => topicWords(plain(t.title)).includes(duration[0].term)).length === 1) {
      result.estimated_minutes_per_unit = duration[0].minutes
      result.estimated = false
    }
    const due = spoken.deadlines.filter(d => titleWords.some(w => /^(?:dibujos?|laminas?|paginas?)$/.test(w)) &&
      titleWords.filter(w => !['terminar','dibujar','sketchbook'].includes(w)).every(w => d.terms.some(term => term.replace(/s$/,'') === w.replace(/s$/,''))))
    if (due.length === 1) result.due_date = due[0].date
    if (dates.size === 1) result.due_date = candidates[0].date
    if (windowsForTask.length === 1) {
      const hard = windowsForTask[0].window
      if (windowsForTask[0].target && hard.work_start && hard.work_date) {
        if (!dedicated.has(hard)) dedicated.set(hard,{day:hard.work_date,start:hard.work_start,end:hard.work_end,sources:[]})
        dedicated.get(hard).sources.push(task.id)
      }
      if (hard.work_date) result.work_date = hard.work_date
      if (hard.work_start) {
        const start = result.work_start > hard.work_start ? result.work_start : hard.work_start
        const end = result.work_end < hard.work_end ? result.work_end : hard.work_end
        result.work_start = start < end ? start : hard.work_start
        result.work_end = start < end ? end : hard.work_end
      }
    }
    if (result.work_date) result.preferred_date = result.work_date
    return result
  }
  const replanDates = {...input.replanDates}
  const existingTasks = input.existingTasks.map(task => {
    if (!input.replanTaskIds.includes(task.id)) return task
    const result = apply(task)
    if (result.work_date) replanDates[task.id] = result.work_date
    return result
  })
  const newItems = input.newItems.map(apply)
  return {...input,config:{...input.config,dedicated:[...dedicated.values()]},
    busyBlocks:[...(input.busyBlocks ?? []),...spoken.reserved],newItems,existingTasks,replanDates}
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
    if (suffix) {
      const total = task.unit.split('/')[1]
      task.title = task.title.replace(new RegExp('\\s*\\('+total+'(?: (?:paginas|páginas|dibujos|láminas|unidades))?\\)$','i'),'')
      if (!task.title.endsWith(suffix)) task.title += suffix
    }
  }
  for (const task of [...diff.toMove,...diff.toUpdate,...diff.toComplete]) task.lista_nombre = byId.get(task.lista) ?? null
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

// For direct reports read only open tasks. An omitted Google task is not a deletion.
export async function registrarProgreso(userId,reports,deps) {
  const snapshot = await deps.leerTareasGoogle({soloPendientes:true})
  const open = new Set(snapshot.tasks.filter(t => t.estado === 'pending').map(t => t.id))
  const {estado} = await reconciliarDesdeGoogle(deps.supabaseClient,userId,snapshot)
  const tasks = estado.filter(r => open.has(r.google_task_id)).map(tareaParaPlanificar)
  const changes = resolverProgreso(reports,tasks)
  if (changes.questions.length) return {reply:changes.questions.join('\n'),actions:[]}
  const saved = await sincronizarHaciaGoogle(deps.supabaseClient,userId,
    {...changes,toCreate:[],toMove:[]},deps.ejecutarAccionGoogleFn)
  const names = new Map(snapshot.lists.map(list => [list.id,list.title]))
  const before = new Map(tasks.map(t => [t.google_task_id,t.title]))
  const actions = saved.map(r => ({type:'TASKS',label:'[' + names.get(r.lista) + '] ' +
    (r.estado === 'completed' ? r.titulo + ' (Hecha)' : before.get(r.google_task_id) + ' → ' + r.titulo)}))
  return {reply:actions.map(a => a.label).join('\n'),actions}
}

/**
 * contexto.tareasGoogleActuales follows reconciliarDesdeGoogle's snapshot contract.
 * The caller supplies calendar/time context and a user-scoped Supabase client.
 * deps.llm accepts the same injected dependencies as extraerPlanificacion.
 */
export async function prepararPropuestaPlan({mensaje, userId, contexto, deps}) {
  const {tareasGoogleActuales, entregas = [], ...calendarContext} = contexto
  const [snapshot, memorias] = await Promise.all([
    reconciliarDesdeGoogle(deps.supabaseClient, userId, tareasGoogleActuales),
    deps.memoria ?? readTurnMemory(deps.supabaseClient,userId),
  ])
  const {estado, resumen} = snapshot
  const catalog = tareasGoogleActuales.lists ?? []
  const names = new Map(catalog.map(list => [list.id,list.title]))
  const existingTasks = estado.filter(row => row.estado !== 'deleted').map(row => ({
    ...tareaParaPlanificar(row), lista_nombre:names.get(row.lista) ?? null,
  }))
  // The extractor projects task labels and resolves references back to these rows locally.
  const input = progresoDirecto(mensaje) ? {...calendarContext,existingTasks,providerUsed:'formateador',
    newItems:[],replanTaskIds:[],replanDates:{},dudas_criticas:[]} :
    await extraerPlanificacion(mensaje, {...calendarContext, existingTasks,
    memorias:memorias ?? [], listasGoogle:catalog.map(list => list.title)}, deps.llm)
  if (input.error) return {diff: null, cambiosExternos: resumen, questions: [], conflicts: [], providerUsed: null, error: input.error}

  const diff = {...planificarCambios(applyCalendarConstraints(input,mensaje,entregas),mensaje), plan_id: randomUUID(), user_id: userId}
  await prepararOperacionesGoogle(diff, catalog, deps)
  return {diff, cambiosExternos: resumen, questions: diff.questions, conflicts: diff.conflicts, providerUsed: input.providerUsed}
}

/** Call only after confirmation, with the original preview (including its plan_id). */
export async function aplicarPropuestaPlan({userId, diffPlan, deps}) {
  if (!diffPlan?.plan_id || diffPlan.user_id !== userId) throw new Error('La propuesta no corresponde al usuario')
  if (diffPlan.questions.length || diffPlan.conflicts.length) throw new Error('La propuesta tiene dudas o conflictos pendientes')
  return sincronizarHaciaGoogle(deps.supabaseClient, userId, diffPlan, deps.ejecutarAccionGoogleFn)
}
