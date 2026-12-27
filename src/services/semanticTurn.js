import { addDays, timeContext } from './turnContext.js'
import { horarioEvento } from './eventTime.js'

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
  return /\b(?:si (?:aun |todavia )?no|si falta|solo si|unicamente si|en caso de|a menos que|salvo que|de no|sin duplicar)\b/.test(plain) ||
    (/\buna sola vez\b/.test(plain) && /\b(?:figure|aparezca|agenda|calendario)\b/.test(plain))
}

// Una referencia por enunciado o cambio de día. Las comas del dictado, el
// preámbulo y las enumeraciones dentro de una salida no son encargos.
export function fragmentos(text) {
  const parts = []
  for (const sentence of text.split(/(?<=[.!?;])\s+|\n+|\s+(?=(?:y|pero) a las? \S+ (?:tengo|voy|hay|quedo)\b)/iu)) {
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
      condicionExplicita(tail) && /\b[a-z]+[aei]l[oa]s?\b/.test(fold(tail))
    if (parts.length && !tail.match(datePattern) && continuation) {
      parts[parts.length-1] += ' '+tail
    } else if (tail) parts.push(tail)
  }
  return parts.filter(Boolean)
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
    }}},
  }},
}

export function esquemaTurno(text,today) {
  const conditional = condicionExplicita(text)
  const multi = variosDias(text,today)
  if (!multi && !conditional) return interpretTool
  const fields = interpretTool.parameters.properties
  return {...interpretTool,parameters:{...interpretTool.parameters,
    required:['destino','encargos'],
    properties:conditional ? {destino:choice(['desglose']),encargos:fields.encargos} : fields}}
}

export function instruccionesTurno(today,tool) {
  return timeContext(today)+' Lee TODAS las partes numeradas de un único dictado. Usa orientar_peticion una vez. '+
    (tool.parameters.properties.fuentes ?
      'lectura si solo consulta datos existentes. consejo si pide orientación, con fuentes pertinentes. '+
      'plan_preview si busca huecos o pide distribuir trabajo flexible. Una mención incidental no es una consulta. ' : '')+
    'desglose para compromisos, acciones condicionadas o intenciones mezcladas, aunque empiece preguntando por su agenda. '+
    'En desglose agrupa por compromiso. Usa cada número una vez. Une preámbulo, etapas y condición a su cita. '+
    'Evento acordado: evento. Pendiente de acordar: gestion. Conserva nombres, lugares y cantidades. Tolera errores de dictado sin adivinar datos. '+
    'Comprobar y añadir si falta o evitar duplicados es UN encargo con condicion si_falta y operacion anotar. Otras condiciones: otra. Resto: ninguna. '+
    'Restricciones solo literales. No inventes fechas, horas ni acciones. No ejecutes nada.'+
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
  const terms = new Set(words(source))
  const restricciones = raw.restricciones ?? []
  if (!words(raw.titulo).some(w => w.length >= 3 && terms.has(w)) || /[\r\n<>]/.test(raw.titulo)) return {error:'titulo'}
  if (!Array.isArray(restricciones) || restricciones.some(r => typeof r !== 'string' ||
      !r.trim() || !fold(source).includes(fold(r)))) return {error:'restricciones'}
  const condicion = raw.condicion ?? 'ninguna'
  if (!conditions.includes(condicion) || condicion === 'ninguna' && condicionExplicita(source)) return {error:'condicion'}
  const tiempo = momento(source,today)
  const operacion = raw.operacion ?? (condicion === 'si_falta' ? 'anotar' :
    raw.tipo === 'consulta' ? 'consultar' : 'mencionar')
  if (!operations.includes(operacion) || raw.tipo === 'cambio' && operacion === 'mencionar' ||
      condicion === 'si_falta' && operacion !== 'anotar') return {error:'operacion'}
  const faltan = []
  if (!tiempo.fecha && tiempo.franja && raw.tipo === 'gestion') faltan.push('fecha')
  if (raw.tipo === 'evento') {
    if (!tiempo.fecha) faltan.push('fecha')
    if (!tiempo.hora) faltan.push('hora')
  }
  return {tipo:raw.tipo,operacion,titulo:raw.titulo.trim(),origen:source,...tiempo,condicion,restricciones,faltan}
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
  for (const raw of agruparCondicion(encargos,parts)) {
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
  return {destino,encargos:items}
}

const label = {evento:'Cita',gestion:'Por concretar',tarea:'Tarea',consulta:'Consulta',cambio:'Cambio',dato:'Dato'}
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

export function resumenTurno({encargos}) {
  const lines = encargos.map(item => {
    const when = cuando(item)
    const note = item.condicion === 'si_falta' ? 'Comprobar primero y añadir solo si falta.' :
      item.condicion === 'otra' && !item.restricciones.length ? item.origen : ''
    const pending = item.faltan.length ? item.faltan.join(' y ')+' por concretar' : ''
    const details = item.restricciones.filter(text => !fold(item.titulo).includes(fold(text)))
    const action = item.condicion === 'ninguna' && ['anotar','mover','editar','completar','borrar'].includes(item.operacion) ? item.operacion : ''
    return '• '+[when,label[item.tipo],action,item.titulo,...details,pending,note].filter(Boolean).join(' · ')
  })
  return 'He entendido lo siguiente.\n\n'+lines.join('\n')+'\n\nEs un borrador. Todavía no he consultado ni cambiado la agenda o las tareas.'
}
