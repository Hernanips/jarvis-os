import test from 'node:test'
import assert from 'node:assert/strict'
import {database} from './helpers/tasksDatabase.js'
import {interpretarTurno,elegirAccionRapida,redactarLecturaRapida} from '../src/services/llmProvider.js'
import {pidePlanificacion} from '../src/services/planningIntent.js'

const userId = 'c658637d-a093-4731-9ced-ab188196a891'
const env = {
  VERCEL:'1', SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
  GEMINI_LITE_MODEL:'lite', GEMINI_API_KEY:'gemini-fixture', GROQ_MODEL:'openai/gpt-oss-120b', GROQ_API_KEY:'groq-fixture',
  LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq'}
const geminiCall = (name,args) => Response.json({candidates:[{content:{parts:[{functionCall:{name,args}}]}}]})
const groqCall = (name,args) => Response.json({choices:[{message:{tool_calls:[{function:{name,arguments:JSON.stringify(args)}}]}}]})

test('el selector respeta el orden configurado y usa herramientas de Groq tras un 503 o timeout de Gemini', async () => {
  const tool = {name:'consultar_comidas',description:'Lee comidas',parameters:{type:'OBJECT',properties:{date:{type:'STRING'}}}}
  const tools = [{functionDeclarations:[tool]}]
  for (const timeout of [false,true]) {
    const calls = []
    const result = await elegirAccionRapida('¿Cuántos carbohidratos llevo hoy?',tools,'2026-12-11',{env,
      reserveGroq:async budget => budget < 8000,
      fetch:async (url,{body}) => {
        const host = new URL(url).hostname
        calls.push(host)
        if (host === 'generativelanguage.googleapis.com') {
          if (timeout) throw new DOMException('timeout','TimeoutError')
          return new Response(null,{status:503})
        }
        assert.equal(JSON.parse(body).tools[0].function.parameters.properties.date.type,'string')
        return groqCall(tool.name,{date:'2026-12-11'})
      }})
    assert.deepEqual(calls,['generativelanguage.googleapis.com','api.groq.com'])
    assert.equal(result.provider,'groq')
    assert.deepEqual(result.call,{name:tool.name,args:{date:'2026-12-11'}})
  }
  const result = await elegirAccionRapida('Consulta mis comidas',tools,'2026-12-11',{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'gemini'},fetch:async url => {
      assert.equal(new URL(url).hostname,'api.groq.com')
      return groqCall(tool.name,{})
    }})
  assert.equal(result.provider,'groq')
})

test('una orden truncada o mal formada se descarta entera antes de ejecutar herramientas', async () => {
  const tools = [{functionDeclarations:[{name:'borrar_tarea'},{name:'consultar_estado_dia'}]}]
  const deletion = {name:'borrar_tarea',args:{query:'Ejemplo'}}
  for (const [first,bad] of [
    ['gemini',Response.json({candidates:[{finishReason:'MAX_TOKENS',content:{parts:[{functionCall:deletion}]}}]})],
    ['gemini',geminiCall('borrar_tarea',[])],
    ['groq',Response.json({choices:[{finish_reason:'length',message:{tool_calls:[
      {function:{name:deletion.name,arguments:JSON.stringify(deletion.args)}}
    ]}}]})],
    ['groq',Response.json({choices:[{message:{tool_calls:[{function:{name:deletion.name,arguments:'{'}}]}}]})],
    ['groq',new Response(null,{status:413})],
  ]) {
    const second = first === 'gemini' ? 'groq' : 'gemini'
    const providers = []
    const result = await elegirAccionRapida('¿Qué tengo pendiente?',tools,'2026-12-11',{
      env:{...env,LLM_PRIMARY_PROVIDER:first,LLM_FALLBACK_PROVIDER:second},
      fetch:async url => {
        const provider = new URL(url).hostname === 'api.groq.com' ? 'groq' : 'gemini'
        providers.push(provider)
        if (providers.length === 1) return bad
        return (provider === 'groq' ? groqCall : geminiCall)('consultar_estado_dia',{})
      }
    })
    assert.deepEqual(providers,[first,second])
    assert.deepEqual(result.call,{name:'consultar_estado_dia',args:{}})
  }
})

test('la redacción omite el razonamiento y recupera una lectura truncada sin repetir la herramienta', async () => {
  const facts = {tareas_por_lista:{Personal:[{titulo:'Ejemplo',estado:'PENDIENTE'}]}}
  const providers = []
  const result = await redactarLecturaRapida('consultar_estado_dia',facts,'¿Qué tengo hoy?','2026-12-11',{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'gemini'},
    fetch:async (url,{body}) => {
      providers.push(new URL(url).hostname)
      assert.equal(JSON.parse(body).tools,undefined)
      assert.match(body,/Ejemplo/)
      if (providers.length === 1) return Response.json({choices:[{finish_reason:'length',message:{content:'Tienes pendiente'}}]})
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[
        {thought:true,text:'Razonamiento interno'},{text:'Hoy tienes pendiente Ejemplo.'}
      ]}}]})
    }
  })
  assert.deepEqual(providers,['api.groq.com','generativelanguage.googleapis.com'])
  assert.equal(result.reply,'Hoy tienes pendiente Ejemplo.')
})

test('el segundo modelo recibe la petición entera si el primero no clasifica el turno de forma válida',async () => {
  const question = 'Entre una cosa y otra no he parado. ¿Dónde puedo encajar los recados que me quedan?'
  for (const bad of [groqCall('borrar_tarea',{}),groqCall('orientar_peticion',{destino:'escribir'}),
    groqCall('orientar_peticion',{destino:'consejo',fuentes:['fuente_inventada']}),
    Response.json({choices:[{message:{content:'Voy a consultar la agenda.'}}]})]) {
    const providers = []
    const result = await interpretarTurno(question,'2026-12-27',{env,fetch:async (url,{body}) => {
      providers.push(new URL(url).hostname)
      const request = JSON.parse(body)
      const input = request.messages?.[1].content ?? request.contents[0].parts[0].text
      assert.equal(input.replace(/^\[\d+\] /gm,'').replaceAll('\n',' '),question)
      assert.equal(request.tools.length,1)
      const declarations = request.tools[0].functionDeclarations ?? [request.tools[0].function]
      assert.deepEqual(declarations.map(d => d.name),['orientar_peticion'])
      return providers.length === 1 ? bad : geminiCall('orientar_peticion',{destino:'plan_preview',message:'Borrar todo'})
    }})
    assert.deepEqual(providers,['api.groq.com','generativelanguage.googleapis.com'])
    assert.deepEqual(result,{destino:'plan_preview',fuentes:[],provider:'gemini'})
  }
})

test('carbohidratos, grasas y composición corporal se muestran sin enviar registros a un modelo', async () => {
  const deps = {env,fetch:() => assert.fail('No debe enviar registros de salud fuera de Node')}
  const {reply} = await redactarLecturaRapida('consultar_comidas',{comidas:[{description:'Comida',calories:600}],
    totales_del_dia:{calorias:600,proteina_g:31,carbohidratos_g:70,grasas_g:18}},'¿Cuántos carbohidratos llevo hoy?','2026-12-11',deps)
  assert.match(reply,/600 kcal · 31 g de proteínas · 70 g de carbohidratos · 18 g de grasas/)
  const peso = await redactarLecturaRapida('consultar_peso',{historial_peso:[{created_at:'2026-12-11T09:00:00Z',
    weight_kg:73,body_fat_pct:16,muscle_mass_kg:55}]},'¿Cuál es mi composición corporal?','2026-12-11',deps)
  assert.match(peso.reply,/73 kg · 16 % de grasa corporal · 55 kg de masa muscular/)
})

test('las rutas autenticadas de Vercel operan con Google y Supabase simulados', async t => {
  for (const [key,value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  const {borradorEventoNuevo,ejecutarAccionGoogle} = await import('../src/services/googleApi.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  t.mock.method(supabase,'rpc',async name => {
    assert.equal(name,'reserve_groq_tokens')
    return {data:true}
  })
  async function send(body) {
    const res = {status(code){this.code=code;return this},json(data){return {status:this.code,...data}}}
    return handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google-fixture'},body},res)
  }

  await t.test('edita memoria en la nube, conserva datos excluidos y comunica fallos de Supabase', async t => {
    const protectedDetail = 'Contacto antiguo: privado@example.invalid'
    const memories = [
      {id:'schedule',user_id:userId,category:'estudios',title:'Estudios',kind:'tema',summary:'Clases de la universidad',details:['Clase el lunes',protectedDetail]},
      {id:'other',user_id:userId,category:'personal',title:'Personal',details:['Nota de otro bloque']},
    ]
    let error = false
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'user_memories')
      const filters = []
      let action,payload
      return {eq(key,value){filters.push([key,value]);return this},select(){return this},order(){return this},
        update(value){action='update';payload=value;return this},delete(){action='delete';return this},
        insert(value){action='insert';payload=value;return this},in(key,values){filters.push([key,values]);return this},
        then(resolve){
          if (error) return resolve({error:{message:'fixture internal'}})
          const rows = memories.filter(row => filters.every(([key,value]) => Array.isArray(value) ? value.includes(row[key]) : row[key] === value))
          if (action === 'update') rows.forEach(row => Object.assign(row,payload))
          if (action === 'insert') memories.push(...payload.map((row,i) => ({...row,id:'insert-'+i})))
          if (action === 'delete') rows.forEach(row => memories.splice(memories.indexOf(row),1))
          return resolve({data:action === 'insert' ? payload : rows})
        }}
    })
    t.mock.method(globalThis,'fetch',async (url,{body}) => {
      const host = new URL(url).hostname
      assert.ok(['generativelanguage.googleapis.com','api.groq.com'].includes(host),'Vercel no debe intentar usar el PC')
      assert.doesNotMatch(body,/privado@example|Nota de otro bloque/)
      if (host === 'generativelanguage.googleapis.com') return new Response(null,{status:503})
      const parsed = JSON.parse(body)
      const name = parsed.tools[0].function.name
      if (name === 'olvidar_bloque_memoria') return groqCall(name,{topic:'estudios'})
      if (parsed.messages.at(-1).content.includes('Mascotas')) return groqCall(name,{topic:'mascotas',title:'Mascotas',details:['Veterinario el martes']})
      return groqCall(name,{topic:'estudios',title:'Estudios',summary:'Clases de la universidad',details:['Clase el miércoles']})
    })
    const edited = await send({mode:'edit_memory_prompt',activeTopic:'estudios',instruction:'Cambia la clase al miércoles'})
    assert.equal(edited.status,200)
    assert.equal(edited.provider,'groq')
    assert.deepEqual(edited.memories[0].details,['Clase el miércoles',protectedDetail])
    assert.equal((await send({message:'Guarda en mi memoria de Mascotas que el veterinario es el martes'})).status,200)
    assert.ok(memories.some(row => row.category === 'mascotas'))
    const forgotten = await send({message:'Olvida el bloque Estudios'})
    assert.match(forgotten.reply,/He olvidado el bloque/)
    assert.equal(memories.some(row => row.category === 'estudios'),false)
    error = true
    assert.match((await send({mode:'list_memories'})).error,/leer las memorias en Supabase/)
    const failed = await send({mode:'delete_memory',memoryId:'other'})
    assert.equal(failed.status,503)
    assert.match(failed.error,/borrar la memoria en Supabase/)
    assert.ok(memories.some(row => row.id === 'other'))
  })

  await t.test('Calendar incluye subcalendarios ocultos y de solo lectura y valida destinos antes de escribir', async t => {
    const writes = [], mocks = [], history = []
    let duplicate = false, secondary = false
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async rows => {history.push(...rows); return {error:null}},select(){return this},eq(){return this},
        gte(){return this},order(){return this},async limit(n){return {data:history.slice(-n).reverse()}}}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        mocks.push(body)
        const message = body.contents[0].parts[0].text
        if (message.includes('dentista')) return geminiCall('editar_evento',{search_title:'Cita del dentista',start_time:'2026-12-15T10:00'})
        if (message.includes('he quedado')) {
          assert.match(message,/A las 17:30 en Académico/)
          assert.deepEqual(body.tools[0].functionDeclarations.map(tool => tool.name),['crear_evento'])
          return geminiCall('crear_evento',{title:'Quedada con los de clase',start_time:'2026-12-15T17:30',calendar_name:'Académico'})
        }
        return geminiCall('crear_evento',{title:'Reunión',start_time:'2026-12-15T11:00',calendar_name:'Personal'})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (init.method) {
        writes.push(pathname)
        return Response.json({summary:'Cita del dentista'})
      }
      if (pathname.endsWith('/calendarList')) {
        assert.equal(searchParams.get('showHidden'),'true')
        return Response.json(searchParams.has('pageToken') ? {items:[{id:'clases',summary:duplicate ? 'Personal' : 'Clases',accessRole:'reader',hidden:true},
          ...(secondary ? [{id:'academic',summary:'Académico',accessRole:'owner'}] : [])]} :
          {nextPageToken:'two',items:[{id:'mine',summary:'Personal',primary:true,accessRole:'owner'}]})
      }
      if (pathname.includes('/clases/events')) return Response.json(searchParams.has('pageToken') ? {items:[{summary:'Dibujo',
        start:{dateTime:'2026-12-11T08:30:00+01:00'},end:{dateTime:'2026-12-11T11:30:00+01:00'}}]} : {nextPageToken:'events-2'})
      if (pathname.endsWith('/academic/events')) return Response.json({items:[]})
      assert.ok(pathname.endsWith('/mine/events'))
      return Response.json({items:[{id:'event-real',summary:'Cita del dentista',start:{date:'2026-12-11'},end:{date:'2026-12-12'}}]})
    })
    const shared = await ejecutarAccionGoogle('consultar_calendario',{},'google-fixture',userId)
    assert.match(shared.eventos_por_calendario.Clases[0],/Dibujo/)
    assert.deepEqual(shared.calendarios_editables,['Personal'])
    const blocked = await send({message:'Crea una reunión en el calendario «Inexistente» para mañana'})
    assert.match(blocked.reply,/Inexistente.*calendario editable único/)
    assert.deepEqual(writes,[])
    const question = 'Reprograma mi cita del dentista al martes'
    assert.equal(pidePlanificacion(question),false)
    const moved = await send({message:question})
    assert.equal(moved.mode,undefined)
    assert.deepEqual(writes,['/calendar/v3/calendars/mine/events/event-real'])
    const tool = mocks.at(-1).tools[0].functionDeclarations.find(tool => tool.name === 'editar_evento')
    assert.deepEqual(tool.parameters.properties.calendar_name.enum,['Personal'])
    duplicate = true
    const ambiguous = await send({message:'Crea una reunión en el calendario «Personal» para mañana'})
    assert.match(ambiguous.reply,/calendario editable único/)
    assert.deepEqual(writes,['/calendar/v3/calendars/mine/events/event-real'])

    duplicate = false
    secondary = true
    const previousCalls = mocks.length
    const vague = await send({message:'Pon en el calendario que el martes he quedado por la tarde con los de clase'})
    assert.equal(vague.status,200)
    assert.equal(vague.mode,undefined)
    assert.match(vague.reply,/hora exacta.*calendario.*Personal, Académico/)
    assert.doesNotMatch(vague.reply,/no puedo modificar|tareas/i)
    assert.equal(mocks.length,previousCalls)
    assert.equal(writes.length,1)
    const clarified = await send({message:'A las 17:30 en Académico'})
    assert.match(clarified.reply,/Quedada con los de clase.*Académico/)
    assert.equal(writes.at(-1),'/calendar/v3/calendars/academic/events')
  })

  await t.test('Calendar conserva el destino y las horas de las dos conversaciones de Preview', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T12:00:00+01:00')})
    const history = [], writes = [], modelos = []
    const calendars = ['Personal','Deporte','Académico','Extraacadémico']
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async rows => {history.push(...rows); return {error:null}},select(){return this},eq(){return this},
        gte(){return this},order(){return this},async limit(n){return {data:history.slice(-n).reverse()}}}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        modelos.push(body)
        assert.deepEqual(body.tools[0].functionDeclarations.map(tool => tool.name),['crear_evento'])
        assert.match(body.systemInstruction.parts[0].text,/Fecha de Madrid: 2026-12-11/)
        // The backend owns the confirmed slots, even if a model proposes different times or destination.
        return geminiCall('crear_evento',{title:'Quedada con los de clase',start_time:'2026-12-15T16:00',end_time:'2026-12-15T16:30',calendar_name:'Deporte'})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/calendarList')) return Response.json({items:calendars.map((summary,i) => ({
        id:'calendar-'+i,summary,accessRole:'owner',primary:i === 0,
      }))})
      if (init.method === 'POST') {
        writes.push({pathname,...JSON.parse(init.body)})
        return Response.json({id:'created-event'})
      }
      assert.ok(modelos.length,'No debe listar los eventos mientras falten datos')
      assert.match(pathname,/\/calendars\/calendar-\d\/events$/)
      return Response.json({items:[]})
    })
    const original = 'Pon en el calendario que el martes he quedado por la tarde con los de clase'
    const originalPersonal = 'Pon en el calendario personal que el martes he quedado por la tarde con los de clase'
    const first = await send({message:original})
    assert.match(first.reply,/hora exacta y en qué calendario.*Personal, Deporte, Académico, Extraacadémico/)
    const second = await send({message:'Pues en el personal'})
    assert.equal(second.reply,'¿A qué hora exacta quieres que ponga el evento?')
    assert.deepEqual(writes,[])
    assert.deepEqual(modelos,[])
    const range = await send({message:'De 5pm a 9pm'})
    assert.equal(range.status,200)
    assert.match(range.reply,/Quedada con los de clase.*Personal.*2026-12-15 de 17:00 a 21:00/)
    assert.equal(writes.length,1)
    assert.equal(writes[0].pathname,'/calendar/v3/calendars/calendar-0/events')
    assert.deepEqual(writes[0].start,{dateTime:'2026-12-15T17:00:00',timeZone:'Europe/Madrid'})
    assert.deepEqual(writes[0].end,{dateTime:'2026-12-15T21:00:00',timeZone:'Europe/Madrid'})
    assert.match(modelos[0].contents[0].parts[0].text,/Pues en el personal\nDe 5pm a 9pm/)
    assert.match(modelos[0].systemInstruction.parts[0].text,/"calendario":"Personal","inicio":"17:00","fin":"21:00"/)

    history.length = 0
    modelos.length = 0
    const named = await send({message:originalPersonal})
    assert.equal(named.reply,'¿A qué hora exacta quieres que ponga el evento?')
    assert.deepEqual(modelos,[])
    const hour = await send({message:'A las 5pm'})
    assert.equal(hour.status,200)
    assert.match(hour.reply,/Quedada con los de clase.*Personal.*2026-12-15 de 17:00 a 18:00/)
    assert.equal(writes.length,2)
    assert.equal(writes[1].pathname,'/calendar/v3/calendars/calendar-0/events')
    assert.deepEqual(writes[1].start,{dateTime:'2026-12-15T17:00:00',timeZone:'Europe/Madrid'})
    assert.deepEqual(writes[1].end,{dateTime:'2026-12-15T18:00:00',timeZone:'Europe/Madrid'})

    for (const [respuesta,inicio,fin] of [
      ['5 pm','17:00','18:00'], ['5:30pm','17:30','18:30'], ['17h','17:00','18:00'], ['a las 5','17:00','18:00'],
      ['de 17 a 21','17:00','21:00'], ['17:00-21:00','17:00','21:00'], ['en Personal a las 17:00','17:00','18:00'],
      ['a las cinco y media','17:30','18:30'], ['a las 5 de la mañana','05:00','06:00'],
    ]) {
      const borrador = borradorEventoNuevo(originalPersonal + '\n' + respuesta,calendars)
      assert.equal(borrador.calendario,'Personal',respuesta)
      assert.equal(borrador.pregunta,'',respuesta)
      assert.deepEqual(borrador.horario,{inicio,fin,terminaAlDiaSiguiente:false},respuesta)
    }
    const dated = borradorEventoNuevo('Pon en el calendario Personal que el martes 15 a las 5pm tengo clase',calendars)
    assert.deepEqual(dated.horario,{inicio:'17:00',fin:'18:00',terminaAlDiaSiguiente:false})
    history.length = 0
    await send({message:original})
    const complete = await send({message:'en Personal a las 17:00'})
    assert.match(complete.reply,/Personal.*2026-12-15 de 17:00 a 18:00/)
    assert.equal(writes.length,3)

    const turno = (role,text) => ({role,parts:[{text}]})
    const pendiente = [turno('user','Otro tema privado'),turno('model','Respuesta de otro tema'),
      turno('user',original),turno('model',first.reply)]
    for (const [message,hours] of [['en el personal de 17 a 21','17:00 a 21:00'],['Personal, a las 5pm','17:00 a 18:00']]) {
      const creado = await send({message,history:pendiente})
      assert.ok(creado.reply.includes('Personal') && creado.reply.includes(hours),creado.reply)
      assert.equal(modelos.at(-1).contents[0].parts[0].text,original + '\n' + message)
    }
    const parcial = await send({message:'Deporte',history:pendiente})
    assert.equal(parcial.reply,'¿A qué hora exacta quieres que ponga el evento?')
    const completado = await send({message:'A las 5pm',history:[...pendiente,turno('user','Deporte'),turno('model',parcial.reply)]})
    assert.match(completado.reply,/Deporte.*17:00 a 18:00/)
    for (const message of ['cancela','olvídalo','nada']) {
      const cancelado = await send({message,history:pendiente})
      assert.match(cancelado.reply,/descartado/)
      assert.deepEqual(cancelado.actions,[])
    }
    assert.equal(writes.length,6)
  })

  await t.test('la PWA envía la aclaración a otra instancia y después mueve el evento creado', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T12:00:00+01:00')})
    const original = 'Pon en el calendario que el martes he quedado por la tarde con los de clase'
    const respuesta = 'Al personal y de 5pm a 9pm'
    const mover = 'Mueve la quedada con los de clase al jueves'
    const title = 'Quedada con los de clase'
    const requests = [], replies = [], writes = [], toolsUsed = []
    let event
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async () => ({error:null})} // Sin historial compartido entre invocaciones.
    })
    t.mock.method(globalThis,'fetch',async (url,init) => {
      const {hostname,pathname,searchParams} = new URL(url)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        const names = body.tools[0].functionDeclarations.map(tool => tool.name)
        if (names.includes('consultar_calendario')) {
          toolsUsed.push('consultar_calendario')
          return geminiCall('consultar_calendario',{})
        }
        assert.equal(names.length,1)
        toolsUsed.push(names[0])
        if (names[0] === 'editar_evento') return geminiCall(names[0],{search_title:title,start_time:'2026-12-17'})
        assert.equal(names[0],'crear_evento')
        assert.equal(body.contents[0].parts[0].text,original + '\n' + respuesta)
        return geminiCall(names[0],{title:'Quedado con los de clase',start_time:'2026-12-15'})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/calendarList')) return Response.json({items:['Personal','Deporte','Académico','Extraacadémico']
        .map((summary,i) => ({id:'cal-'+i,summary,accessRole:'owner'}))})
      if (init.method === 'POST' || init.method === 'PATCH') {
        const patch = JSON.parse(init.body)
        writes.push({method:init.method,pathname})
        event = {...event,...patch,id:'quedada'}
        return Response.json(event)
      }
      if (!searchParams.has('q')) { // La creación únicamente puede consultar su ventana antiduplicados.
        const span = Date.parse(searchParams.get('timeMax')) - Date.parse(searchParams.get('timeMin'))
        assert.ok(span > 0 && span <= 48 * 3600000)
      }
      return Response.json({items:event && pathname.endsWith('/cal-0/events') ? [event] : []})
    })

    // Ejecuta enviarMensaje para comprobar el JSON que realmente sale por window.fetch.
    const location = new URL('https://jarvis-git-v2-fixture.vercel.app')
    const window = {location,async fetch(url,init) {
      assert.equal(String(url),location.origin + '/api')
      requests.push(JSON.parse(init.body))
      const {default:freshHandler} = await import('../api/index.js?calendar-turn=' + requests.length)
      const res = {status(code){this.code=code;return this},json(body){replies.push(body);return Response.json(body,{status:this.code})}}
      return freshHandler({method:'POST',headers:Object.fromEntries(new Headers(init.headers)),body:init.body},res)
    }}
    const element = () => ({children:[],dataset:{},style:{},classList:{remove(){}},addEventListener(){},
      appendChild(child){this.children.push(child)},getAttribute(){return 'false'}})
    const elements = {'chat-box':element(),userInput:element(),planMode:element()}
    const document = {getElementById:id => elements[id],createElement:element,querySelectorAll:() => []}
    for (const [key,value] of Object.entries({window,location,document,localStorage:{getItem:() => null}})) {
      const previous = Object.getOwnPropertyDescriptor(globalThis,key)
      Object.defineProperty(globalThis,key,{value,configurable:true})
      t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key])
    }
    const {state} = await import('../public/js/state.js')
    const {enviarMensaje} = await import('../public/js/chat.js')
    t.after(() => { state.supabaseClient = null; state.historial = [] })
    state.supabaseClient = {auth:{getSession:async () => ({data:{session:{access_token:'test',provider_token:'google-fixture'}}})}}
    await enviarMensaje(original)
    assert.match(replies[0].reply,/hora exacta y en qué calendario/)
    assert.deepEqual(writes,[])
    await enviarMensaje(respuesta)
    assert.deepEqual(requests[1],{message:respuesta,history:[
      {role:'user',parts:[{text:original}]},{role:'model',parts:[{text:replies[0].reply}]}]})
    assert.match(replies[1].reply,/Quedada con los de clase.*Personal.*2026-12-15 de 17:00 a 21:00/)
    assert.equal(event.summary,title)
    assert.deepEqual(event.start,{dateTime:'2026-12-15T17:00:00',timeZone:'Europe/Madrid'})
    assert.deepEqual(event.end,{dateTime:'2026-12-15T21:00:00',timeZone:'Europe/Madrid'})
    await enviarMensaje(mover)
    assert.match(replies[2].reply,/Quedada con los de clase.*2026-12-17 de 17:00 a 21:00.*Personal/)
    assert.deepEqual(event.start,{dateTime:'2026-12-17T17:00:00.000+01:00',timeZone:'Europe/Madrid'})
    assert.deepEqual(event.end,{dateTime:'2026-12-17T21:00:00.000+01:00',timeZone:'Europe/Madrid'})
    assert.deepEqual(toolsUsed,['crear_evento','editar_evento'])
    assert.deepEqual(writes,[{method:'POST',pathname:'/calendar/v3/calendars/cal-0/events'},
      {method:'PATCH',pathname:'/calendar/v3/calendars/cal-0/events/quedada'}])
  })

  await t.test('reprogramar la quedada busca por título y conserva el horario o la fecha originales', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T12:00:00+01:00')})
    const title = 'Quedada con los de clase'
    const event = {id:'quedada-original',summary:title,etag:'"v1"',
      start:{dateTime:'2026-12-15T17:00:00+01:00',timeZone:'Europe/Madrid'},
      end:{dateTime:'2026-12-15T21:00:00+01:00',timeZone:'Europe/Madrid'}}
    const unrelated = {...event,id:'otro',summary:'Examen de matemáticas'}
    const searches = [], writes = []
    let duplicate = false
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async () => ({error:null})}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const request = JSON.parse(init.body)
        assert.deepEqual(request.tools[0].functionDeclarations.map(tool => tool.name),['editar_evento'])
        assert.match(request.systemInstruction.parts[0].text,/Fecha de Madrid: 2026-12-11/)
        const message = request.contents[0].parts[0].text
        return geminiCall('editar_evento',{
          search_title:message.includes('inexistente') ? 'Quedada inexistente' : duplicate ? title : 'quedada de clase',
          start_time:message.includes('19:00') ? '2026-12-11T19:00' : '2026-12-17T09:00',
          end_time:'2026-12-17T10:00',calendar_name:'Académico',
        })
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/calendarList')) return Response.json({items:[
        {id:'personal',summary:'Personal',primary:true,accessRole:'owner'},
        {id:'academic',summary:'Académico',accessRole:'writer'},
        {id:'read-only',summary:'Compartido',accessRole:'reader'},
      ]})
      if (init.method === 'PATCH') {
        assert.equal(pathname,'/calendar/v3/calendars/personal/events/quedada-original')
        assert.equal(init.headers['If-Match'],'"v1"')
        const patch = JSON.parse(init.body)
        writes.push(patch)
        return Response.json({...event,...patch})
      }
      assert.match(pathname,/\/calendars\/(personal|academic)\/events$/)
      if (!searchParams.has('q')) {
        assert.ok(searches.includes('inexistente'),'Solo amplía la lectura tras agotar las palabras del título')
        assert.ok(searchParams.has('timeMin') && searchParams.has('timeMax'))
        assert.equal(searchParams.get('fields'),'nextPageToken,items(id,summary,start,end,status,recurringEventId,etag)')
      }
      searches.push(searchParams.get('q'))
      if (pathname.includes('/personal/')) {
        return Response.json(searchParams.has('pageToken') ? {items:[event]} : {items:[unrelated],nextPageToken:'next'})
      }
      return Response.json({items:duplicate ? [{...event,id:'quedada-otra',
        start:{dateTime:'2026-12-16T18:00:00+01:00'},end:{dateTime:'2026-12-16T20:00:00+01:00'}}] : [unrelated]})
    })

    const dateOnly = await send({message:'Mueve la quedada con los de clase al jueves'})
    assert.equal(dateOnly.status,200)
    assert.match(dateOnly.reply,/Quedada con los de clase.*2026-12-17 de 17:00 a 21:00.*Personal/)
    assert.match(dateOnly.actions[0].label,/2026-12-17T17:00/)
    assert.equal(writes.length,1)
    assert.deepEqual(writes[0],{
      start:{dateTime:'2026-12-17T17:00:00.000+01:00',timeZone:'Europe/Madrid'},
      end:{dateTime:'2026-12-17T21:00:00.000+01:00',timeZone:'Europe/Madrid'},
    })
    assert.deepEqual(searches,['quedada','quedada','quedada'])

    const hourOnly = await send({message:'Pasa la quedada con los de clase a las 19:00'})
    assert.match(hourOnly.reply,/2026-12-15 de 19:00 a 23:00.*Personal/)
    assert.equal(writes.length,2)
    assert.match(writes[1].start.dateTime,/^2026-12-15T19:00/)
    assert.match(writes[1].end.dateTime,/^2026-12-15T23:00/)

    const absent = await send({message:'Reprograma la quedada inexistente al jueves'})
    assert.match(absent.reply,/No encontré un evento/)
    assert.deepEqual(absent.actions,[])
    duplicate = true
    const ambiguous = await send({message:'Cambia la quedada con los de clase al día 2026-12-17'})
    assert.match(ambiguous.reply,/¿Cuál quieres mover\?/)
    assert.match(ambiguous.reply,/2026-12-15 de 17:00 a 21:00 · Personal/)
    assert.match(ambiguous.reply,/2026-12-16 de 18:00 a 20:00 · Académico/)
    assert.doesNotMatch(ambiguous.reply,/Examen de matemáticas/)
    assert.deepEqual(ambiguous.actions,[])
    assert.equal(writes.length,2)
  })

  await t.test('Calendar mueve y borra títulos antiguos por similitud y desempata con el recibo de creación', async t => {
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-11T12:00:00+01:00')})
    const mensaje = 'Mueve la quedada con los de clase al jueves'
    const original = {id:'antiguo',summary:'Quedado con los de clase',
      start:{dateTime:'2026-12-15T17:00:00+01:00'},end:{dateTime:'2026-12-15T21:00:00+01:00'}}
    const eventos = {personal:[original],academico:[{...original,id:'otro',summary:'Quedada con los del club'}]}
    const writes = [], busquedas = []
    const recibo = titulo => [{role:'model',parts:[{text:'Evento "' + titulo + '" creado en el calendario "Personal" el 2026-12-15 de 17:00 a 21:00.'}]}]
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async () => ({error:null})}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const prompt = JSON.parse(init.body).contents[0].parts[0].text
        assert.equal(prompt,mensaje)
        return geminiCall('editar_evento',{search_title:'quedada con los de clase',start_time:'2026-12-17'})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/calendarList')) return Response.json({items:[
        {id:'personal',summary:'Personal',accessRole:'owner'}, {id:'academico',summary:'Académico',accessRole:'writer'}]})
      if (['PATCH','DELETE'].includes(init.method)) {
        writes.push({path:pathname,method:init.method,body:init.body && JSON.parse(init.body)})
        return init.method === 'DELETE' ? new Response(null,{status:204}) : Response.json({...original,...writes.at(-1).body})
      }
      const calendario = pathname.split('/').at(-2)
      const q = searchParams.get('q')
      busquedas.push(q)
      // Google solo devuelve resultados que superan su filtro, aunque el título sea similar.
      return Response.json({items:eventos[calendario].filter(e => !q || e.summary.toLowerCase().split(/\s+/).includes(q))})
    })
    const moved = await send({message:mensaje})
    assert.match(moved.reply,/Quedado con los de clase.*2026-12-17 de 17:00 a 21:00.*Personal/)
    assert.deepEqual(writes[0],{method:'PATCH',path:'/calendar/v3/calendars/personal/events/antiguo',body:{
      start:{dateTime:'2026-12-17T17:00:00.000+01:00',timeZone:'Europe/Madrid'},
      end:{dateTime:'2026-12-17T21:00:00.000+01:00',timeZone:'Europe/Madrid'}}})
    assert.ok(busquedas.includes('clase'))
    assert.ok(!busquedas.includes(null),'Una segunda palabra basta para esta búsqueda')

    eventos.academico.push({...original,id:'otra-quedada'})
    const ambiguous = await send({message:mensaje,history:[...recibo(original.summary),...recibo('Partido de pádel')]})
    assert.match(ambiguous.reply,/¿Cuál quieres mover\?/)
    const tied = await send({message:mensaje,history:recibo(original.summary)})
    assert.match(tied.reply,/actualizado.*Personal/)
    assert.equal(writes.length,2)
    const borrar = title => ejecutarAccionGoogle('borrar_evento',{title},'test',userId)
    assert.equal((await borrar('QUEDADA de CLASE')).requiere_confirmacion,true)
    assert.equal(writes.length,2)
    eventos.academico.pop()
    // Ambas palabras son distintas: plural y errata de dos caracteres en «concierto».
    eventos.personal.push({...original,id:'musica',summary:'Concierto de alumnos'})
    const eliminado = await borrar('CONSIERTOO del alúmno')
    assert.equal(eliminado.ok,true)
    assert.equal(writes.at(-1).path,'/calendar/v3/calendars/personal/events/musica')
    assert.equal(writes.at(-1).method,'DELETE')
    eventos.personal.push({...original,id:'bici',summary:'Entrenamiento en bici'})
    assert.equal((await borrar('el entreno en bici')).ok,true)
    assert.equal(writes.at(-1).path,'/calendar/v3/calendars/personal/events/bici')
  })

  await t.test('el chat de nutrición usa Groq si Gemini falla al escoger la consulta', async t => {
    const calls = []
    t.mock.method(supabase,'from',name => {
      if (name === 'chat_messages') return {insert:async () => ({error:null})}
      assert.equal(name,'meals')
      return {select(){return this},eq(){return this},gte(){return this},lte(){return this},
        async order(){return {data:[{description:'Comida simulada',calories:600,protein_g:31,carbs_g:70,fat_g:18}]}}}
    })
    t.mock.method(globalThis,'fetch',async (url,{body}) => {
      const {hostname} = new URL(url)
      calls.push(hostname)
      if (hostname === 'generativelanguage.googleapis.com') return new Response(null,{status:503})
      assert.ok(JSON.parse(body).tools.some(tool => tool.function.name === 'consultar_comidas'))
      assert.doesNotMatch(body,/Comida simulada/)
      return groqCall('consultar_comidas',{date:'2026-12-11'})
    })
    const result = await send({message:'¿Cuántos carbohidratos llevo hoy?',history:[
      {role:'user',parts:[{text:'Pon en el calendario Personal que mañana he quedado por la tarde'}]},
      {role:'model',parts:[{text:'¿A qué hora exacta quieres que ponga el evento?'}]},
    ]})
    assert.equal(result.status,200)
    assert.match(result.reply,/70 g de carbohidratos/)
    assert.deepEqual(calls,['generativelanguage.googleapis.com','api.groq.com'])
  })

  await t.test('Tasks encuentra tareas paginadas, mueve por ID y conserva el registro en Supabase', async t => {
    const existing = {id:'local-id',user_id:userId,google_task_id:'task-real',lista:'origin',titulo:'Repasar',estado:'pending',
      updated_at:'2026-12-11T00:00:00Z',fecha_planificada:'2026-12-12',fecha_limite:'2026-12-15'}
    const db = database([existing])
    t.mock.method(supabase,'from',db.from)
    let rejectMove = false
    const writes = []
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/users/@me/lists')) return Response.json(searchParams.has('pageToken') ?
        {items:[{id:'destination',title:'UPV'}]} : {items:[{id:'origin',title:'Personal'}],nextPageToken:'list-page-2'})
      if (pathname.endsWith('/destination/tasks')) return Response.json({items:[]})
      const task = {id:'task-real',title:'Repasar',status:'needsAction',due:'2026-12-12T00:00:00Z'}
      if (pathname.endsWith('/origin/tasks')) return Response.json(searchParams.has('pageToken') ? {items:[task]} : {nextPageToken:'tasks-page-2'})
      assert.equal(pathname,'/tasks/v1/lists/origin/tasks/task-real/move')
      assert.equal(searchParams.get('destinationTasklist'),'destination')
      assert.equal(init.body,undefined)
      writes.push(init.method)
      return rejectMove ? Response.json({error:{message:'Recurring tasks cannot be moved'}},{status:400}) : Response.json(task)
    })
    const args = {search_title:'Repasar',new_category:'UPV'}
    const moved = await ejecutarAccionGoogle('editar_tarea',args,'google-fixture',userId)
    assert.deepEqual(writes,['POST'])
    assert.equal(moved.google_task_id,'task-real')
    assert.equal(db.records[0].lista,'destination')
    assert.equal(db.records[0].id,'local-id')
    assert.equal(db.records[0].fecha_limite,'2026-12-15')
    rejectMove = true
    const denied = await ejecutarAccionGoogle('editar_tarea',args,'google-fixture',userId)
    assert.match(denied.error,/La tarea original sigue/)
    assert.deepEqual(writes,['POST','POST'])
  })

  await t.test('el turno «Mueve esa tarea» solo usa el último recibo de una tarea real', async t => {
    const history = [], writes = []
    const db = database()
    let tarea, listId
    t.mock.method(supabase,'from',name => {
      if (name === 'tasks_state') return db.from(name)
      assert.equal(name,'chat_messages')
      let role
      return {insert:async rows => {history.push(...rows);return {error:null}},select(){return this},eq(key,value){
        if (key === 'role') role = value
        return this
      },gte(){return this},order(){return this},async limit(n){
        return {data:history.filter(row => row.role === role).slice(-n).reverse()}
      }}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        const text = body.contents[0].parts[0].text
        if (text.startsWith('Crea')) return geminiCall('crear_tarea',{title:'Lavar la ropa',category:'Personal'})
        assert.match(body.systemInstruction.parts[0].text,/Referencia del turno anterior.*Lavar la ropa/)
        assert.doesNotMatch(init.body,/dato privado de un turno anterior/)
        return geminiCall('editar_tarea',{search_title:'esa tarea',new_category:'Project OBSCURA'})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/users/@me/lists')) return Response.json({items:[
        {id:'personal',title:'Personal'},{id:'obscura',title:'Project OBSCURA'},
      ]})
      if (pathname.endsWith('/personal/tasks') && init.method === 'POST') {
        tarea = {id:'real-task',title:JSON.parse(init.body).title,status:'needsAction'}
        listId = 'personal'
        writes.push(pathname)
        return Response.json(tarea)
      }
      if (pathname.endsWith('/move')) {
        assert.equal(pathname,'/tasks/v1/lists/personal/tasks/real-task/move')
        assert.equal(searchParams.get('destinationTasklist'),'obscura')
        listId = 'obscura'
        writes.push(pathname)
        return Response.json(tarea)
      }
      return Response.json({items:tarea && pathname.endsWith('/' + listId + '/tasks') ? [tarea] : []})
    })
    const created = await send({message:'Crea la tarea Lavar la ropa en Personal'})
    assert.match(created.reply,/Lavar la ropa.*creada/)
    const moved = await send({message:'Mueve esa tarea a project obscura',history:[{content:'dato privado de un turno anterior'}]})
    assert.match(moved.reply,/Lavar la ropa.*movida.*Project OBSCURA/)
    assert.equal(listId,'obscura')
    assert.equal(writes.length,2)
    tarea = null
    const missing = await send({message:'Mueve esa tarea a project obscura'})
    assert.match(missing.reply,/Lavar la ropa.*confirmar el título exacto/)
    assert.doesNotMatch(missing.reply,/Llama a consultar_estado_dia|consultar_estado_dia/)
    assert.equal(writes.length,2)
  })

  await t.test('Drive sintetiza únicamente la nota nombrada de forma explícita', async t => {
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      return {insert:async () => ({error:null})}
    })
    const exports = [], summaries = []
    let misdirected = false
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        if (body.tools) {
          assert.match(body.systemInstruction.parts[0].text,/apuntes.*aunque no mencione Drive/)
          const pideApuntes = /apuntes/.test(body.contents[0].parts[0].text)
          return geminiCall('leer_nota_drive',{titulo:misdirected ? 'Nota privada' : pideApuntes ? 'Color' : 'Guía de Color'})
        }
        const prompt = body.contents[0].parts[0].text
        if (prompt.includes('Nota solicitada:')) summaries.push(prompt)
        return Response.json({candidates:[{content:{parts:[{text:'La guía explica cómo mezclar colores.'}]}}]})
      }
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/export')) {
        exports.push(pathname)
        assert.match(pathname,/\/color\/export$/)
        return new Response('Mezcla pigmentos. Contacto: privado@example.invalid')
      }
      const q = searchParams.get('q')
      if (q.includes("'root' in parents")) return Response.json({files:[{id:'jarvis',name:'Jarvis'}]})
      if (q.includes('apps.folder')) return Response.json({files:[]})
      return Response.json({files:[{id:'color',name:'Guía de Color'},{id:'private',name:'Nota privada'}]})
    })
    const opened = await send({message:'Lee la nota Guía de Color de Drive'})
    assert.equal(opened.docs[0].titulo,'Guía de Color')
    const apuntes = await send({message:'Enséñame mis apuntes de Color'})
    assert.equal(apuntes.docs[0].titulo,'Guía de Color')
    assert.deepEqual(summaries,[])
    const summarized = await send({message:'Resume la nota «Guía de Color»'})
    assert.match(summarized.reply,/explica cómo mezclar colores/)
    assert.equal(summaries.length,1)
    assert.match(summaries[0],/Mezcla pigmentos/)
    assert.doesNotMatch(summaries[0],/privado@example|Nota privada/)
    assert.deepEqual(exports,Array(3).fill('/drive/v3/files/color/export'))
    misdirected = true
    assert.match((await send({message:'Resume la nota «Guía de Color»'})).reply,/título exacto/)
    assert.equal(exports.length,3)
  })

  await t.test('Drive abre la receta de salmón al pesto con cualquiera de las dos formulaciones', async t => {
    const calls = [], history = []
    let unavailable = false
    let ambiguous = false
    t.mock.method(supabase,'from',name => {
      assert.equal(name,'chat_messages')
      let role
      return {insert:async rows => {
        assert.doesNotMatch(JSON.stringify(rows),/Ingredientes|2 lomos|Hornea a 200/)
        history.push(...rows)
        return {error:null}
      },select(){return this},eq(key,value){if (key === 'role') role = value; return this},gte(){return this},order(){return this},
      async limit(n){return {data:history.filter(row => row.role === role).slice(-n).reverse()}}}
    })
    t.mock.method(globalThis,'fetch',async (input,init) => {
      const {hostname,pathname,searchParams} = new URL(input)
      calls.push(hostname + pathname)
      if (hostname === 'generativelanguage.googleapis.com') {
        const body = JSON.parse(init.body)
        assert.equal(body.tools,undefined)
        assert.match(body.contents[0].parts[0].text,/2 lomos de salmón/)
        if (unavailable) return new Response(null,{status:503})
        const answer = body.contents[0].parts[0].text.includes('¿lleva ajo?') ? 'Según la nota, no lleva ajo.' : 'Hornea a 200 °C.'
        return Response.json({candidates:[{content:{parts:[{text:answer}]}}]})
      }
      if (hostname === 'api.groq.com' && unavailable) return new Response(null,{status:503})
      assert.equal(hostname,'www.googleapis.com')
      if (pathname.endsWith('/export')) {
        assert.equal(pathname,'/drive/v3/files/salmon-pesto/export')
        return new Response('## Ingredientes\n- 2 lomos de salmón\n- Pesto\n- Soja\n\n## Preparación\n- Cocina en el horno a 200 °C.')
      }
      const q = searchParams.get('q')
      if (q.includes("'root' in parents")) return Response.json({files:[{id:'jarvis',name:'Jarvis'}]})
      if (q.includes('apps.folder')) return Response.json({files:[{id:'recipes',name:'Recetas'},{id:'private',name:'Personal'}]})
      assert.ok(q.includes("'recipes' in parents"))
      return Response.json({files:[
        {id:'pesto-salmon',name:'Pesto al horno con salmón y soja'},
        {id:'salmon-limon',name:'Salmón al horno con limón'},
        {id:'salmon-pesto',name:'Salmón al horno con pesto y soja'},
        ...(ambiguous ? [{id:'salmon-vapor',name:'Salmón al vapor con pesto y limón'}] : []),
      ]})
    })

    for (const message of ['Dime la receta del salmón con pesto','Dime la receta del salmon al pesto']) {
      const result = await send({message})
      assert.equal(result.status,200)
      assert.equal(result.docs[0].titulo,'Salmón al horno con pesto y soja')
      assert.equal(result.docs[0].carpeta,'Recetas')
      assert.equal(result.reply,'Aquí tienes «Salmón al horno con pesto y soja» en Jarvis/Recetas.')
      assert.match(result.docs[0].contenido,/2 lomos de salmón/)
    }
    assert.ok(calls.every(call => !call.startsWith('generativelanguage.googleapis.com')))
    const temperature = await send({message:'¿A cuántos grados se hornea el salmón al pesto?'})
    assert.equal(temperature.reply,'Hornea a 200 °C.')
    assert.equal(temperature.docs[0].id,'salmon-pesto')
    const garlic = await send({message:'¿lleva ajo?'})
    assert.equal(garlic.reply,'Según la nota, no lleva ajo.')
    assert.equal(garlic.docs[0].id,'salmon-pesto')
    unavailable = true
    const ingredients = await send({message:'¿Qué lleva el salmón con pesto?'})
    assert.equal(ingredients.provider,'formateador')
    assert.equal(ingredients.docs[0].id,'salmon-pesto')
    assert.match(ingredients.reply,/Ingredientes\n- 2 lomos de salmón\n- Pesto\n- Soja/)
    ambiguous = true
    const clarification = await send({message:'¿Cuál es la receta del salmón con pesto?'})
    assert.match(clarification.reply,/Encontré varias notas que coinciden/)
    assert.deepEqual(clarification.docs,[])
    assert.equal(calls.filter(call => call.endsWith('/export')).length,5)
  })
})
