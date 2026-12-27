import test from 'node:test'
import assert from 'node:assert/strict'
import { interpretarTurno } from '../src/services/llmProvider.js'
import { fragmentos, resumenTurno } from '../src/services/semanticTurn.js'
import { database } from './helpers/tasksDatabase.js'

const today = '2026-12-27'
const dictado = 'Vale, a ver, esto no sé si está juntado en el calendario Google, pero esta noche a las 10 y cuarto voy a ver a Dune 3, entonces si no está, juntalo. Mañana tengo que darseos y para darle el regalo cumpleaños a Iván. Y el miércoles he quedado con Claudia para comer y para ir a un par de museos, al de Bellas Artes y al de Ciencias Naturales. Ahí en viveros.'
const inverso = 'El miércoles como con Claudia y después visitamos Bellas Artes y Ciencias Naturales. También me falta concretar el regalo de Iván por la mañana. Ah, y asegúrate de lo de que dure 3 de hoy a las 10 y cuarto figure una sola vez en la agenda.'
const concierto = 'Esta noche a las 9 menos cuarto tengo un concierto, si no está todavía añádelo. Mañana tengo que acordar la entrega de un paquete y el viernes hemos quedado para hacer una excursión y comer juntos al río.'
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
const original = draft([film([1]),gift([2]),outing([3])])
const samples = [
  [dune,original],
  ['El miércoles como con Claudia y vemos Bellas Artes y Ciencias Naturales en Viveros. Antes de eso, mañana, me falta quedar con Iván para su regalo. Cine hoy a las 22:15, Dune 3. Añádelo únicamente si falta.',draft([outing([1]),gift([2]),film([3])])],
  ['si falta en mi agenda mete dune 3 esta noche a las diez y cuarto mañana hay que ver cómo le doy el regalo a iván el miércoles con claudia comida y luego museos de bellas artes y ciencias naturales',original],
  ['A las 22:15 de hoy, Dune 3. Comprueba primero la agenda para que no se repita. Mañana falta concertar la entrega del regalo a Iván. Miércoles, comida con Claudia y museos de Bellas Artes y Ciencias Naturales.',
    draft([film([1,2]),gift([3]),outing([4])])],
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
    {tipo:'evento',titulo:'Comida con el equipo',partes:[3],condicion:'ninguna'},
  ])
  const mixed = await send('Hoy tengo que entregar un paquete y mañana me toca revisar el informe. El viernes, comida con el equipo.')
  assert.deepEqual(mixed.interpretacion.encargos.map(i => i.fecha),[today,'2026-12-28','2027-01-01'])
  assert.equal(requests.splice(0).length,1)
  assert.deepEqual(mixed.actions,[])
  mock = {destino:'lectura'}
  const result = await send(dune)
  assert.match(result.reply,/No he hecho cambios/)
  assert.match(result.reply,/22:15.*Dune 3/)
  assert.match(result.reply,/lunes.*Iván/)
  assert.match(result.reply,/miércoles.*Claudia/)
  assert.doesNotMatch(result.reply,/separarlos en frases/)
  assert.deepEqual(result.actions,[])
  assert.deepEqual(requests.map(r => new URL(r.url).hostname),['api.groq.com','generativelanguage.googleapis.com'])
  assert.ok(requests.every(r => !r.url.includes('plan-escaso')))
})

test('la puntuación y los errores de voz no aíslan muletillas ni la condición del cine',async () => {
  const parts = fragmentos(dictado)
  assert.equal(parts.length,3)
  assert.equal(parts.join(' '),dictado)
  assert.match(parts[0],/Dune 3.*si no está, juntalo/)
  assert.match(parts[1],/regalo.*Iván/)
  assert.match(parts[2],/Claudia.*Bellas Artes.*Ciencias Naturales.*viveros/)
  const trace = []
  const result = await interpretarTurno(dictado,today,{env,onAttempt:m => trace.push(m),
    fetch:async url => url.includes('groq') ? answer(draft([film([1]),outing([3])])) :
      answer(draft([film(['1']),{...gift([2]),condicion:undefined},outing([3])]),'gemini')})
  assert.deepEqual(result.encargos.map(i => [i.fecha,i.hora]),[[today,'22:15'],['2026-12-28',null],['2026-12-30',null]])
  assert.equal(result.encargos[0].condicion,'si_falta')
  assert.deepEqual(trace.map(m => [m.provider,m.result,m.reason,m.fragmentos]),
    [['groq','INVALID_RESPONSE','cobertura',3],['gemini','OK',undefined,3]])
  assert.doesNotMatch(JSON.stringify(trace),/Iván|Claudia|Dune|fixture|regalo/i)
})

test('por la mañana es una franja. Un dictado invertido sin día ni AM/PM deja solo esos datos abiertos',async () => {
  const parts = fragmentos(inverso)
  assert.equal(parts.length,3)
  const args = draft([outing([1]),gift([2]),{...film([3]),titulo:'Dure 3'}])
  const result = await interpretarTurno(inverso,today,{env,fetch:async () => answer(args)})
  const [salida,regalo,cine] = result.encargos
  assert.equal(salida.fecha,'2026-12-30')
  assert.equal(regalo.fecha,null)
  assert.equal(regalo.franja,'mañana')
  assert.deepEqual(regalo.faltan,['fecha'])
  assert.equal(cine.hora,null)
  assert.equal(cine.condicion,'si_falta')
  assert.match(resumenTurno(result),/10:15 o 22:15.*Dure 3.*solo si falta/)
})

test('la cita y la condición del concierto no generan dos compromisos aunque el modelo las duplique',async () => {
  const partes = fragmentos(concierto)
  assert.equal(partes.length,3)
  assert.match(partes[0],/concierto.*si no está/)
  const args = draft([
    {tipo:'evento',titulo:'Concierto esta noche a las 9 menos cuarto',partes:[1],condicion:'ninguna'},
    {tipo:'gestion',titulo:'Añadir concierto si no está registrado',partes:[1],condicion:'si_falta',operacion:'anotar'},
    {tipo:'gestion',titulo:'Acordar entrega de paquete',partes:[2],condicion:'ninguna'},
    {tipo:'evento',titulo:'Excursión y comida al río',partes:[3],condicion:'ninguna'},
  ])
  const result = await interpretarTurno(concierto,today,{env,fetch:async () => answer(args)})
  assert.equal(result.encargos.length,3)
  assert.deepEqual(result.encargos.map(i => i.fecha),[today,'2026-12-28','2027-01-01'])
  assert.equal(result.encargos[0].hora,'20:45')
  assert.equal(result.encargos[0].condicion,'si_falta')
  assert.equal(resumenTurno(result).match(/concierto/gi).length,1)
  args.encargos[1].titulo = 'Añadir la cita del médico'
  await assert.rejects(interpretarTurno(concierto,today,{env,fetch:async () => answer(args)}),/INVALID_RESPONSE/)
})

test('otras actividades se interpretan con las mismas reglas y sin completar horas o destinos',async () => {
  const message = 'Hoy a las 22:15 tengo concierto. Si no figura, añádelo. Mañana hay que acordar la entrega del paquete. El viernes, excursión y picnic junto al río.'
  const args = draft([
    {tipo:'evento',titulo:'Concierto',partes:[1],condicion:'si_falta'},
    {tipo:'gestion',titulo:'Acordar la entrega del paquete',partes:[2],condicion:'ninguna'},
    {tipo:'evento',titulo:'Excursión y picnic junto al río',partes:[3],condicion:'ninguna',restricciones:['junto al río']},
  ])
  const result = await interpretarTurno(message,today,{env,fetch:async () => answer(args)})
  assert.deepEqual(result.encargos.map(i => [i.fecha,i.hora]),[[today,'22:15'],['2026-12-28',null],['2027-01-01',null]])
  assert.deepEqual(result.encargos[2].restricciones,['junto al río'])
  assert.doesNotMatch(resumenTurno(result),/Personal|Dune|Iván/)
})

test('el JSON en texto pasa por la misma validación y un encargo perdido activa Lite',async () => {
  const text = 'Hoy a las 19:00 tengo teatro. Si no está, añádelo. Mañana tengo que concertar una cita para las gafas. El jueves excursión con la asociación.'
  const plan = draft([
    {tipo:'evento',titulo:'Teatro',partes:[1],condicion:'si_falta'},
    {tipo:'gestion',titulo:'Concertar la cita para las gafas',partes:[2]},
    {tipo:'evento',titulo:'Excursión con la asociación',partes:[3]},
  ])
  for (const omit of [true,false]) {
    const calls = []
    const result = await interpretarTurno(text,today,{env,fetch:async url => {
      calls.push(url)
      const json = JSON.stringify(omit ? draft(plan.encargos.slice(0,2)) : plan)
      if (calls.length === 1) return Response.json({choices:[{finish_reason:'stop',message:{content:'```json\n'+json+'\n```'}}]})
      return answer(plan,'gemini')
    }})
    assert.equal(calls.length,omit ? 2 : 1)
    assert.equal(result.encargos.length,3)
    assert.equal(result.encargos[0].hora,'19:00')
    assert.equal(result.encargos[0].condicion,'si_falta')
    assert.equal(result.encargos[2].fecha,'2026-12-31')
  }
})

test('dos citas con un término común mantienen su identidad y su condición',async () => {
  const message = 'Esta noche a las 20:00 tengo un concierto de jazz. Mañana a las 21:00 tengo otro concierto de rock. Si no está, añádelo.'
  const args = draft([
    {tipo:'evento',titulo:'Concierto de jazz',partes:[1],condicion:'ninguna'},
    {tipo:'evento',titulo:'Concierto de rock',partes:[2],condicion:'si_falta'},
  ])
  const result = await interpretarTurno(message,today,{env,fetch:async () => answer(args)})
  assert.deepEqual(result.encargos.map(i => [i.titulo,i.hora,i.condicion]),[
    ['Concierto de jazz','20:00','ninguna'],['Concierto de rock','21:00','si_falta']])
})

test('una interpretación parcial, inventada o sin condición se descarta antes de usar Gemini Lite',async () => {
  for (const broken of [
    {destino:'lectura'}, {destino:'plan_preview'}, draft([]),
    draft(original.encargos.slice(0,2)),
    draft([...original.encargos,gift([2])]),
    draft([film([1,2]),original.encargos[2]]),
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
  const args = draft([{tipo:'evento',titulo:'Sesión de cine',condicion:'si_falta',partes:[1]}])
  assert.deepEqual(fragmentos(message),[message])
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
