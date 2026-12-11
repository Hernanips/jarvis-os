import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {detectarConsultaStrava,resumirConsultaStrava} from '../src/services/stravaInsights.js'

const ride = {
  id:11,name:'Primer try con la orbea',sport_type:'Ride',type:'Ride',
  start_date_local:'2026-12-05T09:03:16Z',distance:25930,moving_time:6600,elapsed_time:7200,
  total_elevation_gain:420,average_speed:4,max_speed:8,average_heartrate:148,max_heartrate:171,
  average_watts:175,kilojoules:600,suffer_score:68,
}
const run = {
  id:20,name:'Rodaje del domingo',sport_type:'Run',type:'Run',
  start_date_local:'2026-12-06T09:00:00Z',distance:5000,moving_time:1500,elapsed_time:1560,
  total_elevation_gain:82,average_speed:1000/300,max_speed:4,average_heartrate:154,
}
const previous = [4,3,2,1].map((day,i) => ({
  ...ride,id:10-i,name:'Salida anterior '+(i+1),sport_type:i === 0 ? 'MountainBikeRide' : 'Ride',
  start_date_local:'2026-12-0'+day+'T09:00:00Z',average_speed:3.5,total_elevation_gain:320,
}))
const banned = /pendientes de hoy|atrasad[ao]s|sin fecha/i

test('fuerza sin ejercicios anotados explica el límite de Strava y oculta las vueltas vacías', () => {
  for (const sport_type of ['WeightTraining','Workout']) {
    const reply = resumirConsultaStrava({conectado:true,modo:'actividad',entrenos:[{
      name:'Brazooo',sport_type,distance:0,elapsed_time:3455,description:'',laps:[{lap_index:0,distance:0,moving_time:3455}],
    }]})
    assert.match(reply,/Duración de 57 min 35 s/)
    assert.match(reply,/La API pública de Strava no expone las series de Garmin/)
    assert.match(reply,/anotas los ejercicios en la descripción/)
    assert.doesNotMatch(reply,/Vueltas|Ejercicios anotados|No pude consultar/)
  }
})

test('distingue valoración, listado y semana de Strava de una consulta de tareas', () => {
  const date = new Date('2026-12-10T00:05:00+01:00')
  assert.equal(detectarConsultaStrava('Que tal mi última salida en bici?',date).sport_filter,'Ride')
  assert.equal(detectarConsultaStrava('Lístame mis últimos entrenamientos',date).modo,'listado')
  assert.equal(detectarConsultaStrava('Cómo voy esta semana',date).periodo.desde,'2026-12-07')
  assert.equal(detectarConsultaStrava('¿Qué tengo pendiente hoy?',date),null)
  assert.equal(detectarConsultaStrava('¿Qué entrenos tengo mañana?',date),null)
  assert.equal(detectarConsultaStrava('¿Cuándo es mi próximo entrenamiento?',date),null)
  assert.equal(detectarConsultaStrava('¿Qué ritmo llevaba corriendo?',date).sport_filter,'Run')
  assert.equal(detectarConsultaStrava('Resumen de mis tareas de noviembre',date),null)
  assert.deepEqual(detectarConsultaStrava('Resumen de mis entrenos de la semana pasada',date).periodo,
    {desde:'2026-11-30',hasta:'2026-12-07',etiqueta:'la semana pasada'})
  assert.deepEqual(detectarConsultaStrava('Resumen de mis entrenos de este mes',date).periodo,
    {desde:'2026-12-01',hasta:'2027-01-01',etiqueta:'diciembre de 2026'})
  const january = new Date('2027-01-02T10:00:00+01:00')
  assert.equal(detectarConsultaStrava('Resumen de noviembre',january).periodo.desde,'2026-11-01')
})

test('Strava obtiene métricas y responde al usuario identificado con un resumen en Node', async t => {
  const env = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:'gemini',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fake-gemini'}
  for (const [key,value] of Object.entries(env)) {
    const previousValue = process.env[key]
    process.env[key] = value
    t.after(() => { if (previousValue === undefined) delete process.env[key]; else process.env[key] = previousValue })
  }
  const {supabase} = await import('../src/config/clients.js')
  const {consultarEntrenosStrava} = await import('../src/services/stravaApi.js')
  const {redactarLecturaRapida} = await import('../src/services/llmProvider.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:'mi-usuario'}}}))
  t.mock.method(supabase,'from',name => {
    assert.equal(name,'user_strava_tokens')
    return {
      select() { return this },
      eq(key,value) { assert.deepEqual([key,value],['user_id','mi-usuario']); return this },
      async single() { return {data:{access_token:'strava-fixture',expires_at:Math.floor(Date.now()/1000)+3600}} },
    }
  })
  const queries = []
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const {hostname,pathname,searchParams} = new URL(url)
    queries.push(pathname + (searchParams.has('page') ? '?page='+searchParams.get('page') : ''))
    assert.equal(hostname,'www.strava.com')
    assert.equal(options.headers.Authorization,'Bearer strava-fixture')
    if (pathname === '/api/v3/athlete/activities') {
      const page = searchParams.get('page')
      return Response.json(page === '1' ? [run,ride,previous[0]] : page === '2' ? previous.slice(1) : [])
    }
    assert.equal(pathname,'/api/v3/activities/11')
    return Response.json({description:'Probé el circuito del río.',
      laps:[{lap_index:1,distance:5000,moving_time:1500,average_speed:10/3}],
      splits_metric:[{split:1,distance:1000,moving_time:250}]})
  })
  const bikeQuestion = 'Que tal mi última salida en bici?'
  async function send(message) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const result = await handler({method:'POST',headers:{authorization:'Bearer fixture'},body:{message}},res)
    assert.equal(res.code,200)
    assert.doesNotMatch(result.reply,banned)
    return result
  }

  await t.test('busca la última salida de bici y cuatro anteriores del mismo deporte con métricas convertidas',async () => {
    queries.length = 0
    const result = await consultarEntrenosStrava('mi-usuario',detectarConsultaStrava(bikeQuestion))
    assert.deepEqual(queries,['/api/v3/athlete/activities?page=1','/api/v3/athlete/activities?page=2'])
    assert.deepEqual(result.entrenos.map(row => row.name),[ride.name,...previous.map(row => row.name)])
    const [activity] = result.entrenos
    assert.equal(activity.average_speed_kmh,14.4)
    assert.equal(activity.max_speed_kmh,28.8)
    assert.equal(activity.total_elevation_gain,420)
    assert.equal(activity.average_heartrate,148)
    assert.equal(activity.elapsed_time,7200)
    assert.equal(activity.average_watts,175)
    assert.equal(activity.kilojoules,600)
    assert.equal(activity.suffer_score,68)
    const {reply} = await redactarLecturaRapida('consultar_entrenos_strava',result,bikeQuestion)
    assert.match(reply,/14,4 km\/h de media/)
    assert.match(reply,/420 m D\+/)
    assert.match(reply,/148 ppm de media, 171 ppm de máxima/)
    assert.match(reply,/1 h 50 min en movimiento de 2 h totales, con 10 min de diferencia/)
    assert.match(reply,/En comparación con «Salida anterior 1», registraste 1,8 km\/h más de media y 100 m más de desnivel/)
    assert.match(reply,/fíjate también en el desnivel/)
    assert.doesNotMatch(reply,banned)
  })

  await t.test('el mensaje exacto devuelve análisis en el chat sin llamadas a modelos ni escritura de historial',async () => {
    queries.length = 0
    const result = await send(bikeQuestion)
    assert.deepEqual(queries,['/api/v3/athlete/activities?page=1','/api/v3/athlete/activities?page=2'])
    assert.equal(result.provider,'formateador')
    assert.match(result.reply,/Sesiones previas del mismo deporte/)
    assert.match(result.reply,/En comparación/)
    assert.match(result.reply,/Salida anterior 4/)
    assert.doesNotMatch(result.reply,/Rodaje del domingo/)
  })

  await t.test('convierte la velocidad de carrera a min/km y el listado conserva su propia cabecera',async () => {
    const question = 'Qué tal mi última salida a correr?'
    const result = await consultarEntrenosStrava('mi-usuario',detectarConsultaStrava(question))
    assert.equal(result.entrenos[0].average_pace_seconds_per_km,300)
    assert.equal(result.entrenos[0].max_pace_seconds_per_km,250)
    const runReply = await send(question)
    assert.match(runReply.reply,/82 m D\+.*5:00 min\/km de media.*4:10 min\/km de pico/)
    const list = await send('Lístame mis últimos entrenamientos')
    assert.match(list.reply,/^Entrenamientos de Strava/)
    assert.match(list.reply,/Rodaje del domingo.*5:00 min\/km.*82 m D\+/)
    assert.doesNotMatch(list.reply,/En comparación/)
  })

  await t.test('«último entrene de fuerza» elige la sesión de gimnasio aunque haya una carrera más nueva',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T09:00:00+01:00')})
    const carrera = {...run,id:51,name:'Repes por la granja',start_date_local:'2026-12-10T09:00:00Z'}
    const fuerza = {id:52,name:'Brazooo',sport_type:'Workout',distance:0,elapsed_time:2700,start_date_local:'2026-12-09T18:00:00Z'}
    const paths = []
    t.mock.method(globalThis,'fetch',async input => {
      const {hostname,pathname,searchParams} = new URL(input)
      assert.equal(hostname,'www.strava.com')
      paths.push(pathname)
      if (pathname === '/api/v3/athlete/activities') return Response.json(searchParams.get('page') === '1' ? [carrera,fuerza] : [])
      return Response.json({description:''})
    })
    const {reply} = await send('Que hice en mi último entrene de fuerza?')
    assert.match(reply,/Brazooo.*45 min/)
    assert.doesNotMatch(reply,/Repes por la granja/)
    assert.deepEqual(paths.filter(path => path.includes('/activities/')),['/api/v3/activities/52'])
    for (const question of ['¿Qué hice mi último día de pecho?','¿Qué tal mi última sesión de pesas?', '¿Qué hice en el gym?']) {
      assert.equal(detectarConsultaStrava(question).sport_filter,'WeightTraining')
    }
  })

  await t.test('consulta solo el detalle de la actividad seleccionada si se piden parciales',async () => {
    queries.length = 0
    const {reply} = await send('Muéstrame los parciales y la descripción de mi última salida en bici')
    assert.deepEqual(queries.filter(url => url.includes('/activities/')),['/api/v3/activities/11'])
    assert.match(reply,/Probé el circuito del río/)
    assert.match(reply,/Parciales\n• 1 · 1 km · 4 min 10 s · 14,4 km\/h/)
    assert.match(reply,/Vueltas/)
  })

  await t.test('el resumen y el listado de fuerza muestran duración y esfuerzo con los datos de la lista',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T09:00:00+01:00')})
    const brazo = {id:31,name:'Brazooo',sport_type:'WeightTraining',start_date_local:'2026-11-25T18:00:00Z',
      distance:0,average_speed:0,total_elevation_gain:0,moving_time:1500,elapsed_time:2700,
      average_heartrate:119,max_heartrate:154,calories:260,suffer_score:14}
    const yoga = {...brazo,id:32,name:'Yoga en casa',sport_type:'Yoga',distance:15,calories:null,suffer_score:null}
    const withoutDistance = {...run,id:33,name:'Rodaje sin distancia',distance:0,average_speed:0,total_elevation_gain:0}
    const recordedRun = {...run,start_date_local:'2026-11-27T09:00:00Z'}
    const requests = []
    t.mock.method(globalThis,'fetch',async (url,options) => {
      const request = new URL(url)
      requests.push(request.pathname)
      assert.equal(request.hostname,'www.strava.com')
      assert.equal(request.pathname,'/api/v3/athlete/activities')
      assert.equal(options.headers.Authorization,'Bearer strava-fixture')
      return Response.json(request.searchParams.get('page') === '1' ? [withoutDistance,recordedRun,brazo,yoga] : [])
    })

    const {reply} = await send('Resumen de mis entrenos de noviembre')
    const fuerza = reply.split('\n').find(line => line.startsWith('• Fuerza'))
    const lineaBrazo = reply.split('\n').find(line => line.startsWith('• Brazooo'))
    assert.match(reply,/3 sesiones · 5 km totales/)
    assert.match(reply,/Rodaje del domingo.*5:00 min\/km.*82 m D\+/)
    assert.match(fuerza,/1 sesión · 45 min de tiempo total · 119 ppm de media · 154 ppm de máxima · 260 kcal registradas · 14 de esfuerzo relativo medio/)
    assert.match(lineaBrazo,/45 min · 119 ppm de media · 154 ppm de máxima · 260 kcal · 14 de esfuerzo relativo/)
    for (const line of [fuerza,lineaBrazo,reply.split('\n').find(line => line.startsWith('• Yoga en casa'))]) {
      assert.doesNotMatch(line,/\bkm\b|\bm D\+|desnivel/)
    }

    const list = await send('Lístame mis últimos entrenamientos con descripción')
    assert.ok(list.reply.includes(lineaBrazo))
    assert.match(list.reply,/Rodaje sin distancia · 2026-12-06 · 26 min · 154 ppm de media/)
    assert.doesNotMatch(list.reply.split('\n').find(line => line.startsWith('• Rodaje sin distancia')),/\bkm\b|\bm D\+/)
    await send('Resumen de mis entrenos de fuerza de la semana pasada')
    assert.ok(requests.every(path => path === '/api/v3/athlete/activities'))
  })

  await t.test('pide solo el detalle del entreno de fuerza elegido por título o por fecha',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T09:00:00+01:00')})
    const brazo = {id:31,upload_id_str:'910031',name:'Brazooo',sport_type:'WeightTraining',start_date_local:'2026-12-07T18:00:00Z',
      distance:0,average_speed:0,total_elevation_gain:0,moving_time:1500,elapsed_time:2700,
      average_heartrate:119,max_heartrate:154}
    const pecho = {...brazo,id:32,name:'Pecho',sport_type:'Workout',start_date_local:'2026-12-08T18:00:00Z',
      elapsed_time:3000,average_heartrate:123,max_heartrate:159}
    const bike = {...ride,id:33,name:'Brazos cansados en bici',start_date_local:'2026-12-09T18:00:00Z'}
    const detailPaths = []
    let detail = 'ok'
    t.mock.method(globalThis,'fetch',async (url,options) => {
      const request = new URL(url)
      assert.equal(request.hostname,'www.strava.com')
      assert.equal(options.headers.Authorization,'Bearer strava-fixture')
      if (request.pathname === '/api/v3/athlete/activities') {
        return Response.json(request.searchParams.get('page') === '1' ? [bike,pecho,brazo] : [])
      }
      detailPaths.push(request.pathname)
      if (request.pathname === '/api/v3/activities/31') {
        if (detail === 'unavailable') return new Response(null,{status:503})
        return Response.json({description:detail === 'empty' ? '' : 'Curl inclinado 3 × 10\nExtensión de tríceps 3 × 12',
          calories:265,laps:[{lap_index:0,distance:0,moving_time:0,average_speed:0}]})
      }
      assert.equal(request.pathname,'/api/v3/activities/32')
      return Response.json({description:'Press banca 4 × 8',calories:295})
    })

    const arm = await send('¿Qué hice en mi último entreno de brazo?')
    assert.deepEqual(detailPaths.splice(0),['/api/v3/activities/31'])
    assert.equal(arm.provider,'formateador')
    assert.match(arm.reply,/Brazooo.*Duración de 45 min.*119 ppm de media, 154 ppm de máxima, 265 kcal/)
    assert.match(arm.reply,/Ejercicios anotados\nCurl inclinado 3 × 10\nExtensión de tríceps 3 × 12/)
    assert.doesNotMatch(arm.reply,/Brazos cansados|0 km|0 m D\+|Vueltas/)

    const latest = await send('¿Qué tal mi último entreno de fuerza?')
    assert.deepEqual(detailPaths.splice(0),['/api/v3/activities/32'])
    assert.match(latest.reply,/Pecho.*Duración de 50 min.*123 ppm de media, 159 ppm de máxima, 295 kcal/)
    assert.match(latest.reply,/Ejercicios anotados\nPress banca 4 × 8/)

    const titled = await send('¿Qué tal mi entreno «Brazooo»?')
    assert.deepEqual(detailPaths.splice(0),['/api/v3/activities/31'])
    assert.match(titled.reply,/Curl inclinado/)

    const multiple = await send('¿Qué hice en mis últimos entrenos de gimnasio?')
    assert.deepEqual(detailPaths,[])
    assert.match(multiple.reply,/Pecho/)
    assert.match(multiple.reply,/Brazooo/)
    assert.doesNotMatch(multiple.reply,/Ejercicios anotados/)

    detail = 'unavailable'
    const unavailable = await send('¿Qué hice en mi último entreno de brazo?')
    assert.deepEqual(detailPaths.splice(0),['/api/v3/activities/31'])
    assert.match(unavailable.reply,/No pude consultar el detalle/)
    assert.doesNotMatch(unavailable.reply,/no tiene una descripción/)

    detail = 'empty'
    const empty = await send('¿Qué hice en mi último entreno de brazo?')
    assert.match(empty.reply,/no tiene una descripción.*series de Garmin/)
    assert.doesNotMatch(empty.reply,/No pude consultar el detalle|Vueltas/)
  })

  await t.test('las consultas de periodo, tendencia, récord y pulso pasan por Strava sin modelos ni Calendar',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T09:00:00+01:00')})
    const later = {id:100,name:'Actividad futura de prueba',sport_type:'Ride',
      start_date_local:'2026-12-25T10:00:00Z',distance:500000,elapsed_time:18000}
    const session = (id,name,date,fields) => ({
      ...ride,id,name,start_date_local:date+'T09:00:00Z',...fields,
    })
    const week = [
      session(21,'Bici del 10 de diciembre','2026-12-10',{distance:20000,moving_time:3200,elapsed_time:3600,
        total_elevation_gain:250,average_speed:7}),
      session(22,'Bici del 8 de diciembre','2026-12-08',{distance:24000,moving_time:4000,elapsed_time:4800,
        total_elevation_gain:300,average_speed:6.6,average_heartrate:130,max_heartrate:160}),
      {...run,id:23,name:'Rodaje del lunes local',start_date:'2026-12-06T22:30:00Z',start_date_local:'2026-12-07T07:30:00Z',
        moving_time:1700,elapsed_time:1800,total_elevation_gain:80},
    ]
    const older = session(24,'Bici del 5 de diciembre','2026-12-05',{average_speed:6.2,total_elevation_gain:200,
      average_heartrate:140,max_heartrate:null})
    const november = [
      session(25,'Bici del 25 de noviembre','2026-11-25',{distance:10000,moving_time:2700,elapsed_time:3000,
        total_elevation_gain:150,average_speed:5,average_heartrate:null,max_heartrate:164}),
      session(26,'Bici del 20 de noviembre','2026-11-20',{distance:12000,moving_time:2700,elapsed_time:3000,
        total_elevation_gain:170,average_speed:5.2,average_heartrate:0,max_heartrate:0}),
      session(27,'Bici del 7 de noviembre','2026-11-07',{distance:14000,moving_time:2700,elapsed_time:3000,
        total_elevation_gain:180,average_speed:5.4}),
    ]
    const lastNovember = {...run,id:28,name:'Rodaje del 30 de noviembre',
      start_date:'2026-12-01T04:30:00Z',start_date_local:'2026-11-30T21:30:00Z',elapsed_time:1800,total_elevation_gain:50}
    const gym = Array.from({length:22},(_,i) => ({
      id:40+i,name:'Fuerza '+(i+1),sport_type:'WeightTraining',distance:0,moving_time:300,elapsed_time:300,
      total_elevation_gain:0,start_date_local:'2026-11-'+String(i+1).padStart(2,'0')+'T13:00:00Z',
    }))
    const october = session(81,'Salida de octubre','2026-10-31',{start_date:'2026-11-01T04:30:00Z'});
    const longest = session(82,'Gran fondo de julio','2026-07-05',{distance:120000,moving_time:18000,elapsed_time:19000})
    const pages = [[later,...week,older,lastNovember],[...november,...gym.slice(0,12)],gym.slice(12),[october],[longest],[]]
    const requests = []
    t.mock.method(globalThis,'fetch',async (url,options) => {
      const {hostname,pathname,searchParams} = new URL(url)
      assert.equal(hostname,'www.strava.com')
      assert.equal(pathname,'/api/v3/athlete/activities')
      assert.equal(options.headers.Authorization,'Bearer strava-fixture')
      const page = Number(searchParams.get('page'))
      requests.push(searchParams)
      return Response.json(pages[page-1] ?? [])
    })

    const thisWeek = await send('Qué he entrenado esta semana en Strava?')
    assert.match(thisWeek.reply,/Resumen de Strava — esta semana/)
    assert.match(thisWeek.reply,/3 sesiones · 49 km totales · 2 h 50 min de tiempo total.*630 m de desnivel acumulado/)
    assert.match(thisWeek.reply,/Bici · 2 sesiones/)
    assert.match(thisWeek.reply,/Carrera · 1 sesión/)
    assert.match(thisWeek.reply,/Rodaje del lunes local/)
    assert.doesNotMatch(thisWeek.reply,/Actividad futura|Bici del 5 de diciembre|noviembre/)

    const pace = await send('Estoy yendo más rápido últimamente en bici?')
    assert.match(pace.reply,/5,04 km\/h más rápidas/)
    assert.match(pace.reply,/Más recientes \(3 sesiones\) · 23,76 km\/h.*250 m D\+/)
    assert.match(pace.reply,/Anteriores \(3 sesiones\) · 18,72 km\/h.*166,67 m D\+/)

    requests.length = 0
    const month = await send('Resumen de mis entrenos de noviembre')
    assert.match(month.reply,/Resumen de Strava — noviembre de 2026/)
    assert.match(month.reply,/26 sesiones · 41 km totales · 4 h 50 min de tiempo total.*550 m de desnivel acumulado/)
    assert.match(month.reply,/Rodaje del 30 de noviembre/)
    assert.match(month.reply,/Fuerza 22/)
    assert.doesNotMatch(month.reply,/diciembre|Salida de octubre|Gran fondo de julio/)
    assert.ok(requests.every(params => params.has('before') && params.has('after')))

    const empty = await send('Resumen de mis entrenos de septiembre')
    assert.match(empty.reply,/No encontré entrenamientos en Strava en septiembre de 2026/)

    requests.length = 0
    const record = await send('Cuál ha sido mi entrenamiento más largo?')
    assert.match(record.reply,/Mayor distancia en Strava/)
    assert.match(record.reply,/Gran fondo de julio.*120 km/)
    assert.doesNotMatch(record.reply,/Actividad futura/)
    assert.equal(requests.at(-1).get('page'),'6')

    const pulse = await send('Fui muy alto de pulso en mi última salida en bici?')
    assert.match(pulse.reply,/Pulso medio de 148 ppm, 13 ppm por encima de tu media de 135 ppm \(2 sesiones previas\)/)
    assert.match(pulse.reply,/Pulso máximo de 171 ppm, 9 ppm por encima de tu media de 162 ppm \(2 sesiones previas\)/)
  })
})
