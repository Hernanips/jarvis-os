import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { database } from './helpers/tasksDatabase.js'
import { informesProgreso, resolverProgreso } from '../src/services/taskProgress.js'
import { pidePlanificacion } from '../src/services/planningIntent.js'

const report = 'Me he quitado dos dibujos de perspectiva del sketchbook y ya he hecho mi parte del trabajo de color'
const request = 'Quiero que actualices todo lo de clase en general. Ayer no pude hacer dos de las cosas, lo de color y mi parte del trabajo, entonces eso lo voy a hacer hoy. Ayer lo que sí que hice fue quitarme un dibujo de perspectiva, entonces eso yo y ahora voy a hacer, hoy voy a intentar hacer dos más. Entonces eso, y el T por lo menos tener bocetos ya. Eso sí, intenta distribuirlo, lo que me queda del sketchbook en concreto, para eso, para el miércoles en clase, también poder hacer, si eso, uno o dos dibujos, ¿vale? entonces así estos días tendré como más tiempo para hacer otras cosas y tal.'
const day = d => '2026-12-' + d
const userId = randomUUID()
const inventory = [
  ['color','Terminar mi parte del trabajo de Color',12,15,90],
  ['historia','Mi parte del trabajo grupal de Historia',12,14,60],
  ['te','TE Dibujo: Diseño de personaje completo',13,16,90],
  ['libres','Sketchbook: 5 páginas dibujos libres',13,16,150],
  ['p1','Sketchbook: 5 páginas perspectiva',14,16,150],
  ['fichas','Fichas 6 y 9 Proyecto Transversal',14,18,90],
  ['p2','Sketchbook: 4 páginas perspectiva restantes',15,16,120],
].map(([google_task_id,titulo,d,deadline,minutos_estimados]) => ({
  id:randomUUID(),user_id:userId,google_task_id,titulo,lista:'school',estado:'pending',estimated:true,
  fecha_planificada:day(d),fecha_limite:day(deadline),minutos_estimados,creacion_pendiente:false,
  inicio_planificado:day(d)+'T14:00:00Z',updated_at:'1',
}))

test('chat y propuesta sobre el inventario real de UPV del domingo 13', async t => {
  const env = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    VERCEL:'1',SUPABASE_URL:'https://fixture.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture',SUPABASE_KEY:'fixture',
    GOOGLE_CLIENT_SECRET:'fixture',LLM_PRIMARY_PROVIDER:'groq',PLAN_EXTRACTION_PROVIDER:'groq',
    LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b',GROQ_API_KEY:'fixture',GEMINI_MODEL:''}
  for (const [k,v] of Object.entries(env)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => old === undefined ? delete process.env[k] : process.env[k] = old)
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  t.mock.method(supabase,'rpc',async () => ({data:true}))
  async function send(body) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const result = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google'},body},res)
    assert.equal(res.code,200,JSON.stringify(result.error))
    return result
  }

  function fixture(t) {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-13T10:00:00+01:00')})
    const db = database(inventory)
    const writes = [], prompts = []
    const tasks = inventory.map(r => ({id:r.google_task_id,title:r.titulo,status:'needsAction',due:r.fecha_planificada+'T00:00:00Z'}))
    t.mock.method(supabase,'from',name => name === 'chat_messages' ? {insert() {}} : db.from(name))
    t.mock.method(globalThis,'fetch',async (url,init) => {
      const {pathname,hostname} = new URL(url)
      if (pathname.endsWith('/calendarList')) return Response.json({items:[{id:'clase',accessRole:'owner'}]})
      if (pathname.endsWith('/events')) return Response.json({items:[14,15,16].map(d => ({
        summary:'Clase',start:{dateTime:day(d)+'T08:30:00+01:00'},end:{dateTime:day(d)+'T14:00:00+01:00'}}))})
      if (pathname.endsWith('/users/@me/lists')) return Response.json({items:[{id:'school',title:'UPV'}]})
      if (hostname === 'api.groq.com') {
        const {messages} = JSON.parse(init.body)
        const context = JSON.parse(messages[1].content)
        prompts.push({context,system:messages[0].content})
        // Simulate the faulty extraction, including the invented subject and everything forced onto Sunday.
        const content = JSON.stringify({newItems:[{title:'Sketchbook: 6 páginas anatomía',
          quantity:1,lista:'UPV',estimated_minutes_per_unit:420,work_date:day(13)}],
          replanTaskIds:(context.tareasPendientes ?? []).filter(t => /Sketchbook|Color|Fichas/.test(t.title))
            .map(t => ({ref:t.id,preferred_date:day(13)})),dudas_criticas:[]})
        return Response.json({choices:[{message:{content}}]})
      }
      assert.equal(hostname,'tasks.googleapis.com')
      if (init.method === 'GET') return Response.json({items:tasks})
      const body = JSON.parse(init.body)
      const id = init.method === 'POST' ? 'extra-' + writes.length : pathname.split('/').at(-1)
      writes.push({id,method:init.method,body})
      assert.match(pathname,/\/lists\/school\/tasks/)
      if (init.method === 'POST') tasks.push({id,status:'needsAction',...body})
      else {
        assert.equal(init.method,'PATCH')
        Object.assign(tasks.find(task => task.id === id),body)
      }
      return Response.json({id})
    })
    return {db,writes,prompts,tasks}
  }

  await t.test('A · dos dibujos hechos y Color terminado en un solo mensaje, sin borrar',async t => {
    const {db,writes,prompts} = fixture(t)
    const result = await send({message:report})
    assert.equal(result.actions.length,2)
    assert.match(result.reply,/5 páginas perspectiva → Sketchbook: 3 páginas perspectiva/)
    assert.match(result.reply,/Terminar mi parte del trabajo de Color \(Hecha\)/)
    assert.doesNotMatch(result.reply,/borr|elimin/i)
    assert.deepEqual(prompts,[])
    assert.deepEqual(writes,[
      {id:'p1',method:'PATCH',body:{title:'Sketchbook: 3 páginas perspectiva'}},
      {id:'color',method:'PATCH',body:{status:'completed'}},
    ])
    assert.equal(db.records.find(r => r.google_task_id === 'color').estado,'completed')
    assert.equal(db.records.find(r => r.google_task_id === 'p1').minutos_estimados,90)
  })

  await t.test('un avance ambiguo no retoma una petición de borrado anterior ni modifica la otra tarea',async t => {
    const {writes,prompts} = fixture(t)
    const history = [
      {role:'user',parts:[{text:'Borra la tarea de Historia'}]},
      {role:'model',parts:[{text:'No encontré tareas que coincidan con el título y los filtros indicados.'}]},
    ]
    const result = await send({message:'He avanzado dos páginas del sketchbook y ya terminé mi parte del trabajo de Color',history})
    assert.match(result.reply,/concretar/)
    assert.deepEqual(result.actions,[])
    assert.deepEqual(writes,[])
    assert.deepEqual(prompts,[])
  })

  for (const mode of [undefined,'plan_preview']) await t.test('B · '+(mode ?? 'chat normal')+' propone, firma y reutiliza los IDs al confirmar',async t => {
    const {db,writes,prompts,tasks} = fixture(t)
    const result = await send({message:request,mode,config:{maxDailyMinutes:300}})
    assert.equal(result.mode,'plan_preview')
    assert.equal(prompts.length,1)
    assert.match(prompts[0].system,/no inventes categorías/i)
    assert.deepEqual(prompts[0].context.tareasPendientes.filter(t => t.vencida_ayer).map(t => t.title).sort(),
      inventory.slice(0,2).map(t => t.titulo).sort())
    assert.ok(prompts[0].context.tareasPendientes.some(t => /TE Dibujo/.test(t.title)))
    assert.deepEqual(writes,[])
    assert.deepEqual(result.questions,[])
    assert.deepEqual(result.conflicts,[])
    assert.ok(result.planId)
    assert.doesNotMatch(JSON.stringify(result.diff),/anatomía/i)
    const {toMove,toCreate,toUpdate,toComplete,unchanged} = result.diff
    assert.deepEqual(toComplete,[])
    assert.deepEqual(unchanged.map(t => t.google_task_id),['fichas'])
    assert.deepEqual(toMove.map(t => t.google_task_id).sort(),['color','historia'])
    assert.ok(toMove.every(t => t.start.startsWith(day(13))))
    assert.match(toUpdate.find(t => t.google_task_id === 'te').title,/bocetos/)
    const pages = [...toCreate,...toUpdate].filter(t => /Sketchbook/.test(t.title))
    assert.equal(pages.length,4)
    assert.equal(toCreate.length,1)
    assert.equal(new Set(pages.map(t => t.title)).size,pages.length)
    assert.ok(pages.every(t => t.due_date === day(16) && t.lista === 'school' && /perspectiva|dibujos libres/.test(t.title)))
    const count = items => items.reduce((n,t) => n + Number(t.title.match(/(\d+) páginas?/)[1]),0)
    assert.equal(count(pages.filter(t => /perspectiva/.test(t.title))),8)
    assert.equal(count(pages.filter(t => /libres/.test(t.title))),5)
    assert.equal(count(pages.filter(t => t.start.startsWith(day(13)))),2)
    assert.ok([1,2].includes(count(pages.filter(t => t.start.startsWith(day(16))))))
    assert.deepEqual(pages.filter(t => t.preferInClass).map(t => t.preferred_date),[day(16)])
    assert.ok([14,15].every(d => pages.some(t => t.start.startsWith(day(d)))))
    assert.equal(count(pages.filter(t => t.start.startsWith(day(13)) && /perspectiva/.test(t.title))),2)
    assert.equal(pages.some(t => t.start < '2026-12-14T15:30' && t.end > '2026-12-14T14:00'),false)
    assert.ok(pages.every(t => t.start.startsWith(day(13)) || t.start.slice(11,16) >= '13:00'))
    assert.deepEqual(pages.map(t => t.google_task_id).filter(Boolean).sort(),['libres','p1','p2'])
    const approved = {mode:'plan_apply',planId:result.planId}
    const first = await send(approved)
    assert.equal(first.receipts.length,toMove.length+toCreate.length+toUpdate.length)
    const before = structuredClone(writes)
    await send(approved)
    assert.deepEqual(writes,before)
    assert.equal(writes.filter(w => w.method === 'POST').length,pages.length-3)
    assert.equal(count(tasks.filter(t => /Sketchbook/.test(t.title))),13)
    assert.equal(db.records.length,tasks.length)
    // Numbering the new sessions must not break the next progress report.
    const next = await send({message:'Me he quitado dos dibujos de perspectiva del sketchbook'})
    assert.equal(next.actions.length,1)
    assert.deepEqual(writes.at(-1),{id:'p1',method:'PATCH',body:{status:'completed'}})
  })

  await t.test('las finalizaciones del plan se firman, se muestran y solo se escriben una vez',async t => {
    const {writes,prompts} = fixture(t)
    const result = await send({mode:'plan_preview',message:'Ya terminé mi parte del trabajo de color'})
    assert.deepEqual(writes,[])
    assert.deepEqual(prompts,[])
    assert.deepEqual(result.diff.toComplete.map(t => t.google_task_id),['color'])
    assert.deepEqual(result.diff.toCreate,[])
    const approved = {mode:'plan_apply',planId:result.planId}
    await send(approved)
    await send(approved)
    assert.deepEqual(writes,[{id:'color',method:'PATCH',body:{status:'completed'}}])
  })
})

test('avances y ambigüedades nunca autorizan completar bloques ajenos',() => {
  assert.ok(pidePlanificacion('Actualiza todo lo de clase'))
  const tasks = inventory.map(r => ({status:'pending',id:r.id,title:r.titulo,google_task_id:r.google_task_id,
    preferred_date:r.fecha_planificada,lista:r.lista,due_date:r.fecha_limite}))
  const changes = message => resolverProgreso(informesProgreso(message),tasks)
  for (const text of ['Ya terminé mi parte del trabajo de Color', 'Acabé mi parte del trabajo de Color']) {
    assert.equal(changes(text).toComplete[0].google_task_id,'color')
  }
  const progress = changes('He avanzado seis páginas de perspectiva del sketchbook')
  assert.deepEqual(progress.toComplete.map(t => t.google_task_id),['p1'])
  assert.match(progress.toUpdate[0].title,/3 páginas perspectiva restantes/)
  for (const text of ['He avanzado dos páginas del sketchbook','Me he quitado diez dibujos de perspectiva']) {
    const result = changes(text)
    assert.ok(result.questions.length)
    assert.deepEqual(result.toComplete,[])
    assert.deepEqual(result.toUpdate,[])
  }
  assert.deepEqual(informesProgreso('No he hecho lo de Color y voy a hacer dos dibujos'),[])
})
