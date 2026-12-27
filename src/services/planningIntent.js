import {inventory,listaDictada} from './planInventory.js'

function normalizarPeticion(message) {
  return message.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/^[\s¿¡]+/, '').replace(/^(?:oye[, ]+)?(?:jarvis[, ]+)?(?:por favor[, ]+)?/, '').trim()
    .replace(/^(?:(?:me )?(?:puedes|podrias)|(?:quiero|necesito) que (?:me )?)\s+/, '')
}

const asuntoCalendario = /^(?:(?:mi|mis|el|la|los|las|un|una|de|fecha|hora|esta|este|esa|ese)\s+)*(?:citas?|eventos?|reuniones?|reunion|quedad[ao]s?|clases?|examen(?:es)?|cumpleanos|entrevistas?|recordatorios?|calendarios?)\b/
const edicion = /^(?:reprogram|muev|mov|cambi|pas|pospon|edit|traslad|modific)\w*\s+/

export function pideAccionCalendario(message) {
  if (typeof message !== 'string') return false
  const text = normalizarPeticion(message).replace(/^y\s+/,'')
  const action = /^(?:pon|mete|crea|anad|agreg|agenda|anota|apunt|program|reprogram|muev|mov|cambi|pas|pospon|edit|traslad|modific|borr|elimin|cancel)\w*\s+/.exec(text)
  if (!action) return false
  const request = text.slice(action[0].length)
  const horaConcreta = /\ba las?\s+\d{1,2}[:.]\d{2}\b/.test(request)
  const tareaExplicita = /^(?:(?:la|las|mi|mis|esa|esta|una)\s+)*(?:tareas?|subtareas?|entregas?|listas?)\b/.test(request)
  return asuntoCalendario.test(request) ||
    /\b(?:al|en(?: mi| el)?) calendario\b/.test(request.replace(/\s+/g,' ')) ||
    (edicion.test(text) && horaConcreta && !tareaExplicita)
}

export function pideEditarEvento(message) {
  if (!pideAccionCalendario(message)) return false
  const text = normalizarPeticion(message).replace(/^y\s+/,'')
  return edicion.test(text) &&
    !/^\w+\s+(?:(?:el|mi|este|un)\s+)?calendario\b/.test(text)
}

export function pideCrearEvento(message) {
  if (!pideAccionCalendario(message)) return false
  const text = normalizarPeticion(message)
  return /^(?:pon|mete|crea|anad|agreg|agenda|anota|apunt|program)\w*\b/.test(text) &&
    !/^(?:crea|anad|agreg)\w*\s+(?:(?:un|el|mi|nuevo)\s+)*calendario\b/.test(text)
}

// A correction with several existing items requires approval even when it also reports progress.
export function pideRedistribucion(message) {
  if (typeof message !== 'string') return false
  const text = normalizarPeticion(message)
  if (/^(?:no|que|como|dime|muestra\w*|consulta|lista\w*|resume\w*)\b/.test(text)) return false
  return /^(?:actuali[zc]|reajust|reorganiz|replanific|repart|distribu)\w*\s+(?:(?:todo )?lo de|tod[ao]s?(?: mis| las| los)?|las|mis)\s+(?:clase|la uni|upv|entregas|tareas|pendientes|trabajos|proyectos|estudios)\b/.test(text) ||
    (/\b(?:redistribu\w*|distribuirlo|repartirlo|reorganizarl[ao]s?)\b/.test(text) &&
      /\b(?:tareas|entregas|clase|sketchbook|pendientes|trabajos|dias)\b/.test(text))
}

// Si falla la clasificación, limitar la recuperación a un reparto revisable
// de asuntos flexibles. Una pregunta de disponibilidad no basta.
export function pideHuecosParaVarios(message) {
  const text = normalizarPeticion(message)
  if (!/\b(?:huecos?|ratos?|tiempo libre|espacios? libres?)\b/.test(text) ||
      /\b(?:borr\w*|elimin\w*|cancel\w*|citas?|reunion\w*|eventos?|calendario|agenda|cuando|cuantos?|cuales)\b/.test(text)) return false
  const trabajos = text.match(/\blo de\b|\b[a-z]{3,}(?:ar|er|ir)\b/g) ?? []
  return trabajos.length >= 2 && /\b(?:y|e)\b/.test(text)
}

// Decide only whether to prepare a read-only preview. Explicit API modes bypass this check.
export function pidePlanificacion(message, {soloExplicita = false} = {}) {
  if (typeof message !== 'string' || pideAccionCalendario(message)) return false
  const request = normalizarPeticion(message)
  if (pideRedistribucion(message)) return true
  if (/^(?:que (?:hay|tengo|tareas|eventos|entregas)|cuando|cuanto|cuales|como|dime|muestra(?:me)?|consulta|lista(?:me)?|resume(?:me)?|no\b)/.test(request)) return false
  if (/^(?:tacha|marca|completa|borr(?:a|ar|ame)|elimin(?:a|ar|ame)|quit(?:a|ar|ame)|registra|anota|guarda|abre|busca|lee|mide|pesa)\b/.test(request)) return false
  if (/^(?:organiza(?:me|r)?|ordena(?:me|r)?|reparte(?:me)?)\s+(?:(?:mi[s]?|la[s]?|el|los|una?)\s+)?(?:notas?|archivos?|carpetas?|documentos?|recetas?)\b/.test(request)) return false
  if (/\b(?:(?:organiza|planifica|reparte|distribuye)r?lo|organizame (?:todo|esto))\b/.test(request) &&
      /\b(?:tareas?|tengo que|quiero dedicar|semana|dias|entregas?)\b/.test(request)) return true
  if (/^(?:(?:re)?planific(?:a|ar|ame|arme|es)|(?:re)?organiz(?:a|ar|ame|arme|es)|reprogram(?:a|ar|ame|arme|es)|repart(?:e|ir|eme|irme|as)|distribu(?:ye|ir|yeme|yas))\b/.test(request) ||
      /^(?:hazme|preparame|prepara|quiero|necesito) (?:un |el )?plan\b/.test(request)) return true

  // An explicit checklist is already enough to justify a preview.
  if (/\b(?:tareas|cosas|encargos)\b/.test(request) && /\b(?:crea|anade|apunta|tengo|necesito|quiero)\b/.test(request)) {
    const {entries,expected} = inventory(request)
    if (entries.length >= 3 || (expected && request.includes(':'))) return true
  }
  // Cuando hay varias fechas y el usuario no ha pedido repartir tareas de
  // forma explícita, dejar que el intérprete distinga citas y trabajo flexible.
  if (soloExplicita) return false
  // Other dictations need distinct work items and timing evidence.
  const clauses = request.split(/[,;.!?\n]+|\s+(?:y|tambien|despues|luego)\s+/)
  const jobs = clauses.filter(c => /\b(?:estudiar|repasar|preparar|terminar|comprar|entregar|hacer|ir a|escribir|dibujar|revisar|practicar|leer)\b/.test(c) ||
    /\b(?:tema|trabajo|lamina|ejercicio|examen|practica|entrega)\b/.test(c))
  const durations = request.match(/\b(?:\d+|una?|dos|tres|media)\s*(?:h(?:oras?)?|min(?:utos?)?)\b/g) ?? []
  const temporal = /\b(?:hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|semana|entregas?|antes del?)\b/.test(request)
  return temporal && (Boolean(listaDictada(request)) || jobs.length >= 2 ||
    (durations.length >= 2 && /\b(?:tareas|entregas|tengo que|necesito)\b/.test(request)))
}
