import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { crearGoogleCalendarAdapter } from '../src/services/googleCalendarAdapter.js'
import { crearGoogleTasksAdapter } from '../src/services/googleTasksAdapter.js'
import { planTasks } from '../src/services/planner.js'
import { prepararPropuestaPlan } from '../src/services/planningWorkflow.js'
import { database } from './helpers/tasksDatabase.js'

const userId = randomUUID()
const range = {timeMin:'2026-12-10', timeMax:'2026-12-11'}
const ok = value => ({ok:true, json:async () => value})
const failed = status => ({ok:false, status})
const adapter = options => crearGoogleCalendarAdapter({userId, accessToken:'mock-access', ...options})
const timed = (start,end) => ({start:{dateTime:start}, end:{dateTime:end}})
const allDay = (start,end,fields) => ({start:{date:start},end:{date:end},...fields})
const exam = timed('2026-12-10T08:00:00Z','2026-12-10T10:00:00Z')

test('pagina calendarios y eventos, incluye calendarios ocultos y une solapamientos', async () => {
  const seen = []
  const calendar = adapter({fetch:async url => {
    const {pathname,searchParams:p} = new URL(url)
    const next = p.get('pageToken')
    seen.push([pathname,next])
    if (pathname.endsWith('/calendarList')) {
      assert.equal(p.get('showHidden'),'true')
      return ok(next ? {items:[{id:'clase/B',accessRole:'reader'}]} :
        {items:[{id:'A'}],nextPageToken:'list+2'})
    }
    assert.equal(p.get('singleEvents'),'true')
    assert.equal(p.get('timeZone'),'Europe/Madrid')
    assert.equal(p.get('timeMin'),'2026-12-09T23:00:00.000Z')
    assert.equal(p.get('timeMax'),'2026-12-10T23:00:00.000Z')
    if (pathname.includes('/A/')) return ok(next ? {items:[exam]} : {items:[],nextPageToken:'ev/2'})
    assert.match(pathname,/clase%2FB/)
    return ok({items:[timed('2026-12-10T10:30:00+01:00','2026-12-10T12:00:00+01:00')]})
  }})
  assert.deepEqual(await calendar.leerBloquesOcupados(range), [
    {start:'2026-12-10T09:00:00.000+01:00',end:'2026-12-10T12:00:00.000+01:00'}])
  assert.equal(seen.length,5)
  assert.ok(seen.some(([,token]) => token === 'list+2'))
  assert.ok(seen.some(([,token]) => token === 'ev/2'))
})

test('día completo ocupado durante el cambio de hora, día libre, rechazo y cancelación', async () => {
  const reserved = allDay('2026-03-29','2026-03-30',{transparency:'opaque'})
  const calendar = adapter({fetch:async url => ok({items:url.includes('calendarList') ?
    [{id:'A',timeZone:'Europe/Madrid'}] : [reserved, {status:'cancelled'},
      allDay('2026-03-30','2026-03-31',{transparency:'transparent'}),
      {...timed('2026-03-30T08:00:00Z','2026-03-30T10:00:00Z'),attendees:[{self:true,responseStatus:'declined'}]},
      timed('2026-03-30T12:00:00Z','2026-03-30T13:00:00Z')]})})
  assert.deepEqual(await calendar.leerBloquesOcupados({timeMin:'2026-03-28',timeMax:'2026-03-31'}), [
    {start:'2026-03-29T00:00:00.000+01:00',end:'2026-03-30T00:00:00.000+02:00'},
    {start:'2026-03-30T14:00:00.000+02:00',end:'2026-03-30T15:00:00.000+02:00'}])
})

test('las entregas y el deporte de día completo dejan huecos del lunes 14 al viernes 18', async () => {
  const days = [14,15,16,17,18].map(day => '2026-12-' + day)
  const calendar = adapter({fetch:async url => {
    const {pathname:path,searchParams} = new URL(url)
    assert.match(searchParams.get('fields'), /\bsummary\b/)
    if (path.endsWith('/calendarList')) return ok({items:[
      {id:'classes',summary:'Clases'}, {id:'runna',summary:'Runna'}]})
    if (path.includes('/runna/')) return ok({items:[
      allDay(days[1],days[2],{summary:'Easy Run',transparency:'opaque'}),
      allDay(days[4],'2026-12-19',{summary:'Intervalos',transparency:'opaque'}),
      {...timed(days[1]+'T08:00:00Z',days[1]+'T09:00:00Z'),summary:'Entrenamiento'},
    ]})
    return ok({items:[
      allDay(days[0],days[1],{summary:'Entrega de Color',transparency:'opaque'}),
      allDay(days[2],days[3],{summary:'Exposición de Dibujo',transparency:'transparent'}),
      allDay(days[3],days[4],{summary:'Entrega de Programación'}),
    ]})
  }})
  const now = '2026-12-11T08:00:00+01:00'
  const busyBlocks = await calendar.leerBloquesOcupados({timeMin:now,timeMax:'2026-12-19'})
  assert.deepEqual(busyBlocks, [
    {start:'2026-12-15T09:00:00.000+01:00',end:'2026-12-15T10:00:00.000+01:00'},
  ])
  const diff = planTasks({now,busyBlocks,newItems:days.map(day => ({
    id:day,quantity:1,estimated_minutes_per_unit:45,preferred_date:day,due_date:day,
  }))})
  assert.deepEqual(diff.conflicts,[])
  assert.deepEqual(diff.toCreate.map(task => task.start),
    days.map((day,index) => day + (index === 1 ? 'T09:00:00.000Z' : 'T08:00:00.000Z')))
})

test('un festivo o un bloqueo explícito ocupa el día y un evento sin marca de ocupado queda libre', async () => {
  const calendar = adapter({fetch:async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/calendarList')) return ok({items:[
      {id:'main',summary:'Personal'},{id:'holidays',summary:'Festivos en España'}]})
    if (path.includes('/holidays/')) return ok({items:[
      allDay('2026-12-25','2026-12-26',{summary:'Navidad'}),
    ]})
    return ok({items:[
      allDay('2026-12-22','2026-12-23',{summary:'Otra anotación'}),
      allDay('2026-12-23','2026-12-24',{summary:'Bloqueo: entrenamiento fuera de la ciudad',transparency:'opaque'}),
      allDay('2026-12-24','2026-12-25',{eventType:'outOfOffice'}),
    ]})
  }})
  assert.deepEqual(await calendar.leerBloquesOcupados({timeMin:'2026-12-22',timeMax:'2026-12-26'}), [
    {start:'2026-12-23T00:00:00.000+01:00',end:'2026-12-26T00:00:00.000+01:00'},
  ])
})

test('consulta calendarios de solo disponibilidad y recorta los bloques al rango', async () => {
  const calendar = adapter({fetch:async (url, init) => {
    if (url.includes('calendarList')) return ok({items:[{id:'shared',accessRole:'freeBusyReader'}]})
    assert.ok(url.endsWith('/freeBusy'))
    assert.deepEqual(JSON.parse(init.body).items,[{id:'shared'}])
    return ok({calendars:{shared:{busy:[{start:'2026-12-09T19:00:00Z',end:'2026-12-10T01:00:00Z'}]}}})
  }})
  assert.deepEqual(await calendar.leerBloquesOcupados(range), [
    {start:'2026-12-10T00:00:00.000+01:00',end:'2026-12-10T02:00:00.000+01:00'}])
})

test('reintenta 429 y renueva una vez tras 401 con el token del usuario', async () => {
  const waits = [], auth = [], query = []
  const db = {from(t) { query.push(t); return this }, select(c) { query.push(c); return this },
    eq(k,v) { query.push(k,v); return this }, async single() { return {data:{refresh_token:'mock-refresh'}} }}
  const calendar = adapter({supabaseClient:db,env:{GOOGLE_CLIENT_ID:'mock',GOOGLE_CLIENT_SECRET:'mock'},
    esperar:async ms => waits.push(ms), fetch:async (url,init) => {
      if (url.endsWith('/token')) {
        assert.equal(init.body.get('refresh_token'),'mock-refresh')
        return ok({access_token:'renewed'})
      }
      auth.push(init.headers.Authorization)
      return [failed(429),failed(401),ok({})][auth.length-1]
    }})
  await calendar.leerBloquesOcupados(range)
  assert.deepEqual(waits,[400])
  assert.deepEqual(query,['user_google_tokens','refresh_token','user_id',userId])
  assert.deepEqual(auth,['Bearer mock-access','Bearer mock-access','Bearer renewed'])
})

test('propaga errores de página tras agotar el backoff sin devolver un calendario parcial', async () => {
  const statuses = [500,502,503,503], waits = []
  const calendar = adapter({esperar:async ms => waits.push(ms), fetch:async url => {
    if (url.includes('calendarList')) return ok({items:[{id:'A'}]})
    if (!url.includes('pageToken')) return ok({items:[exam],nextPageToken:'otra'})
    return failed(statuses.shift())
  }})
  await assert.rejects(calendar.leerBloquesOcupados(range), {status:503})
  assert.deepEqual(waits,[400,800,1600])
})

test('previsualizar con ambos adaptadores coloca el repaso al terminar el examen', async () => {
  const calls = []
  const options = {userId,accessToken:'mock',supabaseClient:database(), fetch:async (url,init) => {
    calls.push(init.method)
    if (url.includes('calendarList')) return ok({items:[{id:'clases'}]})
    if (url.includes('/clases/events')) return ok({items:[exam]})
    assert.match(url,/users\/@me\/lists/)
    return ok({items:[]})
  }}
  const text = JSON.stringify({dudas_criticas:[],newItems:[
    {title:'Repasar',quantity:1,estimated_minutes_per_unit:30,estimated:false,due_date:'2026-12-10'}]})
  const tasks = crearGoogleTasksAdapter({...options,llm:{
    env:{GEMINI_MODEL:'mock',GEMINI_API_KEY:'fixture'},
    fetch:async () => ok({candidates:[{content:{parts:[{text}]}}]})
  }})
  const calendar = crearGoogleCalendarAdapter(options)
  const [busyBlocks,tareasGoogleActuales] = await Promise.all([calendar.leerBloquesOcupados(range), tasks.leerTareasGoogle()])
  const {diff} = await prepararPropuestaPlan({userId,mensaje:'Repasar hoy',deps:tasks,
    contexto:{now:'2026-12-10T08:00:00+01:00',busyBlocks,tareasGoogleActuales}})
  assert.deepEqual(diff.conflicts,[])
  assert.equal(diff.toCreate.length,1)
  assert.equal(diff.toCreate[0].start,'2026-12-10T10:00:00.000Z')
  assert.deepEqual(calls,['GET','GET','GET'])
})
