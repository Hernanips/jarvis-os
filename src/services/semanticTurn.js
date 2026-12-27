import { addDays, timeContext } from './turnContext.js'
import { horarioEvento, respuestaConHora } from './eventTime.js'

// Los números solo identifican texto. Decidir qué fragmentos forman un mismo
// compromiso, qué se pide y bajo qué condición corresponde al modelo.
const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const words = text => fold(text).match(/[a-z0-9]+/g) ?? []
const weekdays = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado']
const relative = ['hoy','mañana','pasado mañana']
const datePattern = /\b(?:pasado mañana|(?<!la )mañana|hoy|esta (?:mañana|tarde|noche)|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|\d{4}-\d\d-\d\d)\b/giu

function civilDate(value,today) {
  const ref = fold(value)
  if (ref.startsWith('esta ')) return today
  const offset = relative.findIndex(day => fold(day) === ref)
  if (offset >= 0) return addDays(today,offset)
  const day = weekdays.findIndex(day => fold(day) === ref)
  if (day >= 0) return addDays(today,(day - new Date(today).getUTCDay() + 7) % 7)
  if (Number.isFinite(Date.parse(ref)) && addDays(ref,0) === ref) return ref
}

function datesIn(text,today) {
  return new Set([...text.matchAll(datePattern)].map(([value]) => civilDate(value,today)).filter(Boolean))
}

export function variosDias(text,today) {
  return datesIn(text,today).size > 1
}

// Una condición obliga a conservar su alcance. Esta señal gramatical puede
// vetar una lectura simple, pero nunca decide qué hacer ni autoriza acciones.
export function condicionExplicita(text) {
  const plain = fold(text).replace(/\s+/g,' ')
  return /\b(?:si (?:aun |todavia )?no|si falta|solo si|unicamente si|en caso de|a menos que|salvo (?:que|si)|excepto si|de no|sin duplicar|si (?:me )?(?:da|queda|sobra|tengo) tiempo)\b/.test(plain) ||
    (/\buna sola vez\b/.test(plain) && /\b(?:figure|aparezca|agenda|calendario)\b/.test(plain))
}

// Una referencia por enunciado o cambio de día. Las comas del dictado, el
// preámbulo y las enumeraciones dentro de una salida no son encargos.
export function fragmentos(text) {
  const parts = []
  const boundary = /(?<=[.!?;])\s+|\n+|\s+(?=(?:y|pero) a las? \S+ (?:tengo|voy|hay|quedo)\b)|(?<!\by|\bpero)\s+(?=(?:(?:y|pero) )?(?:antes|despu[eé]s|luego|al terminar|cuando termine),? (?:tengo|debo|necesito|quiero)\b)/iu
  for (const sentence of text.split(boundary)) {
    let start = 0
    for (const marker of [...sentence.matchAll(datePattern)].slice(1)) {
      const before = sentence.slice(start,marker.index)
      const link = before.match(/\b(?:(?:y|e|pero)\s+)?(?:(?:el|este|para el)\s+)?$/iu)
      parts.push(before.slice(0,link?.index).trim())
      start += link?.index ?? before.length
    }
    const tail = sentence.slice(start).trim()
    // «Si no está, añádelo» modifica la cita anterior. Mantener el texto
    // completo y su condición bajo una sola referencia para el modelo.
    const continuation = /^(?:ahi|alli) en\b/.test(fold(tail)) ||
      condicionExplicita(tail) && /\b(?:anad|apunt|anot|agreg|incluy|registr|pon|met)\w*l[oa]s?\b/.test(fold(tail))
    if (parts.length && !tail.match(datePattern) && continuation) {
      parts[parts.length-1] += ' '+tail
    } else if (tail) parts.push(tail)
  }
  return parts.filter(Boolean)
}

const enlace = source => /^(?:y |pero |ademas,? )?(antes|despues|luego|al terminar|cuando (?:haya )?(?:termine|terminado|acabe|acabado))\b/.exec(fold(source))
export function relacionExplicita(text) {
  const parts = fragmentos(text)
  return parts.length > 1 && parts.some(p => enlace(p) &&
    /\b(?:tengo que|hay que|debo|necesito|quiero|me toca|recuerdame|apunta|anade)\b/.test(fold(p)))
}

const choice = values => ({type:'STRING',enum:values})
const sources = ['agenda','tareas','deporte','comidas']
const destinations = ['lectura','consejo','plan_preview','desglose']
const types = ['evento','gestion','tarea','consulta','cambio','dato']
const operations = ['mencionar','consultar','anotar','concertar','mover','editar','completar','borrar']
const conditions = ['ninguna','si_falta','otra']
const interpretTool = {
  name:'orientar_peticion',
  description:'Interpreta el turno entero sin ejecutar acciones.',
  parameters:{type:'OBJECT',required:['destino'],properties:{
    destino:choice(destinations),
    fuentes:{type:'ARRAY',items:choice(sources)},
    encargos:{type:'ARRAY',items:{type:'OBJECT',required:['tipo','titulo','partes','condicion'],properties:{
      tipo:choice(types),operacion:choice(operations),titulo:{type:'STRING'},partes:{type:'ARRAY',items:{type:'INTEGER'}},
      condicion:choice(conditions),restricciones:{type:'ARRAY',items:{type:'STRING'}},
      lugar:{type:'STRING'},antesDe:{type:'INTEGER'},despuesDe:{type:'INTEGER'},
    }}},
  }},
}

export function esquemaTurno(text,today) {
  const conditional = condicionExplicita(text) || relacionExplicita(text)
  const multi = variosDias(text,today)
  if (!multi && !conditional) return interpretTool
  const fields = interpretTool.parameters.properties
  return {...interpretTool,parameters:{...interpretTool.parameters,
    required:['destino','encargos'],
    properties:conditional ? {destino:choice(['desglose']),encargos:fields.encargos} : fields}}
}

export function instruccionesTurno(today,tool) {
  return timeContext(today)+' Un dictado numerado, una llamada. '+
    (tool.parameters.properties.fuentes ?
      'lectura si solo consulta datos existentes. consejo si pide orientación, con fuentes pertinentes. '+
      'plan_preview si busca huecos o pide distribuir trabajo flexible. Una mención incidental no es una consulta. ' : '')+
    'desglose para compromisos o peticiones mixtas. Agrupa por compromiso con todas sus etapas y condición. Usa cada número una vez. '+
    'Cita fijada: evento. Falta acordar: gestion. Conserva nombres, lugar literal y cantidades. Título sin fechas ni órdenes. '+
    'Contar algo es mencionar. Consultar no implica anotar. Solo anotar si se pide. Evitar duplicados al añadir: si_falta, un encargo. Otras condiciones: otra, con restricciones literales. Resto: ninguna. '+
    'Si hay dependencia explícita indica antesDe o despuesDe con el número de la parte de referencia. Separa la tarea de su referencia. No inventes datos ni ejecutes nada.'+
    (tool.parameters.required.includes('encargos') ?
      ' Devuelve encargos para todos los destinos.' : ' Fuera de desglose omite encargos.')
}

function momento(source,today) {
  const days = datesIn(source,today)
  const fecha = days.size === 1 ? [...days][0] : null
  const text = fold(source)
  const slot = /\b(?:por la|esta|de la) (manana|tarde|noche)\b/.exec(text)?.[1]
  const hora = horarioEvento(text,slot)?.inicio ?? null
  const franja = slot === 'manana' ? 'mañana' : slot
  // En voz, «a las diez y cuarto» sin franja admite dos lecturas. Una
  // expresión de 24 horas o con AM/PM sí determina la hora.
  if (!slot && hora && Number(hora.slice(0,2)) < 12 &&
      /\b(?:y (?:cuarto|media)|menos cuarto)\b/.test(text) && !/\b[ap]\.?\s?m\b/.test(text)) {
    return {fecha,hora:null,alternativas:[hora,(Number(hora.slice(0,2))+12)+hora.slice(2)]}
  }
  return {fecha,hora,franja}
}

function mismaCita(prev,extra,parts) {
  if (prev?.tipo !== 'evento' || prev.condicion !== 'ninguna' || (prev.operacion ?? 'mencionar') !== 'mencionar') return false
  if (extra?.condicion !== 'si_falta' || (extra.operacion ?? 'anotar') !== 'anotar' || extra.restricciones?.length) return false
  if (![prev,extra].every(e => Array.isArray(e.partes) && e.partes.length === 1 && typeof e.titulo === 'string')) return false
  const [index] = prev.partes
  if (!Number.isInteger(index) || index !== extra.partes[0]) return false
  const source = parts[index-1] ?? ''
  if (!condicionExplicita(source)) return false
  const terms = new Set(words(source.replace(datePattern,'')))
  const subject = title => words(title).filter(w => w.length >= 4 && terms.has(w) &&
    !/^(?:esta|este|falta|todavia|agenda|calendario|evento|cita|noche|tarde|manana|hora|para|desde)$/.test(w))
  const original = subject(prev.titulo)
  const reference = subject(extra.titulo)
  return reference.length > 0 && reference.every(w => original.includes(w))
}

// Solo se puede incorporar una condición a una mención del mismo evento.
function agruparCondicion(encargos,parts) {
  const items = []
  for (const raw of encargos) {
    const prev = items.at(-1)
    if (mismaCita(prev,raw,parts)) items[items.length-1] = {...prev,condicion:'si_falta',operacion:'anotar'}
    else items.push(raw)
  }
  return items
}

// La clasificación describe lo que se ha pedido. Una cita puede estar fijada
// aunque todavía no sepamos si figura en Calendar.
function intencion(raw,source,tiempo,condicion) {
  const text = fold(source)
  const concertar = /\b(?:por (?:acordar|concretar)|falta (?:acordar|concretar|quedar)|(?:tengo|hay) que (?:acordar|quedar|concertar|pedir cita))\b/.test(text)
  const cita = tiempo.fecha && tiempo.hora && /\b(?:cita|reunion|reserva|he quedado|tenemos concertad[ao])\b/.test(text)
  const tipo = concertar ? 'gestion' : cita && ['gestion','consulta','tarea'].includes(raw.tipo) ? 'evento' : raw.tipo
  const consulta = /\b(?:comprueb\w*|verific\w*|consulta\w*|mira|revisa)\b/.test(text)
  const alta = /\b(?:(?:anad[ei]|apunt[ae]|anot[ae]|agreg[ae]|registr[ae]|incluy[ea]|pon|mete|crea|(?<!la |mi |tu )agenda)(?:me)?(?:los?|las?|r|s)?|asegurate de que .*?(?:figure|aparezca))\b/.test(text) &&
    !/\b(?:no|sin|tengo que) (?:lo |la |me )?(?:anad|apunt|anot|agreg|registr|pong|cre)\w*/.test(text)
  let operacion = raw.operacion ?? (condicion === 'si_falta' ? 'anotar' : tipo === 'consulta' ? 'consultar' : 'mencionar')
  if (!operations.includes(operacion)) return null
  if (condicion === 'si_falta' && !['consultar','anotar','mencionar'].includes(operacion)) return null
  if (condicion === 'si_falta' && alta) operacion = 'anotar'
  else if (!alta && (operacion === 'anotar' || consulta && operacion === 'mencionar')) operacion = consulta ? 'consultar' : 'mencionar'
  if (concertar && operacion === 'mencionar') operacion = 'concertar'
  if (tipo === 'cambio' && operacion === 'mencionar') return null
  return {tipo,operacion}
}

function lugarLiteral(source,value) {
  const lugar = typeof value === 'string' ? value.trim().replace(/^en\s+/i,'') : ''
  if (lugar && lugar.length <= 80 && fold(source).includes(fold(lugar))) return lugar
  // El dictado puede terminar con el lugar después de una pausa.
  const tail = /(?:\bah[ií] |\ball[ií] |,\s*|\s+)en ([\p{L} '-]{2,52})[.!?]*$/iu.exec(source)?.[1]?.trim()
  if (tail && !/\b(?:agenda|calendario|google|caso|cuanto|punto|vez|horas?|minutos?|clase|general|cuenta)\b/.test(fold(tail))) return tail
}

// Se reutiliza el reloj de Calendar. No descartar una restricción con más
// información, como «el sábado a las nueve con entrada anticipada».
function soloHorario(text,tiempo) {
  let rest = text.toLowerCase().trim().replace(/[.!?]$/,'')
  if (tiempo.fecha) rest = rest.replace(datePattern,'').replace(/^(?:el|para el|este)\b\s*/,'').trim()
  if (!rest) return true
  if (tiempo.franja && rest.endsWith(tiempo.franja)) rest = rest.replace(/(?:por|de) la (?:mañana|tarde|noche)$/,'').trim()
  if (!rest) return true
  const clock = fold(rest).replace(/^a las? /,'')
  return tiempo.hora && respuestaConHora.exec(clock)?.[0] === clock &&
    horarioEvento(clock,fold(tiempo.franja ?? ''))?.inicio === tiempo.hora
}

function tituloLimpio(titulo,tiempo) {
  const value = titulo.trim().replace(/^(?:anotar|apuntar|añadir)\s+/i,'')
  for (const match of value.matchAll(/\s+(?=(?:(?:el )?(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo)|esta|hoy|mañana|a las?)\b)/giu)) {
    if (soloHorario(value.slice(match.index),tiempo)) return value.slice(0,match.index)
  }
  return value
}

function encargo(raw,parts,used,today) {
  if (!types.includes(raw?.tipo) ||
      typeof raw.titulo !== 'string' || !raw.titulo.trim() || raw.titulo.length > 180 ||
      !Array.isArray(raw.partes) || !raw.partes.length) return {error:'campos'}
  const indices = raw.partes.map(n => typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n)
  for (const n of indices) {
    if (!Number.isInteger(n) || n < 1 || n > parts.length || used.has(n)) return {error:'referencias'}
    used.add(n)
  }
  const source = indices.sort((a,b) => a-b).map(n => parts[n-1]).join(' ')
  if (indices.length > 1 && relacionExplicita(source)) return {error:'dependencias'}
  const terms = new Set(words(source))
  const restricciones = raw.restricciones ?? []
  if (!words(raw.titulo).some(w => w.length >= 3 && terms.has(w)) || /[\r\n<>]/.test(raw.titulo)) return {error:'titulo'}
  if (!Array.isArray(restricciones) || restricciones.some(r => typeof r !== 'string' ||
      !r.trim() || !fold(source).includes(fold(r)))) return {error:'restricciones'}
  let condicion = raw.condicion ?? 'ninguna'
  const text = fold(source)
  const exception = /\b(?:salvo (?:que|si)|excepto si|a menos que)\s+(.+)/.exec(text)
  if (exception) condicion = /^(?:ya )?(?:figur\w*|apare\w*|est\w* (?:ya )?(?:en la agenda|en el calendario|apuntad\w*|anotad\w*))\b/.test(exception[1]) ? 'si_falta' : 'otra'
  if (/\bsi (?:me )?(?:da|queda|sobra|tengo) tiempo\b/.test(text)) condicion = 'otra'
  if (!conditions.includes(condicion) || condicion === 'ninguna' && condicionExplicita(source)) return {error:'condicion'}
  const tiempo = momento(source,today)
  const accion = intencion(raw,source,tiempo,condicion)
  if (!accion) return {error:'operacion'}
  const faltan = []
  if (!tiempo.fecha && tiempo.franja && accion.tipo === 'gestion') faltan.push('fecha')
  if (accion.tipo === 'evento') {
    if (!tiempo.fecha) faltan.push('fecha')
    if (!tiempo.hora) faltan.push('hora')
  }
  if (condicion === 'si_falta' && (accion.operacion === 'consultar' || !condicionExplicita(source))) condicion = 'ninguna'
  const lugar = lugarLiteral(source,raw.lugar)
  return {...accion,titulo:tituloLimpio(raw.titulo,tiempo),origen:source,...tiempo,condicion,restricciones,faltan,lugar,partes:indices}
}

// Las referencias son a fragmentos del dictado, nunca a la posición que
// el modelo dio al resultado ni a un ID de Calendar o Tasks.
function vincular(items,raw) {
  const owner = new Map()
  items.forEach((item,i) => item.partes.forEach(n => owner.set(n,i)))
  const edges = items.map(() => [])
  for (const [i,item] of items.entries()) {
    const text = fold(item.origen).replace(/^(?:y |pero |ademas,? )/,'')
    const {antesDe,despuesDe} = raw[i]
    if (antesDe != null && despuesDe != null) return false
    const ref = antesDe ?? despuesDe
    const cue = enlace(text)
    if (!cue && ref == null) continue
    const antes = cue ? cue[1] === 'antes' : antesDe != null
    if (ref != null && (antes !== (antesDe != null) ||
        !(antes ? /\b(?:antes|previamente)\b/ : /\b(?:despues|luego|tras|al terminar|cuando)\b/).test(text))) return false
    let target = owner.get(ref)
    if (ref == null) {
      // «Antes tengo que…» remite al compromiso anterior. Una referencia
      // nominal puede apuntar a otro compromiso, incluso uno posterior.
      const named = /^(?:antes|despues) del? (?!eso\b|esto\b)/.test(text) ||
        /^(?:al terminar|cuando )/.test(text) && /\s+\w/.test(text.slice(cue[0].length).split(/[,;]/)[0])
      if (named) {
        const terms = new Set(words(text.split(/[,;]/)[0]).filter(w => w.length >= 4))
        const candidates = items.filter(other => other !== item && words(other.titulo).some(w => terms.has(w)))
        if (candidates.length === 1) target = items.indexOf(candidates[0])
      } else target = owner.get(item.partes[0]-1)
      if (target == null) {
        item.referenciaPendiente = true
        continue
      }
    }
    if (target == null || target === i) return false
    const base = items[target]
    item.relacion = {tipo:antes ? 'antes' : 'despues',parte:base.partes[0],titulo:base.titulo,fecha:base.fecha,hora:base.hora}
    edges[antes ? i : target].push(antes ? target : i)
  }
  const visiting = new Set(), done = new Set()
  function cycle(i) {
    if (done.has(i)) return false
    if (visiting.has(i)) return true
    visiting.add(i)
    if (edges[i].some(cycle)) return true
    visiting.delete(i)
    done.add(i)
    return false
  }
  return !items.some((_,i) => cycle(i))
}

// Ningún nombre de herramienta, ID, argumento de escritura ni texto alternativo
// procede de esta respuesta. Solo se admiten las decisiones declaradas arriba.
export function validarTurno(calls,parts,today,tool) {
  if (calls.length !== 1 || calls[0].name !== interpretTool.name) return {error:'llamada'}
  const args = calls[0].args
  if (!tool.parameters.properties.destino.enum.includes(args?.destino)) return {error:'destino'}
  const {destino,encargos} = args
  const fuentes = args.fuentes ?? []
  if (!Array.isArray(fuentes) || fuentes.some(s => !sources.includes(s))) return {error:'fuentes'}
  // El planificador extrae de nuevo el mensaje original. Nunca usa los
  // argumentos del selector para escribir ni para construir un plan.
  if (destino !== 'desglose' && !tool.parameters.required.includes('encargos') &&
      (destino === 'plan_preview' || !encargos?.length)) return {destino,fuentes}
  if (!Array.isArray(encargos) || !encargos.length || encargos.length > 2*parts.length) return {error:'cantidad'}
  const used = new Set()
  const items = []
  const grouped = agruparCondicion(encargos,parts)
  for (const raw of grouped) {
    const item = encargo(raw,parts,used,today)
    if (item.error) return item
    items.push(item)
  }
  if (used.size !== parts.length) return {error:'cobertura'}
  const days = datesIn(parts.join(' '),today)
  if (destino === 'desglose' && days.size > 1 && !items.some(i => i.tipo === 'cambio') &&
      [...days].some(day => !items.some(i => i.fecha === day))) return {error:'fechas'}
  if (destino !== 'desglose') {
    if (items.some(i => i.condicion !== 'ninguna' || !['consulta','tarea','gestion'].includes(i.tipo) ||
        !['consultar','mencionar','concertar'].includes(i.operacion))) return {error:'intencion'}
    if (destino === 'lectura' && !items.every(i => i.tipo === 'consulta')) return {error:'intencion'}
    return {destino,fuentes}
  }
  if (!vincular(items,grouped)) return {error:'dependencias'}
  for (const item of items) item.detalles = detalles(item)
  return {destino,encargos:items}
}

const dateLabel = new Intl.DateTimeFormat('es-ES',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'})
function cuando(item) {
  const clock = item.hora ?? item.alternativas?.join(' o ') ?? (item.franja && 'por la '+item.franja)
  return [item.fecha && dateLabel.format(Date.parse(item.fecha)),clock].filter(Boolean).join(' · ')
}

// Si fallan las dos interpretaciones, mostrar únicamente la evidencia del
// dictado. Estos fragmentos nunca producen acciones ni encargos validados.
export function revisarDictado(text,today) {
  const parts = fragmentos(text)
  if (!parts.length || parts.length > 10 || text.length > 1100) return ''
  const lines = parts.map(source => {
    const when = cuando(momento(source,today))
    return '• '+(when ? when+' · ' : '')+source
  })
  return 'No he podido verificar cómo se relacionan estos fragmentos. No he hecho cambios.\n\n'+
    lines.join('\n')+'\n\nRevisa la transcripción antes de reenviarla.'
}

function detalles(item) {
  const {relacion,lugar,operacion,condicion,faltan} = item
  const lines = []
  if (lugar && !fold(item.titulo).includes(fold(lugar))) lines.push('En '+lugar)
  if (relacion) {
    const date = cuando(relacion)
    lines.push((relacion.tipo === 'antes' ? 'Antes de ' : 'Después de ')+'«'+relacion.titulo+'»'+(date ? ' · '+date : ''))
  }
  if (item.referenciaPendiente) lines.push('Falta aclarar el orden de «'+item.origen+'»')
  if (operacion === 'anotar' && condicion === 'si_falta') lines.push('Comprobar primero y añadir solo si falta.')
  else if (condicion === 'si_falta') lines.push('¿Quieres que lo añada solo si falta?')
  else if (operacion === 'consultar') lines.push('Solo comprobar si ya figura en '+(item.tipo === 'tarea' ? 'tus tareas.' : 'la agenda.'))
  else if (operacion === 'concertar') lines.push('Falta acordar la cita.')
  else if (operacion === 'anotar') lines.push('Has pedido que lo apunte.')
  else if (['mover','editar','completar','borrar'].includes(operacion)) lines.push('Has pedido '+operacion+' este elemento.')
  if (condicion === 'otra' && !item.restricciones.some(condicionExplicita)) lines.push(item.origen)
  for (const r of item.restricciones) {
    const plain = fold(r)
    if (fold([item.titulo,...lines].join(' ')).includes(plain)) continue
    if (condicion === 'si_falta' && condicionExplicita(r)) continue
    if (soloHorario(r,item)) continue
    lines.push(r)
  }
  if (faltan.length) lines.push('Falta concretar la '+faltan.join(' y la ')+'.')
  return lines
}

export function resumenTurno({encargos}) {
  return encargos.map(item => '• '+[cuando(item),item.titulo,...item.detalles].filter(Boolean).join(' · ')).join('\n')
}
