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
  const backlog = Array.from({length:16}, (_, i) => ({
    id:randomUUID(), user_id:userId, google_task_id:'old-'+i, lista:'backlog', estado:'pending',
    titulo:['Vender en Vinted/Wallapop','Organizar armario','Menús'][i] ?? 'Pendiente '+i,
    minutos_estimados:null, fecha_planificada:null, creacion_pendiente:false
  }))
  const db = database(backlog)
  const dictado = 'Organízame esto a partir de mañana jueves 10: a las 11:30 tengo que ir a secretaría a que me verifiquen la nota del grado superior (calcula unos 45 minutos), mañana también quiero terminar mi parte del trabajo de Color (calcula unas 2 horas, entrega el 15) y necesito comprar una carpeta para la entrega de Fundamentos del Dibujo del miércoles 16 (unos 30 minutos).'
  const deadline = new Date(Date.now() + 3 * 86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const dictadoCinco = 'Organízame tres TA de 45 minutos cada uno, un repaso de 25 minutos y una lámina de una hora que entrego el ' + deadline + '.'
  t.mock.method(globalThis,'fetch',async (url,init) => {
    if (new URL(url).hostname.endsWith('googleapis.com') && !url.includes('generativelanguage')) googleMethods.push(init.method)
    if (url.includes('calendarList')) return Response.json({})
    if (url.includes('users/@me/lists?')) return Response.json({items:[{id:'backlog',title:'Personal'}]})
    if (url.includes('/lists/backlog/tasks?')) return Response.json({items:backlog.map(r =>
      ({id:r.google_task_id,title:r.titulo,status:'needsAction'}))})
    if (url.includes('/models/gemini-3.8-flash:')) {
      const request = JSON.parse(init.body)
      assert.equal(init.headers['x-goog-api-key'],'gemini-fixture')
      assert.equal(request.generationConfig.responseMimeType,'application/json')
      const input = request.contents[0].parts[0].text
      assert.doesNotMatch(input,/Vinted|Organizar armario|Menús/)
      if (input.includes(dictadoCinco)) {
        assert.match(request.systemInstruction.parts[0].text,/usa "medium"/)
        const newItems = [
          {title:'TA',quantity:3,estimated_minutes_per_unit:45,estimated:false},
          {title:'Repaso',quantity:1,estimated_minutes_per_unit:25,estimated:false},
          {title:'Lámina',quantity:1,estimated_minutes_per_unit:60,estimated:false,due_date:deadline},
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
    if (url.endsWith('lists/@default')) return Response.json({id:'lista'})
    if (url.endsWith('/chat/completions')) {
      assert.equal(init.headers.Authorization,'Bearer groq-fixture')
      assert.equal(JSON.parse(init.body).model,'groq-plan')
      const text = JSON.stringify({newItems:[{title:'Repasar',quantity:1,estimated_minutes_per_unit:20,estimated:true}],
        dudas_criticas:[]})
      return Response.json({choices:[{message:{content:text}}]})
    }
    if (url.endsWith('audio/transcriptions')) {
      assert.equal(init.headers.Authorization,'Bearer groq-fixture')
      assert.equal(init.body.get('model'),'whisper-test')
      return Response.json({text:'Repasar'})
    }
    assert.ok(url.endsWith('/lists/lista/tasks') && init.method === 'POST')
    posts.push(init.body)
    return Response.json({id:'real-mock-id'})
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
  await t.test('el dictado con campos opcionales omitidos propone cinco unidades y devuelve un plan firmado', async () => {
    const preview = await post({message:dictadoCinco})
    assert.equal(preview.code,200)
    assert.equal(preview.payload.mode,'plan_preview')
    assert.deepEqual(preview.payload.questions,[])
    const {toCreate} = preview.payload.diff
    assert.equal(toCreate.length,5)
    for (const task of toCreate) {
      assert.equal(task.priority,'medium')
      assert.equal(task.due_date,task.title === 'Lámina' ? deadline : null)
      assert.equal(task.preferred_date,null)
      assert.equal(task.lista,null)
      assert.equal(task.asignatura,null)
    }
    const [payload, signature] = preview.payload.planId.split('.')
    assert.equal(signature,createHmac('sha256',settings.GOOGLE_CLIENT_SECRET).update('jarvis:plan:v1:'+payload).digest('base64url'))
    assert.deepEqual(JSON.parse(Buffer.from(payload,'base64url')).diff.toCreate,toCreate)
    assert.equal(posts.length,0)
  })
  const preview = await post({mode:'plan_preview',message:'Repasar'})
  assert.equal(preview.code,200)
  assert.equal(preview.payload.diff.toCreate.length,1)
  assert.equal(posts.length,0)
  for (let i=0;i<2;i++) {
    const applied = await post({mode:'plan_apply',planId:preview.payload.planId})
    assert.equal(applied.code,200)
    assert.equal(applied.payload.receipts[0].google_task_id,'real-mock-id')
  }
  assert.equal(posts.length,1)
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
