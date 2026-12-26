import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { database } from './helpers/tasksDatabase.js'
import { elegirAccionRapida, extraerPlanificacion, transcribirAudio } from '../src/services/llmProvider.js'
import { ejecutarModoPlan } from '../src/services/planningApi.js'
import { sincronizarHaciaGoogle } from '../src/services/tasksSync.js'

const now = new Date('2026-12-10T07:00:00Z')
const env = {LLM_PRIMARY_PROVIDER:'groq', GEMINI_MODEL:'models/plan', GEMINI_LITE_MODEL:'models/lite',
  GOOGLE_CLIENT_SECRET:'fixture-signing-key',GEMINI_API_KEY:'gemini-test',GROQ_API_KEY:'groq-test',GROQ_MODEL:'test'}
const extracted = {newItems:[{title:'Repasar',quantity:1,estimated_minutes_per_unit:20,estimated:true}],dudas_criticas:[]}
const answer = {candidates:[{content:{parts:[{text:JSON.stringify(extracted)}]}}]}
const response = (data,status=200) => Response.json(data,{status})

const errands = ['Preparar las láminas de Color','Revisar el contrato','Enviar el presupuesto','Limpiar la bici',
  'Ordenar el estudio','Comprar pienso','Llamar al dentista','Reservar pista','Estudiar Historia','Preparar la mochila',
  'Lavar la ropa','Devolver el libro','Recoger paquete','Revisar las luces','Cambiar la batería','Comprar fruta',
  'Preparar la presentación','Redactar el informe','Revisar matrícula','Regar las plantas']
const twenty = 'Organízame estas 20 tareas:\n'+errands.map((title,i) =>
  (i+1)+') '+(i ? title : 'Preparar 3 láminas de Color')+' en 10 minutos').join('\n')

for (const failure of ['omisión','duplicado','cantidad','ambos']) {
  test('del mensaje con 20 encargos al plan firmado · '+failure,async () => {
    const calls = []
    const userId = randomUUID()
    const supabaseClient = database()
    supabaseClient.rpc = async (_, {amount}) => {assert.ok(amount<8000); return {data:true}}
    const tasks = errands.map((title,index) => ({title,quantity:index ? 1 : 3,estimated_minutes_per_unit:10}))
    const bad = structuredClone(tasks)
    if (failure === 'omisión') bad.splice(16,1)
    else if (failure === 'duplicado') bad[16] = bad[15]
    else bad[0].quantity = 2
    const result = await ejecutarModoPlan({mode:'plan_preview',message:twenty},{
      userId,supabaseClient,now,accessToken:'test',
      env:{...env,LLM_FALLBACK_PROVIDER:'gemini',GROQ_MODEL:'openai/gpt-oss-120b'},
      fetch:async (url,init) => {
        if (url.includes('googleapis.com') && !url.includes('generativelanguage')) {
          assert.equal(init.method,'GET')
          if (url.includes('calendarList')) return response({})
          if (url.includes('users/@me/lists?')) return response({items:[{id:'p',title:'Mis tareas'}]})
          return response({items:[]})
        }
        const body = JSON.parse(init.body)
        if (url.includes('api.groq.com')) {
          calls.push('groq')
          assert.ok(body.max_completion_tokens>1792 && Buffer.byteLength(init.body)+body.max_completion_tokens+256<8000)
          assert.equal(JSON.parse(body.messages[1].content).tareasEsperadas,20)
          return response({choices:[{message:{content:JSON.stringify({newItems:bad})}}]})
        }
        calls.push('gemini')
        assert.match(url,/\/models\/plan:/)
        assert.equal(JSON.parse(body.contents[0].parts[0].text).mensaje,twenty)
        const text = JSON.stringify({newItems:failure === 'ambos' ? bad : tasks})
        return response({candidates:[{content:{parts:[{text}]}}]})
      },
    })
    assert.deepEqual(calls,['groq','gemini'])
    assert.equal(result.status,200)
    if (failure === 'ambos') {
      assert.equal(result.body.planId,null)
      assert.match(result.body.questions.join(' '),/3 láminas.*2/)
      assert.deepEqual(result.body.diff.toCreate,[])
    } else {
      const signed = JSON.parse(Buffer.from(result.body.planId.split('.')[0],'base64url'))
      assert.equal(signed.diff.toCreate.length,22)
      assert.equal(signed.diff.toCreate.filter(t => t.title.includes('Color')).length,3)
      assert.ok(errands.every(title => signed.diff.toCreate.some(t => t.title.startsWith(title))))
      assert.deepEqual(result.body.questions,[])
    }
  })
}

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
  assert.equal(toCreate.length,8)
  const libres = toCreate.filter(task => task.title.startsWith('Sketchbook: libre'))
  assert.equal(libres.reduce((n,task) => n + task.estimated_minutes_per_unit,0),4*40)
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

for (const numbered of [false,true]) test('el dictado de Color y las fichas firma el lunes por la tarde y ordena el sketchbook: ' +
  (numbered ? 'bloques ya numerados' : 'páginas por agrupar'), async () => {
  const mensaje = 'Vale, a ver, quiero que cambies lo de color para hoy, o sea, lo de mi parte del trabajo para hacerla mañana, ¿vale? En algún momento del día, no sé cuándo. Y luego, además tengo que hacer también, que yo creo que intentaré hacerlo mañana también, mi parte, digamos, del trabajo de grupal de historia, ¿vale? ¿Qué es eso? Se expone el 14 o el 16, ya lo veremos. Y luego, lo otro que me queda hacer, o sea, la ficha 7 ya la tenemos enviada, el lunes seguramente nos quedaremos por la tarde para hacer una ficha 6 y 9 del transversal. Y luego, realmente, lo que me queda sería el trabajo de evaluación, el TE de dibujo, que lo tengo que hacer. Eso estaría bien quitarmelo también rapidito, aunque todavía tengo que pensar la idea, porque es diseño en un personaje entero, entonces tengo que ver qué hago. y el sketchbook sí que me quedan todavía 14 páginas, que son 5 dibujos libres y 9 de perspectiva. Entonces eso lo tengo que adelantar bastante, que eso claro, se entrega todo el 16. Estaría bastante bien el sketchbook, se puede terminar el mismo 16 en clase, aún así tenerlo ya prácticamente todo o tenerlo todo hecho si es posible y el de pues antes del 16 también sabes y luego ya está'
  const userId = randomUUID()
  const color = {id:randomUUID(),user_id:userId,titulo:'Mi parte del trabajo de Color',estado:'pending',
    google_task_id:'color-google',lista:'upv',fecha_planificada:'2026-12-11',
    inicio_planificado:'2026-12-11T16:00:00Z',minutos_estimados:60,updated_at:'1'}
  const supabaseClient = database([color])
  supabaseClient.rpc = async (name,{amount}) => {
    assert.equal(name,'reserve_groq_tokens')
    assert.ok(amount > 0 && amount < 8000)
    return {data:true}
  }
  const providers = []
  const preview = await ejecutarModoPlan({mode:'plan_preview',message:mensaje},{
    userId,supabaseClient,now:new Date('2026-12-11T07:00:00Z'),accessToken:'test',
    env:{...env,LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq',GEMINI_PLAN_TIMEOUT_MS:'15',
      GEMINI_MODEL:'gemini-3.8-flash',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (url,init) => {
      if (['www.googleapis.com','tasks.googleapis.com'].includes(new URL(url).hostname)) {
        assert.equal(init.method,'GET')
        if (url.includes('calendarList')) return response({items:[{id:'academico'}]})
        if (url.includes('/academico/events')) {
          const entrega = (title,day,extra={}) => ({summary:title,start:{date:'2026-12-'+day},
            end:{date:'2026-12-'+(day+1)},...extra})
          return response({items:[
            entrega('Entrega Ficha 7 (Proyecto Transversal)',14),
            entrega('Entrega Fichas 6 y 9 (Proyecto Transversal)',18,{transparency:'transparent'}),
            entrega('Entrega Fichas 6 y 9 (Proyecto Transversal)',15,{status:'cancelled'}),
            {summary:'Tutoría privada',start:{dateTime:'2026-12-14T15:00:00+01:00'},end:{dateTime:'2026-12-14T16:00:00+01:00'}},
          ]})
        }
        if (url.includes('users/@me/lists?')) return response({items:[{id:'upv',title:'UPV'}]})
        assert.ok(url.includes('/lists/upv/tasks?'))
        return response({items:[{id:color.google_task_id,title:color.titulo,status:'needsAction',due:'2026-12-11T00:00:00Z'}]})
      }
      if (url.includes('generativelanguage')) {
        providers.push('gemini')
        return new Promise((_,reject) => init.signal.addEventListener('abort',() => reject(init.signal.reason),{once:true}))
      }
      assert.equal(new URL(url).hostname,'api.groq.com')
      providers.push('groq')
      const body = JSON.parse(init.body)
      const input = JSON.parse(body.messages[1].content)
      assert.equal(input.mensaje,mensaje)
      assert.match(body.messages[0].content,/2–4 bloques/)
      assert.ok(body.max_completion_tokens <= 1792)
      assert.ok(Buffer.byteLength(init.body) + body.max_completion_tokens + 256 < 8000)
      assert.deepEqual(input.tareasPendientes,[{id:'p1',title:color.titulo,lista:'UPV',preferred_date:'2026-12-11'}])
      assert.ok(!init.body.includes(color.id))
      assert.doesNotMatch(init.body,/Tutoría privada|Entrega Ficha 7 \(Proyecto Transversal\)/)
      const task = (title,extra={}) => ({title,quantity:1,lista:'UPV',...extra})
      const content = {replanTaskIds:[{ref:'p1',preferred_date:'12/12/2026'}],newItems:[
        task(color.titulo),task('Enviar ficha 7',{id:'enviada'}),
        task('Mi parte del trabajo de Historia',{id:'',preferred_date:'2026-12-12'}),
        ...(numbered ? [task('Fichas 6 y 9 del transversal',{preferred_date:'2026-12-12',due_date:'2026-12-14',
          estimated_minutes_per_unit:150})] : [
          task('Ficha 6 del transversal',{preferred_date:'2026-12-12',due_date:'2026-12-14',dependencies:['enviada']}),
          task('Ficha 9 del transversal',{id:'p1',preferred_date:'2026-12-12',due_date:'2026-12-14'}),
        ]),
        task('TE de Dibujo: diseñar el personaje',{due_date:'16/12/2026',preferred_date:'2026-12-15'}),
        ...(numbered ? [
          task('Sketchbook: Bloque 3 (4 páginas de perspectiva restantes)',{estimated_minutes_per_unit:160,due_date:'2026-12-16'}),
          task('Sketchbook: Bloque 1 (5 páginas libres)',{estimated_minutes_per_unit:200,due_date:'2026-12-16'}),
          task('Sketchbook: Bloque 2 (5 páginas de perspectiva)',{estimated_minutes_per_unit:200,due_date:'2026-12-16'}),
        ] : [
          task('Sketchbook libre',{id:'lote',quantity:5,due_date:'2026-12-16'}),
          task('Sketchbook perspectiva',{id:'lote',quantity:9,due_date:'2026-12-16'}),
        ]),
      ]}
      return response({choices:[{message:{content:'```json\n'+JSON.stringify(content)+'\n```'}}]})
    },
  })
  assert.equal(preview.status,200,JSON.stringify(preview.body.error))
  assert.deepEqual(providers,['gemini','groq'])
  assert.equal(preview.body.providerUsed,'groq')
  assert.deepEqual(preview.body.questions,[])
  assert.deepEqual(preview.body.conflicts,[])
  const [payload,mac] = preview.body.planId.split('.')
  assert.equal(mac,createHmac('sha256',env.GOOGLE_CLIENT_SECRET).update('jarvis:plan:v1:'+payload).digest('base64url'))
  const {toCreate,toMove} = JSON.parse(Buffer.from(payload,'base64url')).diff
  const dia = task => task.start.slice(0,10)
  assert.deepEqual(toMove.map(t => [t.id,t.google_task_id,dia(t)]),[[color.id,color.google_task_id,'2026-12-12']])
  assert.equal(toCreate.length,numbered ? 6 : 8)
  assert.equal(new Set(toCreate.map(t => t.id)).size,toCreate.length)
  assert.ok(!toCreate.some(t => /color|ficha 7/i.test(t.title)))
  const historia = toCreate.find(t => t.title.includes('Historia'))
  assert.equal(dia(historia),'2026-12-12')
  assert.equal(historia.due_date,null)
  const fichas = toCreate.filter(t => t.title.startsWith('Ficha'))
  assert.equal(fichas.length,numbered ? 1 : 2)
  for (const t of fichas) {
    assert.equal(dia(t),'2026-12-14')
    assert.ok(Date.parse(t.start) >= Date.parse('2026-12-14T16:00:00+01:00'))
    assert.ok(Date.parse(t.end) <= Date.parse('2026-12-14T21:00:00+01:00'))
    assert.equal(t.due_date,'2026-12-18')
  }
  if (numbered) assert.deepEqual([fichas[0].start,fichas[0].end],['2026-12-14T15:00:00.000Z','2026-12-14T17:30:00.000Z'])
  const te = toCreate.find(t => t.title.startsWith('TE de Dibujo'))
  assert.ok(dia(te) < '2026-12-16')
  if (numbered) {
    const blocks = toCreate.filter(t => t.title.startsWith('Sketchbook')).sort((a,b) => a.start.localeCompare(b.start))
    assert.deepEqual(blocks.map(t => /Bloque (\d+)/.exec(t.title)[1]),['1','2','3'])
    assert.ok(blocks.every((t,i) => !i || t.start >= blocks[i-1].end))
  } else for (const [prefix,pages] of [['Sketchbook libre',5],['Sketchbook perspectiva',9]]) {
    const group = toCreate.filter(t => t.title.startsWith(prefix))
    assert.equal(group.length,2)
    assert.equal(group.reduce((sum,t) => sum + Number(/(\d+) páginas?/.exec(t.title)[1]),0),pages)
    assert.equal(group.reduce((sum,t) => sum + t.estimated_minutes_per_unit,0),pages*40)
    assert.ok(group.every(t => dia(t) < '2026-12-16' && t.due_date === '2026-12-16' && t.lista_nombre === 'UPV'))
  }
  assert.equal(supabaseClient.records[0].fecha_planificada,'2026-12-11')
})

test('una extracción de 450 min en new_3 ocupa sábado, domingo y lunes y conserva las fichas del lunes', async () => {
  const supabaseClient = database()
  supabaseClient.rpc = async () => ({data:true})
  const message = 'El lunes por la tarde hacer las fichas 6 y 9 del transversal. Preparar el sketchbook antes del 16.'
  const preview = await ejecutarModoPlan({mode:'plan_preview',message,config:{maxDailyMinutes:240}},{
    userId:randomUUID(),supabaseClient,now:new Date('2026-12-11T21:15:00+01:00'),accessToken:'test',
    env:{...env,LLM_PRIMARY_PROVIDER:'gemini',PLAN_EXTRACTION_PROVIDER:'groq'},
    fetch:async (url,init) => {
      if (url.includes('api.groq.com')) return response({choices:[{message:{content:JSON.stringify({newItems:[
        {id:'new_3',title:'Sketchbook (14 páginas)',quantity:1,estimated_minutes_per_unit:450,due_date:'2026-12-16',lista:'UPV'},
        {id:'fichas',title:'Fichas 6 y 9 del transversal',quantity:1,estimated_minutes_per_unit:90,lista:'UPV'},
      ]})}}]})
      assert.equal(init.method,'GET')
      if (url.includes('calendarList')) return response({items:[{id:'clases'}]})
      if (url.includes('/clases/events')) return response({items:[{summary:'Entrega Fichas 6 y 9 (Proyecto Transversal)',
        start:{date:'2026-12-18'},end:{date:'2026-12-19'}}]})
      if (url.includes('users/@me/lists?')) return response({items:[{id:'upv',title:'UPV'}]})
      assert.ok(url.includes('/lists/upv/tasks?'))
      return response({})
    },
  })
  assert.equal(preview.status,200)
  assert.equal(preview.body.providerUsed,'groq')
  assert.deepEqual(preview.body.conflicts,[])
  const rows = JSON.parse(Buffer.from(preview.body.planId.split('.')[0],'base64url')).diff.toCreate
  const blocks = rows.filter(t => t.source_id === 'new_3').sort((a,b) => a.start.localeCompare(b.start))
  assert.deepEqual(blocks.map(t => [t.unit,t.start.slice(0,10),t.estimated_minutes_per_unit]),[
    ['1/3','2026-12-12',150],['2/3','2026-12-13',150],['3/3','2026-12-14',150],
  ])
  for (const [i,t] of blocks.entries()) {
    assert.equal(t.title,'Sketchbook (14 páginas) ('+t.unit+')')
    assert.equal(t.due_date,'2026-12-16')
    assert.equal(Date.parse(t.end)-Date.parse(t.start),150*60_000)
    if (i) assert.deepEqual(t.dependencies,[blocks[i-1].id])
  }
  const fichas = rows.find(t => t.source_id === 'fichas')
  assert.deepEqual([fichas.start,fichas.end,fichas.due_date],['2026-12-14T14:00:00.000Z','2026-12-14T15:30:00.000Z','2026-12-18'])
  const {diff} = preview.body
  let created = 0
  const create = async () => ({id:'google-'+(++created)})
  await sincronizarHaciaGoogle(supabaseClient,diff.user_id,diff,create)
  await sincronizarHaciaGoogle(supabaseClient,diff.user_id,diff,create)
  assert.equal(created,rows.length)
  const saved = blocks.map(t => supabaseClient.records.find(r => r.titulo === t.title))
  assert.deepEqual(saved.map(r => r.dependencias),[[],[saved[0].id],[saved[1].id]])
})

test('vacaciones con fechas solo suspenden clases de memoria, manteniendo citas y reservas personales',async () => {
  const userId = randomUUID()
  for (const source of ['calendario','memoria']) {
    const details = ['Horario: Martes-jueves Color 08:30-11:30 + Programación 12:00-14:00',
      'Los martes por la tarde entreno en pista y no quiero tareas ahí']
    if (source === 'memoria') details.push('Vacaciones de Navidad del 23 de diciembre al 6 de enero')
    const supabaseClient = database([],[{user_id:userId,title:'Académico UPV',updated_at:'2026-12-03T10:00:00Z',details}])
    const dates = ['2026-12-29','2027-01-05','2027-01-12']
    const result = await ejecutarModoPlan({mode:'plan_preview',message:'Organízame los tres repasos de Color'},{
      userId,supabaseClient,now:new Date('2026-12-26T18:29:00Z'),accessToken:'test',
      env:{...env,LLM_PRIMARY_PROVIDER:'gemini'},
      fetch:async (url,init) => {
        assert.equal(init.method === 'POST',url.includes('generativelanguage'))
        if (url.includes('calendarList')) return response({items:[{id:'clases',summary:'Académico'}]})
        if (url.includes('/clases/events')) return response({items:[
          ...(source === 'calendario' ? [{summary:'Vacaciones de Navidad',transparency:'transparent',
            start:{date:'2026-12-23'},end:{date:'2027-01-07'}}] : []),
          {summary:'Tutoría',start:{dateTime:'2026-12-29T09:00:00+01:00'},end:{dateTime:'2026-12-29T10:00:00+01:00'}},
        ]})
        if (url.includes('users/@me/lists?')) return response({})
        const newItems = dates.map((work_date,i) => ({title:'Repasar tema '+i,work_date,estimated_minutes_per_unit:60}))
        const text = JSON.stringify({newItems})
        return response({candidates:[{content:{parts:[{text}]}}]})
      },
    })
    assert.deepEqual(result.body.conflicts,[],source)
    assert.ok(result.body.planId)
    assert.deepEqual(result.body.diff.toCreate.map(t => t.start),[
      '2026-12-29T09:00:00.000Z','2027-01-05T08:00:00.000Z','2027-01-12T13:00:00.000Z',
    ],source)
    assert.ok(result.body.diff.toCreate.every(t => !t.classWarning))
  }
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
