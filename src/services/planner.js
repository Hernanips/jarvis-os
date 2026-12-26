// All interval endpoints are exclusive at the end. Internal times are epoch minutes.
const MINUTE = 60_000
const DAY = 1440
const MAX_SESSION = 180, MIN_SESSION = 90
const madrid = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const iso = minute => new Date(minute * MINUTE).toISOString()
const local = minute => madrid.format(new Date(minute * MINUTE))
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0

function instant(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError('Se requiere una fecha ISO con zona horaria')
  }
  return Date.parse(value) / MINUTE
}

function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new RangeError('Fecha inválida')
  return value
}

function shift(day, days) {
  return iso(Date.parse(day) / MINUTE + days * DAY).slice(0, 10)
}

function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Cantidad fuera de rango')
  return value
}

function clock(value) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new RangeError('Hora inválida')
  return value
}

// For repeated wall times choose the first opening and the last closing.
function boundary(day, time, closing) {
  const wall = Date.parse(day + 'T' + time + ':00Z') / MINUTE
  const candidates = [wall - 120, wall - 60].filter(t => local(t) === day + ' ' + time)
  if (candidates.length) return closing ? candidates.at(-1) : candidates[0]
  // Spring clock change skips the 02:00 hour in Madrid.
  return Date.parse(day + 'T01:00:00Z') / MINUTE
}

function cut(slots, start, end) {
  return slots.flatMap(([a, b]) => {
    if (b <= start || a >= end) return [[a, b]]
    const remaining = []
    if (a < start) remaining.push([a, start])
    if (b > end) remaining.push([end, b])
    return remaining
  })
}

function interval(block) {
  const start = instant(block.start), end = instant(block.end)
  if (end <= start) throw new RangeError('Intervalo vacío o invertido')
  return [start, end]
}

// Allocate minutes only after looking at real gaps and the remaining daily quota.
// Prefer 90–180 minute sessions; shorter gaps are a last resort before reporting a deficit.
function fitSessions(available, minutes, dailyLimit, job) {
  const slots = []
  for (const {d,slots:gaps} of available) {
    let quota = Math.max(0,dailyLimit - d.used), allocated = 0
    // When the daily quota binds, spend it on useful continuous gaps first.
    for (const [a,b] of gaps.toSorted((x,y) => Math.min(MAX_SESSION,y[1]-y[0]) - Math.min(MAX_SESSION,x[1]-x[0]) || x[0]-y[0])) {
      let spare = Math.min(b-a,quota)
      const gap = {d,start:a}
      quota -= spare
      while (spare > 0) {
        const capacity = Math.min(spare,MAX_SESSION)
        slots.push({d,start:a,gap,capacity,load:d.used+allocated})
        spare -= capacity
        allocated += capacity
      }
    }
  }
  slots.sort((a,b) => Number(a.d.day > job.target) - Number(b.d.day > job.target) ||
    Number(a.d.day === job.deadline) - Number(b.d.day === job.deadline) ||
    Number(b.d.day === job.row.preferred_date) - Number(a.d.day === job.row.preferred_date) ||
    a.load-b.load || a.start-b.start)
  // Select enough slots before assigning durations, so an uneven last slot can still fit.
  function select(candidates) {
    let capacity = 0
    const chosen = []
    for (const slot of candidates) {
      chosen.push(slot)
      capacity += slot.capacity
      if (capacity >= minutes) return chosen
    }
    return []
  }
  const earlier = slots.filter(s => s.d.day < job.deadline)
  const candidates = earlier.reduce((n,s) => n+s.capacity,0) >= minutes ? earlier : slots
  let chosen = select(candidates.filter(s => s.capacity >= MIN_SESSION))
  if (!chosen.length || chosen.length*MIN_SESSION > minutes) {
    chosen = select(candidates.toSorted((a,b) => b.capacity-a.capacity))
  }
  let remaining = minutes
  let capacity = chosen.reduce((sum,s) => sum+s.capacity,0)
  const minimum = chosen.length*MIN_SESSION <= minutes ? MIN_SESSION : 1
  const byGap = new Map()
  chosen.forEach((s,i) => {
    capacity -= s.capacity
    const duration = Math.min(s.capacity,Math.max(minimum,remaining-capacity,Math.ceil(remaining/(chosen.length-i))))
    remaining -= duration
    byGap.set(s.gap,(byGap.get(s.gap) ?? 0)+duration)
  })
  const sessions = []
  for (const [gap,total] of byGap) {
    let start = gap.start, left = total
    while (left > 0) {
      const duration = Math.ceil(left / Math.ceil(left/MAX_SESSION))
      sessions.push({d:gap.d,start,end:start+duration})
      start += duration
      left -= duration
    }
  }
  return sessions.sort((a,b) => a.start-b.start)
}

const ranks = { high: 3, medium: 2, low: 1 }
function rank(priority = 'medium') {
  if (Number.isFinite(priority)) return priority
  if (!Object.hasOwn(ranks, priority)) throw new TypeError('Prioridad desconocida')
  return ranks[priority]
}

/**
 * Pure preview. now and busyBlocks/existingTasks start/end use ISO with offset.
 * due_date is inclusive. preferred_date is soft; work_date and local work_start/end are mandatory.
 * Supply stable item IDs for cross-item dependencies. Anonymous items use
 * their input position as a preview ID. A group dependency requires all units.
 * busyBlocks are external commitments, excluding the tasks being planned.
 * Only pending tasks named in replanTaskIds with a known duration may move.
 * A task already in progress stays in place. Completed dependencies are satisfied.
 * Defaults: 09:00–21:00, cutoff 21:00, seven days or through the last supplied date.
 */
export function planTasks({now, busyBlocks = [], existingTasks = [], newItems = [], replanTaskIds = [],
  dudas_criticas = [], config = {}, replanDates = {}}) {
  const diff = {toCreate: [], toMove: [], unchanged: [], conflicts: [], questions: [...dudas_criticas]}
  function finish() {
    return {...diff, summary: Object.fromEntries(Object.entries(diff).map(([key, rows]) => [key, rows.length]))}
  }
  if (diff.questions.length) {
    diff.unchanged.push(...existingTasks)
    return finish()
  }
  const current = instant(now)
  const today = local(current).slice(0, 10)
  const opening = clock(config.dayStart ?? '09:00'), closing = clock(config.dayEnd ?? '21:00')
  if (opening >= closing) throw new RangeError('La ventana diaria debe abrir y cerrar el mismo día')
  const late = local(current).slice(-5) >= clock(config.cutoff ?? '21:00')
  const excludedWeekdays = new Set(config.excludedWeekdays ?? [])
  const weeklyBusy = config.weeklyBusy ?? []
  const dailyLimit = integer(config.maxDailyMinutes ?? DAY, 1)
  const lead = integer(config.leadDays ?? 2, 1, 3)
  const large = integer(config.largeTaskMinutes ?? 120, 1)
  const ids = new Set()
  const selected = new Set(replanTaskIds), preservedBlocks = []
  const groups = new Map(), scheduledUnits = new Map(), done = new Map(), jobs = []
  const series = new Map(), numberedSources = new Set()
  let last = shift(today, 6)
  function register(id) {
    if (typeof id !== 'string' || !id || ids.has(id)) throw new TypeError('ID vacío o duplicado')
    ids.add(id)
  }
  function job(row, id, duration, existing, big, unit = 0, flexible = false) {
    if (row.due_date) last = [last, date(row.due_date)].sort().at(-1)
    if (row.preferred_date) last = [last, date(row.preferred_date)].sort().at(-1)
    if (row.work_date) last = [last,date(row.work_date)].sort().at(-1)
    if (existing && row.start) last = [last, local(instant(row.start)).slice(0, 10)].sort().at(-1)
    jobs.push({row, id, duration: integer(duration, 1), existing, big, unit, flexible, priority: rank(row.priority)})
  }
  for (const row of existingTasks) {
    register(row.id)
    if (row.status === 'completed') {
      done.set(row.id, -Infinity)
      diff.unchanged.push(row)
      continue
    }
    if (row.status !== 'pending') throw new TypeError('Estado desconocido')
    const minutes = row.estimated_minutes_per_unit ?? (row.start && row.end && (instant(row.end) - instant(row.start)))
    if (!selected.has(row.id) || !minutes) {
      diff.unchanged.push(row)
      if (row.start && row.end) {
        const block = interval(row)
        preservedBlocks.push(block)
        if (block[1] > current) done.set(row.id, block[1])
      }
      continue
    }
    const requestedDay = Object.hasOwn(replanDates,row.id) ? date(replanDates[row.id]) : null
    job(requestedDay ? {...row,preferred_date:requestedDay} : row, row.id, minutes, true, minutes >= large)
  }
  const sourceIds = new Set(newItems.map(item => item.id).filter(id => id != null))
  for (const [index, item] of newItems.entries()) {
    let sourceId = item.id
    if (sourceId == null) {
      sourceId = 'item-' + (index + 1)
      while (ids.has(sourceId) || sourceIds.has(sourceId)) sourceId += '-'
    }
    register(sourceId)
    const block = /^(.+?)[\s:·–—-]+bloque\s+(\d+)\b/iu.exec(item.title ?? '')
    if (block) {
      const key = JSON.stringify([item.lista ?? '',block[1].trim().normalize('NFC').toLocaleLowerCase('es')])
      if (!series.has(key)) series.set(key,[])
      series.get(key).push({number:Number(block[2]),sourceId})
    }
    const quantity = integer(item.quantity, 1), minutes = integer(item.estimated_minutes_per_unit, 1)
    const flexible = quantity === 1 && minutes > MAX_SESSION && !item.fixedSlot && item.splittable !== false &&
      (item.splittable === true || !(item.work_date && (item.work_start || item.work_end)))
    const units = []
    for (let unit = 1; unit <= quantity; unit++) {
      const id = sourceId + '/' + unit
      register(id)
      units.push(id)
      const row = {...item, id, source_id: sourceId, quantity: 1, unit: unit + '/' + quantity, status: 'pending'}
      job(row, id, minutes, false, !item.packUnits && minutes * quantity >= large, unit, flexible)
    }
    groups.set(sourceId, units)
    scheduledUnits.set(sourceId, [])
  }
  if (config.endDate) last = date(config.endDate)
  const occupied = busyBlocks.map(interval)
  const days = []
  for (let day = today; day <= last; day = shift(day, 1)) {
    const weekday = new Date(day + 'T00:00:00Z').getUTCDay()
    const start = Math.max(Math.ceil(current), boundary(day, opening, false))
    const end = boundary(day, closing, true)
    let slots = start < end ? [[start, end]] : []
    for (const [a, b] of preservedBlocks) slots = cut(slots, Math.floor(a), Math.ceil(b))
    const used = Math.max(0, end - start) - slots.reduce((sum,[a,b]) => sum + b - a, 0)
    for (const [a, b] of occupied) slots = cut(slots, Math.floor(a), Math.ceil(b))
    const classes = []
    const noClass = config.classBreaks?.some(({from,until}) => from <= day && day < until)
    for (const block of weeklyBusy) {
      if (block.weekday !== weekday) continue
      const interval = [boundary(day,clock(block.start),false), boundary(day,clock(block.end),true)]
      if (config.classHours?.includes([weekday,block.start,block.end].join('/'))) {
        if (!noClass) classes.push(interval)
      } else slots = cut(slots,...interval)
    }
    const dedicated = (config.dedicated ?? []).filter(block => block.day === day).map(block => ({
      sources:block.sources, start:boundary(day,clock(block.start),false), end:boundary(day,clock(block.end),true),
    }))
    days.push({day, slots, used, dedicated, classes, excluded:excludedWeekdays.has(weekday)})
  }
  const predecessor = new Map()
  for (const seriesBlocks of series.values()) {
    // Repeated numbers do not identify a unique series. Keep its explicit dependencies.
    if (new Set(seriesBlocks.map(b => b.number)).size !== seriesBlocks.length) continue
    seriesBlocks.sort((a,b) => a.number-b.number)
    if (seriesBlocks.length > 1) for (const block of seriesBlocks) numberedSources.add(block.sourceId)
    for (let i=1; i<seriesBlocks.length; i++) predecessor.set(seriesBlocks[i].sourceId,seriesBlocks[i-1].sourceId)
  }
  for (const j of jobs) {
    const previous = predecessor.get(j.row.source_id)
    if (previous) j.row.dependencies = [...new Set([...(j.row.dependencies ?? []),previous])]
    j.deps = (j.row.dependencies ?? []).flatMap(id => groups.get(id) ?? [id])
    j.deadline = j.row.due_date ?? last
    j.target = j.big && j.row.due_date ? shift(j.deadline, -lead) : j.deadline
  }
  function reserve(d, start, end, j) {
    d.slots = cut(d.slots, start, end)
    d.used += end - start
    done.set(j.id, end)
  }
  function allowsDay(j, d) {
    if (j.row.work_date) return j.row.work_date === d.day
    if (j.existing && Object.hasOwn(replanDates,j.id) && d.day !== replanDates[j.id]) return false
    return !d.excluded || (j.row.allowExcludedDay === true && j.row.preferred_date === d.day)
  }
  function workSlots(j,d,after = -Infinity) {
    const start = j.row.work_start ? boundary(d.day,clock(j.row.work_start),false) : -Infinity
    const end = j.row.work_end ? boundary(d.day,clock(j.row.work_end),true) : Infinity
    let slots = d.slots, explicit = false
    for (const block of d.dedicated) {
      if (!block.sources.includes(j.row.source_id ?? j.id)) slots = cut(slots,block.start,block.end)
      else explicit = true
    }
    const within = slots.map(([a,b]) => [Math.max(a,start,after),Math.min(b,end)]).filter(([a,b]) => a < b)
    if (!d.classes.length) return within
    slots = within
    for (const interval of d.classes) slots = cut(slots,...interval)
    // Solo «quiero reservar esta franja para X» puede prevalecer sobre el
    // horario de clase inferido. Se avisa antes de aplicar la propuesta.
    return explicit && !slots.some(([a,b]) => b-a >= j.duration) ? within : slots
  }
  function recordNewUnit(row) {
    // Units of an item are interchangeable when allocating time. Insert each
    // slot chronologically so existing unit IDs can only move earlier.
    const units = scheduledUnits.get(row.source_id)
    let {start, end} = row
    for (const unit of units) {
      if (unit.start <= start) continue
      const previous = {start: unit.start, end: unit.end}
      unit.start = start
      unit.end = end
      done.set(unit.id, instant(end))
      start = previous.start
      end = previous.end
    }
    row.start = start
    row.end = end
    done.set(row.id, instant(end))
    units.push(row)
    diff.toCreate.push(row)
  }
  // Keep valid appointments before distributing unscheduled work.
  const fixed = jobs.filter(j => j.existing && (j.row.start || j.row.end))
  fixed.sort((a, b) => instant(a.row.start) - instant(b.row.start) || compare(a.id, b.id))
  for (const j of fixed) {
    const [a, b] = interval(j.row)
    if (Object.hasOwn(replanDates,j.id) && local(a).slice(0,10) !== j.row.preferred_date) continue
    const d = days.find(d => d.day === local(Math.max(a, current)).slice(0, 10))
    if (a <= current && current < b) {
      for (const day of days) {
        const from = Math.max(Math.floor(a), boundary(day.day, opening, false), Math.ceil(current))
        const until = Math.min(Math.ceil(b), boundary(day.day, closing, true))
        if (from < until) reserve(day, from, until, j)
      }
      done.set(j.id, b)
    } else if (d && allowsDay(j,d) && d.day <= j.deadline && d.used + j.duration <= dailyLimit &&
        b - a === j.duration && j.deps.every(id => done.has(id) && done.get(id) <= a) &&
        workSlots(j,d).some(([l, r]) => l <= a && b <= r)) {
      reserve(d, a, b, j)
    } else continue
    diff.unchanged.push(j.row)
  }
  const pending = jobs.filter(j => !done.has(j.id))
  function options(j) {
    const after = j.deps.reduce((t, id) => Math.max(t, done.get(id) ?? Infinity), -Infinity)
    return days.filter(d => allowsDay(j,d) && d.day <= j.deadline && !(late && d.day === today)).map(d => ({
      d, slots: workSlots(j,d,Math.ceil(after)),
    }))
  }
  const missed = []
  const completionIds = new Map()
  while (pending.length) {
    const ready = pending.filter(j => j.deps.every(id => done.has(id))).map(j => {
      const available = options(j)
      const choices = available.filter(({d}) => d.used + j.duration <= dailyLimit)
        .flatMap(({d, slots}) => slots.filter(([a, b]) => b - a >= j.duration).map(([a,b]) => ({d, a, room:b-a})))
      return {j, choices, available}
    })
    if (!ready.length) {
      for (const j of pending) diff.conflicts.push({id: j.id, reason: 'dependency', dependencies: j.deps.filter(id => !done.has(id))})
      break
    }
    ready.sort((a, b) => compare(a.j.row.work_date ?? a.j.deadline,b.j.row.work_date ?? b.j.deadline) ||
      Number(Boolean(b.j.row.work_date)) - Number(Boolean(a.j.row.work_date)) || b.j.priority - a.j.priority ||
      Number(a.j.flexible) - Number(b.j.flexible) || a.choices.length - b.choices.length || b.j.duration - a.j.duration ||
      compare(a.j.row.source_id ?? a.j.id, b.j.row.source_id ?? b.j.id) || a.j.unit - b.j.unit)
    const {j, choices, available} = ready[0]
    pending.splice(pending.indexOf(j), 1)
    // Preserve sessions already divided by the extractor when they fit as proposed.
    const alreadyDivided = numberedSources.has(j.row.source_id) || /\(bloque \d+\/(?:[2-9]|\d{2,})\)$/i.test(j.row.title ?? '')
    if (j.flexible && (!alreadyDivided || !choices.length)) {
      const sessions = fitSessions(available,j.duration,dailyLimit,j)
      if (!sessions.length) { missed.push(j); continue }
      let previous
      for (const [index,{d,start,end}] of sessions.entries()) {
        const id = j.row.source_id + '/' + (index+1)
        if (index) register(id)
        d.slots = cut(d.slots,start,end)
        d.used += end-start
        diff.toCreate.push({...j.row,id,unit:(index+1)+'/'+sessions.length,estimated_minutes_per_unit:end-start,
          dependencies:previous ? [previous] : j.row.dependencies ?? [],start:iso(start),end:iso(end)})
        previous = id
      }
      done.set(j.id,sessions.at(-1).end)
      completionIds.set(j.id,previous)
      completionIds.set(j.row.source_id,previous)
      continue
    }
    if (j.row.packUnits) {
      // Keep related units together where possible, but accept isolated gaps before
      // reporting a deficit. Overflow belongs on intermediate days before the deadline.
      const previous = scheduledUnits.get(j.row.source_id).at(-1)
      const remaining = (groups.get(j.row.source_id).length-j.unit+1)*j.duration
      const cost = ({d,a,room}) => {
        const day = d.day === j.row.preferred_date ? 0 : d.day === j.deadline ? 3 : d.day === today ? 2 : 1
        const gap = previous?.end === iso(a) ? 0 : room >= remaining ? 1 : 2
        return day*3 + gap
      }
      choices.sort((x,y) => cost(x)-cost(y) || x.d.used-y.d.used || x.a-y.a)
    } else {
      choices.sort((x, y) => Number(x.d.day > j.target) - Number(y.d.day > j.target) ||
        Number(y.d.day === j.row.preferred_date) - Number(x.d.day === j.row.preferred_date) ||
        x.d.used - y.d.used || x.a - y.a)
    }
    if (!choices.length) {
      missed.push(j)
      continue
    }
    const {d, a} = choices[0], b = a + j.duration
    reserve(d, a, b, j)
    const row = {...j.row, start: iso(a), end: iso(b)}
    if (j.existing) diff.toMove.push(row)
    else recordNewUnit(row)
  }
  // Account for residual capacity once across all rejected units. Fragmented
  // minutes count toward capacity but cannot be used for an indivisible block.
  for (const j of missed) {
    let missing = j.duration
    for (const {d, slots} of options(j)) {
      for (const [a, b] of slots) {
        const n = Math.min(b - a, dailyLimit - d.used, missing)
        if (n <= 0) continue
        d.slots = cut(d.slots, a, a + n)
        d.used += n
        missing -= n
      }
    }
    diff.conflicts.push({id: j.id, reason: missing ? 'capacity' : 'fragmentation',
      requiredMinutes: j.duration, missingMinutes: missing, missingHours: missing / 60})
  }
  // An external reference to the original single unit waits for the entire job.
  const titles = new Map(jobs.map(j => [j.id,j.row.title ?? j.row.titulo]))
  const classes = days.flatMap(d => d.classes)
  for (const row of [...diff.toCreate,...diff.toMove]) {
    if (classes.length) {
      const start = instant(row.start), end = instant(row.end)
      if (classes.some(([a,b]) => start < b && end > a)) row.classWarning = true
    }
    if (row.dependencies?.length) row.dependencies = row.dependencies.map(id =>
      id === row.source_id+'/1' ? id : completionIds.get(id) ?? id)
  }
  for (const conflict of diff.conflicts) {
    const title = titles.get(conflict.id)
    if (title) conflict.title = title
  }
  return finish()
}
