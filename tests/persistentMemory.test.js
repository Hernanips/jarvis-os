import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {compactMemory, durableFacts, readTurnMemory, saveTurnMemory} from '../src/services/persistentMemory.js'
import {extraerPlanificacion, minimizarContextoPlanificacion} from '../src/services/llmProvider.js'
import {planTasks} from '../src/services/planner.js'
import {database as taskDatabase} from './helpers/tasksDatabase.js'

const userId = 'usuario-prueba'
const routine = 'A partir de ahora los martes por la tarde salgo a entrenar en pista y no quiero tareas ahí'
const corrected = 'Ahora los jueves por la tarde entreno en pista y no quiero tareas ahí'
const general = '¿Qué diferencia hay entre zona 2 y tempo?'
const style = 'Prefiero respuestas cortas y directas'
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
  let db,requests,failGemini,modelReply
  t.beforeEach(() => {
    db = database()
    modelReply = 'Respuesta normal.'
    requests = []
    failGemini = false
  })
  const tasks = taskDatabase()
  t.mock.method(supabase,'from',name => name === 'tasks_state' ? tasks.from(name) : db.from(name))
  t.mock.method(globalThis,'fetch',async (url,init) => {
    const {hostname,pathname} = new URL(url)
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
      body.tools ? {functionCall:{name:'consultar_estado_dia',args:{}}} : {text:modelReply}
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
