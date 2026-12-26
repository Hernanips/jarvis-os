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

export function memoryView(row, today = madrid(Date.now())) {
  const details = Array.isArray(row.details) ? row.details.filter(v => typeof v === 'string' && v.trim()) : []
  const anchor = row.updated_at && Number.isFinite(Date.parse(row.updated_at)) ? madrid(row.updated_at) : null
  const history = []
  const active = text => {
    const school = academic.test(fold([row.title,row.category,text].join(' ')))
    const parts = segments(text)
    const current = parts.filter(part => {
      const date = school && dated(part,anchor)
      const past = date && date < today && !/\b(?:cada|anual|desde|horario|hasta|semanal)\b/.test(fold(part))
      if (!part.startsWith(completed) && !past) return true
      history.push(part)
      return false
    })
    return current.length === parts.length ? text : current.join(' | ')
  }
  const source = details.length || row.summary ? details : String(row.fact ?? '').split(/\n/).map(s => s.replace(/^\s*[-•*]\s*/,''))
  return {summary:active(row.summary || ''),details:source.map(active).filter(Boolean),history}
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
