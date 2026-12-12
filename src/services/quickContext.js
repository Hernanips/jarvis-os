// Solo el intercambio inmediatamente anterior puede aportar el objetivo de una orden breve.
const fold = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
const clean = value => typeof value === 'string' ? value.trim() : ''
const turnText = turn => clean(turn?.parts?.[0]?.text ?? turn?.content)

export function ultimoTurno(history) {
  if (!Array.isArray(history) || history.at(-1)?.role !== 'model') return null
  const model = history.at(-1), user = history.at(-2)
  return {respuesta:turnText(model),peticion:user?.role === 'user' ? turnText(user) : '',
    referencia:model.referencia,actions:model.actions}
}

export function entidadReciente(turno) {
  if (!turno) return null
  const {respuesta,referencia,actions} = turno
  // La PWA puede incluir una referencia de lectura, sin el cuerpo del documento.
  if (clean(referencia?.titulo)) {
    const titulo = clean(referencia.titulo)
    if (referencia.tipo === 'nota') return {tipo:'nota',titulo,carpeta:clean(referencia.carpeta)}
    if (referencia.tipo === 'tarea') return {tipo:'tarea',titulo,lista:clean(referencia.lista)}
    if (referencia.tipo === 'evento') return {tipo:'evento',titulo,calendario:clean(referencia.calendario),
      fecha:clean(referencia.fecha),hora:clean(referencia.hora)}
  }
  const actualizado = /^Evento «([^»\n]+)» actualizado el (\d{4}-\d\d-\d\d)(.*?) en «([^»\n]+)»\.?$/.exec(respuesta)
  const creado = /^Evento "(.+)" creado en el calendario "(.+)" el (\d{4}-\d\d-\d\d)(.*)$/.exec(respuesta)
  if (actualizado || creado) {
    const [,titulo,fecha,franja,calendario] = actualizado || [null,creado[1],creado[3],creado[4],creado[2]]
    return {tipo:'evento',titulo,fecha,calendario,hora:/^ de (\d\d:\d\d)/.exec(franja)?.[1]}
  }
  const tarea = /^Tarea "(.+)" (?:creada en la lista |movida de "[^\n]+" a |actualizada en )"([^"\n]+)"(?: \([^\n]*\)|\.[^\n]*)?$/.exec(respuesta)
  if (tarea) return {tipo:'tarea',titulo:tarea[1],lista:tarea[2],completada:respuesta.endsWith('(completada)')}
  const nota = /^Aquí tienes «([^»\n]+)» en Jarvis\/([^\n]+)\.$/.exec(respuesta) ||
    /^Nota "(.+)" (?:creada en Jarvis\/|actualizada en )(.+)$/.exec(respuesta) ||
    /^Nota "(.+)" movida de ".+" a "(.+)"$/.exec(respuesta)
  if (nota) return {tipo:'nota',titulo:nota[1],carpeta:nota[2]}
  if (!Array.isArray(actions) || actions.length !== 1) return null
  const {type,label} = actions[0] ?? {}
  if (typeof label !== 'string' || /^(?:Borrad[oa]|Papelera):/.test(label)) return null
  const evento = type === 'CALENDAR' && /^(?:Editado: )?(.+) · (\d{4}-\d\d-\d\d)(?:T.*)?$/.exec(label)
  if (evento) return {tipo:'evento',titulo:evento[1],fecha:evento[2]}
  const task = type === 'TASKS' && /^\[([^\]]+)\] (.+?)(?: [·→] \d{4}-\d\d-\d\d| \(Hecha\))?$/.exec(label)
  if (task) return {tipo:'tarea',titulo:task[2],lista:task[1],completada:label.endsWith('(Hecha)')}
  const doc = type === 'DRIVE' && (/^(?:Creada: |Editada: )(.+?)(?: \[([^\]]+)\])?$/.exec(label) || /^(.+) → (.+)$/.exec(label))
  return doc ? {tipo:'nota',titulo:doc[1],carpeta:doc[2]} : null
}

const command = /^(borra|elimina|quita|suprime|cancela|mueve|pasa|cambia|edita|modifica|reprograma|renombra|marca|tacha|completa)(lo|la)?\b\s*/
const target = /^(?:(?:el|la|mi|ese|esa|este|esta|dicho|dicha|la ultima|el ultimo) )?(evento|cita|reunion|tarea|nota|receta|documento)\b\s*/
const destination = /^(?:al?|para|en|como|por|de|desde|con)\s+/
const strip = text => text.trim().replace(/^(?:(?:jarvis|por favor|y|ahora)[ ,]+)+/i,'').replace(/(?:[, ]+por favor)?[.!]*$/i,'').trim()

function operacion(text) {
  const request = strip(text)
  const match = command.exec(fold(request))
  if (!match) return null
  const [,verb,pronoun] = match
  const action = /^(?:borra|elimina|quita|suprime|cancela)$/.test(verb) ? 'borrar' :
    /^(?:marca|tacha|completa)$/.test(verb) ? 'completar' : 'editar'
  return {action,verb,pronoun,request,rest:request.slice(match[0].length).trim()}
}

export function pideModificarEntidad(text) {
  return Boolean(operacion(text))
}

function tituloCorregido(text) {
  if (!text || text.length > 140 || /[¿?\n]/.test(text)) return null
  const title = text.trim().replace(/^(?:(?:perd[oó]n|quise decir|quer[ií]a decir|era|es)[,:.… ]+)+/iu,'')
    .replace(/(?:[ ,]+perd[oó]n)?[.!]*$/iu,'').trim().replace(/^[«"“]|[»"”]$/g,'')
  const key = fold(title)
  if (!title || operacion(title) || /^(?:no|si|vale|ok|perdon|gracias|nada|olvidalo|cancelar|mejor|dejalo|para)\b/.test(key)) return null
  if (/^(?:que|como|cuando|cuanto|cual|dime|dame|consulta|lista|resumen|muestra\w*|abre|lee|busca|crea|pon|anade|guarda|anota|registra|planifica\w*|organiza\w*|tengo|quiero|puedes|necesito)\b/.test(key)) return null
  return title
}

function correccion(text,turno) {
  if (!turno?.peticion) return null
  const error = fold(turno.respuesta)
  const tipo = /^(?:no encontre (?:un |el )?evento\b|evento no encontrado)/.test(error) ? 'evento' :
    /^(?:no encontre (?:una |la )?tareas?\b|no pude identificar una tarea\b|tarea no encontrada)/.test(error) ? 'tarea' : null
  if (!tipo) return null
  const op = operacion(turno.peticion)
  if (!op || /^(?:(?:todas?|todos?|las|los|mis|\d+)\s+)*(?:tareas|eventos|serie)\b|\b(?:atrasadas?|vencidas?)\b/.test(fold(op.rest))) return null
  if (/^(?:perdon|quise decir|era|es)[,.! ]*$/.test(fold(text))) return {pregunta:'¿Cuál es el título correcto?'}
  const titulo = tituloCorregido(text)
  if (!titulo) return null
  // Se conserva el destino de la orden original, nunca el título que falló.
  const anterior = /«([^»]+)»/.exec(turno.respuesta)?.[1]
  const pos = anterior ? fold(op.rest).indexOf(fold(anterior)) : -1
  const resto = pos >= 0 ? op.rest.slice(pos+anterior.length).replace(/^[»"]/, '').trim() : op.rest
  const origen = /\b(?:de|en) (?:la lista|el calendario) (.+?)(?= (?:al?|para|como) |$)/i.exec(resto)
  const tail = op.action === 'borrar' ? '' :
    /(?:^|\s)((?:a|al|para|como|por)\s+.+)$/i.exec(resto)?.[1] ?? ''
  const entity = {tipo,titulo}
  if (origen) entity[tipo === 'tarea' ? 'lista' : 'calendario'] = origen[1]
  return {op,entity,tail}
}

function ordenBreve(text,entity) {
  const op = operacion(text)
  if (!op) return null
  const rest = fold(op.rest)
  const ref = target.exec(rest)
  const pronoun = /^(?:la ultima|el ultimo|la anterior|el anterior)\b\s*/.exec(rest)
  if (!op.pronoun && !ref && !pronoun) return rest ? null : {pregunta:'¿Puedes confirmar el título y qué quieres modificar?'}
  const tail = op.rest.slice(ref?.[0].length ?? pronoun?.[0].length ?? 0).trim()
  if (ref && /^de /.test(fold(tail)) && !op.pronoun) return null
  const fechaEvento = entity?.tipo === 'evento' && /^(?:hoy|manana|pasado manana|este|proximo|el)\b/.test(fold(tail))
  if (tail && !fechaEvento && !destination.test(fold(tail))) return op.pronoun ? {pregunta:'¿Puedes confirmar el título y el cambio que quieres hacer?'} : null
  const noun = ref?.[1]
  const tipo = !noun ? null : noun === 'tarea' ? 'tarea' : ['evento','cita','reunion'].includes(noun) ? 'evento' : 'nota'
  if (!entity || (tipo && tipo !== entity.tipo)) return {pregunta:'¿Puedes confirmar el título ' +
    ({evento:'del evento',tarea:'de la tarea',nota:'de la nota'}[tipo] ?? 'y qué quieres modificar') + '?'}
  return {op,entity,tail}
}

export function resolverContinuacion(message,turno,entity,fechaDestino) {
  const order = correccion(message,turno) ?? ordenBreve(message,entity)
  if (!order || order.pregunta) return order
  const {op,entity:ref,tail} = order
  const {tipo,titulo} = ref
  const borrar = op.action === 'borrar'
  const aclarar = {pregunta:'¿Qué cambio quieres hacer en «'+titulo+'»?'}
  const call = (name,args,mensaje = borrar ? op.request : tail) => ({call:{name,args},referencia:ref,mensaje})
  if (op.verb === 'cancela' && tipo !== 'evento') return aclarar
  if (borrar && tail) return {pregunta:'¿Quieres borrar «'+titulo+'»? Confirma el título exacto.'}
  if (op.action === 'completar') {
    if (tipo !== 'tarea' || (tail && !/^como (?:hecha|completada|terminada|pendiente)$/.test(fold(tail)))) return aclarar
    return call('editar_tarea',{search_title:titulo,category:ref.lista,completed:fold(tail) !== 'como pendiente'})
  }
  const destino = tail.replace(/^(?:al?|para|como|por|en)\s+(?:(?:la |el )?(?:lista|carpeta|calendario)\s+)?/i,'').trim()
  const renombrar = op.verb === 'renombra' || /^(?:el )?(?:titulo|nombre) de /.test(fold(op.rest)) || /^(?:como|por) /.test(fold(tail))
  if (!borrar && !destino) return aclarar
  if (tipo === 'evento') {
    const origen = {search_date:ref.fecha,search_calendar:ref.calendario}
    if (borrar) return call('borrar_evento',{title:titulo,...origen})
    if (renombrar) return call('editar_evento',{search_title:titulo,...origen,new_title:destino},'')
    return call('editar_evento',{search_title:titulo,...origen})
  }
  if (tipo === 'tarea') {
    if (borrar) return call('borrar_tarea',{query:titulo,lista:ref.lista,estado:ref.completada ? 'completed' : 'pending'})
    const {fecha,mencionaFecha,hora} = fechaDestino(tail)
    if (!renombrar && (hora || (mencionaFecha && !fecha))) return aclarar
    const cambio = renombrar ? {new_title:destino} : fecha ? {due_date:fecha} : {new_category:destino}
    return call('editar_tarea',{search_title:titulo,category:ref.lista,...cambio})
  }
  const nota = {titulo,carpeta:ref.carpeta}
  if (borrar) return call('borrar_nota_drive',nota)
  if (!renombrar) {
    const {mencionaFecha,hora} = fechaDestino(tail)
    if (!/^(?:mueve|pasa)$/.test(op.verb) || !/^a /.test(fold(tail)) || mencionaFecha || hora) return aclarar
  } else if (!ref.carpeta) return aclarar
  return call('organizar_nota_drive',{...nota,nueva_carpeta:renombrar ? ref.carpeta : destino,
    ...(renombrar && {nuevo_titulo:destino})})
}

const ambitos = [
  {patron:/\b(?:clases?|uni|universidad|upv|entregas?|entregar|examen(?:es)?|academic[oa]s?)\b/,
    listas:['upv','universidad','clase','clases','academico'],calendarios:['academico','upv','clases']},
  {patron:/\b(?:deportes?|deportiv[oa]s?|carreras?|entrenos?|entrenamientos?)\b/,
    listas:['deporte','deportes','entrenos','entrenamientos','carreras'],calendarios:['deporte','deportes','entrenos','entrenamientos','carreras']},
  {patron:/\bpersonal(?:es)?\b/,
    listas:['personal','personales','mis tareas','mascotas','casa','hogar','compras'],calendarios:['personal']},
]

export function ambitoAgenda(message) {
  const text = fold(message).replace(/^[¿¡\s]+/,'').replace(/^(?:jarvis[ ,]+)?(?:por favor[ ,]+)?(?:(?:me )?(?:puedes|podrias) )?/,'')
  if (/^tengo que\b/.test(text) && !text.endsWith('?')) return null
  if (!/^(?:que|cual\w*|cuando|cuant\w*|dime|decirme|dame|consulta|muestra\w*|mostra\w*|ensena\w*|lista\w*|resum\w*|ver|agenda|calendario|tareas|pendientes|entregas|examenes|tengo|hay)\b/.test(text)) return null
  if (/\b(?:strava|drive|notas?|recetas?|memoria|peso|comidas?|calorias|macros|pulso|ritmo|rendimiento|hice|he entrenado|ultim[oa]s?|historial)\b/.test(text)) return null
  const proyecto = /\bproject\s+([\p{L}\d_-]+)/u.exec(text)?.[0]
  if (proyecto) return {listas:[proyecto],calendarios:[proyecto]}
  const matches = ambitos.filter(scope => scope.patron.test(text))
  if (!matches.length) return null
  // Las consultas de historial deportivo siguen en Strava.
  if (matches.includes(ambitos[1]) && !/\b(?:agenda|calendario|tareas?|pendientes?|eventos?|tengo|hay|proxim[oa]s?|programad[oa]s?|previst[oa]s?|semana que viene|manana|deporte)\b/.test(text)) return null
  return {listas:matches.flatMap(s => s.listas),calendarios:matches.flatMap(s => s.calendarios)}
}
