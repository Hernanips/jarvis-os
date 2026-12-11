// All interval endpoints are exclusive at the end. Internal times are epoch minutes.
const MINUTE = 60_000
const DAY = 1440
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
  const series = new Map()
  let last = shift(today, 6)
  function register(id) {
    if (typeof id !== 'string' || !id || ids.has(id)) throw new TypeError('ID vacío o duplicado')
    ids.add(id)
  }
  function job(row, id, duration, existing, big, unit = 0) {
    if (row.due_date) last = [last, date(row.due_date)].sort().at(-1)
    if (row.preferred_date) last = [last, date(row.preferred_date)].sort().at(-1)
    if (row.work_date) last = [last,date(row.work_date)].sort().at(-1)
    if (existing && row.start) last = [last, local(instant(row.start)).slice(0, 10)].sort().at(-1)
    jobs.push({row, id, duration: integer(duration, 1), existing, big, unit, priority: rank(row.priority)})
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
    const units = []
    for (let unit = 1; unit <= quantity; unit++) {
      const id = sourceId + '/' + unit
      register(id)
      units.push(id)
      const row = {...item, id, source_id: sourceId, quantity: 1, unit: unit + '/' + quantity, status: 'pending'}
      job(row, id, minutes, false, minutes * quantity >= large, unit)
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
    for (const block of weeklyBusy) {
      if (block.weekday === weekday) slots = cut(slots,
        boundary(day,clock(block.start),false), boundary(day,clock(block.end),true))
    }
    days.push({day, slots, used, excluded:excludedWeekdays.has(weekday)})
  }
  const predecessor = new Map()
  for (const seriesBlocks of series.values()) {
    // Repeated numbers do not identify a unique series. Keep its explicit dependencies.
    if (new Set(seriesBlocks.map(b => b.number)).size !== seriesBlocks.length) continue
    seriesBlocks.sort((a,b) => a.number-b.number)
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
    return d.slots.map(([a,b]) => [Math.max(a,start,after),Math.min(b,end)]).filter(([a,b]) => a < b)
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
  while (pending.length) {
    const ready = pending.filter(j => j.deps.every(id => done.has(id))).map(j => {
      const choices = options(j).filter(({d}) => d.used + j.duration <= dailyLimit)
        .flatMap(({d, slots}) => slots.filter(([a, b]) => b - a >= j.duration).map(([a]) => ({d, a})))
      return {j, choices}
    })
    if (!ready.length) {
      for (const j of pending) diff.conflicts.push({id: j.id, reason: 'dependency', dependencies: j.deps.filter(id => !done.has(id))})
      break
    }
    ready.sort((a, b) => compare(a.j.row.work_date ?? a.j.deadline,b.j.row.work_date ?? b.j.deadline) ||
      Number(Boolean(b.j.row.work_date)) - Number(Boolean(a.j.row.work_date)) || b.j.priority - a.j.priority ||
      a.choices.length - b.choices.length || b.j.duration - a.j.duration ||
      compare(a.j.row.source_id ?? a.j.id, b.j.row.source_id ?? b.j.id) || a.j.unit - b.j.unit)
    const {j, choices} = ready[0]
    pending.splice(pending.indexOf(j), 1)
    choices.sort((x, y) => Number(x.d.day > j.target) - Number(y.d.day > j.target) ||
      Number(y.d.day === j.row.preferred_date) - Number(x.d.day === j.row.preferred_date) ||
      x.d.used - y.d.used || x.a - y.a)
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
  return finish()
}
