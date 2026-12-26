import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {database} from './helpers/tasksDatabase.js'

const userId = 'c658637d-a093-4731-9ced-ab188196a891'
const school = 'dime todas las cosas que tengo que me quedan de entregar de clase ahora mismo y todas las entregas que tengo la semana que viene'
const eventName = 'Quedado con los de clase'
const move = 'Mueve Quedado con los de clase al jueves'
const receipt = 'Evento «Quedado con los de clase» actualizado el 2026-12-17 de 17:00 a 21:00 en «Personal».'
const exchange = (message,reply) => [
  {role:'user',parts:[{text:message}]},{role:'model',parts:[{text:reply}]},
]
const event = (id,summary,day = 15) => ({id,summary,
  start:{dateTime:'2026-12-'+day+'T17:00:00+01:00'},end:{dateTime:'2026-12-'+day+'T21:00:00+01:00'}})
const lists = {personal:'Mis tareas',upv:'UPV',pets:'Mascotas',project:'Project OBSCURA'}
const calendars = {work:'Académico',mine:'Personal',games:'Deporte',other:'Extraacadémico'}
const task = (id,title) => ({id,title,status:'needsAction'})
const gemini = part => Response.json({candidates:[{content:{parts:[part]}}]})

test('continuidad y filtros de la PWA entre invocaciones independientes',async t => {
  const env = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    VERCEL:'1',SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fixture'}
  for (const [key,value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
  }
  const {supabase} = await import('../src/config/clients.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  let invocation = 0
  async function send(message,history = []) {
    const {default:handler} = await import('../api/index.js?quick-context='+ ++invocation)
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const result = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google'},
      body:JSON.stringify({message,history})},res)
    assert.equal(res.code,200)
    return result
  }

  function fixture(t) {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-12T11:00:00+01:00')})
    const db = database()
    const state = {writes:[],reads:[],prompts:[],searches:[],events:{},tasks:{},ranges:[]}
    t.mock.method(supabase,'from',name => {
      if (name === 'tasks_state') return db.from(name)
      if (name === 'chat_messages') return {insert:async () => ({error:null})}
      return {data:[],select(){return this},eq(){return this},gte(){return this},lte(){return this},
        order(){return this},limit(){return this}}
    })
    t.mock.method(globalThis,'fetch',async (url,init) => {
      const {hostname,pathname,searchParams} = new URL(url)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        const prompt = body.contents[0].parts[0].text
        state.prompts.push(prompt)
        if (!body.tools) return gemini({text:prompt.split('Datos:\n').at(-1)})
        if (prompt === move) return gemini({functionCall:{name:'editar_evento',args:{search_title:eventName}}})
        return gemini({functionCall:{name:'consultar_estado_dia',args:{}}})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (init.method && init.method !== 'GET') {
        state.writes.push({path:pathname,method:init.method,query:searchParams,body:init.body && JSON.parse(init.body)})
        return init.method === 'DELETE' ? new Response(null,{status:204}) : Response.json(state.writes.at(-1).body ?? {})
      }
      if (pathname.endsWith('/calendarList')) return Response.json({items:Object.entries(calendars)
        .map(([id,summary]) => ({id,summary,accessRole:'owner'}))})
      if (pathname.endsWith('/users/@me/lists')) return Response.json({items:Object.entries(lists).map(([id,title]) => ({id,title}))})
      if (pathname.includes('/drive/v3/files')) {
        const q = searchParams.get('q')
        if (q.includes("'root' in parents")) return Response.json({files:[{id:'jarvis',name:'Jarvis'}]})
        if (q.includes('apps.folder')) return Response.json({files:[{id:'notes',name:'Apuntes'}]})
        assert.ok(q.includes("'notes' in parents"))
        return Response.json({files:[{id:'unrelated',name:'Color II'},{id:'exact',name:'Color'}]})
      }
      const id = pathname.split('/').at(-2)
      if (pathname.endsWith('/events')) {
        state.ranges.push([searchParams.get('timeMin'),searchParams.get('timeMax')])
        if (searchParams.has('orderBy')) state.reads.push(id)
        else state.searches.push([id,searchParams.get('q')])
        return Response.json({items:state.events[id] ?? []})
      }
      assert.ok(pathname.endsWith('/tasks'))
      state.reads.push(id)
      return Response.json({items:state.tasks[id] ?? []})
    })
    return state
  }

  await t.test('Dime qué tengo en el calendario consulta siete días de Madrid desde hoy y ordena sin mezclar Tasks',async t => {
    const s = fixture(t)
    s.events.work = [event('ayer','Examen pasado',11),event('ultima','Clase final',18),event('lejos','Fuera del periodo',19)]
    s.events.mine = [{...event('hoy','Dentista',12),description:'texto privado'}]
    s.events.games = [event('carrera','Carrera',14)]
    const {reply} = await send('Dime qué tengo en el calendario.')
    assert.match(reply,/12 dic.*18 dic.*Dentista.*Carrera.*Clase final/s)
    assert.doesNotMatch(reply,/Examen pasado|Fuera del periodo|texto privado|pendientes/)
    assert.deepEqual(s.reads.sort(),Object.keys(calendars).sort())
    assert.deepEqual(s.ranges[0],['2026-12-11T23:00:00.000Z','2026-12-18T23:00:00.000Z'])
    assert.deepEqual(s.prompts,[])
    assert.deepEqual(s.writes,[])
    t.mock.timers.setTime(Date.parse('2026-12-30T23:55:00Z'))
    await send('¿Qué tengo en el calendario mañana?')
    assert.deepEqual(s.ranges.at(-1),['2026-12-31T23:00:00.000Z','2027-01-01T23:00:00.000Z'])
    t.mock.timers.setTime(Date.parse('2027-03-28T07:00:00Z'))
    await send('Dime mi agenda de hoy')
    assert.deepEqual(s.ranges.at(-1),['2027-03-27T23:00:00.000Z','2027-03-28T22:00:00.000Z'])
  })

  await t.test('agenda de fin de año agrupa por día, conserva citas distintas y no repite distancias',async t => {
    const s = fixture(t)
    t.mock.timers.setTime(Date.parse('2026-12-26T14:00:00Z'))
    s.events.games = [{summary:'🏃 Carrera fácil: 7 km • 7km',start:{date:'2026-12-27'},end:{date:'2026-12-28'}}]
    s.events.games.push({summary:'🏃 10km Carrera larga • 10km',start:{date:'2027-01-01'},end:{date:'2027-01-02'}},
      {summary:'🏃 Intervalos: 800-400-200 • 5km',start:{date:'2026-12-29'},end:{date:'2026-12-30'}})
    s.events.mine = [event('uno','Reunión',30),event('dos','Reunión',31)]
    const {reply} = await send('Dime qué tengo en el calendario.')
    assert.match(reply,/26 dic.*1 ene.*Domingo.*Carrera fácil: 7 km · Todo el día · Deporte/s)
    assert.equal(reply.match(/Reunión · 17:00–21:00/g).length,2)
    assert.doesNotMatch(reply,/7km/)
    assert.match(reply,/10 km Carrera larga · Todo el día/)
    assert.match(reply,/Intervalos: 800-400-200 • 5 km/)
    assert.equal(reply.match(/10 km/g).length,1)
    const tomorrow = await send('¿Qué tengo en el calendario mañana?')
    assert.match(tomorrow.reply,/27 dic.*Carrera fácil/s)
    assert.equal(tomorrow.referencia.titulo,'🏃 Carrera fácil: 7 km • 7km')
    assert.doesNotMatch(tomorrow.reply,/Reunión/)
    const next = await send('¿Qué tengo en el calendario la semana que viene?')
    assert.match(next.reply,/28 dic.*3 ene.*Reunión/s)
    assert.doesNotMatch(next.reply,/Carrera fácil/)
  })

  await t.test('una entrega repetida se muestra una vez y conserva la ambigüedad para editar',async t => {
    const s = fixture(t)
    t.mock.timers.setTime(Date.parse('2026-12-26T14:00:00Z'))
    const title = 'Examen teórico tipo test de Fundamentos del Color'
    s.events.work = ['uno','dos'].map(id => ({id,summary:title,start:{date:'2027-01-07'},end:{date:'2027-01-08'}}))
    const data = await send('¿Qué tienes apuntado sobre mis entregas pendientes de clase?')
    assert.equal(data.reply.split(title).length,2)
    assert.ok(!data.referencia)
    assert.deepEqual(s.writes,[])
  })

  await t.test('Y borra el evento selecciona el recibo de edición, su hora y Personal',async t => {
    const s = fixture(t)
    const original = event('editado',eventName)
    s.events.mine = [original]
    const first = await send(move)
    assert.equal(first.reply,receipt)
    assert.equal(first.actions[0].type,'CALENDAR')
    assert.equal(s.writes.length,1)
    const patch = s.writes.shift()
    assert.equal(patch.method,'PATCH')
    s.searches.length = 0
    s.events.mine = [{...original,...patch.body},event('otro-dia',eventName,18),
      {...event('otra-hora',eventName,17),start:{dateTime:'2026-12-17T10:00:00+01:00'}}]
    s.events.work = [event('otra-agenda',eventName,17)]
    const result = await send('Y borra el evento',exchange(move,first.reply))
    assert.match(result.reply,/Quedado con los de clase.*eliminado/)
    assert.equal(result.actions[0].type,'CALENDAR')
    assert.deepEqual(s.writes.map(w => [w.method,w.path]),[['DELETE','/calendar/v3/calendars/mine/events/editado']])
    assert.deepEqual(s.searches,[['mine',eventName]])
    assert.deepEqual(s.reads,[])
    assert.deepEqual(s.prompts,[move])
  })

  await t.test('Quedada con los de clase perdón conserva el jueves tras una búsqueda fallida',async t => {
    const s = fixture(t)
    const first = await send(move)
    assert.equal(first.reply,'No encontré un evento que coincida con «Quedado con los de clase».')
    const title = 'Quedada con los de clase'
    s.events.mine = [event('corregido',title)]
    const retried = await send('Quedada con los de clase perdón',exchange(move,first.reply))
    assert.match(retried.reply,/Quedada con los de clase.*2026-12-17 de 17:00 a 21:00.*Personal/)
    assert.deepEqual(s.prompts,[move])
    assert.deepEqual(s.reads,[])
    assert.equal(s.writes.length,1)
    assert.equal(s.writes[0].method,'PATCH')
    assert.equal(s.writes[0].path,'/calendar/v3/calendars/mine/events/corregido')
    assert.match(s.writes[0].body.start.dateTime,/^2026-12-17T17:00/)
  })

  await t.test('pásalo y muévelo conservan la entidad y la duración',async t => {
    const s = fixture(t)
    s.events.mine = [event('editado',eventName,17)]
    await send('pásalo al viernes',exchange(move,receipt))
    await send('muévelo a las 19:00',exchange(move,receipt))
    assert.deepEqual(s.writes.map(w => w.body.start.dateTime.slice(0,16)),['2026-12-18T17:00','2026-12-17T19:00'])
    assert.deepEqual(s.prompts,[])
  })

  await t.test('un día suelto se resuelve en la semana de la cita, salvo que haya pasado',async t => {
    const s = fixture(t)
    t.mock.timers.setTime(Date.parse('2026-12-12T18:25:00+01:00'))
    for (const [dia,mensaje,destino] of [
      [18,'Pásalo al sábado',19],
      [18,'Pásalo para el jueves',17],
      [18,'Pásalo al lunes',14],
      [13,'Pásalo al martes',15],
      [13,'Pásalo al sábado',19], // Hoy a las 18:00 ya ha pasado.
      [18,'Pásalo a hoy',12],
      [18,'Pásalo este sábado',12],
      [18,'Pásalo el próximo sábado',19],
      [18,'Pásalo el sábado que viene',19],
      [18,'Pásalo mañana',13],
      [18,'Pásalo a pasado mañana',14],
    ]) {
      s.events.mine = [{id:'cita',summary:'Cine',start:{dateTime:'2026-12-'+dia+'T18:00:00+01:00'},
        end:{dateTime:'2026-12-'+dia+'T19:00:00+01:00'}}]
      const history = exchange('Pon cine','Evento "Cine" creado en el calendario "Personal" el 2026-12-'+dia+' de 18:00 a 19:00.')
      const result = await send(mensaje,history)
      assert.equal(s.writes.length,1,mensaje + ' → ' + result.reply)
      const patch = s.writes.pop()
      assert.equal(patch.method,'PATCH')
      assert.equal(patch.path,'/calendar/v3/calendars/mine/events/cita')
      assert.equal(patch.body.start.dateTime,'2026-12-'+destino+'T18:00:00.000+01:00',mensaje)
      assert.equal(patch.body.end.dateTime,'2026-12-'+destino+'T19:00:00.000+01:00',mensaje)
    }
    assert.deepEqual(s.prompts,[])
    assert.deepEqual(s.reads,[])
  })

  await t.test('el parser distingue la hora de hoy, el mismo día original y la fecha explícita',async t => {
    const {pistasEdicionEvento} = await import('../src/services/googleApi.js')
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-12T18:25:00+01:00')})
    const cita = event('cita','Cine',13)
    assert.equal(pistasEdicionEvento('Pásalo al sábado a las 19:00',cita).fecha,'2026-12-12')
    assert.equal(pistasEdicionEvento('Pásalo al sábado a las 18:00',cita).fecha,'2026-12-19')
    assert.equal(pistasEdicionEvento('Pásalo al sábado por la mañana',cita).fecha,'2026-12-19')
    assert.equal(pistasEdicionEvento('Pásala mañana por la mañana',cita).fecha,'2026-12-13')
    assert.equal(pistasEdicionEvento('Pásalo al domingo',cita).fecha,'2026-12-20')
    assert.equal(pistasEdicionEvento('Pásalo al viernes',event('cita','Cine',25)).fecha,'2026-12-18')
    assert.equal(pistasEdicionEvento('Pásalo al día 2026-12-22',cita).fecha,'2026-12-22')
    assert.equal(pistasEdicionEvento('al sábado').fecha,'2026-12-12') // Tasks no tiene una cita de origen.
  })

  await t.test('una referencia ambigua o caducada pide el dato que falta',async t => {
    const s = fixture(t)
    s.events.mine = [event('distinto','Quedada con los de clase',17)]
    const missing = await send('bórralo',exchange(move,receipt))
    assert.match(missing.reply,/no encontrado|no encontré/i)
    s.events.mine.push(event('uno',eventName,17),event('dos',eventName,17))
    const duplicated = await send('bórralo',exchange(move,receipt))
    assert.match(duplicated.reply,/varios|coincidencias|cuál/i)
    assert.doesNotMatch(duplicated.reply,/Quedada con los de clase/)
    for (const history of [[],[...exchange(move,receipt),...exchange('Otro tema','Listado de actividades')]]) {
      const result = await send('Y borra el evento',history)
      assert.match(result.reply,/título del evento/)
    }
    assert.deepEqual(s.writes,[])
    assert.deepEqual(s.reads,[])
    assert.deepEqual(s.prompts,[])
  })

  await t.test('no borra otras tareas si hay dos títulos iguales o si el usuario cambia de tema',async t => {
    const s = fixture(t)
    s.tasks.upv = [task('a','Repaso'),task('b','Repaso')]
    const history = exchange('Crea Repaso','Tarea "Repaso" creada en la lista "UPV"')
    const ambiguous = await send('bórrala',history)
    assert.match(ambiguous.reply,/varias tareas/)
    const incorrect = exchange('Borra la tarea Repaso','No encontré tareas que coincidan con el título y los filtros indicados.')
    await send('¿qué tengo pendiente hoy?',incorrect)
    assert.deepEqual(s.writes,[])
    s.tasks.upv.pop()
    await send('bórrala',history)
    assert.deepEqual(s.writes.map(w => [w.method,w.path]),[['DELETE','/tasks/v1/lists/upv/tasks/a']])
  })

  await t.test('la PWA envía la única cita consultada a la siguiente instancia sin reenviar las notas de Calendar',async t => {
    const s = fixture(t)
    s.events.work = [{...event('cita','Tutoría',12),description:'texto privado'}]
    const location = new URL('https://jarvis-test.vercel.app')
    const requests = []
    const window = {location,async fetch(url,init) {
      const request = JSON.parse(init.body)
      requests.push(request)
      return Response.json(await send(request.message,request.history))
    }}
    const element = () => ({children:[],dataset:{},style:{},classList:{add(){},remove(){}},
      addEventListener(name,fn){if (name === 'click') this.click = fn},
      appendChild(child){this.children.push(child)},getAttribute(){return 'false'}})
    const elements = {'chat-box':element(),userInput:element(),planMode:element(),'jarvis-toast':element()}
    const copied = []
    const navigator = {clipboard:{writeText:async text => copied.push(text)}}
    const document = {getElementById:id => elements[id],createElement:element,querySelectorAll:() => []}
    for (const [key,value] of Object.entries({window,location,document,navigator,localStorage:{getItem:() => null}})) {
      const previous = Object.getOwnPropertyDescriptor(globalThis,key)
      Object.defineProperty(globalThis,key,{value,configurable:true})
      t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key])
    }
    const {state} = await import('../public/js/state.js')
    const {enviarMensaje} = await import('../public/js/chat.js')
    t.after(() => { state.supabaseClient = null; state.historial = [] })
    state.supabaseClient = {auth:{getSession:async () => ({data:{session:{access_token:'test'}}})}}
    await enviarMensaje('¿Qué tengo de clase hoy?')
    await enviarMensaje('bórralo')
    const model = requests[1].history.at(-1)
    assert.equal(model.role,'model')
    assert.match(model.parts[0].text,/Tutoría/)
    const messages = elements['chat-box'].children.filter(el => el.className.startsWith('message '))
    for (const msg of messages.slice(0,2)) {
      const buttons = msg.children.flatMap(el => el.children)
      assert.ok(!buttons.some(btn => btn.className?.includes('msg-provider-tag')))
      const copy = buttons.find(btn => btn.ariaLabel === 'Copiar mensaje')
      await copy.click()
    }
    assert.deepEqual(copied,['¿Qué tengo de clase hoy?',model.parts[0].text])
    assert.equal(elements['jarvis-toast'].textContent,'COPIADO')
    assert.deepEqual(model.referencia,{tipo:'evento',titulo:'Tutoría',calendario:'Académico',fecha:'2026-12-12',hora:'17:00'})
    assert.doesNotMatch(JSON.stringify(requests),/texto privado/)
    assert.deepEqual(s.writes.map(w => [w.method,w.path]),[['DELETE','/calendar/v3/calendars/work/events/cita']])
    assert.deepEqual(s.prompts,[])
  })

  await t.test('las tareas se mueven, completan y borran solo en la lista del último recibo',async t => {
    const s = fixture(t)
    s.tasks.personal = [task('real','Dibujo'),task('parecida','Dibujo II')]
    const history = exchange('Crea Dibujo','Tarea "Dibujo" creada en la lista "Mis tareas"')
    await send('muévela a UPV',history)
    await send('márcala como hecha',history)
    await send('borra esa tarea',history)
    assert.deepEqual(s.writes.map(w => w.method),['POST','PATCH','DELETE'])
    assert.equal(s.writes[0].query.get('destinationTasklist'),'upv')
    assert.equal(s.writes[1].body.status,'completed')
    assert.ok(s.writes.every(w => w.path.includes('/personal/tasks/real')))
    assert.deepEqual(s.prompts,[])
  })

  await t.test('correcciones de título de Tasks con y sin muletillas',async t => {
    const s = fixture(t)
    s.tasks.personal = [task('real','Lavar la ropa')]
    const error = 'No pude identificar una tarea con el título «Lavar». ¿Puedes confirmar el título exacto y la lista?'
    await send('quise decir Lavar la ropa',exchange('Mueve la tarea Lavar a UPV',error))
    await send('Lavar la ropa',exchange('Marca Lavar como hecha',error))
    await send('era Lavar la ropa',exchange('Borra la tarea Lavar','No encontré tareas que coincidan con el título y los filtros indicados.'))
    await send('es Lavar la ropa',exchange('Renombra la tarea Lavar a Colada',error))
    assert.deepEqual(s.writes.map(w => w.method),['POST','PATCH','DELETE','PATCH'])
    assert.equal(s.writes[3].body.title,'Colada')
    assert.equal(s.writes[0].query.get('destinationTasklist'),'upv')
    assert.equal(s.writes[1].body.status,'completed')
    assert.deepEqual(s.prompts,[])
  })

  await t.test('Drive resuelve la nota abierta exclusivamente en su carpeta',async t => {
    const s = fixture(t)
    await send('bórrala',exchange('Abre Color','Aquí tienes «Color» en Jarvis/Apuntes.'))
    assert.equal(s.writes.length,1)
    assert.equal(s.writes[0].path,'/drive/v3/files/exact')
    assert.deepEqual(s.writes[0].body,{trashed:true})
    const history = exchange('Resume la nota','Este es el resumen.')
    history[1].referencia = {tipo:'nota',titulo:'Color',carpeta:'Apuntes'}
    await send('renómbrala a Trabajo de Color',history)
    assert.equal(s.writes[1].path,'/drive/v3/files/exact')
    assert.deepEqual(s.writes[1].body,{name:'Trabajo de Color'})
    assert.deepEqual(s.prompts,[])
  })

  await t.test('las entregas de clase excluyen listas y calendarios ajenos y la lectura abierta los incluye',async t => {
    const s = fixture(t)
    s.tasks = {upv:[task('t1','Preparar láminas')],personal:[task('t2','Vender en Vinted/Wallapop')],
      pets:[task('t3','limpiar el arenero')],project:[task('t4','Revisar maqueta')]}
    s.events = {mine:[event('e1','Dentista',12)],work:[event('e2','Examen de Color',12),event('e3','Entrega Fichas',18),event('e6','Otra semana',23)],
      games:[event('e4','Entreno de fuerza',12)],other:[event('e5','Taller',12)]}
    for (const message of [school,school.replace('ahora mismo y','ahora mismo y todo esto y')+' y tal']) {
      const {reply} = await send(message)
      assert.match(reply,/Preparar láminas.*UPV/)
      assert.match(reply,/Entrega Fichas.*Académico/)
      assert.doesNotMatch(reply,/arenero|Vinted|Dentista|fuerza|Taller|maqueta|Otra semana/)
      assert.deepEqual(s.reads.splice(0).sort(),['upv','work'])
    }
    const global = await send('¿qué tengo pendiente hoy?',exchange(school,'Tus pendientes de clase'))
    assert.match(global.reply,/Preparar láminas/)
    assert.match(global.reply,/Vender en Vinted\/Wallapop/)
    assert.match(global.reply,/limpiar el arenero/)
    assert.match(global.reply,/Revisar maqueta/)
    assert.match(global.reply,/Dentista/)
    assert.match(global.reply,/Examen de Color/)
    assert.doesNotMatch(global.reply,/Entrega Fichas/)
    assert.equal(global.referencia,undefined)
    for (const [message,expected] of [['¿Qué tengo de deporte hoy?',['games']],['Tareas de Project OBSCURA',['project']],
      ['Dime mis tareas personales',['mine','personal','pets']]]) {
      s.reads.length = 0
      await send(message)
      assert.deepEqual(s.reads.sort(),expected)
    }
  })
})
