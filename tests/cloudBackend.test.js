import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { database } from './helpers/tasksDatabase.js'
import { elegirAccionRapida, extraerPlanificacion, transcribirAudio } from '../src/services/llmProvider.js'
import { ejecutarModoPlan } from '../src/services/planningApi.js'

const now = new Date('2026-12-10T07:00:00Z')
const env = {LLM_PRIMARY_PROVIDER:'groq', GEMINI_MODEL:'models/plan', GEMINI_LITE_MODEL:'models/lite',
  GOOGLE_CLIENT_SECRET:'fixture-signing-key',GEMINI_API_KEY:'gemini-test',GROQ_API_KEY:'groq-test',GROQ_MODEL:'test'}
const extracted = {newItems:[{title:'Repasar',quantity:1,estimated_minutes_per_unit:20,estimated:true}],dudas_criticas:[]}
const answer = {candidates:[{content:{parts:[{text:JSON.stringify(extracted)}]}}]}
const response = (data,status=200) => Response.json(data,{status})

test('plan_preview y plan_apply entre invocaciones, sin mutaciones en la vista previa ni duplicados al reintentar', async () => {
  const userId = randomUUID(), supabaseClient = database(), posts = []
  async function fetch(url,init) {
    if (url.includes('calendarList') || url.includes('users/@me/lists?')) return response({})
    if (url.includes('/models/plan:')) return response(answer)
    if (url.endsWith('lists/@default')) return response({id:'clases'})
    assert.ok(url.endsWith('/lists/clases/tasks') && init.method === 'POST')
    posts.push(JSON.parse(init.body))
    return response({id:'google-1'})
  }
  const options = {userId,supabaseClient,fetch,env:{...env,LLM_PRIMARY_PROVIDER:'gemini'},now,accessToken:'test'}
  const preview = await ejecutarModoPlan({mode:'plan_preview',message:'Repasar hoy'},options)
  assert.equal(preview.status,200)
  assert.equal(preview.body.providerUsed,'gemini')
  assert.equal(preview.body.diff.toCreate.length,1)
  assert.equal(posts.length,0)
  const apply = {mode:'plan_apply',planId:preview.body.planId}
  assert.equal((await ejecutarModoPlan({...apply,planId:apply.planId+'x'},options)).status,400)
  assert.equal((await ejecutarModoPlan(apply,{...options,userId:randomUUID()})).status,409)
  for (let i=0;i<2;i++) {
    const result = await ejecutarModoPlan(apply,{...options})
    assert.equal(result.body.receipts[0].google_task_id,'google-1')
  }
  assert.equal(posts.length,1)
})

test('el dictado largo usa memoria, tareas pendientes y horarios para firmar un plan UPV', async () => {
  const userId = randomUUID()
  const date = day => '2026-12-' + day
  const mensaje = 'Organízame esto: repasar el trabajo de Color este finde, preparar la presentación de Norman Foster este finde, ' +
    'el te, 14 páginas del sketchbook, 5 libres y 9 perspectiva, entregar el trabajo grupal de Programación el martes ' +
    'y el examen de Programación el jueves. No sé qué cosas tengo apuntadas ya y cuáles no, pero bueno míralo.'
  const memory = {user_id:userId,title:'Académico y Proyectos UPV',category:'upv',details:[
    'Horario de clases: lunes 09:00 a 12:00.',
    'Evitar bloques de trabajo en jueves salvo petición expresa.',
    '2026-12-14: Exposición Norman Foster',
    '2026-12-15: Entrega Trabajo 3 Programación + Imágenes Color',
    '2026-12-16: Entrega Sketchbook completo + TA4 + TE',
    'TE Diseño: Personaje completo (entrega día 16)',
    '2026-12-17: Presentación Color + Parcial 2 Programación',
    'Contacto para Programación: persona@example.invalid',
  ],fact:'Copia antigua con datos privados'}
  const supabaseClient = database([], [memory,{
    user_id:randomUUID(),title:'Otra memoria',summary:'Examen de Programación de otro usuario',
  }])
  const listed = [
    {id:'google-color',title:'Repasar el trabajo de Color',status:'needsAction',due:date(13)+'T00:00:00Z'},
    {id:'google-unrelated',title:'Renovar pasaporte',status:'needsAction'},
    {id:'google-pages',title:'Sketchbook: libre (1/5)',status:'needsAction',due:date(12)+'T00:00:00Z'},
  ]
  const writes = []
  async function fetch(url,init) {
    if (init.method !== 'GET' && !url.includes('generativelanguage')) writes.push(init.method)
    if (url.includes('calendarList')) return response({})
    if (url.includes('users/@me/lists?')) return response({items:[{id:'tasks-upv',title:'UPV'}]})
    if (url.includes('/lists/tasks-upv/tasks?')) return response({items:listed})
    const request = JSON.parse(init.body)
    const context = JSON.parse(request.contents[0].parts[0].text)
    assert.equal(context.mensaje,mensaje)
    for (const day of [14,15,16,17]) assert.ok(context.memoriaPlanificacion.some(line => line.includes(date(day))))
    assert.ok(context.memoriaPlanificacion.some(line => line.includes('TE Diseño: Personaje completo')))
    assert.deepEqual(context.config.excludedWeekdays,[4])
    assert.deepEqual(context.config.weeklyBusy,[{weekday:1,start:'09:00',end:'12:00'}])
    const pending = context.tareasPendientes.map(({title,lista,preferred_date}) => ({title,lista,preferred_date}))
    assert.deepEqual(pending.sort((a,b) => a.title.localeCompare(b.title)),[
      {title:listed[0].title,lista:'UPV',preferred_date:date(13)},
      {title:listed[2].title,lista:'UPV',preferred_date:date(12)},
    ])
    assert.deepEqual(context.gruposPendientes,[{title:'Sketchbook: libre',lista:'UPV',quantity:1}])
    assert.doesNotMatch(init.body,/persona@example|otro usuario|Copia antigua|Renovar pasaporte|google-color/)
    const task = (id,title,day,extra = {}) => ({id,title,quantity:1,due_date:date(day),lista:'UPV',...extra})
    // Include a repeated task and omitted durations to exercise local normalization too.
    const newItems = [
      task('color',listed[0].title,15),
      task('foster','Preparar la presentación de Norman Foster',14,{preferred_date:date(12)}),
      task('te','TE Diseño: Personaje completo',16),
      task('libre','Sketchbook: libre',16,{quantity:4}),
      task('perspectiva','Sketchbook: perspectiva',16,{quantity:9}),
      task('entrega','Entregar Trabajo 3 de Programación',15,{asignatura:'Programación'}),
      task('parcial','Repasar para el parcial de Programación',17,{asignatura:'Programación',preferred_date:date(17)}),
    ]
    const content = {newItems,replanTaskIds:[],dudas_criticas:[
      '¿Cuál es la fecha límite?', '¿Cuánto tiempo necesitas para el TE?', '¿Cuántos minutos por página?',
    ]}
    return response({candidates:[{content:{parts:[{text:JSON.stringify(content)}]}}]})
  }
  const result = await ejecutarModoPlan({mode:'plan_preview',message:mensaje},{
    userId,supabaseClient,fetch,env:{...env,LLM_PRIMARY_PROVIDER:'gemini'},
    now:new Date(date(11)+'T07:00:00Z'),accessToken:'test',
  })
  assert.equal(result.status,200,JSON.stringify(result.body.error))
  assert.deepEqual(result.body.questions,[])
  const {toCreate, toMove, unchanged} = result.body.diff
  assert.deepEqual(toMove,[])
  assert.ok(unchanged.some(task => task.title === listed[0].title))
  assert.ok(!toCreate.some(task => task.title === listed[0].title))
  assert.equal(toCreate.length,17)
  assert.equal(toCreate.filter(task => task.source_id === 'libre').length,4)
  assert.ok(toCreate.every(task => task.lista_nombre === 'UPV' && task.estimated && !task.start.startsWith(date(17))))
  assert.ok(toCreate.some(task => task.start.startsWith(date(14))))
  assert.ok(toCreate.filter(task => task.start.startsWith(date(14))).every(task => task.start >= date(14)+'T11:00:00.000Z'))
  for (const [id,day] of [['foster',14],['te',16],['entrega',15],['parcial',17]]) {
    assert.equal(toCreate.find(t => t.source_id === id).due_date,date(day))
  }
  assert.equal(toCreate.find(t => t.source_id === 'te').title,'TE Diseño: Personaje completo')
  assert.equal(toCreate.find(t => t.source_id === 'entrega').estimated_minutes_per_unit,15)
  assert.ok(toCreate.filter(t => ['entrega','parcial'].includes(t.source_id)).every(t => t.asignatura === 'Programación'))
  const [payload,mac] = result.body.planId.split('.')
  assert.equal(mac,createHmac('sha256',env.GOOGLE_CLIENT_SECRET).update('jarvis:plan:v1:'+payload).digest('base64url'))
  assert.deepEqual(JSON.parse(Buffer.from(payload,'base64url')).diff.toCreate,toCreate)
  assert.deepEqual(writes,[])
})

test('plan_preview deja libres de tareas las clases del lunes 14 y martes 15 del horario UPV', async () => {
  const userId = randomUUID()
  const horario = 'Horario: Lunes-miércoles Dibujo 08:30-11:30 + Historia 12:00-14:00 | Martes-jueves Color 08:30-11:30 + Programación 12:00-14:00'
  const supabaseClient = database([], [{user_id:userId,title:'Académico y Proyectos UPV',details:[horario]}])
  const dates = ['2026-12-14','2026-12-15']
  const newItems = dates.map((day,i) => ({
    id:'repaso-'+i,title:'Repasar el tema '+i,quantity:1,estimated_minutes_per_unit:30,
    preferred_date:day,due_date:day,estimated:false,
  }))
  const preview = await ejecutarModoPlan({mode:'plan_preview',message:'Planifica dos repasos de 30 minutos, uno el lunes y otro el martes'},{
    userId,supabaseClient,env:{...env,LLM_PRIMARY_PROVIDER:'gemini'},accessToken:'test',
    now:new Date('2026-12-11T07:00:00Z'),
    fetch:async (url,init) => {
      if (url.includes('calendarList')) return response({items:[{id:'clases'}]})
      if (url.includes('/calendars/clases/events')) return response({items:[{
        start:{dateTime:'2026-12-15T14:00:00+01:00'},end:{dateTime:'2026-12-15T15:00:00+01:00'},
      }]})
      if (url.includes('users/@me/lists?')) return response({})
      const {contents} = JSON.parse(init.body)
      const {config} = JSON.parse(contents[0].parts[0].text)
      assert.deepEqual(config.weeklyBusy,[1,3,2,4].flatMap(weekday => [
        {weekday,start:'08:30',end:'11:30'},
        {weekday,start:'12:00',end:'14:00'},
        {weekday,start:'11:30',end:'12:00'},
      ]))
      const text = JSON.stringify({newItems,replanTaskIds:[],dudas_criticas:[],restricciones:{weeklyBusy:[],excludedWeekdays:[]}})
      return response({candidates:[{content:{parts:[{text}]}}]})
    },
  })
  assert.equal(preview.status,200,JSON.stringify(preview.body.error))
  assert.ok(preview.body.planId)
  assert.deepEqual(preview.body.diff.toCreate.map(task => [task.start,task.end]), [
    [dates[0]+'T13:00:00.000Z', dates[0]+'T13:30:00.000Z'],
    [dates[1]+'T14:00:00.000Z', dates[1]+'T14:30:00.000Z'],
  ])
})

for (const reason of [429,413,'oversize','shared-budget']) {
  test('Groq pasa a Gemini Lite ante ' + reason, async () => {
    const calls = []
    const result = await extraerPlanificacion(reason === 'oversize' ? 'é'.repeat(5000) : 'Repasar',
      {now:now.toISOString(),history:['privado']},{env,reserveGroq:async () => reason !== 'shared-budget',
        fetch:async (url,init) => {
          calls.push(url)
          assert.ok(!init.body.includes('privado'))
          if (url.includes('api.groq.com')) {
            const body = JSON.parse(init.body)
            assert.ok(Buffer.byteLength(init.body)+body.max_completion_tokens < 8000)
            return response({},reason)
          }
          assert.match(url,/\/models\/lite:generateContent$/)
          return response(answer)
        }})
    assert.equal(result.providerUsed,'gemini')
    assert.equal(calls.length,typeof reason === 'number' ? 2 : 1)
  })
}

test('STT Groq envía un fichero multipart y devuelve el proveedor real', async () => {
  const result = await transcribirAudio('YWJj','audio/webm;codecs=opus',{env:{...env,STT_PROVIDER:'groq',GROQ_STT_MODEL:'whisper-large-v3-turbo'},
    fetch:async (url,init) => {
      assert.equal(url,'https://api.groq.com/openai/v1/audio/transcriptions')
      assert.equal(init.body.get('model'),'whisper-large-v3-turbo')
      assert.equal(await init.body.get('file').text(),'abc')
      return response({text:'  Hola  '})
    }})
  assert.deepEqual(result,{transcript:'Hola',provider:'groq'})
})

test('STT con cuota agotada solo usa Whisper si se configuró el respaldo', async () => {
  const settings = {...env,STT_PROVIDER:'groq',GROQ_STT_MODEL:'test'}
  let localCalls = 0
  const deps = {env:settings,fetch:async () => response({},429),transcribirAudioLocal:async () => {
    localCalls++
    return {provider:'local',transcript:'hola'}
  }}
  await assert.rejects(transcribirAudio('YQ==','audio/mp4',deps),/429/)
  assert.equal(localCalls,0)
  assert.equal((await transcribirAudio('YQ==','audio/mp4',{...deps,env:{...settings,WHISPER_URL:'https://fixture.invalid'}})).provider,'local')
  assert.equal(localCalls,1)
})

test('las acciones rápidas usan el modelo ligero y una herramienta habilitada', async () => {
  const call = {name:'editar_tarea',args:{completed:true,search_title:'Historia'}}
  const result = await elegirAccionRapida('Tacha Historia',[{functionDeclarations:[{name:call.name}]}],'2026-12-10',{
    env:{...env,LLM_PRIMARY_PROVIDER:'gemini'},fetch:async url => {
      assert.match(url,/\/models\/lite:generateContent$/)
      return response({candidates:[{content:{parts:[{functionCall:call}]}}]})
    }})
  assert.deepEqual(result.call,call)
})
