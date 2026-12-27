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
  return /\b(?:si\s+no|solo si|únicamente si|en caso de|a menos que|salvo que|de no|sin duplicar)\b/iu.test(text)
}

export function fragmentos(text) {
  const breaks = new Set([0,text.length])
  for (const match of text.matchAll(datePattern)) {
    const prefix = text.slice(0,match.index).match(/\b(?:(?:y|e|pero)\s+)?(?:(?:el|este|para el)\s+)?$/iu)
    breaks.add(prefix?.index ?? match.index)
  }
  for (const match of text.matchAll(/(?:[.!?,;]\s+|\n+|\s+(?=(?:y|e)\s+(?!cuarto\b|media\b)))/giu)) {
    breaks.add(match.index + match[0].length)
  }
  const indexes = [...breaks].sort((a,b) => a-b)
  return indexes.slice(1).map((end,i) => text.slice(indexes[i],end).trim()).filter(Boolean)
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
    'En desglose devuelve encargos. Asigna cada número exactamente una vez, incluso introducciones y correcciones. '+
    'Agrupa por significado, no por frase. Separa compromisos independientes. evento es cita acordada, gestion si falta concertarla. '+
    'Distingue operacion de mera mención. Mantén juntas las etapas de una salida. titulo fiel con nombres, lugares y cantidades finales. '+
    'condicion si_falta si pide comprobar antes de añadir, otra para otras condiciones, ninguna en el resto. '+
    'Copia las restricciones literales si existen, incluida otra condición. No inventes fechas, duración, destinos ni acciones. No ejecutes nada.'+
    (tool.parameters.required.includes('encargos') ?
      ' Aquí encargos es obligatorio para todos los destinos. Distingue los días y conserva el alcance de cada condición.' : '')
}

function encargo(raw,parts,used,today) {
  if (!types.includes(raw?.tipo) || !conditions.includes(raw.condicion) ||
      typeof raw.titulo !== 'string' || !raw.titulo.trim() || raw.titulo.length > 180 ||
      !Array.isArray(raw.partes) || !raw.partes.length) return null
  for (const n of raw.partes) {
    if (!Number.isInteger(n) || n < 1 || n > parts.length || used.has(n)) return null
    used.add(n)
  }
  const source = raw.partes.toSorted((a,b) => a-b).map(n => parts[n-1]).join(' ')
  const terms = new Set(words(source))
  const restricciones = raw.restricciones ?? []
  if (!words(raw.titulo).some(w => w.length >= 3 && terms.has(w)) || /[\r\n<>]/.test(raw.titulo) ||
      !Array.isArray(restricciones) || restricciones.some(r => typeof r !== 'string' || !r.trim() || !fold(source).includes(fold(r)))) return null
  const days = datesIn(source,today)
  // Dos fechas distintas en una misma acción pueden ser un rango o una
  // rectificación. Conservar ambas sin elegir una por aproximación.
  const fecha = days.size === 1 ? [...days][0] : null
  const text = fold(source)
  const slot = /\b(?:por la|esta|de la) (manana|tarde|noche)\b/.exec(text)?.[1]
  const hora = horarioEvento(text,slot)?.inicio ?? null
  const operacion = raw.operacion ?? (raw.condicion === 'si_falta' ? 'anotar' :
    raw.tipo === 'consulta' ? 'consultar' : 'mencionar')
  if (!operations.includes(operacion) || raw.tipo === 'cambio' && operacion === 'mencionar') return null
  if (raw.condicion === 'si_falta' && operacion !== 'anotar') return null
  const faltan = []
  if (raw.tipo === 'evento') {
    if (!fecha) faltan.push('fecha')
    if (!hora) faltan.push('hora')
  }
  return {tipo:raw.tipo,operacion,titulo:raw.titulo.trim(),origen:source,fecha,hora,condicion:raw.condicion,restricciones,faltan}
}

// Ningún nombre de herramienta, ID, argumento de escritura ni texto alternativo
// procede de esta respuesta. Solo se admiten las decisiones declaradas arriba.
export function validarTurno(calls,parts,today,tool) {
  if (calls.length !== 1 || calls[0].name !== interpretTool.name) return null
  const args = calls[0].args
  if (!tool.parameters.properties.destino.enum.includes(args?.destino)) return null
  const {destino,fuentes = [],encargos = []} = args
  if (!Array.isArray(fuentes) || fuentes.some(s => !sources.includes(s)) || !Array.isArray(encargos)) return null
  if (destino !== 'desglose' && !encargos.length && !tool.parameters.required.includes('encargos')) return {destino,fuentes}
  if (!encargos.length || encargos.length > parts.length) return null
  const used = new Set()
  const items = encargos.map(item => encargo(item,parts,used,today))
  if (items.includes(null) || used.size !== parts.length) return null
  const days = datesIn(parts.join(' '),today)
  if (destino === 'desglose' && days.size > 1 && !items.some(i => i.tipo === 'cambio') &&
      [...days].some(day => !items.some(i => i.fecha === day))) return null
  if (items.some(i => condicionExplicita(i.origen) && i.condicion === 'ninguna')) return null
  if (destino !== 'desglose') {
    if (items.some(i => i.condicion !== 'ninguna' || !['consulta','tarea','gestion'].includes(i.tipo) ||
        !['consultar','mencionar','concertar'].includes(i.operacion))) return null
    if (destino === 'lectura' && !items.every(i => i.tipo === 'consulta')) return null
    return {destino,fuentes}
  }
  return {destino,encargos:items}
}

const label = {evento:'Cita',gestion:'Por concretar',tarea:'Tarea',consulta:'Consulta',cambio:'Cambio',dato:'Dato'}
const dateLabel = new Intl.DateTimeFormat('es-ES',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'})
export function resumenTurno({encargos}) {
  const lines = encargos.map(item => {
    const when = [item.fecha && dateLabel.format(Date.parse(item.fecha)),item.hora].filter(Boolean).join(' · ')
    const note = item.condicion === 'si_falta' ? 'Comprobar primero y añadir solo si falta.' :
      item.condicion === 'otra' && !item.restricciones.length ? item.origen : ''
    const pending = item.faltan.length ? item.faltan.join(' y ')+' por concretar' : ''
    const details = item.restricciones.filter(text => !fold(item.titulo).includes(fold(text)))
    const action = item.condicion === 'ninguna' && ['anotar','mover','editar','completar','borrar'].includes(item.operacion) ? item.operacion : ''
    return '• '+[when,label[item.tipo],action,item.titulo,...details,pending,note].filter(Boolean).join(' · ')
  })
  return 'He entendido lo siguiente.\n\n'+lines.join('\n')+'\n\nEs un borrador. Todavía no he consultado ni cambiado la agenda o las tareas.'
}
