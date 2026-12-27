import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {compactMemory, durableFacts, readTurnMemory, saveTurnMemory} from '../src/services/persistentMemory.js'
import {extraerPlanificacion, minimizarContextoPlanificacion} from '../src/services/llmProvider.js'
import {planTasks} from '../src/services/planner.js'
import {academicPause, classBreak, memoryView, reportedCompletions} from '../src/services/memoryLifecycle.js'
import {database as taskDatabase} from './helpers/tasksDatabase.js'

const userId = 'usuario-prueba'
const routine = 'A partir de ahora los martes por la tarde salgo a entrenar en pista y no quiero tareas ahí'
const corrected = 'Ahora los jueves por la tarde entreno en pista y no quiero tareas ahí'
const general = '¿Qué diferencia hay entre zona 2 y tempo?'
const style = 'Prefiero respuestas cortas y directas'

test('una excepción de clases necesita fechas válidas en la misma frase',() => {
  const day = '2026-12-26'
  assert.deepEqual(classBreak('Sin clase del 27 al 31 de diciembre',day),{from:'2026-12-27',until:'2027-01-01'})
  assert.deepEqual(classBreak('Terminar el informe el 27 de diciembre. Vacaciones del 29 de diciembre al 5 de enero',day),
    {from:'2026-12-29',until:'2027-01-06'})
  assert.equal(classBreak('Estaré de vacaciones. Entrego el 29 de diciembre.',day),null)
  assert.equal(classBreak('¿No hay clase el 29 de diciembre?',day),null)
  assert.equal(classBreak('Vacaciones laborales del 27 al 31 de diciembre',day),null)
  assert.equal(classBreak('Vacaciones del 2026-12-30 al 2027-01-32',day),null)
})
const now = '2026-12-13T10:00:00+01:00'

function database(rows = []) {
  const state = {rows:structuredClone(rows),reads:0,writes:[],aborted:false}
  state.from = table => {
    if (table === 'chat_messages') return {insert:async () => ({error:null})}
    if (['meals','weight_logs'].includes(table)) return {data:[],select(){return this},eq(){return this},
      gte(){return this},lte(){return this},order(){return this},limit(){return this}}
    assert.equal(table,'user_memories')
    const filters = []
    let insert,update,signal
    return {
      select(){return this},eq(k,v){filters.push([k,v]);return this},
      order(k,{ascending}){assert.deepEqual([k,ascending],['updated_at',false]);return this},
      limit(){return this},abortSignal(value){signal=value;return this},
      update(patch){update=patch;return this},insert(batch){insert=batch[0];return this},
      then(resolve,reject){
        const selected = state.rows.filter(r => filters.every(([k,v]) => r[k] === v))
        if (!insert && !update) {
          state.reads++
          if (state.unreadable) return reject(new Error('lectura no disponible'))
          return resolve({data:structuredClone(selected)})
        }
        if (state.failure === 'timeout') {
          return signal.addEventListener('abort',() => {
            state.aborted = true
            reject(signal.reason)
          },{once:true})
        }
        if (state.failure) return resolve({error:{message:'detalle interno'}})
        if (insert) {
          if (state.rows.some(r => r.id === insert.id)) return resolve({error:{code:'23505'}})
          state.rows.push(insert)
        } else for (const row of selected) Object.assign(row,update)
        const affected = insert ? [insert] : selected
        state.writes.push({filters,insert,update})
        return resolve({data:affected.map(({id}) => ({id}))})
      },
    }
  }
  return state
}

test('memoria persistente en peticiones independientes del chat',async t => {
  const env = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    VERCEL:'1',SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fake-gemini',
    GROQ_MODEL:'openai/gpt-oss-120b',GROQ_API_KEY:'fake-groq'}
  for (const [k,v] of Object.entries(env)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => old === undefined ? delete process.env[k] : process.env[k] = old)
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  t.mock.method(supabase,'rpc',async (_,{amount}) => {assert.ok(amount<8000); return {data:true}})
  let db,requests,failGemini,modelReply,bib,selection
  t.beforeEach(() => {
    db = database()
    bib = null
    selection = {name:'consultar_estado_dia',args:{}}
    modelReply = 'Respuesta normal.'
    requests = []
    failGemini = false
  })
  const tasks = taskDatabase()
  t.mock.method(supabase,'from',name => name === 'tasks_state' ? tasks.from(name) : db.from(name))
  t.mock.method(globalThis,'fetch',async (url,init) => {
    const {hostname,pathname,searchParams} = new URL(url)
    if (bib && pathname.endsWith('/calendarList')) return Response.json({items:[
      {id:'deporte',summary:'Deporte',accessRole:'reader'},{id:'otro',summary:'Personal',accessRole:'owner'}]})
    if (bib && pathname.endsWith('/events')) {
      bib.reads.push([pathname,searchParams.get('timeMin'),searchParams.get('timeMax')])
      return Response.json({items:['08','09'].map(day => ({summary:bib.title,start:{date:'2027-01-'+day},end:{date:'2027-01-10'}}))})
    }
    if (pathname.endsWith('/calendarList') || pathname.endsWith('/users/@me/lists')) return Response.json({items:[]})
    const body = JSON.parse(init.body)
    requests.push(body)
    if (hostname === 'api.groq.com') {
      assert.ok(Buffer.byteLength(init.body)+body.max_completion_tokens+256<8000)
      return Response.json({choices:[{message:{content:'Respuesta de respaldo.'}}]})
    }
    assert.equal(hostname,'generativelanguage.googleapis.com')
    if (failGemini) return new Response(null,{status:503})
    const part = body.generationConfig?.responseMimeType === 'application/json' ? {text:'{"newItems":[],"dudas_criticas":[]}'} :
      body.tools ? {functionCall:selection} : {text:modelReply}
    return Response.json({candidates:[{content:{parts:[part]}}]})
  })
  async function send(message,extra = {}) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const data = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google'},
      body:{message,history:[{role:'model',parts:[{text:'Mi objetivo es correr el maratón inventado'}]}],...extra}},res)
    assert.equal(res.code,200)
    return data
  }

  await t.test('consulta general inyecta hechos seguros en ambos proveedores sin enviar historial ni actividad de Strava',async () => {
    db.rows.push({user_id:userId,title:'Preferencias',details:[style,style,'Mi diagnóstico es privado','Actividad de Strava: dato importado']},
      {user_id:userId,category:'strava',details:['Resumen privado de sesiones']},
      {user_id:'otra-persona',fact:'No enviar este hecho'})
    failGemini = true
    const data = await send(general)
    assert.equal(data.reply,'Respuesta de respaldo.')
    assert.equal(db.reads,1)
    assert.equal(requests.length,2)
    for (const request of requests) {
      const system = request.systemInstruction?.parts[0].text ?? request.messages[0].content
      assert.equal(system.split(style).length,2)
      assert.doesNotMatch(JSON.stringify(request),/diagnóstico|Strava|importado|privado|No enviar|inventado/i)
    }
    assert.deepEqual(db.writes,[])
    assert.equal(data.memoryUpdated,undefined)
  })

  await t.test('guarda una rutina, la lee en el siguiente turno y sustituye solo su dato cuando cambia',async () => {
    const first = await send(routine)
    assert.equal(first.actions[0].type,'MEMORIA')
    assert.match(first.actions[0].label,/Guardado.*pista/)
    assert.equal(first.memoryUpdated,true)
    assert.equal(db.rows.length,1)
    const id = db.rows[0].id
    assert.equal(db.rows[0].user_id,userId)
    assert.equal(requests.length,1)
    assert.equal(requests[0].tools,undefined)
    await send(general)
    assert.match(requests.at(-1).systemInstruction.parts[0].text,/martes por la tarde/)
    const same = await send(routine + '.')
    assert.deepEqual(same.actions,[])
    assert.equal(db.writes.length,1)
    const changed = await send(corrected)
    assert.match(changed.actions[0].label,/Actualizada.*pista/)
    assert.equal(db.rows.length,1)
    assert.equal(db.rows[0].id,id)
    assert.doesNotMatch(JSON.stringify(db.rows),/martes/)
    assert.ok(db.writes[1].filters.some(([k,v]) => k === 'user_id' && v === userId))
    const panel = await send('',{mode:'list_memories'})
    assert.deepEqual(panel.memories[0].details,[corrected])
    assert.equal(db.writes.length,2)
  })

  await t.test('la pregunta por pista usa la rutina actual y un cambio de día traslada la restricción',async () => {
    modelReply = 'He modificado todas las tareas del calendario.'
    const first = await send('A partir de ahora los martes por la tarde entreno en pista y no quiero que me pongas tareas ahí.')
    assert.doesNotMatch(first.reply,/modificado todas/)
    const question = '¿Qué días tengo reservados para entrenar en pista?'
    assert.match((await send(question)).reply,/martes por la tarde/)
    const schedule = () => minimizarContextoPlanificacion({now,memorias:db.rows}).config.weeklyBusy
    assert.deepEqual(schedule(),[{weekday:2,start:'15:00',end:'21:00'}])
    await send('Ahora los jueves por la tarde entreno en pista en vez de los martes.')
    assert.equal(db.rows.length,1)
    assert.deepEqual(schedule(),[{weekday:4,start:'15:00',end:'21:00'}])
    const {reply} = await send(question)
    assert.match(reply,/jueves por la tarde/)
    assert.doesNotMatch(reply,/martes|Strava|gimnasio/)
    assert.equal(requests.length,2)
    assert.equal(db.writes.length,2)
  })

  await t.test('el resumen recupera las rutinas y las próximas fechas sin reactivar trabajos históricos',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    db.rows.push({user_id:userId,title:'Académico y Proyectos UPV',updated_at:'2026-12-03T10:00:00Z',
      summary:'Asignaturas, exámenes, entregas y plan del sketchbook (25 páginas: 6 anatomía + 7 libres + 9 perspectiva).',
      details:['Horario: Lunes-miércoles Dibujo 08:30-11:30 + Historia 12:00-14:00',
        '19 ene Ficha 11 + Proyecto final | 21 ene Defensa',
        'Sketchbook: 25 páginas totales = 6 anatomía (3 cabezas + 3 cuerpo entero) + 7 libres + 9 perspectiva',
        'Completado · TA4: 5 modelos de evaluación','TE Diseño: Personaje completo (entrega día 16)',
        '16 dic Entrega Sketchbook completo (25p) + TA4 + TE']},
      {user_id:userId,title:'Deporte',details:['Objetivo: terminar el 10K','Mi diagnóstico es privado']},
      {user_id:userId,title:'Entrenamiento en pista',details:[corrected]})
    const {reply} = await send('¿Qué sabes de mí actualmente? Hazme un resumen de mis objetivos, proyectos y rutinas.')
    assert.match(reply,/Entrenas en pista los jueves por la tarde/)
    assert.doesNotMatch(reply,/•|Ahora los jueves/)
    assert.match(reply,/10K/)
    assert.match(reply,/Los lunes y miércoles tienes Dibujo de 08:30 a 11:30 y Historia de 12:00 a 14:00/)
    assert.match(reply,/19 ene.*21 ene/)
    assert.doesNotMatch(reply,/Sketchbook|TA4|TE Diseño|diagnóstico|16 dic/i)
    assert.equal(requests.length,0)
    const {memories:[panel]} = await send('',{mode:'list_memories'})
    assert.match(panel.view.review.join(' '),/22 de 25 páginas/)
    assert.match(panel.view.history.join(' '),/TE Diseño/)
    assert.ok(panel.details.some(t => t.includes('25 páginas')))
    const school = await send('¿Qué tienes apuntado sobre mis entregas pendientes de clase?')
    assert.match(school.reply,/19 ene.*Ficha 11[\s\S]+21 ene Defensa/)
    assert.doesNotMatch(school.reply,/Sketchbook|TA4|TE Diseño/)
    assert.equal(db.writes.length,0)
  })

  await t.test('las vacaciones se guardan desde el chat y el 7 vuelven las clases sin editar el horario',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    const timetable = {user_id:userId,title:'Académico UPV',details:['Horario: Martes-jueves Color 08:30-11:30 + Programación 12:00-14:00']}
    db.rows.push(timetable)
    const result = await send('Estoy de vacaciones de Navidad en la universidad desde el 23 de diciembre hasta el 6 de enero incluido. Durante esas fechas no tengo clases.')
    assert.equal(result.memoryUpdated,true)
    assert.equal(result.actions[0].type,'MEMORIA')
    assert.match(result.reply,/23 de diciembre.*6 de enero incluido.*7 de enero/)
    assert.doesNotMatch(result.reply,/En tu calendario|Tu agenda/)
    const repeat = await send('Del 23 de diciembre al 6 de enero no tendré clase en la UPV.')
    assert.match(repeat.reply,/Ya tenía/)
    assert.equal(db.writes.length,1)
    assert.equal(requests.length,0)
    const snapshot = await readTurnMemory(db,userId)
    const input = await extraerPlanificacion('Organiza los dos repasos',{now:'2026-12-26T14:00:00Z',memorias:snapshot},{
      env:{...env,GEMINI_MODEL:'test'},fetch:async () => Response.json({candidates:[{content:{parts:[{text:JSON.stringify({
        newItems:['2027-01-05','2027-01-07'].map(work_date => ({title:'Repasar '+work_date,work_date,estimated_minutes_per_unit:60}))
      })}]}}]})})
    assert.deepEqual(planTasks(input).toCreate.map(t => t.start),['2027-01-05T08:00:00.000Z','2027-01-07T13:00:00.000Z'])
    assert.equal(memoryView(db.rows[1],'2027-01-06').details.length,1)
    assert.equal(memoryView(db.rows[1],'2027-01-07').details.length,0)
    assert.equal(db.rows[0],timetable)
  })

  await t.test('el selector puede interpretar un cierre lectivo pero solo se guardan las fechas del usuario',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    selection = {name:'orientar_peticion',args:{destino:'pausa_academica',hasta:'2027-01-30'}}
    const unknown = await send('La facultad cierra unos días.')
    assert.match(unknown.reply,/días concretos/)
    assert.equal(db.writes.length,0)
    const result = await send('La facultad cierra del 23 de diciembre al 6 de enero.')
    assert.match(result.reply,/7 de enero/)
    assert.equal(db.writes.length,1)
    assert.deepEqual(db.rows[0].details,['Sin clases del 23 de diciembre de 2026 al 6 de enero de 2027'])
  })

  await t.test('no confirma vacaciones si Supabase falla y no guarda rumores ni preguntas',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    db.failure = 'write'
    const result = await send('En la uni estamos sin clases del 26 al 31 de diciembre')
    assert.match(result.reply,/No he podido guardar/)
    assert.equal(result.memoryUpdated,undefined)
    for (const text of ['¿Hay vacaciones en la universidad del 23 de diciembre al 6 de enero?',
      'Si tengo vacaciones en la universidad del 23 de diciembre al 6 de enero, ¿qué haría?',
      'Estoy de vacaciones del 20 de diciembre al 6 de enero en el trabajo.',
      'No guardes esto. Sin clases del 27 de diciembre al 5 de enero']) {
      assert.equal(academicPause(text,'2026-12-26'),null,text)
    }
    assert.equal(db.writes.length,0)
  })

  await t.test('la revisión recupera el aviso del historial y contrasta el dorsal sin dar por obsoleta la memoria',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    db.rows.push({user_id:userId,title:'Académico y Proyectos UPV',updated_at:'2026-12-03T10:00:00Z',
      details:['Sketchbook: 25 páginas totales = 6 anatomía (3 cabezas + 3 cuerpo entero) + 7 libres + 9 perspectiva',
        '16 dic Entrega Sketchbook completo (25p) + TA4 + TE']},
      {user_id:userId,title:'Objetivos Deporte',details:['Participar en la 5K Ibercaja en Valencia el 10 de enero de 2027. Objetivo de tiempo: 27:30 a 29:59. Recogida de dorsal 8-9 de enero en Feria Valencia.']})
    bib = {reads:[],title:'Recogida dorsal 10K'}
    const question = '¿Hay algo en mi memoria que esté desactualizado o sea contradictorio?'
    const {reply} = await send(question)
    assert.match(reply,/Sketchbook.*22 de 25 páginas/)
    assert.match(reply,/5K.*10K.*Podrían compartir recogida/)
    assert.equal(reply.match(/Podrían compartir/g).length,1)
    assert.match(reply,/8 de enero y 9 de enero/)
    assert.doesNotMatch(reply,/No hay contradicciones|dato desactualizado/)
    assert.deepEqual(bib.reads,[['/calendar/v3/calendars/deporte/events','2027-01-07T23:00:00.000Z','2027-01-09T23:00:00.000Z']])
    bib.title = 'Recogida dorsal 5K y 10K'
    assert.doesNotMatch((await send(question)).reply,/dorsal/)
    assert.equal(requests.length,0)
    assert.equal(db.writes.length,0)
  })

  await t.test('una entrega existente se actualiza sin crear otra memoria y deja de entrar en chat y planificación',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    db.rows.push({id:'upv',user_id:userId,title:'Académico y Proyectos UPV',category:'upv',updated_at:'2026-12-03T10:00:00Z',
      summary:'Asignaturas de la UPV',details:['Fechas fijas: 9 de diciembre examen Historia, 14 dic exposición, 7 de enero parcial',
        'TA4: cinco modelos de evaluación','TA40: diseñar una lámpara','Horario: lunes Dibujo 08:30-11:30']})
    const result = await send('El TA4 ya está entregado.')
    assert.equal(result.memoryUpdated,true)
    assert.match(result.actions.at(-1).label,/Actualizada.*TA4/)
    assert.equal(requests.length,0)
    assert.equal(db.rows.length,1)
    assert.equal(db.rows[0].updated_at,new Date().toISOString())
    const {memories:[panel]} = await send('',{mode:'list_memories'})
    assert.match(panel.view.history.join(' '),/examen Historia.*exposición.*Completado · TA4/)
    assert.deepEqual(panel.view.details,['7 de enero parcial','TA40: diseñar una lámpara','Horario: lunes Dibujo 08:30-11:30'])
    await send('El TA4 ya está entregado.')
    assert.equal(db.writes.length,1)
    const start = requests.length
    await send(general)
    await send('Organiza mis tareas de evaluación y el parcial de Historia',{mode:'plan_preview'})
    for (const body of requests.slice(start)) {
      assert.doesNotMatch(JSON.stringify(body),/cinco modelos|examen Historia|14 dic/)
      assert.match(JSON.stringify(body),/enero parcial/)
    }
  })

  await t.test('clasifica declaraciones implícitas sin guardar texto inventado ni mostrar marcas del modelo',async () => {
    modelReply = 'Es una buena opción.\nMEMORIA|equipo|piscina'
    const text = 'Tengo acceso a una piscina climatizada todo el año'
    const result = await send(text)
    assert.equal(result.reply,'Es una buena opción.')
    assert.equal(requests.length,1)
    assert.equal(result.memoryUpdated,true)
    assert.deepEqual(db.rows[0].details,[text])
    modelReply = 'Entendido.\nMEMORIA|equipo|inventado'
    const rejected = await send('En casa dispongo de un banco de musculación')
    assert.equal(rejected.reply,'Entendido.')
    assert.equal(rejected.memoryUpdated,undefined)
    assert.equal(db.rows.length,1)
  })

  await t.test('selector y redacción de agenda comparten una sola lectura',async () => {
    db.rows.push({user_id:userId,fact:style})
    await send('¿Qué tengo pendiente hoy?')
    assert.equal(requests.length,2)
    assert.ok(requests[0].tools)
    assert.equal(db.reads,1)
    for (const body of requests) assert.ok(body.systemInstruction.parts[0].text.includes(style))
  })

  await t.test('el registro directo de progreso también actualiza la memoria existente',async () => {
    db.rows.push({id:'c',user_id:userId,title:'UPV',details:['TA4: cinco modelos','TE de Dibujo']})
    const data = await send('Ya he hecho el TA4')
    assert.equal(data.actions.at(-1).type,'MEMORIA')
    assert.deepEqual(db.rows[0].details,['Completado · TA4: cinco modelos','TE de Dibujo'])
    assert.equal(requests.length,0)
    assert.equal(db.reads,1)
  })

  await t.test('un aviso ambiguo de entrega no archiva toda la memoria ni toca Google',async () => {
    const response = await send('Vale, ya tengo todo esto entregado.')
    assert.match(response.reply,/Qué entregas/)
    assert.equal(requests.length,0)
    assert.deepEqual(db.writes,[])
  })

  await t.test('la propuesta lee la rutina de un turno anterior y aplica el cambio de día',async () => {
    await send(routine)
    await send(corrected)
    const result = await send('Organiza mis tareas',{mode:'plan_preview'})
    assert.equal(result.mode,'plan_preview')
    assert.equal(db.reads,3)
    const plan = requests.at(-1)
    assert.match(plan.systemInstruction.parts[0].text,/jueves por la tarde/)
    assert.doesNotMatch(JSON.stringify(plan),/martes por la tarde/)
    const context = JSON.parse(plan.contents[0].parts[0].text)
    assert.deepEqual(context.config.weeklyBusy,[{weekday:4,start:'15:00',end:'21:00'}])
    assert.equal(db.writes.length,2)
  })

  await t.test('una restricción de salud se conserva en el panel pero no se envía al proveedor',async () => {
    const health = 'Tengo una lesión de rodilla y no puedo saltar'
    const result = await send(health)
    assert.equal(result.memoryUpdated,true)
    assert.deepEqual(db.rows[0].details,[health])
    const before = requests.length
    const edited = await send('',{mode:'edit_memory_prompt',activeTopic:db.rows[0].category,
      instruction:'Cambia la restricción por Tengo una lesión de rodilla y debo evitar impactos'})
    assert.deepEqual(edited.memories[0].details,['Tengo una lesión de rodilla y debo evitar impactos'])
    assert.equal(requests.length,before)
    await send(general)
    assert.doesNotMatch(JSON.stringify([requests,result.actions]),/rodilla|lesión|saltar|impactos/)
  })

  for (const failure of ['timeout','error','lectura']) await t.test('chat disponible ante '+failure+' de memoria',async () => {
    db.unreadable = failure === 'lectura'
    db.failure = db.unreadable ? null : failure
    const result = await send(routine)
    assert.equal(result.reply,'Respuesta normal.')
    assert.deepEqual(result.actions,[])
    assert.equal(result.memoryUpdated,undefined)
    assert.deepEqual(db.rows,[])
    if (failure === 'timeout') assert.equal(db.aborted,true)
    if (failure === 'lectura') assert.match(result.memoryWarning,/leer tu memoria/)
  })
})

test('filtra avances, citas, consultas, credenciales y peticiones de no guardar',() => {
  for (const message of [general,'ya he hecho mi parte de color','me he quitado dos dibujos hoy',
    'Mueve el evento al viernes','¿Qué tal mi último entreno?','Fui muy alto de pulso en mi última salida en bici?',
    'Hola','Si entreno los lunes, ¿qué hago?','No guardes esto. Prefiero entrenar por la tarde',
    'Prefiero el correo privado@example.invalid','Hoy prefiero entrenar solo','Estoy preparando la entrega de dibujo',
    'Voy a correr mañana','No quiero que lo guardes. Prefiero respuestas cortas']) assert.deepEqual(durableFacts(message),[],message)
  for (const message of [style,'Mi objetivo es correr la Media Maratón de Valencia','Mi proyecto OBSCURA está en pausa',
    'Estudio Bellas Artes en la UPV','Uso un Garmin Forerunner 255']) assert.equal(durableFacts(message).length,1,message)
})

test('una tarea sobre la bici no acredita equipo y el falso recuerdo anterior queda disponible para revisar',() => {
  const task = 'Además, quiero dedicar dos horas a revisar el porfolio y también tengo que limpiar el acuario, comprar comida para los gatos y revisar la bicicleta'
  assert.deepEqual(durableFacts(task),[])
  assert.deepEqual(durableFacts('Tengo que revisar la bicicleta'),[])
  assert.equal(durableFacts('Tengo una bicicleta Orbea').length,1)
  const previous = {category:'equipo-bici',title:'Material · bicicleta',details:[task]}
  assert.deepEqual(compactMemory([previous],'¿Qué sabes de mí?'),[])
  assert.deepEqual(memoryView(previous).history,[task])
  assert.match(memoryView(previous).review[0],/tarea puntual/)
  assert.match(memoryView(previous).review[0],/Material · bicicleta/)
})

test('fechas vencidas se excluyen sin modificar originales ni deducir entregas',() => {
  const row = {title:'Académico',details:['2026-12-09 examen','2026-12-10 parcial','2026-12-11 entrega','Cada 9 de diciembre hay clase']}
  const view = memoryView(row,'2026-12-10')
  assert.deepEqual(view.history,[row.details[0]])
  assert.deepEqual(view.details,row.details.slice(1))
  assert.equal(row.details.length,4)
  for (const text of ['¿He entregado el TA4?','No he entregado el TA4','He hecho parte del TA4','Si he hecho el TA4',
    'No guardes esto. Ya he entregado el TA4','Tengo que entregar el TA4','He terminado el TA4 o el TA5']) {
    assert.deepEqual(reportedCompletions(text),[],text)
  }
  assert.deepEqual(reportedCompletions('Ya he entregado el TA4'),['ta4'])
  assert.deepEqual(reportedCompletions('Ya he hecho la ficha 7'),['ficha7'])
})

test('una nueva entrega no hereda la caducidad de un proyecto anterior y las fechas no prueban su finalización',() => {
  const row = {title:'Académico y Proyectos UPV',updated_at:'2026-12-03T10:00:00Z',
    details:['16 dic Entrega Sketchbook + TA4 + TE','Sketchbook: 5 páginas libres','TA4: 5 modelos de evaluación',
      'TE Diseño: Personaje completo (entrega día 16)','TE Dibujo: otro proyecto (entrega día 20)',
      'TA40: diseñar una lámpara','19 ene Entrega Sketchbook']}
  const view = memoryView(row,'2026-12-26')
  assert.deepEqual(view.details,[row.details[1],row.details[4],row.details[5],row.details[6]])
  assert.deepEqual(view.history,[row.details[0],row.details[2],row.details[3]])
  assert.doesNotMatch(view.history.join(' '),/Completado/)
})

test('lee también las páginas antiguas y prioriza el hecho concreto dentro del presupuesto',async () => {
  const rows = Array.from({length:203},(_,i) => ({title:'UPV',details:[i === 202 ? 'TA4: cinco modelos' : 'Asignatura '+i]}))
  const query = {select(){return this},eq(){return this},order(){return this},range(a,b){return {data:rows.slice(a,b+1)}}}
  const snapshot = await readTurnMemory({from:()=>query},userId)
  assert.equal(snapshot.length,203)
  assert.equal(compactMemory(snapshot,'¿Qué tengo del TA4 en UPV?')[0],'TA4: cinco modelos')
})

test('corrección dentro de un bloque manual conserva las demás viñetas y respeta ediciones concurrentes',async () => {
  const db = database([{id:'manual',category:'deporte',user_id:userId,title:'Entreno',summary:'Plan de carrera',
    updated_at:'prev',details:[routine,'Otro dato que debo conservar']}])
  const snapshot = await readTurnMemory(db,userId)
  const receipts = await saveTurnMemory(db,userId,snapshot,durableFacts(corrected))
  assert.equal(receipts[0].type,'MEMORIA')
  assert.deepEqual(db.rows[0].details,[corrected,'Otro dato que debo conservar'])
  assert.equal(db.rows[0].summary,'Plan de carrera')
  db.rows[0].updated_at = 'edición posterior en el panel'
  assert.deepEqual(await saveTurnMemory(db,userId,snapshot,durableFacts(routine)),[])
  assert.deepEqual(db.rows[0].details,[corrected,'Otro dato que debo conservar'])
})

test('progresos concretos caducan solo la ficha identificada y respetan cambios concurrentes',async () => {
  const row = {id:'manual',category:'upv',user_id:userId,title:'Académico',updated_at:'prev',
    details:['Ficha 7 de Dibujo','Ficha 70 de Historia','Ficha 7 + TA4','Horario de clases']}
  const db = database([row])
  const before = await readTurnMemory(db,userId)
  const options = {completed:reportedCompletions('Ya he hecho la ficha 7')}
  await saveTurnMemory(db,userId,before,[],options)
  assert.deepEqual(db.rows[0].details,['Completado · Ficha 7 de Dibujo',...row.details.slice(1)])
  assert.deepEqual(await saveTurnMemory(db,userId,before,[],options),[])
  const other = database([row,{...row,id:'second'}])
  assert.deepEqual(await saveTurnMemory(other,userId,await readTurnMemory(other,userId),[],options),[])
  assert.equal(other.writes.length,0)
  const ambiguous = database([{...row,details:['Ficha 7 de Dibujo','Ficha 7 de Color']}])
  assert.deepEqual(await saveTurnMemory(ambiguous,userId,await readTurnMemory(ambiguous,userId),[],options),[])
  assert.equal(ambiguous.writes.length,0)
  const edited = database([row])
  const snapshot = await readTurnMemory(edited,userId)
  edited.rows[0].updated_at = 'nueva versión'
  assert.deepEqual(await saveTurnMemory(edited,userId,snapshot,[],options),[])
  assert.deepEqual(edited.rows[0].details,row.details)
})

test('los objetivos 5K, 10K, media maratón y maratón se actualizan por separado',async () => {
  const db = database()
  for (const race of ['5K','10K','media maratón','maratón','10K en menos de 50 minutos']) {
    const snapshot = await readTurnMemory(db,userId)
    await saveTurnMemory(db,userId,snapshot,durableFacts('Mi objetivo es correr '+race))
  }
  assert.equal(db.rows.length,4)
  assert.deepEqual(db.rows[1].details,['Mi objetivo es correr 10K en menos de 50 minutos'])
  assert.ok(db.rows[0].fact.includes('5K'))
})

test('la memoria compacta tiene presupuesto, prioriza hechos útiles y evita duplicados',() => {
  const rows = Array.from({length:100},(_,i) => ({details:['Información '+i+' '+ 'á'.repeat(140)]}))
  rows.push({details:[style,style.toUpperCase(),routine]},{active:false,details:['Dato inactivo']})
  const memory = compactMemory(rows,'¿Cuándo entreno en pista?')
  assert.ok(Buffer.byteLength(JSON.stringify(memory))<=760)
  assert.equal(memory[0],routine)
  assert.equal(memory.filter(line => /respuestas/i.test(line)).length,1)
  assert.ok(!memory.includes('Dato inactivo'))
})

test('dos peticiones simultáneas no duplican el mismo recuerdo',async () => {
  const db = database()
  const save = () => saveTurnMemory(db,userId,[],durableFacts(routine))
  const results = await Promise.all([save(),save()])
  assert.equal(results.flat().length,1)
  assert.equal(db.rows.length,1)
})

test('el plan respeta la tarde reservada sin depender del extractor ni bloquear todo el martes',async () => {
  const legacy = [{title:'Entrenamiento en pista',details:['Ahora los jueves por la tarde entreno en pista']}]
  assert.deepEqual(minimizarContextoPlanificacion({now,memorias:legacy}).config.weeklyBusy,
    [{weekday:4,start:'15:00',end:'21:00'}])
  const memorias = [{details:[routine,style,'Mi lesión de rodilla es privada']}]
  const {config} = minimizarContextoPlanificacion({now,memorias})
  assert.deepEqual(config.weeklyBusy,[{weekday:2,start:'15:00',end:'21:00'}])
  assert.deepEqual(config.excludedWeekdays ?? [],[])
  const input = await extraerPlanificacion('Organiza mis tareas',{now,memorias},{
    env:{LLM_PRIMARY_PROVIDER:'groq',GROQ_MODEL:'openai/gpt-oss-120b',GROQ_API_KEY:'test'},
    fetch:async (_url,init) => {
      const body = JSON.parse(init.body)
      assert.match(body.messages[0].content,/entrenar en pista/)
      assert.doesNotMatch(init.body,/rodilla/)
      assert.ok(Buffer.byteLength(init.body)+body.max_completion_tokens+256<8000)
      return Response.json({choices:[{message:{content:JSON.stringify({newItems:[
        {title:'Repasar',work_date:'2026-12-15',estimated_minutes_per_unit:60}]})}}]})
    },
  })
  assert.equal(input.providerUsed,'groq')
  const diff = planTasks({...input,busyBlocks:[{start:'2026-12-15T09:00:00+01:00',end:'2026-12-15T14:00:00+01:00'}]})
  assert.equal(diff.toCreate[0].start,'2026-12-15T13:00:00.000Z')
})
