import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { database } from './helpers/tasksDatabase.js'

test('el handler autenticado permite previsualizar, confirmar dos veces y transcribir desde Vercel', async t => {
  // The production client imports dotenv/config. Point it at the empty template.
  const settings = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:' " GEMINI " \r',LLM_FALLBACK_PROVIDER:'errata',
    GEMINI_MODEL:" 'models/gemini-3.8-flash' ",GEMINI_LITE_MODEL:'',GEMINI_API_KEY:' "gemini-fixture" ',
    GOOGLE_CLIENT_SECRET:'fixture',STT_PROVIDER:" 'GROQ' \r",GROQ_API_KEY:' "groq-fixture" ',
    GROQ_MODEL:'',GROQ_STT_MODEL:" 'whisper-test' \r"}
  for (const [k,v] of Object.entries(settings)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old })
  }
  const userId = randomUUID(), posts = []
  const googleMethods = []
  const catalog = [{id:'backlog',title:'Personal'}, {id:'lista',title:'Mis tareas'},
    {id:'academic-list-fixture',title:'UPV'}, {id:'pets-list-fixture',title:'Mascotas'},
    {id:'jarvis-list-fixture',title:'Project Jarvis'}, {id:'obscura-list-fixture',title:'Project OBSCURA'}]
  const backlog = Array.from({length:16}, (_, i) => ({
    id:randomUUID(), user_id:userId, google_task_id:'old-'+i, lista:'backlog', estado:'pending',
    titulo:['Vender en Vinted/Wallapop','Organizar armario','Menús'][i] ?? 'Pendiente '+i,
    minutos_estimados:null, fecha_planificada:null, creacion_pendiente:false
  }))
  const db = database(backlog)
  const dictado = 'Organízame esto a partir de mañana jueves 10: a las 11:30 tengo que ir a secretaría a que me verifiquen la nota del grado superior (calcula unos 45 minutos), mañana también quiero terminar mi parte del trabajo de Color (calcula unas 2 horas, entrega el 15) y necesito comprar una carpeta para la entrega de Fundamentos del Dibujo del miércoles 16 (unos 30 minutos).'
  const deadline = new Date(Date.now() + 3 * 86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const dictadoCinco = 'Organízame tres TA de Programación de 45 minutos cada uno, un repaso de Color de 25 minutos y una lámina de Dibujo de una hora que entrego el ' + deadline + '.'
  const voz = 'Vale, a ver Esta semana tengo que hacer bastantes cosas Tengo que terminar 4 dibujos de perspectiva Y 3 dibujos libres para el viernes Además quiero dedicar 2 horas a revisar el porfolio Y también tengo que limpiar el acuario Comprar comida para los gatos Y revisar la bicicleta El lunes por la tarde no quiero hacer nada Y el martes por la mañana quiero dejarlo para el porfolio Bueno, en realidad los dibujos libres son cuatro, no tres Es verdad Organízalo teniendo en cuenta lo que ya tengo'
  let omitBike = false
  t.mock.method(globalThis,'fetch',async (url,init) => {
    if (new URL(url).hostname.endsWith('googleapis.com') && !url.includes('generativelanguage')) googleMethods.push(init.method)
    if (url.includes('calendarList')) return Response.json({})
    if (url.includes('users/@me/lists?')) return Response.json({items:catalog})
    if (url.includes('/lists/backlog/tasks?')) return Response.json({items:backlog.map(r =>
      ({id:r.google_task_id,title:r.titulo,status:'needsAction'}))})
    const listId = new URL(url).pathname.match(/\/lists\/([^/]+)\/tasks$/)?.[1]
    if (listId && init.method === 'GET') return Response.json({items:posts.filter(row => row.listId === listId)
      .map(row => ({id:row.id,title:row.title,notes:row.notes,due:row.due,status:'needsAction'}))})
    if (url.includes('/models/gemini-3.8-flash:')) {
      const request = JSON.parse(init.body)
      assert.equal(init.headers['x-goog-api-key'],'gemini-fixture')
      assert.equal(request.generationConfig.responseMimeType,'application/json')
      const input = request.contents[0].parts[0].text
      assert.doesNotMatch(input,/Vinted|Organizar armario|Menús/)
      if (input.includes(voz)) {
        const newItems = [{title:'Dibujos de perspectiva',quantity:4},{title:'Dibujos libres',quantity:3},
          {title:'Revisar el portfolio',estimated_minutes_per_unit:45},{title:'Limpiar el acuario'},
          {title:'Comprar comida para los gatos'},{title:'Revisar la bicicleta'}]
        if (omitBike) newItems.pop()
        return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({newItems})}]}}]})
      }
      if (input.includes(dictadoCinco)) {
        assert.match(request.systemInstruction.parts[0].text,/usa "medium"/i)
        assert.deepEqual(JSON.parse(input).listasGoogle,catalog.map(list => list.title))
        assert.doesNotMatch(input,/academic-list-fixture|pets-list-fixture/)
        const newItems = [
          {title:'TA de Programación',quantity:3,estimated_minutes_per_unit:45,estimated:false,lista:' UPV '},
          {title:'Repaso de Color',quantity:1,estimated_minutes_per_unit:25,estimated:false,lista:'UPV'},
          {title:'Lámina de Dibujo',quantity:1,estimated_minutes_per_unit:60,estimated:false,due_date:deadline,lista:'upv'},
        ]
        const text = JSON.stringify({newItems,dudas_criticas:[
          '¿Qué prioridad tienen los TA?', '¿Cuál es la `due_date` del repaso?',
          '¿En qué lista los pongo?', '¿A qué asignatura pertenecen?',
        ]})
        return Response.json({candidates:[{content:{parts:[{text}]}}]})
      }
      const items = input.includes('secretaría') ?
        [['Secretaría',45],['Trabajo de Color',120],['Comprar carpeta',30]] : [['Repasar',20]]
      const text = JSON.stringify({newItems:items.map(([title,minutes]) => ({
        title,quantity:1,estimated:true,estimated_minutes_per_unit:minutes})),dudas_criticas:[]})
      return Response.json({candidates:[{content:{parts:[{text}]}}]})
    }
    if (url.endsWith('/chat/completions')) {
      assert.equal(init.headers.Authorization,'Bearer groq-fixture')
      const request = JSON.parse(init.body)
      assert.equal(request.model,'groq-plan')
      assert.deepEqual(JSON.parse(request.messages[1].content).listasGoogle,catalog.map(list => list.title))
      const text = JSON.stringify({newItems:[{title:'Repasar',quantity:1,estimated_minutes_per_unit:20,
        estimated:true,lista:'Lista inventada'}],
        dudas_criticas:[]})
      return Response.json({choices:[{message:{content:text}}]})
    }
    if (url.endsWith('audio/transcriptions')) {
      assert.equal(init.headers.Authorization,'Bearer groq-fixture')
      assert.equal(init.body.get('model'),'whisper-test')
      return Response.json({text:'Repasar'})
    }
    assert.ok(['lista','academic-list-fixture'].includes(listId) && init.method === 'POST')
    const id = listId === 'lista' ? 'real-mock-id' : 'upv-task-' + posts.length
    posts.push({listId,id,...JSON.parse(init.body)})
    return Response.json({id})
  })
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  t.mock.method(supabase,'from',db.from)
  async function post(body,auth = true) {
    const res = {status(code) { this.code = code; return this },json(payload) { this.payload = payload; return this }}
    const headers = auth ? {authorization:'Bearer test','x-google-token':'fixture'} : {}
    return handler({method:'POST',headers,body},res)
  }
  assert.equal((await post({mode:'plan_apply'},false)).code,401)
  await t.test('una lista explícita de 20 encargos y 22 unidades respeta siete días, sin reinterpretar las líneas', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    const titles = ['Preparar 3 láminas de Color','Revisar el contrato','Enviar el presupuesto','Limpiar la bicicleta',
      'Ordenar el estudio','Comprar pienso','Llamar al dentista','Reservar pista','Estudiar Historia','Preparar la mochila',
      'Lavar la ropa','Devolver el libro','Recoger un paquete','Revisar las luces','Cambiar la batería','Comprar fruta',
      'Preparar la presentación','Redactar el informe','Revisar la matrícula','Regar las plantas']
    const message = 'Organízame estas 20 tareas durante los próximos siete días.\nCalcula 10 minutos por unidad para todas.\n\n'+
      titles.map((title,i) => (i+1)+'. '+title).join('\n')
    const {payload} = await post({message})
    assert.equal(payload.mode,'plan_preview')
    assert.deepEqual(payload.questions,[])
    assert.ok(payload.planId)
    const {toCreate} = payload.diff
    assert.equal(new Set(toCreate.map(t => t.source_id)).size,20)
    assert.equal(toCreate.length,22)
    assert.deepEqual(toCreate.filter(t => t.lista_nombre === 'UPV' && /Color/.test(t.title)).map(t => t.unit),['1/3','2/3','3/3'])
    for (const title of titles.slice(1)) assert.ok(toCreate.some(t => t.title === title),title)
    assert.ok(toCreate.every(t => !t.estimated && Date.parse(t.end)-Date.parse(t.start) === 600000 && t.start<'2027-01-02'))
    assert.ok(googleMethods.every(m => m === 'GET'))
  })
  await t.test('dictado sin puntuación con bicicleta, corrección y franjas entra en planificación', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    const {payload} = await post({message:voz})
    assert.equal(payload.mode,'plan_preview')
    assert.deepEqual(payload.questions,[])
    assert.ok(payload.planId)
    const {toCreate} = payload.diff
    assert.equal(toCreate.length,12)
    for (const kind of ['perspectiva','libres']) {
      const drawings = toCreate.filter(t => t.title.includes(kind))
      assert.equal(drawings.length,4)
      assert.ok(drawings.every(t => t.due_date === '2027-01-01' && t.start < '2027-01-02'))
    }
    const portfolio = toCreate.find(t => /portfolio/.test(t.title))
    assert.ok(portfolio.start >= '2026-12-29T05:00' && portfolio.end <= '2026-12-29T13:00:00.000Z')
    assert.equal(Date.parse(portfolio.end)-Date.parse(portfolio.start),7200000)
    assert.equal(portfolio.estimated,false)
    assert.ok(toCreate.every(t => t === portfolio || t.end <= '2026-12-29T05:00:00.000Z' || t.start >= '2026-12-29T13:00'))
    assert.ok(toCreate.every(t => t.end <= '2026-12-28T14:00:00.000Z' || t.start >= '2026-12-28T20:00'))
    assert.ok(googleMethods.every(m => m === 'GET'))
  })
  await t.test('si se omite la bicicleta del dictado, el plan incompleto no se firma', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T14:00:00Z')})
    omitBike = true
    t.after(() => { omitBike = false })
    const {payload} = await post({message:voz})
    assert.equal(payload.mode,'plan_preview')
    assert.equal(payload.planId,null)
    assert.match(payload.questions.join(' '),/tarea 6/)
    assert.ok(googleMethods.every(m => m === 'GET'))
  })
  await t.test('un POST normal con el dictado devuelve la tarjeta sin escribir en Google', async () => {
    const automatic = await post({message:dictado})
    assert.equal(automatic.code,200)
    assert.equal(automatic.payload.mode,'plan_preview')
    assert.deepEqual(automatic.payload.diff.toCreate.map(r => r.title).sort(),['Comprar carpeta','Secretaría','Trabajo de Color'])
    const [payload, signature] = automatic.payload.planId.split('.')
    assert.equal(signature,createHmac('sha256',settings.GOOGLE_CLIENT_SECRET).update('jarvis:plan:v1:'+payload).digest('base64url'))
    assert.deepEqual(JSON.parse(Buffer.from(payload,'base64url')).diff.toCreate,automatic.payload.diff.toCreate)
    assert.deepEqual(automatic.payload.diff.toMove,[])
    assert.deepEqual(automatic.payload.diff.unchanged.map(r => r.id).sort(),backlog.map(r => r.id).sort())
    assert.deepEqual(db.records,backlog)
    assert.deepEqual(automatic.payload.questions,[])
    assert.deepEqual(automatic.payload.conflicts,[])
    assert.ok(googleMethods.length >= 2 && googleMethods.every(method => method === 'GET'))
  })
  await t.test('el dictado académico propone cinco tareas para UPV y aplica los títulos numerados por ID de lista', async () => {
    const preview = await post({message:dictadoCinco})
    assert.equal(preview.code,200)
    assert.equal(preview.payload.mode,'plan_preview')
    assert.deepEqual(preview.payload.questions,[])
    const {toCreate} = preview.payload.diff
    assert.equal(toCreate.length,5)
    for (const task of toCreate) {
      assert.equal(task.priority,'medium')
      assert.equal(task.due_date,task.title === 'Lámina de Dibujo' ? deadline : null)
      assert.equal(task.preferred_date,null)
      assert.equal(task.lista,'academic-list-fixture')
      assert.equal(task.lista_nombre,'UPV')
      assert.equal(task.asignatura,null)
    }
    const [payload, signature] = preview.payload.planId.split('.')
    assert.equal(signature,createHmac('sha256',settings.GOOGLE_CLIENT_SECRET).update('jarvis:plan:v1:'+payload).digest('base64url'))
    assert.deepEqual(JSON.parse(Buffer.from(payload,'base64url')).diff.toCreate,toCreate)
    assert.equal(posts.length,0)
    const titles = ['Lámina de Dibujo','Repaso de Color','TA de Programación (1/3)',
      'TA de Programación (2/3)','TA de Programación (3/3)']
    for (let i=0;i<2;i++) {
      const applied = await post({mode:'plan_apply',planId:preview.payload.planId})
      assert.equal(applied.code,200)
      assert.deepEqual(applied.payload.receipts.map(row => row.titulo).sort(),titles)
      assert.ok(applied.payload.receipts.every(row => row.lista === 'academic-list-fixture'))
    }
    assert.deepEqual(posts.map(row => row.title).sort(),titles)
    assert.ok(posts.every(row => row.listId === 'academic-list-fixture'))
    const drawing = posts.find(row => row.title === 'Lámina de Dibujo')
    assert.ok(drawing.notes.startsWith('Entrega: ' + deadline + ' · Estimado: 60 min'))
    assert.match(drawing.notes,/\n\n\[jarvis-task:[a-f0-9-]+\]$/)
  })
  const preview = await post({mode:'plan_preview',message:'Repasar'})
  assert.equal(preview.code,200)
  assert.equal(preview.payload.diff.toCreate.length,1)
  assert.equal(posts.length,5)
  assert.equal(preview.payload.diff.toCreate[0].lista_nombre,'Mis tareas')
  for (let i=0;i<2;i++) {
    const applied = await post({mode:'plan_apply',planId:preview.payload.planId})
    assert.equal(applied.code,200)
    assert.equal(applied.payload.receipts[0].google_task_id,'real-mock-id')
  }
  assert.equal(posts.length,6)
  assert.equal(posts.at(-1).listId,'lista')
  assert.deepEqual((await post({mode:'transcribe',audioBase64:'YQ==',mimeType:'audio/webm'})).payload,
    {transcript:'Repasar',provider:'groq'})
  await t.test('plan_preview usa Groq si falta el modelo de Gemini y Groq está completo', async t => {
    t.mock.method(supabase,'rpc',async name => {
      assert.equal(name,'reserve_groq_tokens')
      return {data:true}
    })
    process.env.GEMINI_MODEL = ''
    process.env.GROQ_MODEL = " 'groq-plan' \r"
    const onlyGroq = await post({mode:'plan_preview',message:'Repasar'})
    assert.equal(onlyGroq.code,200)
    assert.equal(onlyGroq.payload.providerUsed,'groq')
    assert.ok(onlyGroq.payload.planId)
    assert.equal(onlyGroq.payload.diff.toCreate[0].lista_nombre,'Mis tareas')
  })
  await t.test('el 502 de configuración conserva el diagnóstico seguro hasta el chat', async () => {
    process.env.GEMINI_MODEL = ''
    process.env.GROQ_MODEL = ''
    const bad = await post({mode:'plan_preview',message:'Repasar'})
    assert.equal(bad.code,502)
    assert.equal(bad.payload.mode,'plan_preview')
    assert.match(bad.payload.error.detail,/Falta GEMINI_MODEL/)
    assert.doesNotMatch(JSON.stringify(bad.payload),/gemini-fixture|groq-fixture|errata/)
    const {formatearErrorApi} = await import('../public/js/apiClient.js')
    assert.match(formatearErrorApi(bad.payload.error,bad.code),/Falta GEMINI_MODEL/)
  })
})
