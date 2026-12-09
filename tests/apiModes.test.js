import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { database } from './helpers/tasksDatabase.js'

test('el handler autenticado permite previsualizar, confirmar dos veces y transcribir desde Vercel', async t => {
  // The production client imports dotenv/config. Point it at the empty template.
  const settings = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:'gemini',LLM_FALLBACK_PROVIDER:'',GEMINI_MODEL:'models/plan',
    GEMINI_API_KEY:'fixture',GOOGLE_CLIENT_SECRET:'fixture',STT_PROVIDER:'groq',GROQ_API_KEY:'fixture',GROQ_STT_MODEL:'whisper-test'}
  for (const [k,v] of Object.entries(settings)) {
    const old = process.env[k]
    process.env[k] = v
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old })
  }
  const userId = randomUUID(), posts = []
  t.mock.method(globalThis,'fetch',async (url,init) => {
    if (url.includes('calendarList') || url.includes('users/@me/lists?')) return Response.json({})
    if (url.includes('/models/plan:')) {
      const text = JSON.stringify({newItems:[{title:'Repasar',quantity:1,estimated:true,estimated_minutes_per_unit:20}],dudas_criticas:[]})
      return Response.json({candidates:[{content:{parts:[{text}]}}]})
    }
    if (url.endsWith('lists/@default')) return Response.json({id:'lista'})
    if (url.endsWith('audio/transcriptions')) return Response.json({text:'Repasar'})
    assert.ok(url.endsWith('/lists/lista/tasks') && init.method === 'POST')
    posts.push(init.body)
    return Response.json({id:'real-mock-id'})
  })
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  t.mock.method(supabase,'from',database().from)
  async function post(body,auth = true) {
    const res = {status(code) { this.code = code; return this },json(payload) { this.payload = payload; return this }}
    const headers = auth ? {authorization:'Bearer test','x-google-token':'fixture'} : {}
    return handler({method:'POST',headers,body},res)
  }
  assert.equal((await post({mode:'plan_apply'},false)).code,401)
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
})
