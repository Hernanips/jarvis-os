import test from 'node:test'
import assert from 'node:assert/strict'
import { interpretarTurno } from '../src/services/llmProvider.js'
import { fragmentos, resumenTurno } from '../src/services/semanticTurn.js'
import { database } from './helpers/tasksDatabase.js'

const today = '2026-12-27'
const env = {
  SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
  LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq',
  GEMINI_MODEL:'plan-escaso',GEMINI_LITE_MODEL:'models/lite',GEMINI_API_KEY:'fixture',
  GROQ_MODEL:'openai/gpt-oss-120b',GROQ_API_KEY:'fixture',
}
const dune = 'Vale, a ver, esto no sé si está apuntado en el calendario de Google, pero esta noche a las 10 y cuarto voy a ver Dune 3, entonces si no está apúntalo. Mañana tengo que quedar sí o sí para darle el regalo de cumpleaños a Iván. y el miércoles he quedado con Claudia para comer y para ir a un par de museos, al de Bellas Artes y al de Ciencias Naturales, ahí en viveros.'
const film = partes => ({tipo:'evento',titulo:'Ver Dune 3',partes,condicion:'si_falta'})
const gift = partes => ({tipo:'gestion',operacion:'concertar',titulo:'Quedar con Iván para darle el regalo',partes,condicion:'ninguna'})
const outing = partes => ({tipo:'evento',titulo:'Comida con Claudia, Bellas Artes y Ciencias Naturales',partes,condicion:'ninguna'})
const draft = encargos => ({destino:'desglose',encargos})
const original = draft([film([1,2,3,4,5]),gift([6]),outing([7,8,9,10,11])])
const samples = [
  [dune,original],
  ['El miércoles como con Claudia y vemos Bellas Artes y Ciencias Naturales en Viveros. Antes de eso, mañana, me falta quedar con Iván para su regalo. Cine hoy a las 22:15, Dune 3. Añádelo únicamente si falta.',draft([outing([1,2,3]),gift([4,5,6]),film([7,8,9,10])])],
  ['si falta en mi agenda mete dune 3 esta noche a las diez y cuarto mañana hay que ver cómo le doy el regalo a iván el miércoles con claudia comida y luego museos de bellas artes y ciencias naturales',draft([film([1,2]),gift([3]),outing([4,5,6])])],
  ['A las 22:15 de hoy, Dune 3. Comprueba primero la agenda para que no se repita. Mañana falta concertar la entrega del regalo a Iván. Miércoles, comida con Claudia y museos de Bellas Artes y Ciencias Naturales.',
    draft([film([1,2,3,4]),gift([5]),outing([6,7,8,9])])],
]

// El proveedor agrupa fragmentos. Las fechas, las horas, el texto de origen
// y el resultado visible se calculan con el código del servidor.
function answer(args,provider = 'groq') {
  const name = 'orientar_peticion'
  return Response.json(provider === 'groq' ?
    {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{function:{name,arguments:JSON.stringify(args)}}]}}]} :
    {candidates:[{finishReason:'STOP',content:{parts:[{functionCall:{name,args}}]}}]})
}

test('el chat interpreta el dictado de voz como conjunto sin abrir las herramientas de escritura',async t => {
  for (const [key,value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
  }
  t.mock.timers.enable({apis:['Date'],now:Date.parse(today+'T12:00:00+01:00')})
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  const user_id = 'usuario-prueba'
  const db = database([],[
    {user_id,title:'Cine',details:['Prefiero ver cine en versión original']},
    {user_id,title:'Strava',details:['Sesión privada importada'],source:'strava'},
    {user_id,title:'Contacto',details:['amigo@example.invalid']},
  ])
  const tables = [], requests = [], reservations = []
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:user_id}}}))
  t.mock.method(supabase,'from',name => {
    tables.push(name)
    if (name === 'chat_messages') return {insert:async () => ({})}
    return db.from(name)
  })
  t.mock.method(supabase,'rpc',async (name,{amount}) => {
    reservations.push({name,amount})
    return {data:true}
  })
  let mock
  t.mock.method(globalThis,'fetch',async (url,{body}) => {
    requests.push({url,body:JSON.parse(body)})
    return answer(mock)
  })
  async function send(message) {
    const res = {status(code){this.code=code;return this},json(data){return {status:this.code,...data}}}
    const history = [{role:'user',parts:[{text:'historial ajeno'}]},{role:'model',parts:[{text:'Respuesta previa'}]}]
    return handler({method:'POST',headers:{authorization:'Bearer access','x-google-token':'google-secreto'},body:{message,history}},res)
  }
  for (const [message,args] of samples) {
    mock = args
    const result = await send(message)
    assert.equal(result.status,200)
    assert.equal(result.provider,'groq')
    assert.deepEqual(result.actions,[])
    assert.equal(result.planId,undefined)
    assert.equal(requests.length,1)
    const [{url,body}] = requests.splice(0)
    assert.equal(url,'https://api.groq.com/openai/v1/chat/completions')
    assert.equal(body.model,env.GROQ_MODEL)
    assert.deepEqual(body.tools.map(t => t.function.name),['orientar_peticion'])
    assert.equal(body.tool_choice,'required')
    assert.equal(body.reasoning_effort,'low')
    assert.equal(body.messages.length,2)
    assert.doesNotMatch(JSON.stringify(body),/historial ajeno|Sesión privada|amigo@example|google-secreto|Respuesta previa/)
    if (message.includes('Cine')) assert.match(body.messages[0].content,/versión original/)
    assert.equal(body.messages[1].content.replace(/^\[\d+\] /gm,'').replaceAll('\n',' '),message)
    assert.deepEqual(tables.splice(0),['user_memories','chat_messages'])
    const [{name,amount}] = reservations.splice(0)
    assert.equal(name,'reserve_groq_tokens')
    assert.ok(amount < 8000)
    if (message === dune) assert.ok(amount < 4000,'dos interpretaciones cortas deben caber en 8K')
    const items = result.interpretacion.encargos
    assert.equal(items.length,3)
    const [movie,errand,session] = items.toSorted((a,b) => a.fecha.localeCompare(b.fecha))
    assert.deepEqual([movie.fecha,movie.hora,movie.condicion],[today,'22:15','si_falta'])
    assert.deepEqual([movie.operacion,errand.operacion,session.operacion],['anotar','concertar','mencionar'])
    assert.match(movie.origen,/Dune 3/i)
    assert.deepEqual([errand.fecha,errand.hora,errand.tipo],['2026-12-28',null,'gestion'])
    assert.match(errand.origen,/regalo/i)
    assert.deepEqual([session.fecha,session.hora,session.tipo],['2026-12-30',null,'evento'])
    assert.deepEqual(session.faltan,['hora'])
    assert.deepEqual(movie.faltan,[])
    assert.match(session.origen,/bellas artes.*ciencias naturales/i)
    assert.match(result.reply,/22:15.*Dune 3.*solo si falta/)
    assert.match(result.reply,/lunes.*Iván/)
    assert.match(result.reply,/miércoles.*Claudia.*Bellas Artes.*Ciencias Naturales/)
    assert.doesNotMatch(result.reply,/En tu calendario|Tareas pendientes|[Ee]vento creado/)
  }

  mock = draft([
    {tipo:'gestion',titulo:'Entregar un paquete',partes:[1],condicion:'ninguna'},
    {tipo:'tarea',titulo:'Revisar el informe',partes:[2],condicion:'ninguna'},
    {tipo:'evento',titulo:'Comida con el equipo',partes:[3,4],condicion:'ninguna'},
  ])
  const mixed = await send('Hoy tengo que entregar un paquete y mañana me toca revisar el informe. El viernes, comida con el equipo.')
  assert.deepEqual(mixed.interpretacion.encargos.map(i => i.fecha),[today,'2026-12-28','2027-01-01'])
  assert.equal(requests.splice(0).length,1)
  assert.deepEqual(mixed.actions,[])
  mock = {destino:'lectura'}
  const result = await send(dune)
  assert.match(result.reply,/No he hecho cambios/)
  assert.deepEqual(result.actions,[])
  assert.deepEqual(requests.map(r => new URL(r.url).hostname),['api.groq.com','generativelanguage.googleapis.com'])
  assert.ok(requests.every(r => !r.url.includes('plan-escaso')))
})

test('otras actividades se interpretan con las mismas reglas y sin completar horas o destinos',async () => {
  const message = 'Hoy a las 22:15 tengo concierto. Si no figura, añádelo. Mañana hay que acordar la entrega del paquete. El viernes, excursión y picnic junto al río.'
  const args = draft([
    {tipo:'evento',titulo:'Concierto',partes:[1,2,3],condicion:'si_falta'},
    {tipo:'gestion',titulo:'Acordar la entrega del paquete',partes:[4],condicion:'ninguna'},
    {tipo:'evento',titulo:'Excursión y picnic junto al río',partes:[5,6,7],condicion:'ninguna',restricciones:['junto al río']},
  ])
  const result = await interpretarTurno(message,today,{env,fetch:async () => answer(args)})
  assert.deepEqual(result.encargos.map(i => [i.fecha,i.hora]),[[today,'22:15'],['2026-12-28',null],['2027-01-01',null]])
  assert.deepEqual(result.encargos[2].restricciones,['junto al río'])
  assert.doesNotMatch(resumenTurno(result),/Personal|Dune|Iván/)
})

test('una interpretación parcial, inventada o sin condición se descarta antes de usar Gemini Lite',async () => {
  for (const broken of [
    {destino:'lectura'}, {destino:'plan_preview'}, draft([]),
    draft(original.encargos.slice(0,2)),
    draft([...original.encargos,gift([6])]),
    draft([film([1,2,3,4,5,6]),original.encargos[2]]),
    draft([{...original.encargos[0],condicion:'ninguna'},...original.encargos.slice(1)]),
    draft([{...original.encargos[0],operacion:'borrar'},...original.encargos.slice(1)]),
    draft([{...original.encargos[0],restricciones:['cena inventada']},...original.encargos.slice(1)]),
    draft([{...original.encargos[0],titulo:'Facturar maletas'},...original.encargos.slice(1)]),
  ]) {
    const calls = []
    const result = await interpretarTurno(dune,today,{env,fetch:async (url,{body}) => {
      calls.push({url,body:JSON.parse(body)})
      return calls.length === 1 ? answer(broken) : answer(original,'gemini')
    }})
    assert.equal(result.provider,'gemini')
    assert.equal(calls.length,2)
    assert.match(calls[1].url,/\/lite:generateContent$/)
    assert.equal(calls[1].body.toolConfig.functionCallingConfig.mode,'ANY')
    assert.equal(calls[1].body.contents[0].parts[0].text,calls[0].body.messages[1].content)
    assert.equal(result.encargos.length,3)
  }
})

test('si se agota Groq, se usa Lite una vez y nunca se recurre al modelo de planificación',async () => {
  for (const status of [0,429,503,'timeout']) {
    const calls = []
    const result = await interpretarTurno(dune,today,{env,reserveGroq:async () => Boolean(status),
      fetch:async url => {
        calls.push(url)
        if (url.includes('api.groq.com') && status === 'timeout') throw new DOMException('timeout','TimeoutError')
        if (url.includes('api.groq.com')) return new Response(null,{status})
        return answer(original,'gemini')
      }})
    assert.equal(result.provider,'gemini')
    assert.equal(calls.length,status ? 2 : 1)
    assert.match(calls.at(-1),/\/lite:generateContent$/)
  }
  const calls = []
  await assert.rejects(interpretarTurno(dune,today,{env:{...env,GEMINI_LITE_MODEL:''},
    fetch:async url => {calls.push(url);return new Response(null,{status:429})}}),/HTTP_429/)
  assert.deepEqual(calls,['https://api.groq.com/openai/v1/chat/completions'])
  await assert.rejects(interpretarTurno('x'.repeat(2801),today,{env,fetch:async () => assert.fail()}),/TURN_SIZE/)
})

test('una orden breve conserva el cuarto de hora sin inventar fecha ni duración',async () => {
  const message = 'Si no está, pon la sesión de cine a las 10 y cuarto de la noche.'
  const args = draft([{tipo:'evento',titulo:'Sesión de cine',condicion:'si_falta',partes:[1,2]}])
  assert.equal(fragmentos(message).length,2)
  const result = await interpretarTurno(message,today,{env,fetch:async () => answer(args)})
  assert.equal(result.encargos[0].hora,'22:15')
  assert.equal(result.encargos[0].fecha,null)
  assert.equal(result.encargos[0].fin,undefined)
})

test('una gestión sin hora no implica una cita ni que haya que concertarla automáticamente',async () => {
  const message = 'Mañana tengo que pasar por la papelería y el viernes voy a una exposición.'
  const args = draft([
    {tipo:'gestion',titulo:'Pasar por la papelería',partes:[1],condicion:'ninguna'},
    {tipo:'evento',titulo:'Exposición',partes:[2],condicion:'ninguna'},
  ])
  const result = await interpretarTurno(message,today,{env,fetch:async () => answer(args)})
  assert.equal(result.encargos[0].operacion,'mencionar')
  assert.equal(result.encargos[0].fecha,'2026-12-28')
  assert.equal(result.encargos[0].hora,null)
  assert.deepEqual(result.encargos[1].faltan,['hora'])
  const atOne = await interpretarTurno(message.replace('a una exposición','a una exposición a la una'),today,{env,fetch:async () => answer(args)})
  assert.equal(atOne.encargos[1].hora,'01:00')
  const atSix = await interpretarTurno(message.replace('a una exposición','a una exposición a las seis de la tarde'),today,{env,fetch:async () => answer(args)})
  assert.equal(atSix.encargos[1].hora,'18:00')
})

test('mover el reloj o cambiar la hora en el texto modifica los datos aunque el proveedor devuelva el mismo agrupamiento',async () => {
  for (const [base,hour,clock,tomorrow,wed] of [
    ['2027-01-01','ocho y media','20:30','2027-01-02','2027-01-06'],
    ['2027-03-27','nueve menos cuarto','20:45','2027-03-28','2027-03-31'],
    ['2027-10-30','23:05','23:05','2027-10-31','2027-11-03'],
  ]) {
    const result = await interpretarTurno(dune.replace('10 y cuarto',hour),base,{env,fetch:async () => answer(original)})
    assert.deepEqual(result.encargos.map(i => i.fecha),[base,tomorrow,wed])
    assert.equal(result.encargos[0].hora,clock)
  }
})
