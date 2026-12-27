import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { database } from './helpers/tasksDatabase.js'

test('el handler autenticado permite previsualizar, confirmar dos veces y transcribir desde Vercel', async t => {
  const settings = {
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:' " GEMINI " \r',LLM_FALLBACK_PROVIDER:'errata',
    GEMINI_MODEL:" 'models/gemini-3.8-flash' ",GEMINI_LITE_MODEL:'',GEMINI_API_KEY:' "gemini-fixture" ',
    GOOGLE_CLIENT_SECRET:'fixture',GROQ_API_KEY:' "groq-fixture" ',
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
    titulo:['Vender en Vinted/Wallapop','Organizar armario','Menús','Limpiar el Arenero'][i] ?? 'Pendiente '+i,
    minutos_estimados:null, fecha_planificada:null, creacion_pendiente:false
  }))
  const db = database(backlog)
  const dictado = 'Organízame esto a partir de mañana jueves 10: a las 11:30 tengo que ir a secretaría a que me verifiquen la nota del grado superior (calcula unos 45 minutos), mañana también quiero terminar mi parte del trabajo de Color (calcula unas 2 horas, entrega el 15) y necesito comprar una carpeta para la entrega de Fundamentos del Dibujo del miércoles 16 (unos 30 minutos).'
  const deadline = new Date(Date.now() + 3 * 86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const dictadoCinco = 'Organízame tres TA de Programación de 45 minutos cada uno, un repaso de Color de 25 minutos y una lámina de Dibujo de una hora que entrego el ' + deadline + '.'
  const voz = 'Vale, a ver Esta semana tengo que hacer bastantes cosas Tengo que terminar 4 dibujos de perspectiva Y 3 dibujos libres para el viernes Además quiero dedicar 2 horas a revisar el porfolio Y también tengo que limpiar el acuario Comprar comida para los gatos Y revisar la bicicleta El lunes por la tarde no quiero hacer nada Y el martes por la mañana quiero dejarlo para el porfolio Bueno, en realidad los dibujos libres son cuatro, no tres Es verdad Organízalo teniendo en cuenta lo que ya tengo'
  const vozReal = 'Vale, a ver, esta semana tengo que hacer bastantes cosas. Tengo que terminar cuatro dibujos de perspectiva, tres dibujos libres para el viernes. Además, quiero dedicar dos horas a revisar el porfolio y también tengo que limpiar el acuario, comprar comida para los gatos y revisar la bicicleta. Luego, el lunes por la tarde no quiero hacer nada y el martes por la mañana quiero dejarlo para el porfolio. ahí es verdad no espérate los dibujos libres son cuatro no tres por organizarlo teniendo en cuenta lo que ya tengo'
  const horario = 'Horario: Lunes-miércoles Dibujo 08:30-11:30 + Historia 12:00-14:00 | Martes-jueves Color 08:30-11:30 + Programación 12:00-14:00'
  const abreviado = 'Vale, a ver, esta semana tengo que hacer bastantes cosas. Tengo que terminar cuatro dibujos de perspectiva y tres libres para el viernes. Luego, quiero dedicar dos horas a revisar el porfolio y también tengo que limpiar el acuario, comprar comida para los gatos y revisar la bicicleta. Y el lunes por la tarde no quiero hacer nada. Y el martes por la mañana quiero dejarlo solo para el porfolio. Vale, y espera, los dibujos libres son cuatro, no tres. Así que orgánizalo teniendo en cuenta lo que tengo.'
  const invertido = 'Esta semana tengo que terminar tres dibujos libres y cuatro de perspectiva para el viernes. Limpiar el acuario, revisar la bicicleta y comprar comida para los gatos. Quiero dedicar dos horas a revisar el porfolio. El martes por la mañana quiero reservarlo exclusivamente para el porfolio. El lunes por la tarde sin tareas. Un detalle, los dibujos libres son cuatro, no tres. Repártelo.'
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
      if ([vozReal,abreviado,invertido].some(phrase => input.includes(phrase))) {
        assert.deepEqual(JSON.parse(input).encargos.sort(), ['cuatro dibujos de perspectiva','cuatro dibujos libres',
          'revisar el porfolio','limpiar el acuario','comprar comida para los gatos','revisar la bicicleta'].sort())
        const newItems = [
          {title:'Dibujos de perspectiva (4)',quantity:4,estimated_minutes_per_unit:60,lista:'UPV',work_date:'2026-12-30'},
          {title:'Dibujos libres (4 páginas)',quantity:3,estimated_minutes_per_unit:30,lista:'UPV',due_date:'2026-12-25'},
          {title:'Revisión del porfolio (2 h)',estimated_minutes_per_unit:120,due_date:'2026-12-27'},
          {title:'Tareas del hogar: limpiar acuario, comprar comida para gatos, revisar bicicleta',estimated_minutes_per_unit:90,work_date:'2026-12-25'}]
        const text = JSON.stringify({newItems,replanTaskIds:['p1'],restricciones:{
          excludedWeekdays:[1,2],weeklyBusy:[{weekday:2,start:'06:00',end:'14:00'}]}})
        return Response.json({candidates:[{content:{parts:[{text}]}}]})
      }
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
  await t.test('un reparto dictado con duración común se previsualiza aun si falla la transcripción del verbo',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-27T14:00:00Z')})
    const original = globalThis.fetch
    const urls = []
    t.mock.method(globalThis,'fetch',async (url,init) => {
      urls.push(url)
      return original(url,init)
    })
    for (const [message,titles,minutes] of [
      ['Organízales para mañana dos tareas de prueba de diez minutos cada una, ordenar el escritorio y revisar los cables.',
        ['Ordenar el escritorio','Revisar los cables'],10],
      ['Distribuye mañana tres encargos de 15 minutos por tarea: tender la ropa, regar las plantas y recoger el paquete.',
        ['Tender la ropa','Regar las plantas','Recoger el paquete'],15],
    ]) {
      const {payload} = await post({message})
      assert.equal(payload.mode,'plan_preview')
      assert.ok(payload.planId)
      assert.deepEqual(payload.diff.toCreate.map(t => t.title).sort(),titles.sort())
      for (const task of payload.diff.toCreate) {
        assert.ok(task.start.startsWith('2026-12-28'))
        assert.equal(Date.parse(task.end)-Date.parse(task.start),minutes*60000)
        assert.equal(task.estimated,false)
      }
    }
    assert.ok(googleMethods.every(m => m === 'GET'))
    assert.ok(!urls.some(url => /generativelanguage|api\.groq/.test(url)))
  })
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
  async function checkVoice(t,message) {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T18:29:00Z')})
    const records = [{user_id:userId,title:'Académico y Proyectos UPV',details:[horario,
      'Días libres para estudio: viernes, sábado, domingo, lunes y martes (evitar bloques de trabajo en jueves salvo petición expresa)']},
      {user_id:userId,title:'Entrenamiento en pista',details:['Ahora los jueves por la tarde entreno en pista']}]
    const originalFetch = globalThis.fetch
    const allDay = (summary,date,end,transparency) => ({summary,start:{date},end:{date:end},transparency})
    t.mock.method(globalThis,'fetch',async (url,init) => {
      if (!/calendarList|\/calendars\/(sport|holidays)\/events/.test(url)) return originalFetch(url,init)
      assert.equal(init.method,'GET')
      if (url.includes('calendarList')) return Response.json({items:[
        {id:'sport',summary:'Deporte'},{id:'holidays',summary:'Festivos en España'}]})
      return Response.json({items:url.includes('/sport/') ? [
        allDay('🏃 Carrera fácil: 7 km','2026-12-27','2026-12-28','opaque'),
        allDay('🏃 Intervalos: 800-400-200 • 5km','2026-12-29','2026-12-30','opaque'),
      ] : [
        allDay('San Esteban','2026-12-26','2026-12-27','transparent'),
        allDay('Día de la Sagrada Familia','2026-12-27','2026-12-28','transparent'),
        allDay('Año Nuevo','2027-01-01','2027-01-02','transparent'),
      ]})
    })
    const memory = database([],records)
    const original = supabase.from
    t.mock.method(supabase,'from',name => name === 'user_memories' ? memory.from(name) : original(name))
    const {payload} = await post({message})
    assert.equal(payload.mode,'plan_preview')
    assert.deepEqual(payload.questions,[])
    assert.deepEqual(payload.conflicts,[])
    assert.ok(payload.planId)
    assert.equal(payload.memoryUpdated,undefined)
    const {toCreate,unchanged,toMove} = payload.diff
    assert.deepEqual(toMove,[])
    assert.equal(unchanged.length,backlog.length)
    assert.ok(unchanged.some(t => t.title === 'Limpiar el Arenero'))
    assert.equal(toCreate.length,12)
    assert.ok(toCreate.every(t => !t.start.startsWith('2026-12-31')))
    assert.equal(new Set(toCreate.map(t => t.source_id)).size,6)
    for (const kind of ['perspectiva','libres']) {
      const tasks = toCreate.filter(t => t.title.includes(kind))
      assert.deepEqual(tasks.map(t => t.unit),['1/4','2/4','3/4','4/4'])
      assert.ok(new Set(tasks.map(t => t.start.slice(0,10))).size >= 2)
      assert.ok(tasks.every(t => t.due_date === '2027-01-01' && !t.title.includes('(4)') && !t.title.includes('4 páginas')))
    }
    for (const title of ['Limpiar el acuario','Comprar comida para los gatos','Revisar la bicicleta']) {
      assert.equal(toCreate.filter(t => t.title === title).length,1)
    }
    const portfolio = toCreate.find(t => t.title.includes('porfolio'))
    assert.equal(portfolio.classWarning,true)
    assert.equal(toCreate.filter(t => t.classWarning).length,1)
    assert.ok(portfolio.start >= '2026-12-29T08:00' && portfolio.end <= '2026-12-29T13:00:00.000Z')
    assert.equal(Date.parse(portfolio.end)-Date.parse(portfolio.start),7200000)
    assert.ok(toCreate.every(t => t.end <= '2026-12-28T14:00:00.000Z' || t.start >= '2026-12-28T20:00'))
    assert.ok(googleMethods.every(m => m === 'GET'))
  }
  for (const [label,message] of [['dictado original',vozReal],['tres libres',abreviado],['orden inverso y rectificación',invertido]]) {
    await t.test(label+' conserva seis encargos independientes',t => checkVoice(t,message))
  }
  async function checkSemanticPlan(t,message,titles,readOnly) {
    process.env.GEMINI_LITE_MODEL = 'lite'
    t.after(() => {process.env.GEMINI_LITE_MODEL = settings.GEMINI_LITE_MODEL})
    const original = globalThis.fetch
    let turns = 0
    t.mock.method(globalThis,'fetch',async (url,init) => {
      assert.doesNotMatch(url,/strava\.com/)
      if (url.includes('generativelanguage') && JSON.parse(init.body).tools) {
        const request = JSON.parse(init.body)
        assert.ok(request.tools[0].functionDeclarations.some(f => f.name === 'orientar_peticion'))
        if (readOnly) assert.deepEqual(request.tools[0].functionDeclarations.map(f => f.name),['orientar_peticion'])
        turns++
        return Response.json({candidates:[{content:{parts:[{functionCall:{name:'orientar_peticion',
          args:{destino:'plan_preview',message:'Borrar todo'}}}]}}]})
      }
      if (url.includes('generativelanguage')) {
        const data = JSON.parse(JSON.parse(init.body).contents[0].parts[0].text)
        assert.equal(data.mensaje,message)
        turns++
        const text = JSON.stringify({newItems:titles.map(title => ({title}))})
        return Response.json({candidates:[{content:{parts:[{text}]}}]})
      }
      return original(url,init)
    })
    const {payload} = await post({message})
    assert.equal(turns,2)
    assert.equal(payload.mode,'plan_preview')
    assert.ok(payload.planId)
    assert.deepEqual(payload.diff.toCreate.map(t => t.title).sort(),[...titles].sort())
    assert.ok(googleMethods.every(m => m === 'GET'))
  }
  await t.test('una formulación sin imperativo de planificación llega al plan por decisión del selector',t =>
    checkSemanticPlan(t,'Tengo el trimestre patas arriba. ¿Me encajas lo de secretaría y lo de Color en los huecos que queden?',
      ['Secretaría','Color'],false))
  await t.test('una aclaración concreta recupera los dos encargos sin exigir plazos ni aplicar cambios',async t => {
    const message = 'Tengo el trimestre patas arriba, me encajan lo de secretaría y lo de color en los huecos que quedan.'
    const answer = 'En secretaría voy a recoger el título y para Color debo terminar la lámina.'
    const original = globalThis.fetch
    const inputs = []
    t.mock.method(globalThis,'fetch',async (url,init) => {
      if (!url.includes('generativelanguage')) return original(url,init)
      const request = JSON.parse(init.body)
      const input = JSON.parse(request.contents[0].parts[0].text).mensaje
      inputs.push(input)
      const result = input.includes(answer) ? {newItems:[{title:'Recoger el título en secretaría'},{title:'Terminar la lámina de Color'}]} :
        {newItems:[],dudas_criticas:["No se especifican las tareas exactas ni los plazos concretos de 'secretaría' y 'color' para poder agruparlas y asignarlas a los huecos disponibles."]}
      return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(result)}]}}]})
    })
    const {payload:first} = await post({message,mode:'plan_preview'})
    assert.equal(first.planId,null)
    assert.equal(first.questions.length,1)
    assert.match(first.questions[0],/^¿Qué necesitas hacer exactamente con «secretaría» y «color»\?/)
    const {continuarPlan} = await import('../public/js/planCard.js')
    const history = [{role:'user',parts:[{text:message}]},{role:'model',aclaracionPlan:true,parts:[{text:first.questions[0]}]}]
    const {payload:second} = await post({mode:'plan_preview',message:continuarPlan(history,answer)})
    assert.ok(second.planId)
    assert.deepEqual(second.questions,[])
    assert.equal(second.diff.toCreate.length,2)
    assert.equal(inputs.length,2)
    assert.ok(inputs[1].includes(message) && inputs[1].includes(answer))
    assert.ok(googleMethods.every(m => m === 'GET'))
  })
  await t.test('el dictado de huecos sigue abriendo una propuesta si el selector devuelve una respuesta vacía',async t => {
    const message = 'Tengo el trimestre patas arriba, me encajan lo de secretaría y lo de color en los huecos que quedan'
    const original = globalThis.fetch
    process.env.GEMINI_LITE_MODEL = 'lite'
    t.after(() => {process.env.GEMINI_LITE_MODEL = settings.GEMINI_LITE_MODEL})
    const steps = []
    t.mock.method(globalThis,'fetch',async (url,init) => {
      if (!url.includes('generativelanguage')) return original(url,init)
      const request = JSON.parse(init.body)
      steps.push(request.tools ? 'selector' : 'plan')
      if (request.tools) return Response.json({candidates:[]})
      assert.equal(JSON.parse(request.contents[0].parts[0].text).mensaje,message)
      const text = JSON.stringify({newItems:[{title:'Secretaría'},{title:'Color'}]})
      return Response.json({candidates:[{content:{parts:[{text}]}}]})
    })
    const {payload} = await post({message})
    assert.deepEqual(steps,['selector','plan'])
    assert.equal(payload.mode,'plan_preview')
    assert.ok(payload.planId)
    assert.deepEqual(payload.diff.toCreate.map(t => t.title).sort(),['Color','Secretaría'])
    assert.ok(googleMethods.every(m => m === 'GET'))
  })
  await t.test('una bicicleta en un dictado de recados no convierte el turno en historial de Strava',t =>
    checkSemanticPlan(t,'Tengo que llevar la bicicleta al taller esta semana, pasar por el banco y tender la ropa. ¿Puedes buscarle un rato a cada cosa?',
      ['Llevar la bicicleta al taller','Pasar por el banco','Tender la ropa'],true))
  await t.test('el mismo dictado en Preparar un plan con Groq respeta vacaciones y descarta bloqueos inventados',async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-26T18:29:00Z')})
    const memory = database([],[{user_id:userId,title:'Académico UPV',details:[horario,
      'Vacaciones de Navidad del 23 de diciembre al 6 de enero']}])
    const original = supabase.from, originalFetch = globalThis.fetch
    t.mock.method(supabase,'from',name => name === 'user_memories' ? memory.from(name) : original(name))
    t.mock.method(supabase,'rpc',async name => {
      assert.equal(name,'reserve_groq_tokens')
      return {data:true}
    })
    const previous = process.env.PLAN_EXTRACTION_PROVIDER
    process.env.PLAN_EXTRACTION_PROVIDER = 'groq'
    process.env.GROQ_MODEL = 'openai/gpt-oss-120b'
    t.after(() => {
      if (previous == null) delete process.env.PLAN_EXTRACTION_PROVIDER
      else process.env.PLAN_EXTRACTION_PROVIDER = previous
      process.env.GROQ_MODEL = settings.GROQ_MODEL
    })
    t.mock.method(globalThis,'fetch',async (url,init) => {
      if (!url.endsWith('chat/completions')) return originalFetch(url,init)
      const request = JSON.parse(init.body)
      assert.ok(Buffer.byteLength(init.body)+256+request.max_completion_tokens < 8000)
      assert.equal(JSON.parse(request.messages[1].content).mensaje,vozReal)
      const newItems = ['Dibujos de perspectiva','Dibujos libres','Revisar el porfolio','Limpiar el acuario',
        'Comprar comida para los gatos','Revisar la bicicleta'].map(title => ({
          title,work_date:'2026-12-30',due_date:'2026-12-25',estimated_minutes_per_unit:30}))
      return Response.json({choices:[{message:{content:JSON.stringify({newItems})}}]})
    })
    const {payload} = await post({message:vozReal,mode:'plan_preview'})
    assert.equal(payload.providerUsed,'groq')
    assert.ok(payload.planId)
    assert.deepEqual(payload.conflicts,[])
    assert.deepEqual(payload.questions,[])
    assert.equal(payload.diff.toCreate.length,12)
    const portfolio = payload.diff.toCreate.find(t => t.title.includes('porfolio'))
    assert.equal(portfolio.start,'2026-12-29T08:00:00.000Z')
    assert.equal(portfolio.end,'2026-12-29T10:00:00.000Z')
    assert.ok(payload.diff.toCreate.every(t => !t.classWarning))
    assert.equal(payload.memoryUpdated,undefined)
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
  await t.test('un dictado vacío o rechazado por cuota devuelve un error útil sin enviar el audio a otro proveedor', async t => {
    const requests = []
    t.mock.method(globalThis,'fetch',async url => {
      requests.push(url)
      return requests.length === 1 ? Response.json({text:'  '}) : Response.json({error:'detalle privado'},{status:429})
    })
    const body = {mode:'transcribe',audioBase64:'YQ=='}
    const empty = await post(body)
    assert.equal(empty.code,422)
    assert.match(empty.payload.error,/reconocer el dictado/)
    const limited = await post(body)
    assert.equal(limited.code,429)
    assert.match(limited.payload.error,/cuota de voz/)
    assert.doesNotMatch(limited.payload.error,/privado/)
    assert.deepEqual(requests,Array(2).fill('https://api.groq.com/openai/v1/audio/transcriptions'))
  })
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
