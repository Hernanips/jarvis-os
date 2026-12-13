import { planTasks } from './planner.js'
import { pideRedistribucion } from './planningIntent.js'
import { bloqueUnidades, informesProgreso, numero, resolverProgreso, valor } from './taskProgress.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const madrid = instant => new Date(instant).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
const shift = (day,n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0,10)
const weekdays = ['domingo','lunes','martes','miercoles','jueves','viernes','sabado']
const unitsToday = new RegExp('\\bhoy\\b[^.!?]{0,80}?\\b' + numero + ' (?:mas|dibujos?|paginas?)\\b')
const weekday = '(' + weekdays.join('|') + ')'
const drawingCount = numero + '(?: o ' + numero + ')? (?:dibujos?|paginas?)\\b'
const unitsLater = new RegExp('\\b' + weekday + '\\b[^.!?]{0,80}?\\b' + drawingCount)
const unitsBeforeDay = new RegExp('\\b' + drawingCount + ' para (?:el )?' + weekday + '\\b')
const missedCount = new RegExp('\\bayer no pude (?:hacer|terminar|acabar) ' + numero + '\\b')
const sketch = task => /\bsketchbook\b/i.test(task.title)
const te = task => /\bte\b/.test(fold(task.title)) && /\b(?:dibujo|diseno)\b/.test(fold(task.title))
const academic = task => !task.lista_nombre || /^(?:upv|universidad|clases?|academico)$/.test(fold(task.lista_nombre))

// Use dates as preferences for pages. A class, a busy afternoon or a full day can
// shift a page to another gap, but never beyond its deadline.
function distribuirPaginas(rows, text, today, progress, input) {
  const later = unitsLater.exec(text)
  const before = unitsBeforeDay.exec(text)
  const name = later?.[1] ?? before?.[3]
  const requestedDay = name && shift(today,(weekdays.indexOf(name)-new Date(today).getUTCDay()+7)%7)
  const deadline = rows.find(t => t.due_date)?.due_date ?? requestedDay
  const last = requestedDay && (!deadline || requestedDay <= deadline) ? requestedDay : null
  let todayCount = valor(unitsToday.exec(text)?.[1]) || 0
  let lastCount = last ? valor(later?.[3] ?? later?.[2] ?? before[2] ?? before[1]) : 0
  const middle = []
  for (let i = todayCount ? 1 : 0; i < 21; i++) {
    const day = shift(today,i)
    if (day >= (last || deadline || input.config.endDate || shift(today,7))) break
    if (!input.config.excludedWeekdays?.includes(new Date(day).getUTCDay())) middle.push(day)
  }
  const touched = new Set([...progress.toUpdate,...progress.toComplete].map(t => bloqueUnidades(t)?.topic))
  // "Dos más" continues the reported subject, not a different kind of drawing.
  const ordered = rows.toSorted((a,b) => Number(touched.has(bloqueUnidades(b).topic))-Number(touched.has(bloqueUnidades(a).topic)) ||
    (a.preferred_date || '').localeCompare(b.preferred_date || ''))
  const groups = new Map(), pages = []
  for (const row of ordered) {
    const block = bloqueUnidades(row)
    const key = block.topic
    if (!groups.has(key)) groups.set(key,{rows:[],slots:[],block})
    groups.get(key).rows.push(row)
  }
  let nextDay = 0
  const ids = new Set(rows.map(t => t.id))
  for (const group of groups.values()) {
    // Reserve the requested edge days, then spread the remainder in balanced batches.
    const count = group.rows.reduce((n,t) => n + bloqueUnidades(t).count,0)
    const first = Math.min(count,todayCount)
    const final = Math.min(count-first,lastCount)
    todayCount -= first
    lastCount -= final
    const rest = count-first-final
    const row = group.rows[0]
    function batch(quantity,day) {
      if (!quantity) return
      const page = {id:'pages:'+pages.length, title:group.block.title(1),quantity,packUnits:true,lista:row.lista_nombre,
        estimated_minutes_per_unit:group.block.perUnit,estimated:true,priority:row.priority,
        preferred_date:day ?? today,due_date:deadline,dependencies:row.dependencies.filter(id => !ids.has(id))}
      pages.push({page,group})
    }
    batch(first,today)
    const days = Math.min(middle.length,Math.max(groups.size === 1 ? 2 : 1,Math.ceil(rest/5))) || 1
    let remaining = rest
    for (let i=0; i<days && remaining; i++) {
      const count = Math.ceil(remaining/(days-i))
      batch(count,middle.length ? middle[nextDay++ % middle.length] : today)
      remaining -= count
    }
    batch(final,last)
  }
  const classDay = last && text.includes(name + ' en clase') ? last : null
  return {groups,pages,classDay}
}

// Collapse adjacent pages into a single actionable block. Reuse one real ID per
// block before creating any extra session. Don't close a task just to consolidate it.
function compactarPaginas(diff, distribution) {
  const lookup = new Map(distribution.pages.map(({page,group}) => [page.id,group]))
  diff.toCreate = diff.toCreate.filter(task => {
    const group = lookup.get(task.source_id)
    if (!group) return true
    group.slots.push(task)
    return false
  })
  for (const {rows,slots,block} of distribution.groups.values()) {
    const batches = []
    slots.sort((a,b) => a.start.localeCompare(b.start))
    for (const [i,slot] of slots.entries()) {
      const previous = batches.at(-1)
      if (previous?.end === slot.start && slots.length-i > rows.length-batches.length) {
        previous.end = slot.end
        previous.count++
      } else batches.push({id:slot.id,start:slot.start,end:slot.end,due_date:slot.due_date,count:1})
    }
    for (const [i,{id,start,end,count,due_date}] of batches.entries()) {
      const original = rows[i]
      const label = block.title(count).replace(/\s+restantes?\b/i,'').replace(/\s*\(\d+\/\d+\)$/,'')
      const title = batches.length > 1 ? label + ' (' + (i+1) + '/' + batches.length + ')' : label
      const day = madrid(start)
      const scheduled = {title,start,end,preferred_date:day,due_date,
        estimated_minutes_per_unit:block.perUnit*count,estimated:true}
      if (day === distribution.classDay) scheduled.preferInClass = true
      if (original) {
        diff.toUpdate.push({...original,...scheduled,previousTitle:original.previousTitle ?? original.title})
      } else {
        const {lista_nombre,asignatura,priority} = rows[0]
        diff.toCreate.push({...scheduled,id:'split-'+id,quantity:1,
          lista:lista_nombre,asignatura,priority,dependencies:[]})
      }
    }
  }
}

export function planificarCambios(input,message) {
  const text = fold(message)
  const today = madrid(input.now)
  const scoped = /\b(?:clase|upv|universidad|uni)\b/.test(text)
  const pending = input.existingTasks.filter(t => t.status === 'pending' && t.google_task_id && (!scoped || academic(t)))
  const progress = resolverProgreso(informesProgreso(message),pending)
  const questions = [...input.dudas_criticas,...progress.questions]
  const completed = new Set(progress.toComplete.map(t => t.id))
  const updates = new Map(progress.toUpdate.map(t => [t.id,t]))
  const open = pending.filter(t => !completed.has(t.id)).map(t => updates.get(t.id) ?? t)
  const mass = pideRedistribucion(message)
  const sketchRows = open.filter(sketch)
  const redistribute = sketchRows.length && /\bsketchbook\b/.test(text) &&
    (mass || /\b(?:repart|distribu|reorganiz|replanific)\w*\b/.test(text))
  const ids = new Set(input.replanTaskIds)
  const dates = {...input.replanDates}
  let items = input.newItems
  const forced = new Map()
  if (mass && scoped) {
    // Keep unrelated valid appointments in place, even if the model moved the whole list to today.
    const spoken = new Set(text.match(/[a-z0-9]+/g))
    for (const id of ids) {
      const task = open.find(t => t.id === id)
      if (!task || (redistribute && !fold(task.title).split(/\W+/).some(w => w.length > 3 && spoken.has(w)))) ids.delete(id)
    }
    const missed = missedCount.exec(text)
    if (missed && /\bhoy\b/.test(text)) {
      const overdue = open.filter(t => t.preferred_date === shift(today,-1))
      if (overdue.length !== valor(missed[1])) questions.push('¿Qué tareas de ayer quieres recuperar hoy?')
      else for (const task of overdue) {
        forced.set(task.id,{...task,work_date:today,preferred_date:today})
        dates[task.id] = today
      }
    }
    if (/\bel te?\b/.test(text)) {
      const matches = open.filter(te)
      if (matches.length === 1) {
        const [task] = matches
        const title = /\bbocetos?\b/.test(text) && !/\bbocetos?\b/i.test(task.title) ?
          task.title + ' · empezar por los bocetos' : task.title
        forced.set(task.id,{...task,title,preferred_date:today})
        delete dates[task.id]
      } else if (matches.length) questions.push('¿A qué TE de Dibujo te refieres?')
    }
    // A request to redistribute the current inventory is not permission to add subjects.
    if (!/\b(?:anade|agrega|crea|incluye|nuev[ao])\b/.test(text)) items = []
  }
  for (const id of forced.keys()) ids.add(id)
  let distribution
  const replaced = new Set()
  if (redistribute) {
    items = items.filter(t => !sketch(t))
    const deadlines = new Set(sketchRows.map(t => t.due_date).filter(Boolean))
    const invalid = sketchRows.some(t => !bloqueUnidades(t) || bloqueUnidades(t).count > 100)
    if (invalid || deadlines.size > 1 || new Set(sketchRows.map(t => t.lista)).size > 1) {
      questions.push('¿Qué bloques del Sketchbook quieres repartir y cuántas páginas quedan en cada uno?')
    } else {
      distribution = distribuirPaginas(sketchRows,text,today,progress,input)
      items = [...items,...distribution.pages.map(p => p.page)]
      for (const task of sketchRows) replaced.add(task.id)
    }
  }
  if (questions.length) return {...planTasks({...input,dudas_criticas:questions}),toUpdate:[],toComplete:[]}

  const existingTasks = input.existingTasks.filter(t => !replaced.has(t.id)).map(t => {
    if (completed.has(t.id)) return {...t,status:'completed'}
    const target = forced.get(t.id)
    if (!target) return updates.get(t.id) ?? t
    // Release the old appointment and model-inferred hours before finding a fresh gap.
    const {start,end,work_start,work_end,...task} = target
    return {...task,estimated_minutes_per_unit:task.estimated_minutes_per_unit ?? 60}
  })
  const diff = planTasks({...input,existingTasks,newItems:items,replanDates:dates,replanTaskIds:[...ids]})
  diff.toComplete = progress.toComplete
  diff.toUpdate = []
  diff.unchanged = diff.unchanged.filter(t => {
    if (updates.has(t.id)) diff.toUpdate.push(t)
    return !completed.has(t.id) && !updates.has(t.id)
  })
  diff.toMove = diff.toMove.filter(t => {
    const original = input.existingTasks.find(row => row.id === t.id)
    if (t.title === original.title) return true
    diff.toUpdate.push({...t,previousTitle:original.title})
    return false
  })
  if (distribution) compactarPaginas(diff,distribution)
  for (const key of ['toCreate','toMove','toUpdate','toComplete','unchanged']) diff.summary[key] = diff[key].length
  return diff
}
