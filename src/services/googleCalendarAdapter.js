import { setTimeout as sleep } from 'node:timers/promises'

const base = 'https://www.googleapis.com/calendar/v3'
const madrid = 'Europe/Madrid'
const temporary = new Set([429, 500, 502, 503])

function offsetAt(time, zone) {
  const parts = new Intl.DateTimeFormat('en', {timeZone:zone, timeZoneName:'longOffset'}).formatToParts(time)
  return parts.find(p => p.type === 'timeZoneName').value.slice(3) || '+00:00'
}

export function instant(value, zone = madrid) {
  if (typeof value !== 'string') throw new TypeError('Falta fecha de Calendar')
  const wall = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(wall)) {
    throw new RangeError('Fecha de Calendar inválida')
  }
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(wall)) {
    const time = Date.parse(wall)
    if (Number.isFinite(time)) return time
  } else {
    // For offset-free civil times, try both offsets around a DST transition.
    const nominal = Date.parse(wall + 'Z')
    for (const delta of [-86400000, 86400000]) {
      const offset = offsetAt(nominal + delta, zone)
      const time = Date.parse(wall + offset)
      if (offsetAt(time, zone) === offset) return time
    }
  }
  throw new RangeError('Fecha de Calendar inválida o inexistente')
}

export function isoEnZona(time, zone = madrid) {
  const offset = offsetAt(time, zone)
  const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4))
  const local = time + (offset[0] === '+' ? minutes : -minutes) * 60000
  return new Date(local).toISOString().slice(0, -1) + offset
}

function normalizeLabel(value) {
  return (value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase()
}

function blocksAllDay(event, calendarTitle) {
  if (event.eventType === 'outOfOffice' || event.eventType === 'focusTime') return true
  if (event.eventType === 'birthday' || event.eventType === 'workingLocation') return false
  const title = normalizeLabel(event.summary)
  const calendar = normalizeLabel(calendarTitle)
  const explicitBlock = /^\[?(?:ocupad[oa]|bloqueo|no disponible|fuera de (?:la )?oficina|(?:dia )?festivo|feriado|public holiday)\b/
  const holidayCalendar = /\b(?:festivos|feriados|holidays)\b/
  if (explicitBlock.test(title) || holidayCalendar.test(calendar)) return true
  const reminder = /\b(?:entregas?|entregar|deadlines?|recordatorios?|entrenamientos?|entrenos?|training|workouts?|runna|deporte|deportes)\b/
  // Calendar uses opaque as its default. Known all-day reminders do not
  // reserve time unless the event explicitly describes a block.
  return event.transparency === 'opaque' && !reminder.test(title) && !reminder.test(calendar)
}

/** Pass leerBloquesOcupados({timeMin,timeMax}) as contexto.busyBlocks after awaiting it.
 * Date-only range boundaries mean Madrid midnight; timeMax is exclusive.
 * All-day blocks use the source calendar's civil dates.
 */
export function crearGoogleCalendarAdapter({userId, supabaseClient, accessToken, refreshToken,
  fetch: fetchFn = globalThis.fetch, env = process.env, esperar = sleep}) {
  if (!userId) throw new TypeError('Falta userId')
  let token = accessToken, refreshing

  async function renew() {
    let credential = refreshToken
    if (!credential) {
      const {data, error} = await supabaseClient.from('user_google_tokens').select('refresh_token')
        .eq('user_id', userId).single()
      if (error) throw new Error('No se pudo consultar la vinculación de Google')
      credential = data?.refresh_token
    }
    if (!credential || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error('Falta vincular Google')
    const response = await fetchFn('https://oauth2.googleapis.com/token', {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID.trim(), client_secret:env.GOOGLE_CLIENT_SECRET.trim(),
        refresh_token:credential.trim(), grant_type:'refresh_token'}),
    })
    if (!response.ok) throw new Error('Falló la renovación de Google')
    const data = await response.json()
    if (!data.access_token) throw new Error('Google no devolvió un token')
    token = data.access_token
  }
  function refresh() {
    refreshing ??= renew().finally(() => { refreshing = undefined })
    return refreshing
  }

  // The only POST supported here is the read-only freeBusy query.
  async function read(path, queryBody) {
    if (!token) await refresh()
    let refreshed = false, retries = 0
    for (;;) {
      const sentToken = token
      const response = await fetchFn(base + path, {method:queryBody ? 'POST' : 'GET', redirect:'error',
        headers:{Authorization:'Bearer ' + sentToken, 'Content-Type':'application/json'}, body:JSON.stringify(queryBody)})
      if (response.ok) return response.json()
      if (response.status === 401 && !refreshed) {
        refreshed = true
        if (token === sentToken) await refresh()
        continue
      }
      if (temporary.has(response.status) && retries < 3) {
        await esperar(400 * 2 ** retries++)
        continue
      }
      throw Object.assign(new Error('Google Calendar HTTP ' + response.status), {status:response.status})
    }
  }

  async function* pages(path, options) {
    const params = new URLSearchParams(options)
    const seen = new Set()
    for (;;) {
      const page = await read(path + '?' + params)
      yield* page.items ?? []
      if (!page.nextPageToken) return
      if (seen.has(page.nextPageToken)) throw new Error('Google repitió el token de paginación')
      seen.add(page.nextPageToken)
      params.set('pageToken', page.nextPageToken)
    }
  }

  async function leerCalendarioPlan({timeMin, timeMax}) {
    const from = instant(timeMin), until = instant(timeMax)
    if (until <= from) throw new RangeError('Rango de Calendar vacío o invertido')
    const range = {timeMin:new Date(from).toISOString(), timeMax:new Date(until).toISOString(), timeZone:madrid}
    const intervals = [], entregas = [], classBreaks = []
    function add(start, end) {
      if (end <= start) throw new RangeError('Evento con intervalo vacío o invertido')
      if (end > from && start < until) intervals.push([Math.max(start,from), Math.min(end,until)])
    }
    for await (const cal of pages('/users/me/calendarList', {showHidden:'true',
      fields:'nextPageToken,items(id,summary,timeZone,accessRole,deleted)'})) {
      if (cal.deleted || cal.accessRole === 'none') continue
      if (!cal.id) throw new Error('Calendario sin ID')
      if (cal.accessRole === 'freeBusyReader') {
        const result = await read('/freeBusy', {...range, items:[{id:cal.id}]})
        const entry = result.calendars?.[cal.id]
        if (entry?.errors?.length || !Array.isArray(entry?.busy)) throw new Error('Disponibilidad de Calendar incompleta')
        for (const block of entry.busy) add(instant(block.start), instant(block.end))
        continue
      }
      const path = '/calendars/' + encodeURIComponent(cal.id) + '/events'
      for await (const event of pages(path, {...range, singleEvents:'true',
        fields:'nextPageToken,items(start,end,status,transparency,summary,eventType,attendees(self,responseStatus))'})) {
        if (event.status === 'cancelled' ||
            event.attendees?.some(a => a.self && a.responseStatus === 'declined')) continue
        const {start, end} = event
        if (/\b(?:entregas?|fecha limite|deadline)\b/.test(normalizeLabel(event.summary))) {
          const date = start?.date ?? isoEnZona(instant(start?.dateTime,start?.timeZone ?? cal.timeZone)).slice(0,10)
          entregas.push({title:event.summary,date})
        }
        if (start?.date && end?.date && !['outOfOffice','focusTime'].includes(event.eventType)) {
          const label = normalizeLabel(event.summary)
          const academic = /\b(?:academic[oa]|upv|clases|universidad)\b/.test(normalizeLabel(cal.summary))
          if (/^(?:sin clases?|no (?:hay|tengo) clases?|(?:dia |periodo )?no lectivo|vacaciones (?:escolares|universitarias|academicas|upv))\b/.test(label) ||
              (academic && /^vacaciones\b/.test(label))) {
            classBreaks.push({from:start.date,until:end.date})
            continue
          }
        }
        if (event.transparency === 'transparent') continue
        if (start?.date && !start.dateTime && !blocksAllDay(event, cal.summary)) continue
        add(instant(start?.dateTime ?? start?.date, start?.timeZone ?? cal.timeZone),
          instant(end?.dateTime ?? end?.date, end?.timeZone ?? cal.timeZone))
      }
    }
    intervals.sort((a,b) => a[0] - b[0])
    const merged = []
    for (const interval of intervals) {
      const previous = merged.at(-1)
      if (previous && interval[0] <= previous[1]) previous[1] = Math.max(previous[1], interval[1])
      else merged.push(interval)
    }
    const busyBlocks = merged.map(([start,end]) => ({start:isoEnZona(start), end:isoEnZona(end)}))
    return {busyBlocks,entregas,classBreaks}
  }
  return {leerCalendarioPlan,leerBloquesOcupados:async range => (await leerCalendarioPlan(range)).busyBlocks}
}
