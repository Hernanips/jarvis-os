import test from 'node:test'
import assert from 'node:assert/strict'
import {detectarConsultaStrava} from '../src/services/stravaInsights.js'
import {esPreguntaAbierta,fuentesConversacion} from '../src/services/conversation.js'
import {consistentDates, madridToday, timeContext} from '../src/services/turnContext.js'

const question = 'Lo de combinar bici una vez a la semana con salir a correr de 2 a 3 me va bien para las preparaciones de las carreras que tengo?'
const general = '¿Qué diferencia hay entre entrenar en zona 2 y tempo?'
const answer = 'Sí, puedes combinar las dos disciplinas. Para tu 10K, mantén la salida de bici suave y prioriza los rodajes.'
const userId = 'usuario-prueba'

test('el día de Madrid cambia a medianoche, también en verano y al pasar de año',() => {
  assert.equal(madridToday(Date.parse('2026-07-12T22:05:00Z')),'2026-07-13')
  assert.equal(madridToday(Date.parse('2026-12-26T23:05:00Z')),'2026-12-27')
  assert.match(timeContext('2026-12-31'),/mañana viernes 2027-01-01/)
  assert.equal(consistentDates('Mañana puedes estudiar para el jueves.','2026-12-26'),true)
  assert.equal(consistentDates('Pasado mañana será martes.','2026-12-26'),false)
  assert.equal(consistentDates('Mañana, que es **sábado**, tienes dos horas.','2026-12-26'),false)
  assert.equal(consistentDates('Mañana, que es **domingo**, toca descansar.','2026-12-26'),true)
})

test('el consejo tiene en cuenta las vacaciones hasta el último día, aunque haya un horario habitual',async () => {
  const {responderConversacion} = await import('../src/services/llmProvider.js')
  const message = 'Tengo un rato libre mañana, ¿cómo lo aprovecho?'
  const memorias = [{title:'Clases',details:['Horario: Martes-jueves Color 08:30-11:30',
    'Sin clases del 23 de diciembre de 2026 al 6 de enero de 2027']}]
  for (const [hoy,tomorrow,vacation] of [['2027-01-05','2027-01-06',true],['2027-01-06','2027-01-07',false]]) {
    const fuentes = {...fuentesConversacion(message),desde:tomorrow,hasta:tomorrow}
    let prompt
    await responderConversacion(message,{hoy,fuentes,memorias},{
      env:{LLM_PRIMARY_PROVIDER:'gemini',GEMINI_API_KEY:'fake',GEMINI_LITE_MODEL:'test'},
      fetch:async (_,init) => {
        prompt = JSON.parse(init.body).systemInstruction.parts[0].text
        return Response.json({candidates:[{content:{parts:[{text:'Mira tu próxima entrega.'}]}}]})
      },
    })
    assert.equal(prompt.includes('no hay clases habituales'),vacation)
  }
})

test('al pedir consejo para mañana, una tarea de hoy no acredita un atraso ni una urgencia', async () => {
  const {responderConversacion} = await import('../src/services/llmProvider.js')
  const message = 'Si solo tuviera dos horas libres mañana, ¿en qué crees que debería invertirlas y por qué?'
  const fuentes = {...fuentesConversacion(message),desde:'2026-12-28',hasta:'2026-12-28'}
  const google = {ok:true,tareas:{casa:[
    {estado:'PENDIENTE',titulo:'Mantenimiento completo',fecha:'2026-12-27'},
    {estado:'PENDIENTE',titulo:'Recoger encargo',fecha:'2026-12-28'},
  ]}}
  const env = {LLM_PRIMARY_PROVIDER:'gemini',GEMINI_API_KEY:'fake',GEMINI_LITE_MODEL:'lite',GROQ_MODEL:'test',GROQ_API_KEY:'fake'}
  const prompts = []
  const result = await responderConversacion(message,{hoy:'2026-12-27',fuentes,google},{
    env,fetch:async (url,{body}) => {
      prompts.push(JSON.parse(body))
      if (url.includes('gemini') || url.includes('generativelanguage')) return Response.json({candidates:[{content:{parts:[
        {text:'Son tareas que ya arrastran un atraso desde ayer domingo. Estas labores no admiten más demora.'}
      ]}}]})
      return Response.json({choices:[{message:{content:'Mañana puedes recoger el encargo.'}}]})
    }
  })
  assert.equal(result.reply,'Mañana puedes recoger el encargo.')
  assert.equal(prompts.length,2)
  const prompt = prompts[0].contents[0].parts[0].text
  assert.match(prompt,/Recoger encargo.*"atrasada":false.*\n.*Mantenimiento completo.*"atrasada":false/)
})

test('el consejo para un rato libre distingue los recados de un próximo examen y evita etiquetas internas',async () => {
  const {responderConversacion} = await import('../src/services/llmProvider.js')
  const message = 'Si solo tuviera dos horas libres mañana, ¿en qué crees que debería invertirlas y por qué?'
  const fuentes = {...fuentesConversacion(message),desde:'2026-12-28',hasta:'2026-12-28',horizonte:'2027-01-11'}
  const google = {ok:true,tareas:{casa:[{estado:'PENDIENTE',titulo:'Limpiar el arenero',fecha:'2026-12-27'}]},
    eventos_por_calendario:{clase:['Entrega del informe -> 2027-01-08 (vie) (Todo el día)',
      'Examen de Color -> 2027-01-07 (jue) (Todo el día) [Notas: información privada]'],
      otros:['Comida familiar -> 2027-01-02 (sáb) (Todo el día)']}}
  const env = {LLM_PRIMARY_PROVIDER:'gemini',GEMINI_API_KEY:'fake',GEMINI_LITE_MODEL:'lite',GROQ_MODEL:'test',GROQ_API_KEY:'fake'}
  const prompts = []
  const reply = 'Si sigue pendiente el arenero, resuélvelo primero y dedica el resto del rato a preparar el examen de Color.'
  const result = await responderConversacion(message,{hoy:'2026-12-27',fuentes,google},{
    env,fetch:async (url,{body}) => {
      prompts.push(body)
      if (url.includes('generativelanguage')) return Response.json({candidates:[{content:{parts:[
        {text:'Las tareas no están marcadas formalmente como atrasadas. Dedica las dos horas al arenero.'}
      ]}}]})
      return Response.json({choices:[{message:{content:reply}}]})
    }
  })
  assert.equal(result.reply,reply)
  assert.equal(prompts.length,2)
  for (const prompt of prompts) {
    assert.match(prompt,/hitoPosteriorParaPreparar.*Examen de Color/)
    assert.match(prompt,/Limpiar el arenero/)
    assert.doesNotMatch(prompt,/Comida familiar|información privada|Entrega del informe/)
  }
})

test('distingue decisiones y dudas generales de las lecturas deportivas', () => {
  for (const text of [question,general,'¿Qué opinas de mi carga de entrenos?',
    '¿Cómo ves mi calendario de entregas?', '¿Debería correr mañana?', '¿Me recomiendas entrenar fuerza?']) {
    assert.equal(esPreguntaAbierta(text),true,text)
    assert.equal(detectarConsultaStrava(text),null,text)
  }
  for (const text of ['qué tal mi entreno de hoy','último entreno de fuerza','enséñame mis sesiones de bici']) {
    assert.ok(detectarConsultaStrava(text),text)
  }
  for (const text of ['qué tengo en el calendario','qué he comido hoy','¿qué tengo pendiente hoy?']) {
    assert.equal(esPreguntaAbierta(text),false,text)
  }
  assert.equal(detectarConsultaStrava('enséñame mis sesiones de bici').modo,'listado')
  assert.equal(fuentesConversacion(general).deporte,false)
})

test('las preguntas abiertas se redactan sin selector de acciones ni historial en el prompt',async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-12T12:00:00+01:00')})
  const env = {
    VERCEL:'1',SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fake-gemini',
    GROQ_MODEL:'openai/gpt-oss-120b',GROQ_API_KEY:'fake-groq'}
  for (const [k,v] of Object.entries(env)) {
    const previous = process.env[k]
    process.env[k] = v
    t.after(() => previous === undefined ? delete process.env[k] : process.env[k] = previous)
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  let reads,stored,models,reserved,rejectFirst,unavailable,primary,backup
  t.beforeEach(() => {
    reads = []
    stored = []
    models = []
    reserved = []
    rejectFirst = false
    unavailable = false
    primary = 'Respuesta conversacional.'
    backup = answer
  })
  t.mock.method(supabase,'rpc',async (name,{amount}) => {
    assert.equal(name,'reserve_groq_tokens')
    reserved.push(amount)
    return {data:true}
  })
  t.mock.method(supabase,'from',name => {
    if (name === 'chat_messages') return {insert:async rows => stored.push(...rows)}
    reads.push(name)
    return {
      select(){return this},eq(field,id){assert.deepEqual([field,id],['user_id',userId]);return this},
      lte(){return this},gte(){return this},
      single:async () => ({data:unavailable ? null : {access_token:'token-atleta',expires_at:Math.floor(Date.now()/1000)+3600}}),
      order:async () => ({data:name === 'meals' ?
        [{id:'id-privado',description:'Arroz',calories:450,carbs_g:70,fat_g:4,protein_g:8}] :
        [{title:'Deporte',details:['Objetivo: terminar el 10K sin parar','Mi diagnóstico al correr es privado',
          'Entrenamiento con usuario@example.com','Entreno de Strava: dato importado']},
        {title:'Académico',summary:'Examen de Dibujo'}, {title:'Nutrición',summary:'Dieta vegetariana'}]})
    }
  })
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const {hostname,pathname,searchParams} = new URL(url)
    if (hostname === 'generativelanguage.googleapis.com' || hostname === 'api.groq.com') {
      const body = JSON.parse(options.body)
      models.push({hostname,body})
      if (body.tools) {
        assert.ok(body.tools[0].functionDeclarations.some(tool => tool.name === 'orientar_peticion'))
        return Response.json({candidates:[{content:{parts:[{functionCall:{name:'orientar_peticion',
          args:{destino:'consejo',fuentes:['agenda','tareas']}}}]}}]})
      }
      if (rejectFirst && models.length === 1) return new Response(null,{status:503})
      if (hostname === 'api.groq.com') return Response.json({choices:[{message:{content:backup}}]})
      return Response.json({candidates:[{content:{parts:[{text:primary}]}}]})
    }
    reads.push(pathname)
    assert.equal(options.method ?? 'GET','GET')
    if (hostname === 'www.strava.com') {
      assert.equal(pathname,'/api/v3/athlete/activities')
      return Response.json(searchParams.get('page') === '1' ? [
        {id:1,name:'Vueltote de los que molan',sport_type:'Ride',distance:27000,moving_time:3600,
          average_heartrate:173,start_date_local:'2026-12-12T09:00:00Z'},
        {id:2,name:'Rodaje privado',sport_type:'Run',distance:7800,start_date_local:'2026-12-08T10:00:00Z'},
        {id:3,name:'Bici del mes pasado',sport_type:'Ride',start_date_local:'2026-11-08T10:00:00Z'}
      ] : [])
    }
    assert.equal(hostname,'www.googleapis.com')
    if (pathname.endsWith('/calendarList') && unavailable) return Response.json({items:[]})
    if (pathname.endsWith('/calendarList')) return Response.json({items:[
      {id:'sport',summary:'Deporte',accessRole:'reader'},{id:'other',summary:'Personal',accessRole:'owner'},
      {id:'school',summary:'Académico',accessRole:'owner'}]})
    if (pathname.endsWith('/users/@me/lists')) return Response.json({items:[{id:'uni',title:'UPV'},{id:'home',title:'Mis tareas'}]})
    if (pathname.endsWith('/tasks')) return Response.json({items:[
      {title:'Trabajo de Color',status:'needsAction',notes:'Comentarios privados'},{title:'Ya hecha',status:'completed'}]})
    const event = (summary,date) => ({summary,description:'Notas confidenciales'.repeat(1000),start:{date},end:{date}})
    if (pathname.includes('/sport/')) {
      assert.doesNotMatch(searchParams.get('fields'),/description|attendees|location/)
      return Response.json({items:[
        event('Carrera 10K del Río','2027-01-17'),event('Series en pista','2026-12-18'),event('Carrera pasada','2026-12-01'),
        event('Carrera fácil domingo','2026-12-27'),
        ...Array.from({length:50},(_,i) => event('Entreno repetido ' + i,'2026-12-20'))
      ]})
    }
    return Response.json({items:[event('Entrega de Color','2026-12-15')]})
  })
  async function send(message) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const data = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'google'},
      body:{message,history:[{role:'model',parts:[{text:'Historial privado'}]}]}},res)
    assert.equal(res.code,200)
    return data
  }

  await t.test('combinar bici y carrera usa Deporte y memoria, con Strava separado incluso al pasar a Groq',async () => {
    rejectFirst = true
    const data = await send(question)
    assert.equal(data.provider,'groq')
    assert.ok(data.reply.startsWith(answer))
    assert.doesNotMatch(data.reply,/Sesiones previas del mismo deporte|Vueltote/)
    assert.match(data.reply,/Strava.*1 sesión de bici.*1 sesión de carrera/)
    assert.ok(reads.includes('/api/v3/athlete/activities'))
    assert.ok(reads.includes('/calendar/v3/calendars/sport/events'))
    assert.ok(reads.includes('user_memories'))
    assert.ok(!reads.some(r => /other|school|tasks|meals/.test(r)))
    assert.deepEqual(models.map(m => m.hostname),['generativelanguage.googleapis.com','api.groq.com'])
    assert.ok(reserved[0] < 8000)
    for (const {body} of models) {
      assert.equal(body.tools,undefined)
      const raw = JSON.stringify(body)
      assert.ok(raw.includes(question))
      assert.match(raw,/Valora la preparación prevista/)
      assert.match(raw,/No confundas una tirada con una competición/)
      assert.match(raw,/Carrera 10K del Río.*2027-01-17/)
      assert.match(raw,/terminar el 10K sin parar/)
      assert.doesNotMatch(raw,/Strava|token-atleta|Vueltote|Rodaje privado|173|Carrera pasada|confidenciales|Historial privado|diagnóstico|example\.com|Dibujo|vegetariana/i)
    }
    assert.equal(stored.at(-1).content,answer)
  })

  await t.test('el selector puede pedir contexto para un consejo sin una palabra clave de agenda o tareas',async () => {
    const question = 'Voy un poco a la deriva con lo mío. Échame un cable para decidir por dónde empezar.'
    const data = await send(question)
    assert.equal(data.reply,primary)
    assert.equal(models.length,2)
    assert.equal(models[1].body.tools,undefined)
    const prompt = models[1].body.contents[0].parts[0].text
    assert.ok(prompt.includes(question))
    assert.match(prompt,/Trabajo de Color/)
    assert.match(prompt,/Entrega de Color/)
    assert.ok(!reads.some(r => /strava|meals/.test(r)))
  })

  await t.test('un consejo sobre dos horas libres usa la agenda del domingo y rechaza el jueves inventado',async () => {
    t.mock.timers.setTime(Date.parse('2026-12-26T18:25:00Z'))
    try {
      primary = 'Mañana es jueves, así que no estudies.'
      backup = 'Mañana es domingo. Reserva tiempo para tu carrera fácil.'
      const {reply} = await send('Si solo tuviera dos horas libres mañana, ¿en qué crees que debería invertirlas y por qué?')
      assert.equal(reply,backup)
      assert.equal(models.length,2)
      assert.ok(reads.some(r => r.includes('lists/home/tasks')))
      assert.ok(!reads.some(r => r.includes('strava')))
      for (const {body} of models) {
        assert.match(JSON.stringify(body),/mañana domingo 2026-12-27/)
        assert.match(JSON.stringify(body),/Carrera fácil domingo/)
        assert.doesNotMatch(JSON.stringify(body),/10K del Río|Series en pista/)
      }
    } finally { t.mock.timers.setTime(Date.parse('2026-12-12T11:00:00Z')) }
  })

  await t.test('el consejo deportivo evita negar registros y el recuento se añade solo en Node',async () => {
    primary = 'Al no contar con registros de tus tiempos anteriores ni de entrenamientos pasados, no puedo valorarlo.'
    backup = 'La agenda permite valorar tu preparación prevista, no tu progreso real.'
    const data = await send('¿Cómo ves mi preparación para las próximas carreras teniendo en cuenta mis objetivos y mi rutina?')
    assert.ok(data.reply.startsWith(backup))
    assert.match(data.reply,/En los últimos 14 días registraste en Strava/)
    assert.doesNotMatch(JSON.stringify(models),/Madrid/i,'el huso horario no identifica la ciudad de la carrera')
    assert.equal(stored.at(-1).content,backup)
    assert.doesNotMatch(JSON.stringify(models),/Strava|Rodaje privado|1 sesión de bici|Vueltote/i)
  })

  await t.test('sin Strava vinculado ni calendario de deporte sigue respondiendo con la memoria disponible',async () => {
    unavailable = true
    const data = await send(question)
    assert.equal(data.reply,'Respuesta conversacional.')
    assert.equal(data.provider,'gemini')
    assert.equal(models.length,1)
    assert.match(JSON.stringify(models[0]),/terminar el 10K sin parar/)
    assert.doesNotMatch(JSON.stringify(models[0]),/carrera 10K del Río|Strava/i)
    assert.ok(!reads.includes('/api/v3/athlete/activities'))
  })

  await t.test('duda general con una lectura de memoria, sin consultar herramientas externas',async () => {
    const data = await send(general)
    assert.equal(data.reply,'Respuesta conversacional.')
    assert.deepEqual(reads,['user_memories'])
    assert.equal(models.length,1)
    assert.equal(models[0].body.tools,undefined)
    assert.equal(models[0].body.contents[0].parts[0].text,general)
  })

  await t.test('el consejo pide prosa natural y permite terminar sin pregunta en ambos proveedores',async () => {
    rejectFirst = true
    const data = await send('¿Qué opinas de combinar bici y carrera?')
    assert.equal(data.reply,answer)
    const system = models[0].body.systemInstruction.parts[0].text
    assert.equal(models[1].body.messages[0].content,system)
    assert.match(system,/prosa natural/i)
    assert.match(system,/Nunca uses .*Para valorar las alternativas.*Valoración de alternativas y límites.*Ajuste concreto para probar/i)
    assert.match(system,/Pregunta al final solo si falta un dato que cambiaría/i)
    assert.match(system,/termina sin preguntar/i)
  })

  await t.test('la consulta directa de hoy conserva el resumen de la sesión sin LLM',async () => {
    const data = await send('¿qué tal mi entreno de bici de hoy?')
    assert.match(data.reply,/Vueltote de los que molan/)
    assert.equal(data.provider,'formateador')
    assert.ok(reads.every(r => r === 'user_strava_tokens' || r === '/api/v3/athlete/activities'))
    assert.deepEqual(models,[])
    assert.deepEqual(stored,[])
  })

  await t.test('el consejo sobre comidas de hoy recoge únicamente el contexto de nutrición',async () => {
    const data = await send('¿Qué me recomiendas cenar viendo mis comidas de hoy?')
    assert.equal(data.reply,'Respuesta conversacional.')
    assert.deepEqual(reads.sort(),['meals','user_memories'])
    assert.match(JSON.stringify(models[0]),/Arroz/)
    assert.match(JSON.stringify(models[0]),/vegetariana/)
    assert.doesNotMatch(JSON.stringify(models[0]),/id-privado|10K|Dibujo/)
  })

  await t.test('pedir prioridades para clase combina tareas y agenda académica sin listar la plantilla',async () => {
    const data = await send('¿Cómo ves mis tareas y entregas de clase?')
    assert.equal(data.reply,'Respuesta conversacional.')
    assert.match(JSON.stringify(models[0]),/Trabajo de Color/)
    assert.match(JSON.stringify(models[0]),/Entrega de Color/)
    assert.doesNotMatch(JSON.stringify(models[0]),/Comentarios privados|Ya hecha|Notas confidenciales/)
    assert.ok(!reads.some(r => /sport|other|home|strava|meals/.test(r)))
  })

  await t.test('al priorizar esta semana se consulta la agenda y se excluye el lunes siguiente en adelante',async () => {
    const data = await send('¿Qué cosas crees que debería priorizar esta semana teniendo en cuenta todo lo que sabes de mí?')
    assert.equal(data.reply,'Respuesta conversacional.')
    assert.ok(reads.some(r => r.includes('calendars/school/events')))
    assert.ok(reads.some(r => r.includes('lists/home/tasks')))
    const body = JSON.stringify(models[0])
    assert.match(body,/2026-12-13/)
    assert.match(body,/Comprueba los atrasos antes de recomendar descanso/)
    assert.match(body,/un festivo no demuestran que no haya clase ni entregas/)
    assert.match(body,/Trabajo de Color/)
    assert.doesNotMatch(body,/Entrega de Color|10K del Río|Series en pista|Notas confidenciales/)
  })
})

test('si los proveedores devuelven JSON o texto vacío, no se muestra una plantilla ni el JSON',async () => {
  const {responderConversacion} = await import('../src/services/llmProvider.js')
  const env = {LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'gemini',GROQ_MODEL:'test',
    GROQ_API_KEY:'fake-groq',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fake-gemini'}
  const attempts = []
  const data = await responderConversacion(general,{fuentes:fuentesConversacion(general)},{
    env,reserveGroq:async () => true,fetch:async url => {
      attempts.push(new URL(url).hostname)
      return url.includes('groq.com') ? Response.json({choices:[{message:{content:'{"error":"interno"}'}}]}) :
        Response.json({candidates:[{content:{parts:[{text:'  '}]}}]})
    },
  })
  assert.deepEqual(attempts,['api.groq.com','generativelanguage.googleapis.com'])
  assert.match(data.reply,/No he podido preparar una respuesta/)
  assert.doesNotMatch(data.reply,/interno|[{}]|Sesiones previas/)
})
