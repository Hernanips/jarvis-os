import {addDays,longDate} from './turnContext.js'

// Keep the original text editable in the panel. Age is a read-time filter,
// never evidence that a deadline was met.
const fold = value => value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const months = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ')
const monthName = '(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre|' + months.join('|') + ')'
const spanish = new RegExp('\\b(\\d{1,2}) (?:de )?('+monthName+')\\b\\.?(?: (?:de )?(20\\d\\d))?')
const separator = new RegExp('[\\n;|]+|,\\s*(?=(?:20\\d\\d-\\d\\d-\\d\\d|\\d{1,2} (?:de )?'+monthName+'\\b))','i')
const academic = /\b(?:academico|upv|asignaturas?|curso|clases?|entregas?|examen(?:es)?|parcial|exposicion|presentacion|fechas fijas|practicas?|ta\s*\d+)\b/
const completed = 'Completado · '
const madrid = date => new Date(date).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})

function dated(line, anchor) {
  const text = fold(line)
  const iso = text.match(/\b20\d\d-\d\d-\d\d\b/)
  if (iso) return iso[0]
  const match = spanish.exec(text)
  if (!match || (!match[3] && !anchor)) return null
  const month = months.indexOf(match[2].slice(0,3)) + 1
  let year = Number(match[3] || anchor.slice(0,4))
  // An undated January in a December note belongs to the following year.
  if (!match[3]) {
    const gap = month - Number(anchor.slice(5,7))
    if (gap < -6) year++
    if (gap > 6) year--
  }
  const day = [year,String(month).padStart(2,'0'),match[1].padStart(2,'0')].join('-')
  return Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day) ? day : null
}

function segments(text) {
  return text.split(separator).map(s => s.trim()).filter(Boolean)
}

// Las fechas de fin dictadas son inclusivas. Calendar ya proporciona fin exclusivo.
const schoolPause = /\b(?:vacaciones|sin clases?|no (?:hay|habra|tengo|tenemos|tendre|tendremos) clases?|no lectiv[oa]s?)\b/
function period(line,anchor) {
  const [first,second] = line.trim().split(/\s+(?:al|hasta(?: el)?|y el)\s+/)
  let from = dated(first,anchor)
  // «Sin clase del 27 al 31 de diciembre» comparte mes y año.
  const startDay = /\b(?:del|desde el|entre el) (\d{1,2})$/.exec(first)
  const month = second && spanish.exec(second)
  if (!from && startDay && month) from = dated(startDay[1]+' '+month[2]+' '+(month[3] || ''),anchor)
  const last = second ? dated(second,from) : from
  if (!from || !last || ![from,last].every(d => Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d)) ||
      last < from || Date.parse(last)-Date.parse(from) > 120*86400000) return null
  return {from,until:addDays(last,1)}
}

export function classBreak(text,anchor) {
  const line = fold(text).split(/[.;!\n|]/).find(part => schoolPause.test(part))
  if (!line || /[?¿]|\b(?:si tengo|no estoy de vacaciones|no hay vacaciones|vacaciones (?:laborales|del trabajo|de la oficina))\b/.test(line)) return null
  return period(line,anchor)
}

// El modelo puede identificar la intención, pero nunca proporcionar por su
// cuenta las fechas que se van a guardar. Solo se conserva el intervalo.
export function academicPause(message,today,semantic = false) {
  const text = fold(message)
  if (text.length > 420 || /[¿?]|\b(?:si|quizas|puede que|creo que|posiblemente|no (?:quiero que )?(?:lo )?(?:guardes|recuerdes|memorices|apuntes)|no (?:lo )?guardar|en privado|no (?:hay|tengo) vacaciones|no estoy de vacaciones|laborales|trabajo|hotel|mi hijo|mi hija)\b/.test(text)) return null
  if (/^(?:dime|consulta|cuando|muestra\w*|busca|borra|elimina|olvida|crea|pon|anota)\b/.test(text.trim())) return null
  if (!/\b(?:universidad|uni|upv|facultad|campus|academi\w+|lectiv\w+|clases?|escolares?)\b/.test(text) ||
      !/\b(?:al|hasta|entre)\b/.test(text)) return null
  const span = classBreak(text,today) ?? (semantic && !/\b(?:tengo|hay|tenemos|habra|vuelvo a) clases?\b/.test(text) ? period(text,today) : null)
  if (!span || span.until <= today || span.from > addDays(today,366)) return null
  const end = addDays(span.until,-1)
  const label = date => longDate(date)+' de '+date.slice(0,4)
  return {
    fact:{category:'pausa-clases-'+span.from,title:'Vacaciones universitarias',kind:'tema',
      text:'Sin clases del '+label(span.from)+' al '+label(end)},
    description:'del '+longDate(span.from)+' al '+longDate(end)+' incluido',
    resume:longDate(span.until),
  }
}

// Relaciona solo entregables identificables dentro del mismo bloque. Nunca
// deduce que se ha aprobado una asignatura porque haya pasado un examen.
function assignments(text) {
  const plain = fold(text)
  const tags = refs(text)
  if (/\bsketchbook\b/.test(plain)) tags.push('sketchbook')
  if (/\bTE\b/.test(text)) tags.push('te')
  return tags
}

function inconsistentTotal(line) {
  const text = fold(line).replace(/\([^()]*\)/g,'')
  const match = /\b(\d+) (paginas|dibujos|laminas)(?: totales)?\s*[:=]\s*(.+)/.exec(text)
  if (!match) return null
  const counts = match[3].split('+').map(part => /^\s*(\d+)\b/.exec(part)?.[1])
  if (counts.length < 2 || !counts.every(Boolean)) return null
  const sum = counts.reduce((total,n) => total + Number(n),0)
  const label = {paginas:'páginas',dibujos:'dibujos',laminas:'láminas'}[match[2]]
  return sum === Number(match[1]) ? null :
    'El desglose suma '+sum+' de '+match[1]+' '+label+'. Revisa el total antes de usarlo.'
}

export function memoryView(row, today = madrid(Date.now())) {
  const details = Array.isArray(row.details) ? row.details.filter(v => typeof v === 'string' && v.trim()) : []
  const anchor = row.updated_at && Number.isFinite(Date.parse(row.updated_at)) ? madrid(row.updated_at) : null
  const history = []
  const review = new Set()
  const source = details.length || row.summary ? details : String(row.fact ?? '').split(/\n/).map(s => s.replace(/^\s*[-•*]\s*/,''))
  const deadlines = new Map()
  for (const part of [row.summary || '',...source].flatMap(segments)) {
    const date = dated(part,anchor)
    if (!date || !/\bentregas?\b/.test(fold(part)) || /\b(?:cada|anual|desde|semanal)\b/.test(fold(part))) continue
    for (const id of assignments(part)) {
      if (!deadlines.has(id)) deadlines.set(id,new Set())
      deadlines.get(id).add(date)
    }
  }
  function expiredLink(part) {
    const text = fold(part)
    if (dated(part,anchor) || /\b(?:horario|rutina|preferencia|cada|nuevo|pendiente|proximo|repetir|aplazad\w*)\b/.test(text)) return false
    const day = /\bdia (\d{1,2})\b/.exec(text)?.[1]
    const ids = assignments(part)
    return ids.length && ids.every(id => {
      const dates = deadlines.get(id)
      if (dates?.size !== 1 || (id === 'te' && !day)) return false
      const [date] = dates
      return date < today && (!day || Number(day) === Number(date.slice(-2)))
    })
  }
  const active = text => {
    const school = academic.test(fold([row.title,row.category,text].join(' ')))
    const parts = segments(text).flatMap(part => part.split(/\s+y\s+(?=(?:el )?plan del sketchbook\b)/i))
    const current = parts.filter(part => {
      const date = school && dated(part,anchor)
      const vacation = date && classBreak(part,anchor)
      const past = vacation ? vacation.until <= today :
        date && date < today && !/\b(?:cada|anual|desde|horario|hasta|semanal)\b/.test(fold(part))
      const warning = inconsistentTotal(part)
      if (warning) review.add((/\bsketchbook\b/.test(fold(part)) ? 'Sketchbook. ' : '')+warning)
      const stray = row.category?.startsWith('equipo-') && /\b(?:tengo que|quiero dedicar)\b/.test(fold(part))
      if (stray) review.add('«'+(row.title || 'Material')+'» parece una tarea puntual. Puedes revisarlo en el historial.')
      if (!part.startsWith(completed) && !past && !warning && !stray && !(school && expiredLink(part))) return true
      history.push(part)
      return false
    })
    return current.length === parts.length ? text : current.join(' | ')
  }
  return {summary:active(row.summary || ''),details:source.map(active).filter(Boolean),history,review:[...review]}
}

export function academicDates(row,today) {
  if (!academic.test(fold([row.title,row.category].join(' ')))) return []
  const anchor = Number.isFinite(Date.parse(row.updated_at)) ? madrid(row.updated_at) : null
  const {summary,details} = memoryView(row,today)
  return [summary,...details].flatMap(segments).flatMap(text => {
    const date = dated(text,anchor)
    return date && date >= today && !classBreak(text,anchor) ? [{date,text}] : []
  })
}

// Solo se comparan recogidas con una fecha y una prueba identificables.
export function bibDates(line,today) {
  const text = fold(line)
  const distance = text.match(/\b(\d+)\s?km?\b/g) ?? []
  const note = text.match(/\b(?:recogida|recoger)\b[^.]*\bdorsal(?:es)?\b[^.]*/)?.[0]
  if (!note || distance.length !== 1) return null
  const end = dated(note,today)
  if (!end || end < today || Date.parse(end)-Date.parse(today) > 90*86400000) return null
  const first = /\b(\d{1,2})\s*(?:-|–|y|al)\s*\d{1,2}\b/.exec(note)?.[1]
  const start = first && Number(first) <= Number(end.slice(-2)) ? end.slice(0,8)+first.padStart(2,'0') : end
  return {start,end,km:parseInt(distance[0],10)}
}

// Only an explicit, affirmative report may retire a named assignment.
// Never infer completion from an elapsed date, a question or a preview.
const reference = /\b(ta|tp|ficha|practica|ejercicio)\s*[-.]?\s*(\d{1,3})\b/g
const refs = line => [...fold(line).matchAll(reference)].map(m => m[1]+m[2])
export function reportedCompletions(message) {
  if (typeof message !== 'string' || /[¿?]|\b(?:no|si|quizas|creo|cuando|en privado)\b/.test(fold(message))) return []
  const done = new Set()
  for (const clause of fold(message).split(/[,;.!?\n]+|\s+y\s+(?=ya |he )/)) {
    const text = clause.trim().replace(/^(?:(?:vale|pues|ya|hoy|ayer|yo|por fin) )*/,'')
    const match = /^(?:(?:he|hemos) (?:entregado|enviado|terminado|hecho|completado)|entregue|termine|acabe) (.+)$/.exec(text) ??
      /^(.+?) (?:ya )?(?:esta|lo tengo|la tengo|lo he|la he) (?:entregad[ao]|enviad[ao]|terminad[ao]|hech[ao]|completad[ao])$/.exec(text) ??
      /^(?:tengo|tenemos) (.+?) (?:entregad[ao]|enviad[ao]|terminad[ao]|hech[ao]|completad[ao])$/.exec(text)
    if (!match) continue
    const name = match[1].replace(/^(?:el|la|mi) /,'')
    if (/^(?:ta|tp|ficha|practica|ejercicio)\s*-?\s*\d{1,3}$/.test(name)) done.add(refs(name)[0])
  }
  return [...done]
}

export function completionChanges(rows, done) {
  if (!done.length) return []
  const changes = []
  for (const ref of done) {
    const matches = text => !text.startsWith(completed) && refs(text).includes(ref)
    const candidates = rows.filter(row => {
      if (!row.id || row.archived || row.active === false || row.source === 'strava') return false
      const lines = row.summary || row.details?.length ? [row.summary,...(row.details ?? [])] : [row.fact]
      return lines.some(line => typeof line === 'string' && segments(line).some(matches))
    })
    if (candidates.length !== 1) continue
    const row = candidates[0]
    // Unknown JSON in a legacy manual entry must never get overwritten.
    if (row.details != null && (!Array.isArray(row.details) || row.details.some(v => typeof v !== 'string'))) continue
    const relevant = part => matches(part) && !/[+/,]|\b(?:y|e|o|otra|pendiente de corregir)\b/i.test(part) &&
      refs(part).length === 1 && !/\b(?:horario|rutina|preferencia)\b/.test(fold(part))
    const lines = row.summary || row.details?.length ? [row.summary,...(row.details ?? [])] : [row.fact]
    const targets = new Set(lines.filter(Boolean).flatMap(segments).filter(relevant))
    if (targets.size !== 1) continue
    const retire = text => {
      const parts = segments(text)
      if (!parts.some(relevant)) return text
      return parts.map(part => relevant(part) ? completed + part : part).join(' | ')
    }
    changes.push({row,retire,title:ref.toUpperCase()})
  }
  return changes
}
