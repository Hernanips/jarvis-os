import test from 'node:test'
import assert from 'node:assert/strict'
import {extraerPlanificacion, minimizarContextoPlanificacion} from '../src/services/llmProvider.js'
import {planTasks} from '../src/services/planner.js'

const now = '2026-12-09T08:00:00+01:00'
const env = {LLM_PRIMARY_PROVIDER: 'gemini', LLM_FALLBACK_PROVIDER: 'groq',
  GEMINI_MODEL: 'mock-primary', GROQ_MODEL: 'mock-backup', GEMINI_API_KEY: 'key-one', GROQ_API_KEY: 'key-two'}
const mensaje = 'Reprograma Repasar antes de mis dos ejercicios de historia de diez minutos cada uno.'
const secret = 'dato-privado-de-prueba'
const pendingId = 'c0d0e0f0-1234-4123-a000-123456789012'
const completedId = '11111111-1234-4234-a000-123456789012'
const context = {now, historial: [secret], tokens: {refresh: secret}, drive: [{notes: secret}], peso: secret,
  tablaCalendario: '- 2026-12-09 = miércoles (HOY)\n' + secret,
  busyBlocks: [{start: '2026-12-09T09:00:00+01:00', end: '2026-12-09T10:00:00+01:00', title: secret}],
  existingTasks: [{id:pendingId, status:'pending', title:'Repasar', estimated_minutes_per_unit:10, notes:secret},
    {id:completedId, status:'completed', title:'Repasar ya completada'}],
  memorias: [{title:'Historia', details:[' • Nota:  Repasar    Historia el sábado. ', 'Repasar Historia el sábado.']}],
  config: {cutoff: '21:00', informe: secret}}
const extraction = {newItems: [{id:'ejercicio', title:'Ejercicio de historia', quantity:2,
  estimated_minutes_per_unit:10, estimated:false, due_date:'2026-12-10', preferred_date:null,
  priority:'medium', lista:null, asignatura:null, dependencies:['p1']}], replanTaskIds:['p1'], dudas_criticas:[]}
const normalizedItems = [{...extraction.newItems[0],dependencies:[pendingId]}]
const answer = (provider, content = extraction) => ({ok:true, json: async () => provider === 'gemini' ?
  {candidates:[{content:{parts:[{text:JSON.stringify(content)}]}}]} :
  {choices:[{message:{content:JSON.stringify(content)}}]}})

test('proyecta únicamente los campos permitidos en todos los niveles', () => {
  const clean = minimizarContextoPlanificacion({...context, mensaje:mensaje + ' token=' + secret})
  assert.ok(!JSON.stringify(clean).includes(secret))
  assert.deepEqual(clean.tablaCalendario, ['2026-12-09'])
  assert.deepEqual(clean.busyBlocks, [{start:context.busyBlocks[0].start, end:context.busyBlocks[0].end}])
  assert.deepEqual(clean.tareasPendientes, [{title:'Repasar',lista:null,due_date:null,preferred_date:null}])
  assert.deepEqual(clean.config, {cutoff:'21:00'})
})

test('un dictado con hora precisa conserva la cita y no la convierte en trabajo flexible',async () => {
  const frase = 'Revisar el contrato mañana a las 11:00, comprar fruta, limpiar el acuario, preparar tres láminas de Color el viernes. Organízalo.'
  const newItems = [
    {title:'Revisar el contrato',work_date:'2026-12-10',work_start:'11:00',work_end:'12:00',estimated_minutes_per_unit:60},
    {title:'Comprar fruta'},{title:'Limpiar el acuario'},{title:'Láminas de Color',quantity:3,work_date:'2026-12-11'}]
  const plan = await extraerPlanificacion(frase,{now},{env:{...env,PLAN_EXTRACTION_PROVIDER:'groq'},fetch:async url => {
    assert.match(url,/api\.groq\.com/)
    return answer('groq',{newItems})
  }})
  assert.equal(plan.providerUsed,'groq')
  assert.deepEqual(plan.dudas_criticas,[])
  assert.equal(plan.newItems[3].work_date,'2026-12-11')
  const contract = planTasks(plan).toCreate.find(t => t.title === 'Revisar el contrato')
  assert.equal(contract.start,'2026-12-10T10:00:00.000Z')
})

test('una paráfrasis completa del modelo se vincula a los encargos originales aunque estén reordenados',async () => {
  const frase = 'Esta semana necesito terminar dos láminas grandes y tres pequeñas para el viernes. Luego, revisar la factura y recoger el paquete. Al contar bien, las pequeñas son cinco y no tres. Ponlo en orden.'
  const newItems = [
    {id:'e3',title:'Comprobar el recibo'},
    {id:'e2',title:'Ilustraciones de tamaño reducido',quantity:3,estimated_minutes_per_unit:20},
    {id:'e1',title:'Ilustraciones de gran formato',quantity:2,estimated_minutes_per_unit:45},
    {id:'e4',title:'Pasar por Correos'},
  ]
  const result = await extraerPlanificacion(frase,{now},{env,fetch:async () => answer('gemini',{newItems})})
  assert.deepEqual(result.dudas_criticas,[])
  assert.deepEqual(result.newItems.map(t => [t.title,t.quantity]),[
    ['Revisar la factura',1],['Láminas pequeñas',5],['Láminas grandes',2],['Recoger el paquete',1]])
  assert.equal(result.newItems[1].estimated_minutes_per_unit,20)
  assert.equal(result.newItems[2].estimated_minutes_per_unit,45)
})

test('la última corrección de unidades funciona con sustantivos nuevos y no cambia otras cantidades',async () => {
  const frase = 'Reparte tres maquetas y dos pósteres. Lo he mirado bien, las maquetas son cinco. Las maquetas son seis al final.'
  const newItems = [{title:'Montar maquetas',quantity:3},{title:'Imprimir pósteres',quantity:2}]
  const result = await extraerPlanificacion(frase,{now},{env,fetch:async () => answer('gemini',{newItems})})
  assert.deepEqual(result.dudas_criticas,[])
  assert.deepEqual(result.newItems.map(t => t.quantity),[6,2])
})

test('el horario asigna cada franja solo a los días enumerados con guion, coma o y', () => {
  for (const [first,second] of [
    ['Lunes-miércoles','Martes-jueves'],
    ['Lunes y miércoles','Martes, jueves'],
    ['Lunes, miércoles','Martes y jueves'],
  ]) {
    const {config} = minimizarContextoPlanificacion({now,memorias:[{
      summary:'Horario: ' + first + ' Dibujo 08:30-11:30 | ' + second + ' Color 09:00-12:00',
    }]})
    assert.deepEqual(config.weeklyBusy,[
      {weekday:1,start:'08:30',end:'11:30'}, {weekday:3,start:'08:30',end:'11:30'},
      {weekday:2,start:'09:00',end:'12:00'}, {weekday:4,start:'09:00',end:'12:00'},
    ])
  }
})

test('la extracción de Gemini se pasa directamente a planTasks', async () => {
  let calls = 0
  const result = await extraerPlanificacion(mensaje, context, {env, fetch: async (url, init) => {
    calls++
    assert.match(url, /mock-primary:generateContent$/)
    assert.equal(init.headers['x-goog-api-key'], env.GEMINI_API_KEY)
    assert.ok(!init.body.includes(secret))
    for (const value of [pendingId,completedId,'Repasar ya completada','busyBlocks']) assert.ok(!init.body.includes(value))
    const data = JSON.parse(JSON.parse(init.body).contents[0].parts[0].text)
    assert.deepEqual(data.tareasPendientes,[{id:'p1',title:'Repasar'}])
    assert.deepEqual(data.ocupacion,['2026-12-09T08:00Z/2026-12-09T09:00Z'])
    assert.deepEqual(data.memoriaPlanificacion,['Repasar Historia el sábado.'])
    return answer('gemini')
  }})
  assert.equal(calls, 1)
  assert.deepEqual(result.newItems, normalizedItems)
  assert.deepEqual(result.replanTaskIds,[pendingId])
  const diff = planTasks(result)
  assert.equal(diff.toCreate.length, 2)
  assert.deepEqual(diff.conflicts, [])
  assert.equal(diff.unchanged[0].id, completedId)
  assert.ok(diff.toCreate.every(r => r.start >= diff.toMove[0].end))
})

test('mantiene dudas bloqueantes en español y elimina las preguntas sobre datos opcionales', async () => {
  const result = await extraerPlanificacion(mensaje,context,{
    env, fetch:async () => answer('gemini',{...extraction,dudas_criticas:[
      '¿Cuál es la `priority` de Historia?',
      '¿Qué `preferred_date` prefieres?',
      'La `due_date` 2026-02-31 no existe. ¿Qué día querías indicar?',
      '¿Cuál es la `quantity` correcta, 3 o 4?',
      '¿Cuál es la `estimated_minutes_per_unit`? No puedo inferirla.',
    ]}),
  })
  assert.deepEqual(planTasks(result).questions,[
    'La fecha de entrega 2026-02-31 no existe. ¿Qué día querías indicar?',
    '¿Cuál es la cantidad correcta, 3 o 4?',
  ])
})

test('normaliza selectores, claves y modelos pegados con comillas y CR', async () => {
  const calls = []
  const result = await extraerPlanificacion(mensaje, context, {
    env:{LLM_PRIMARY_PROVIDER:' " GEMINI " \r', LLM_FALLBACK_PROVIDER:" ' GrOq ' \r",
      GEMINI_MODEL:" ' models/mock-primary ' \r", GEMINI_API_KEY:' " key-one " \r',
      GEMINI_PLAN_TIMEOUT_MS:" ' 45000 ' \r", GROQ_MODEL:' " mock-backup " \r', GROQ_API_KEY:" ' key-two ' \r"},
    esperar:async () => {},
    fetch:async (url, init) => {
      calls.push(new URL(url).hostname)
      if (calls.length === 1) {
        assert.match(url, /mock-primary:generateContent$/)
        assert.equal(init.headers['x-goog-api-key'], env.GEMINI_API_KEY)
        return {ok:false,status:503}
      }
      assert.equal(init.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY)
      assert.equal(JSON.parse(init.body).model, env.GROQ_MODEL)
      return answer('groq')
    },
  })
  assert.deepEqual(calls, ['generativelanguage.googleapis.com','api.groq.com'])
  assert.equal(result.providerUsed,'groq')
})

test('planifica con el único proveedor completo aunque el selector o timeout estén mal configurados', async () => {
  const gemini = {GEMINI_API_KEY:env.GEMINI_API_KEY,GEMINI_MODEL:env.GEMINI_MODEL}
  const groq = {GROQ_API_KEY:env.GROQ_API_KEY,GROQ_MODEL:env.GROQ_MODEL}
  for (const [provider, settings] of [
    ['gemini',{...gemini, LLM_PRIMARY_PROVIDER:'gemini', LLM_FALLBACK_PROVIDER:'errata', GEMINI_PLAN_TIMEOUT_MS:'inválido'}],
    ['gemini',{...gemini, LLM_PRIMARY_PROVIDER:'groq', GROQ_MODEL:env.GROQ_MODEL}],
    ['groq',{...groq, LLM_PRIMARY_PROVIDER:'gemini', LLM_FALLBACK_PROVIDER:'groq', GEMINI_API_KEY:env.GEMINI_API_KEY}],
    ['groq',groq],
  ]) {
    const calls = []
    const result = await extraerPlanificacion(mensaje, context, {env:settings, fetch:async url => {
      calls.push(new URL(url).hostname)
      return answer(provider)
    }})
    assert.equal(result.providerUsed,provider)
    assert.deepEqual(calls,[provider === 'gemini' ? 'generativelanguage.googleapis.com' : 'api.groq.com'])
  }
})

test('INVALID_CONFIGURATION identifica variables sin devolver ningún valor de entorno', async () => {
  const result = await extraerPlanificacion(mensaje, context, {
    env:{LLM_PRIMARY_PROVIDER:secret, GEMINI_API_KEY:env.GEMINI_API_KEY, GEMINI_MODEL:' "" \r',
      GROQ_API_KEY:env.GROQ_API_KEY, GROQ_MODEL:'modelo privado'},
    fetch:async () => assert.fail('No debe contactar a un proveedor incompleto'),
  })
  assert.deepEqual(result.error, {code:'INVALID_CONFIGURATION',attempts:[],detail:
    'LLM_PRIMARY_PROVIDER tiene un valor no válido. Falta GEMINI_MODEL. GROQ_MODEL tiene un valor no válido.'})
  const serialized = JSON.stringify(result)
  for (const value of [secret, env.GEMINI_API_KEY, env.GROQ_API_KEY, 'modelo privado']) {
    assert.ok(!serialized.includes(value))
  }
})

for (const cause of ['502','timeout','network']) {
  test('un único respaldo tras ' + cause, async () => {
    let calls = 0, firstSignal
    const result = await extraerPlanificacion(mensaje, context, {env, timeoutMs:20, fetch: async (url, init) => {
      calls++
      assert.ok(!init.body.includes(secret))
      if (calls === 1) {
        firstSignal = init.signal
        if (cause === 'timeout') return new Promise(() => {})
        if (cause === 'network') throw new TypeError(secret)
        return {ok:false,status:502}
      }
      assert.equal(new URL(url).hostname, 'api.groq.com')
      assert.equal(JSON.parse(init.body).model, env.GROQ_MODEL)
      assert.equal(init.headers.Authorization, 'Bearer ' + env.GROQ_API_KEY)
      return answer('groq')
    }})
    assert.equal(calls, 2)
    assert.deepEqual(result.newItems, normalizedItems)
    if (cause === 'timeout') assert.ok(firstSignal.aborted)
  })
}

test('el timeout de Gemini pasa directamente a Groq aunque Lite esté disponible', async () => {
  const calls = []
  let firstSignal
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,GEMINI_LITE_MODEL:'models/lite',GEMINI_PLAN_TIMEOUT_MS:'15',GEMINI_LITE_PLAN_TIMEOUT_MS:'1000'},
    fetch:async (url,init) => {
      calls.push(url.split('/').at(-1))
      if (calls.length === 1) {
        firstSignal = init.signal
        return new Promise(() => {})
      }
      assert.ok(firstSignal.aborted)
      return answer('groq')
    },
  })
  assert.deepEqual(calls,['mock-primary:generateContent','completions'])
  assert.equal(result.providerUsed,'groq')
  assert.equal(planTasks(result).toCreate.length,2)
})

test('dos fallos devuelven diagnósticos sin filtrar excepciones de red', async () => {
  let calls = 0
  const result = await extraerPlanificacion(mensaje, context, {env, esperar:async () => {}, fetch: async () => {
    calls++
    if (calls === 1) return {ok:false,status:503}
    throw new Error(secret)
  }})
  assert.equal(calls, 2)
  const unavailable = {provider:'gemini',code:'HTTP_503',detail:'El proveedor devolvió HTTP 503.'}
  assert.deepEqual(result, {error:{code:'EXTRACTION_FAILED', attempts:[unavailable,{provider:'groq',code:'NETWORK'}]}})
})

test('GPT-OSS usa el contrato JSON estricto y conserva solo el diagnóstico saneado del 400', async () => {
  let body
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (url,init) => {
      body = JSON.parse(init.body)
      return Response.json({error:{message:'Invalid schema. Headers: Authorization: Bearer ' + env.GROQ_API_KEY,
        failed_generation:secret}}, {status:400})
    },
  })
  assert.deepEqual(Object.keys(body).sort(),['max_completion_tokens','messages','model','reasoning_effort','response_format'])
  assert.equal(body.model,'openai/gpt-oss-120b')
  assert.equal(body.reasoning_effort,'low')
  assert.equal(body.max_completion_tokens,1792)
  assert.match(body.messages[0].content,/JSON/)
  assert.equal(body.response_format.type,'json_schema')
  const {strict,schema} = body.response_format.json_schema
  assert.equal(strict,true)
  for (const object of [schema,schema.properties.newItems.items]) {
    assert.equal(object.additionalProperties,false)
    assert.deepEqual(object.required,Object.keys(object.properties))
  }
  assert.deepEqual(result.error.attempts,[{provider:'groq',code:'HTTP_400',detail:'El proveedor devolvió HTTP 400.'}])
})

test('Gemini pasa a Groq tras 503 y Groq recupera un 400 de esquema dentro de la cuota', async () => {
  const calls = [], reservations = [], waits = []
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,GEMINI_LITE_MODEL:'models/lite',GROQ_MODEL:'openai/gpt-oss-120b'},
    esperar:async ms => waits.push(ms),
    reserveGroq:async amount => {
      reservations.push(amount)
      return reservations.length !== 2
    },
    fetch:async (url,init) => {
      if (url.includes('generativelanguage')) {
        calls.push(url.split('/').at(-1))
        return Response.json({error:{message:'high demand'}},{status:503})
      }
      const {response_format, messages} = JSON.parse(init.body)
      calls.push(response_format.type)
      assert.match(messages[0].content,/objeto JSON con newItems, replanTaskIds, restricciones y dudas_criticas/)
      if (response_format.type === 'json_schema') return Response.json({
        error:{code:'json_validate_failed',message:'Failed to validate JSON',failed_generation:secret},
      },{status:400})
      return answer('groq',extraction)
    },
  })
  assert.deepEqual(calls,['mock-primary:generateContent','json_schema','json_object'])
  assert.equal(result.providerUsed,'groq')
  assert.deepEqual(result.newItems,normalizedItems)
  assert.ok(reservations.every(amount => amount < 8000))
  assert.equal(reservations[1],reservations[2])
  assert.equal(waits.length,1)
  assert.ok(waits[0] >= 60000)
})

test('tras dos 400 de validación Groq recupera el objeto JSON de un bloque de texto', async () => {
  const formats = []
  const content = {...extraction,newItems:[{...extraction.newItems[0],title:'Ejercicio {con llaves}'}]}
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (_url,init) => {
      const body = JSON.parse(init.body)
      formats.push(body.response_format?.type)
      assert.equal(body.max_completion_tokens,1792)
      assert.equal(body.reasoning_effort,'low')
      assert.ok(!init.body.includes(pendingId))
      if (body.response_format) {
        return Response.json({error:{code:'json_validate_failed',message:'Failed to validate JSON '+secret}},{status:400})
      }
      const text = 'Plan extraído\n```json\n' + JSON.stringify(content) + '\n```\nFin del plan.'
      return Response.json({choices:[{message:{content:text},finish_reason:'stop'}]})
    },
  })
  assert.deepEqual(formats,['json_schema','json_object',undefined])
  assert.equal(result.providerUsed,'groq')
  assert.deepEqual(result.newItems,[{...normalizedItems[0],title:'Ejercicio {con llaves}'}])
  assert.equal(planTasks(result).toCreate.length,2)
})

test('un inventario largo puede usar JSON objeto si el esquema deja poco presupuesto de salida', async t => {
  const logs = []
  t.mock.method(console,'info',(_,metrics) => logs.push(metrics))
  const message = 'Organízame este finde la presentación de Norman Foster, repasar Color y el TE. ' +
    'Me faltan páginas del sketchbook de perspectiva y entregar el trabajo grupal de Programación. Revisa qué tengo apuntado.'
  const existingTasks = Array.from({length:12},(_,i) => ({
    id:'local-'+i,status:'pending',lista_nombre:'UPV',due_date:'2026-12-16',preferred_date:'2026-12-14',
    title:'Sketchbook: resolver la página de perspectiva de las prácticas de Diseño ('+(i+1)+'/14)',
  }))
  const details = [
    'Horario de clases: lunes 09:00 a 12:00.',
    'Evitar bloques de trabajo en jueves salvo petición expresa.',
    '2026-12-14: Exposición Norman Foster',
    '2026-12-15: Entrega Trabajo 3 Programación + Imágenes Color',
    '2026-12-16: Entrega Sketchbook completo + TA4 + TE',
    'TE Diseño: Personaje completo (entrega día 16)',
    '2026-12-17: Presentación Color + Parcial 2 Programación',
  ]
  const formats = []
  const result = await extraerPlanificacion(message,{now,existingTasks,memorias:[{details}],listasGoogle:['UPV','Mis tareas']},{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (_url,init) => {
      const body = JSON.parse(init.body)
      formats.push(body.response_format?.type)
      assert.ok(body.max_completion_tokens >= 1024 && body.max_completion_tokens <= 1792)
      assert.ok(Buffer.byteLength(init.body) + body.max_completion_tokens + 256 < 8000)
      const data = JSON.parse(body.messages[1].content)
      assert.equal(data.tareasPendientes.length,12)
      assert.ok(data.memoriaPlanificacion.some(line => line.includes('Personaje completo')))
      return answer('groq',{newItems:[],dudas_criticas:[]})
    },
  })
  assert.deepEqual(formats,['json_object'])
  assert.equal(result.providerUsed,'groq')
  assert.equal(logs.length,1)
  assert.deepEqual(Object.keys(logs[0]).sort(),['durationMs','estimatedPromptTokens','model','promptChars','provider','result'])
  assert.equal(logs[0].model,'openai/gpt-oss-120b')
  assert.equal(logs[0].result,'OK')
  assert.ok(logs[0].promptChars > 0 && logs[0].estimatedPromptTokens > 0 && logs[0].durationMs >= 0)
})

test('Groq reintenta sin reasoning_effort y sanea el diagnóstico de truncado', async () => {
  const requests = []
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:'',GROQ_MODEL:'openai/gpt-oss-120b'},
    fetch:async (_url,init) => {
      const body = JSON.parse(init.body)
      requests.push([body.response_format?.type,body.reasoning_effort])
      if (body.reasoning_effort) return Response.json({error:{message:'Unsupported parameter reasoning_effort '+secret}},{status:400})
      return Response.json({choices:[{message:{content:'{"newItems": ['+secret},finish_reason:'length'}]})
    },
  })
  assert.deepEqual(requests,[['json_schema','low'],['json_schema',undefined],['json_object',undefined],[undefined,undefined]])
  assert.match(result.error.attempts.at(-1).detail,/truncó la respuesta/)
  assert.doesNotMatch(JSON.stringify(result.error),new RegExp(secret))
})

test('Groq repara IDs del modelo, resuelve referencias y protege las tareas reales', async () => {
  const create = (title,id,dependencies = []) => ({id,title,quantity:1,estimated_minutes_per_unit:10,dependencies})
  const items = [
    create('Sin etiqueta',''),create('Sin ID'),create('Primera','repetido'),create('Segunda','repetido',['repetido']),
    create('Reservado','p2'),create('Colisión',pendingId),create('Ruta','etiqueta/inválida'),
    create('Etiqueta válida posterior','new_1'),
    create('Numérica',37),
    create('Dependiente','fin',['p2',pendingId,'etiqueta/inválida','repetido','p1','',37]),
  ]
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,LLM_PRIMARY_PROVIDER:'groq',LLM_FALLBACK_PROVIDER:''},
    fetch:async () => answer('groq',{newItems:items,replanTaskIds:['p1']}),
  })
  assert.equal(result.providerUsed,'groq')
  const ids = result.newItems.map(item => item.id)
  assert.equal(new Set(ids).size,items.length)
  assert.ok(ids.every(id => /^[\w-]+$/.test(id) && !/^p\d+$/.test(id) && id !== pendingId))
  assert.equal(ids[7],'new_1')
  assert.deepEqual(result.newItems[3].dependencies,[ids[2]])
  assert.deepEqual(result.newItems.at(-1).dependencies,[ids[4],ids[5],ids[6],ids[2],pendingId,ids[0],ids[8]])
  assert.deepEqual(result.replanTaskIds,[pendingId])
  const diff = planTasks(result)
  assert.deepEqual(diff.conflicts,[])
  assert.equal(diff.toCreate.length,items.length)
  assert.equal(diff.toMove[0].id,pendingId)
})

test('agrupa páginas que llegaron enumeradas y sitúa los dependientes tras el bloque correspondiente', async () => {
  const pages = Array.from({length:14},(_,i) => ({
    id:'pag/'+(i+1),title:'Sketchbook · '+(i<5 ? 'libre' : 'perspectiva')+' · Página '+(i+1),
    quantity:1,estimated_minutes_per_unit:20,due_date:'2026-12-15',
  }))
  const cierre = {id:'cerrar',title:'Entregar el sketchbook',quantity:1,dependencies:['pag/5','pag/14']}
  const result = await extraerPlanificacion('Organiza el sketchbook',{now},{
    env,fetch:async () => answer('gemini',{newItems:[...pages,cierre]}),
  })
  const diff = planTasks(result)
  assert.deepEqual(diff.conflicts,[])
  const blocks = diff.toCreate.filter(task => task.source_id !== 'cerrar')
  assert.equal(blocks.length,4)
  assert.equal(blocks.reduce((sum,t) => sum + t.estimated_minutes_per_unit,0),280)
  assert.ok(blocks.some(task => task.title.includes('[4–5]')))
  assert.ok(blocks.some(task => task.title.includes('[11–14]')))
  const delivery = diff.toCreate.find(task => task.source_id === 'cerrar')
  assert.equal(delivery.dependencies.length,2)
  assert.ok(blocks.every(task => task.end <= delivery.start))
})

test('el proveedor elegido solo para planificación pasa de Groq a Gemini Lite inmediatamente tras 429', async t => {
  const attempts = []
  t.mock.method(console,'info',(_,metrics) => attempts.push([metrics.provider,metrics.model,metrics.result]))
  const result = await extraerPlanificacion(mensaje,context,{
    env:{...env,PLAN_EXTRACTION_PROVIDER:' " GroQ " ',GEMINI_LITE_MODEL:'models/ligero'},
    esperar:assert.fail,fetch:async url => url.includes('api.groq.com') ? Response.json({},{status:429}) : answer('gemini'),
  })
  assert.equal(result.providerUsed,'gemini')
  assert.deepEqual(attempts,[['groq','mock-backup','HTTP_429'],['gemini','ligero','OK']])
})

test('en un dictado largo se permite que el modelo termine después de los 20 segundos',async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const pending = extraerPlanificacion('Organiza el repaso de Historia. '+'Necesito repasar con calma. '.repeat(40),
    {now},{env,fetch:(url,init) => new Promise(resolve => {
      assert.match(url,/generativelanguage/)
      setTimeout(() => resolve(answer('gemini',{newItems:[{title:'Repasar Historia'}]})),35000)
    })})
  t.mock.timers.tick(35000)
  assert.equal((await pending).providerUsed,'gemini')
})

test('un dictado sin lista contrasta el total de páginas antes de aceptar los bloques',async () => {
  const result = await extraerPlanificacion('Organízame 14 páginas del sketchbook antes del miércoles',{now},{
    env,fetch:async url => answer(url.includes('groq') ? 'groq' : 'gemini',{newItems:[
      {title:'Sketchbook: 5 páginas libres'},{title:'Sketchbook: 8 páginas de perspectiva'},
    ]}),
  })
  assert.match(result.dudas_criticas.join(' '),/14 páginas.*13/)
  assert.deepEqual(planTasks(result).toCreate,[])
})

test('un dictado sin numeración conserva cantidades en palabras y revisa encargos omitidos',async () => {
  const message = 'Organízame esto: preparar tres láminas de Color, luego comprar pienso, llamar al dentista, ' +
    'reservar pista y revisar matrícula.'
  const calls = []
  const result = await extraerPlanificacion(message,{now},{env,fetch:async url => {
    const provider = url.includes('groq') ? 'groq' : 'gemini'
    calls.push(provider)
    return answer(provider,{newItems:[
      {title:'Láminas de Color',quantity:provider === 'groq' ? 3 : 2},
      {title:'Comprar pienso'}, {title:'Llamar al dentista'}, {title:'Reservar pista'},
    ]})
  }})
  assert.deepEqual(calls,['gemini','groq'])
  assert.match(result.dudas_criticas.join(' '),/tarea 5/)
  assert.deepEqual(planTasks(result).toCreate,[])
})

test('el timeout de extracción de Gemini por defecto es de 20 segundos y activa Groq', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const calls = []
  const pending = extraerPlanificacion(mensaje,context,{env,fetch:async (url,init) => {
    if (url.includes('generativelanguage')) {
      calls.push('gemini')
      return new Promise((_,reject) => init.signal.addEventListener('abort',() => reject(init.signal.reason),{once:true}))
    }
    calls.push('groq')
    return answer('groq')
  }})
  t.mock.timers.tick(19_999)
  assert.deepEqual(calls,['gemini'])
  t.mock.timers.tick(1)
  assert.equal((await pending).providerUsed,'groq')
  assert.deepEqual(calls,['gemini','groq'])
})

test('un error de autenticación termina en el primer intento', async () => {
  let calls = 0
  const result = await extraerPlanificacion(mensaje, context, {env,fetch:async () => { calls++; return {ok:false,status:401} }})
  assert.equal(calls,1)
  assert.ok(result.error)
})

test('un rechazo de esquema pasa al respaldo y los logs identifican solo la regla y su ruta', async t => {
  const logs = []
  t.mock.method(console,'warn',(...args) => logs.push(args))
  for (const [invalid,path] of [
    [{newItems:[{title:secret,quantity:1,due_date:'31/02/2026'}]},'newItems[0].due_date'],
    [{newItems:[],replanTaskIds:[{ref:completedId,preferred_date:'2026-12-10'}]},'replanTaskIds[0].ref'],
    [{newItems:[{title:secret,quantity:0,id:'p1'}]},'newItems[0].quantity'],
  ]) {
    const calls = []
    const result = await extraerPlanificacion(mensaje,context,{env,fetch:async url => {
      const provider = url.includes('generativelanguage') ? 'gemini' : 'groq'
      calls.push(provider)
      return answer(provider,invalid)
    }})
    assert.deepEqual(calls,['gemini','groq'])
    assert.deepEqual(result.error.attempts.map(a => a.provider),calls)
    assert.ok(result.error.attempts.every(a => a.code === 'INVALID_RESPONSE' && a.detail.includes(path)))
    assert.ok(JSON.stringify(logs.at(-1)).includes(path))
  }
  for (const value of [secret,mensaje,completedId]) assert.ok(!JSON.stringify(logs).includes(value))
})

test('la extracción de Gemini limita el razonamiento según el modelo y acepta JSON cercado', async () => {
  for (const [model,thinking] of [['gemini-2.5-flash',{thinkingBudget:0}],['gemini-2.5-pro',{thinkingBudget:128}],
    ['gemini-3.8-flash',{thinkingLevel:'LOW'}],['gemini-3.5-flash-lite',{thinkingLevel:'MINIMAL'}],
    ['gemini-2.5-flash-lite',{thinkingBudget:0}],['otro-modelo',undefined]]) {
    const result = await extraerPlanificacion(mensaje,context,{env:{...env,GEMINI_MODEL:model},fetch:async (url,{body}) => {
      assert.ok(url.includes('generativelanguage'))
      const {generationConfig} = JSON.parse(body)
      assert.equal(generationConfig.responseMimeType,'application/json')
      assert.equal(generationConfig.maxOutputTokens,8192)
      assert.deepEqual(generationConfig.thinkingConfig,thinking)
      const json = {newItems:[{title:'Repasar',quantity:'1',due_date:'9/12/2026'}]}
      return Response.json({candidates:[{content:{parts:[{text:'```json\n'+JSON.stringify(json)+'\n```'}]}}]})
    }})
    assert.equal(result.providerUsed,'gemini')
    assert.deepEqual(result.dudas_criticas,[])
    const [item] = result.newItems
    assert.deepEqual([item.due_date,item.preferred_date,item.lista,item.priority,item.estimated],['2026-12-09',null,null,'medium',true])
  }
})

test('sin proveedor explícito se usa el modelo disponible y se conservan las dudas críticas', async () => {
  const questions = ['¿Cuántos ejercicios quedan?']
  const result = await extraerPlanificacion(mensaje, context, {
    env:{GEMINI_MODEL:'modelo',GEMINI_API_KEY:'fixture'},
    fetch:async (url,options) => {
      assert.equal(new URL(url).hostname,'generativelanguage.googleapis.com')
      assert.ok(!options.body.includes(secret))
      return answer('gemini',{newItems:[], dudas_criticas:questions})
    },
  })
  assert.deepEqual(planTasks(result).questions, questions)
})
