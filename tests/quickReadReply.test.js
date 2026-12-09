import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'

test('¿Qué tengo pendiente hoy? devuelve prosa en /api aun con fallos y notas largas de Runna', async t => {
  const settings = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'groq',GEMINI_LITE_MODEL:'lite',
    GEMINI_API_KEY:'fake-gemini',GROQ_MODEL:'test',GROQ_API_KEY:'fake-groq'}
  for (const [k,v] of Object.entries(settings)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old })
  }
  const today = new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const natural = 'Hoy tienes que entregar Historia y tienes un entrenamiento.'
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:'fixture'}}}))
  let stored
  t.mock.method(supabase,'from',() => ({
    select(){return this},eq(){return this},gte(){return this},lte(){return this},order(){return this},limit(){return this},
    insert(rows){stored = rows},data:[]
  }))
  const reservations = t.mock.method(supabase,'rpc',async (fn,{amount}) => {
    assert.equal(fn,'reserve_groq_tokens')
    assert.ok(amount < 8000)
    return {data:true}
  })
  let scenario
  const prompts = []
  t.mock.method(globalThis,'fetch',async (url,init) => {
    if (url.includes('/users/@me/lists')) return Response.json({items:[{id:'L',title:'Clase'},{id:'empty',title:'ListaVacía'}]})
    if (url.includes('/calendarList')) return Response.json({items:[{id:'C',summary:'Deporte',accessRole:'owner'}]})
    if (url.includes('/calendars/C/events')) return Response.json({items:[{summary:'Entrenamiento',
      description:'notas privadas de Runna '.repeat(4000),start:{date:today},end:{date:today}}]})
    if (url.includes('/lists/empty/tasks')) return Response.json({})
    if (url.includes('/lists/L/tasks')) return Response.json({items:[{title:'Entregar Historia',status:'needsAction',
      due:today+'T00:00:00Z',notes:'detalles privados'}]})
    const body = JSON.parse(init.body)
    if (body.tools) return Response.json({candidates:[{content:{parts:[{functionCall:{name:'consultar_estado_dia',args:{}}}]}}]})
    prompts.push(init.body)
    const gemini = url.includes('generativelanguage')
    if (gemini && scenario !== 'success') return scenario === 'network' ? Promise.reject(new Error('offline')) :
      Response.json({candidates:[{content:{parts:[{text:scenario === 'empty' ? '' : '{"google_conectado":true}'}]}}]})
    if (!gemini && scenario === 'both') return Response.json({}, {status:429})
    return Response.json(gemini ? {candidates:[{content:{parts:[{text:natural}]}}]} : {choices:[{message:{content:natural}}]})
  })
  for (scenario of ['success','network','empty','json','both']) {
    const res = {status(code){this.code=code;return this},json(body){return body}}
    const body = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'test'},
      body:{message:'¿Qué tengo pendiente hoy?'}},res)
    assert.equal(res.code,200)
    assert.equal(body.diff,undefined)
    assert.equal(body.planId,undefined)
    assert.equal(body.provider,scenario === 'success' ? 'gemini' : scenario === 'both' ? 'formateador' : 'groq')
    assert.match(body.reply,/Historia/)
    assert.match(body.reply,/entrenamiento/i)
    assert.doesNotMatch(body.reply,/[{}]|google_conectado|notas privadas|detalles privados/)
    assert.equal(stored[1].content,body.reply)
  }
  assert.equal(reservations.mock.callCount(),4)
  assert.equal(prompts.length,9)
  for (const p of prompts) {
    assert.match(p,/Entregar Historia/)
    assert.match(p,/Entrenamiento/)
    assert.doesNotMatch(p,/Runna|ListaVacía|detalles privados|response_format|responseMimeType|resumen_nutricion|access_token/)
    assert.ok(Buffer.byteLength(p)<2000)
  }
})
