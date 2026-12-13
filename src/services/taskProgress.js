// Progress is resolved against a fresh Google snapshot, never against a model-generated title.
export const cantidades = new Map([
  ['cero',0], ['un',1], ['una',1], ['uno',1], ['dos',2], ['tres',3], ['cuatro',4],
  ['cinco',5], ['seis',6], ['siete',7], ['ocho',8], ['nueve',9], ['diez',10],
  ['once',11], ['doce',12], ['trece',13], ['catorce',14], ['quince',15],
  ['dieciseis',16], ['diecisiete',17], ['dieciocho',18], ['diecinueve',19], ['veinte',20],
])
export const numero = '(\\d+|' + [...cantidades.keys()].join('|') + ')'
export const valor = text => cantidades.get(text) ?? Number(text)
const fold = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').trim()
const units = new RegExp('\\b' + numero + '\\s+(paginas?|dibujos?|laminas?|ejercicios?)\\b')
const past = /^(?:(?:y|pues|tambien|hoy|ayer|ya|por fin|ahora|me|yo|si que|lo que si que hice fue) )*(?:he (?:quitado|hecho|acabado|terminado|completado|avanzado)|quitarme|termine|acabe|complete|hice|avance)\s+(.+)$/
const filler = new Set('el la los las un una mi mis de del lo para en con por ya mas tarea tareas hacer terminar'.split(' '))
const terms = text => (fold(text).match(/[a-z0-9]+/g) ?? []).filter(w => !filler.has(w))

export function informesProgreso(message) {
  const text = fold(message)
  const reports = []
  for (const clause of text.split(/[,;.!?\n]+|\s+y\s+(?=(?:ya|me|he|tambien|termine|acabe|complete|hice|avance)\b)/)) {
    const phrase = clause.trim()
    const subject = past.exec(phrase)?.[1]
    if (!subject || /\b(?:no|quizas|creo|si puedo)\b/.test(phrase)) continue
    if (phrase.includes('quitarme ') && !phrase.includes('hice fue quitarme ')) continue
    const count = units.exec(subject)
    const topic = count ? subject.replace(count[0], '').replace(/\b(?:dibujos?|paginas?)\b/g,'') : subject
    reports.push({subject, words:terms(topic), count:count ? valor(count[1]) : null,
      partial:/\b(?:avanzado|avance)\b/.test(phrase)})
  }
  return reports
}

// Only direct assertions can change Tasks without the preview confirmation step.
export function progresoDirecto(message) {
  const text = fold(message)
  if (/[¿?]|\b(?:comida|entreno|strava|calorias|receta|notas?|drive|calendario|si|quizas|creo)\b/.test(text)) return null
  if (/\b(?:(?:re)?planific|(?:re)?organiz|reprogram|repart|(?:re)?distribu|actualiz|actualic|anad|crea|muev|borr|elimin)\w*\b/.test(text)) return null
  const reports = informesProgreso(text)
  return reports.length ? reports : null
}

export function bloqueUnidades(task) {
  const source = task.title.trim().normalize('NFC')
  const match = units.exec(fold(source))
  if (!match) return null
  const count = valor(match[1])
  if (!Number.isSafeInteger(count) || count < 1) return null
  const minutes = task.estimated_minutes_per_unit
  const perUnit = minutes ? Math.max(1,Math.round(minutes / count)) : 40
  const title = n => {
    const word = match[2].replace(/s$/,'').replace('pagina','página').replace('lamina','lámina')
    return source.slice(0,match.index) + n + ' ' + word + (n === 1 ? '' : 's') +
      source.slice(match.index+match[0].length)
  }
  const topic = fold(source).replace(units,'').replace(/\brestantes?\b/g,'').replace(/\(\d+\/\d+\)$/,'')
  return {count,perUnit,title,topic:terms(topic).join(' ')}
}

export function resolverProgreso(reports,tasks) {
  const toUpdate = [], toComplete = [], questions = []
  const pending = tasks.filter(t => t.status === 'pending' && t.google_task_id)
  const touched = new Set()
  for (const report of reports) {
    const {words,count,subject} = report
    const exact = pending.filter(t => fold(t.title) === subject)
    let matches = exact.length ? exact : pending.filter(task => {
      const title = fold(task.title).match(/[a-z0-9]+/g) ?? []
      return words.length && words.every(w => title.includes(w))
    })
    if (count != null) matches = matches.filter(t => bloqueUnidades(t))
    const unclear = () => questions.push('¿Puedes concretar el título y el avance de «' + subject + '»?')
    if (!matches.length || matches.some(t => touched.has(t.id))) { unclear(); continue }
    if (count === null) {
      if (report.partial || matches.length !== 1) { unclear(); continue }
      toComplete.push(matches[0])
      touched.add(matches[0].id)
      continue
    }
    // Never mix unrelated lists, topics or deadlines, even when the quantities add up.
    const groups = new Set(matches.map(t => [t.lista,t.due_date,bloqueUnidades(t).topic].join('|')))
    if (groups.size !== 1 || !Number.isSafeInteger(count) || count < 1) { unclear(); continue }
    matches.sort((a,b) => (a.preferred_date || '9999').localeCompare(b.preferred_date || '9999') ||
      (a.start || '').localeCompare(b.start || ''))
    let left = count
    for (const task of matches) {
      if (!left) break
      const block = bloqueUnidades(task)
      const remaining = block.count - left
      touched.add(task.id)
      if (remaining <= 0) toComplete.push(task)
      else {
        const minutes = remaining * block.perUnit
        const updated = {...task,previousTitle:task.title,title:block.title(remaining),
          estimated_minutes_per_unit:minutes,estimated:true}
        if (task.start) updated.end = new Date(Date.parse(task.start) + minutes*60000).toISOString()
        toUpdate.push(updated)
      }
      left = Math.max(0,-remaining)
    }
    if (left) unclear()
  }
  // An ambiguous report must not partially apply the other clauses.
  return questions.length ? {questions,toUpdate:[],toComplete:[]} : {questions,toUpdate,toComplete}
}
