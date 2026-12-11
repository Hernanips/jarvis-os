import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {detectarConsultaStrava} from '../src/services/stravaInsights.js'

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

test('distingue valoración, listado y semana de Strava de una consulta de tareas', () => {
  const date = new Date('2026-12-10T00:05:00+01:00')
  assert.equal(detectarConsultaStrava('Que tal mi última salida en bici?',date).sport_filter,'Ride')
  assert.equal(detectarConsultaStrava('Lístame mis últimos entrenamientos',date).modo,'listado')
  assert.equal(detectarConsultaStrava('Cómo voy esta semana',date).desde,'2026-12-07')
  assert.equal(detectarConsultaStrava('¿Qué tengo pendiente hoy?',date),null)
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

  await t.test('consulta solo el detalle de la actividad seleccionada si se piden parciales',async () => {
    queries.length = 0
    const {reply} = await send('Muéstrame los parciales y la descripción de mi última salida en bici')
    assert.deepEqual(queries.filter(url => url.includes('/activities/')),['/api/v3/activities/11'])
    assert.match(reply,/Probé el circuito del río/)
    assert.match(reply,/Parciales\n• 1 · 1 km · 4 min 10 s · 14,4 km\/h/)
    assert.match(reply,/Vueltas/)
  })
})
