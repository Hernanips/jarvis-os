import { reconciliarDesdeGoogle } from './tasksSync.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
const clean = text => fold(text).replace(/[^a-z0-9]+/g,' ').trim()
const deleteVerb = /^(?:borra|elimina|suprime)(?:me)?\s+/
const transition = /^(?:(?:y|luego|despues|tambien|por favor|por ultimo|ahora)(?: |$))+/
const completion = /^(?:(?:marca|da) (?:como |por )?(?:hecha|completada|terminada) |(?:tacha|completa) |(?:ya )?he (?:terminado|acabado) (?:de |con )?|(?:ya )?he (?:hecho|completado) |(?:ya )?he (?=\w+(?:ado|ido)\b))/
const unsure = /\b(?:no|nunca|ni|quizas|quiza|si|puede que|creo que|podria|podrias|tal vez|sin borrar|ejemplo|dijo|pregunto)\b|[¿?]/
const outside = /\b(?:nota|calendario|evento|comida|receta|archivo|entreno|drive|strava|memoria|lista de tareas)\b/

function instruction(part) {
  const clause = clean(part).replace(transition,'')
  const remove = deleteVerb.test(clause)
  let title = clause.replace(remove ? deleteVerb : completion,'')
  if (title === clause) return {clause}
  title = title.replace(/^(?:(?:la |mi )?tarea (?:de )?)/,'').replace(/ por favor$/,'')
  // Solo se compara el primer verbo con el infinitivo del título. Para
  // borrar se exige el título tal cual, sin coincidencias aproximadas.
  if (!remove && /^(?:ya )?he /.test(clause)) title = title.replace(/^(\w+)ado\b/,'$1ar')
  return {clause,title,remove}
}

// Las conjunciones dentro de un título no son por sí solas otra orden.
// Cada acción necesita evidencia independiente en el propio turno.
export function taskInstructions(message,calls) {
  const text = fold(message)
  if (outside.test(text)) return null
  const orders = text.split(/\s+(?:y|e)\s+|[,;.!?\n]+\s*/).map(instruction).filter(o => o.clause)
  if (orders.length < 2) return null
  if (unsure.test(text) && /\b(?:borr|elimin|suprim)\w*\b/.test(text)) return []
  if (!calls && !orders.some(o => o.remove || /^(?:marca|completa|tacha|da por) /.test(o.clause))) return null
  if (!calls && orders.filter(o => o.title).length < 2 &&
      !orders.some(o => !o.title && /\b(?:he|hech[ao]|completad[ao]|list[ao]|terminad[ao])\b/.test(o.clause))) return null
  if (unsure.test(text)) return []
  if (!calls) return orders
  // El selector puede interpretar una expresión de completado desconocida.
  // Debe cubrir cada frase y citar su título. Borrar requiere además una
  // orden explícita vinculada a ese título, aunque el modelo pida hacerlo.
  if (calls.length !== orders.length) return []
  const unused = new Set(calls)
  for (const order of orders) {
    const matches = [...unused].filter(({name,args}) => {
      if (!args || args.due_date || args.new_title || args.new_category || args.description ||
          args.category || args.lista || args.solo_atrasadas || args.estado === 'completed' || args.cantidad > 1) return false
      if (order.remove) return name === 'borrar_tarea' && typeof args.query === 'string' && clean(args.query) === order.title
      if (name !== 'editar_tarea' || args.completed !== true || typeof args.search_title !== 'string') return false
      const title = clean(args.search_title)
      return order.title ? title === order.title : title.length >= 4 && (' '+order.clause+' ').includes(' '+title+' ')
    })
    if (matches.length !== 1) return []
    order.title ??= clean(matches[0].args.search_title)
    unused.delete(matches[0])
  }
  return orders
}

// Una sola lectura y validación conjunta antes de escribir. Nunca ejecutar
// una búsqueda por título distinta entre la primera y la segunda operación.
export async function executeTaskInstructions(orders,userId,deps) {
  const clarify = detail => ({reply:detail+' No he cambiado ninguna tarea. Confirma los títulos y las acciones.',actions:[]})
  if (!orders.length) return clarify('No he podido separar con seguridad todas las órdenes.')
  const {tasks} = await deps.leerTareasGoogle({soloPendientes:true})
  const pending = tasks.filter(task => task.estado === 'pending' && task.title)
  const selected = new Set(), operations = []
  for (const {title,remove} of orders) {
    const matches = pending.filter(task => clean(task.title) === title)
    if (matches.length !== 1 || selected.has(matches[0].id)) {
      return clarify(matches.length ? 'Hay varias referencias a «'+title+'».' : 'No he encontrado «'+title+'» entre las pendientes.')
    }
    selected.add(matches[0].id)
    operations.push({task:matches[0],remove})
  }
  // Google no ofrece una transacción para el conjunto. Completar primero,
  // y ante un fallo informar solo de los cambios confirmados.
  operations.sort((a,b) => Number(a.remove)-Number(b.remove))
  const actions = [], changed = [], messages = []
  for (const {task,remove} of operations) {
    try {
      const target = {google_task_id:task.id,list_id:task.list_id}
      if (remove) await deps.borrarTareaPorId(target)
      else await deps.ejecutarAccionGoogleFn('actualizar_tarea_por_id',{...target,completed:true})
      changed.push(remove ? {...task,deleted:true} : {...task,status:'completed'})
      const label = (remove ? 'Borrada' : 'Completada')+' · ['+task.lista_nombre+'] '+task.title
      actions.push({type:'TASKS',label})
      messages.push(label)
    } catch {
      messages.push('Google no confirmó el cambio de «'+task.title+'». Comprueba su estado antes de reintentar.')
      const rest = operations.slice(changed.length+1)
      if (rest.length) messages.push('Sin intentar: '+rest.map(op => op.task.title).join(', ')+'.')
      break
    }
  }
  if (changed.length) {
    try { await reconciliarDesdeGoogle(deps.supabaseClient,userId,{tasks:changed,complete:false}) }
    catch { messages.push('Queda pendiente sincronizar los cambios de Google con Jarvis.') }
  }
  return {reply:messages.join('\n'),actions}
}
