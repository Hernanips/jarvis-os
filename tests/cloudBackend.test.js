import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { database } from './helpers/tasksDatabase.js'
import { elegirAccionRapida, extraerPlanificacion, transcribirAudio } from '../src/services/llmProvider.js'
import { ejecutarModoPlan } from '../src/services/planningApi.js'

const now = new Date('2026-12-10T07:00:00Z')
const env = {LLM_PRIMARY_PROVIDER:'groq', GEMINI_MODEL:'models/plan', GEMINI_LITE_MODEL:'models/lite',
  GOOGLE_CLIENT_SECRET:'fixture-signing-key',GEMINI_API_KEY:'gemini-test',GROQ_API_KEY:'groq-test',GROQ_MODEL:'test'}
const extracted = {newItems:[{title:'Repasar',quantity:1,estimated_minutes_per_unit:20,estimated:true}],dudas_criticas:[]}
const answer = {candidates:[{content:{parts:[{text:JSON.stringify(extracted)}]}}]}
const response = (data,status=200) => Response.json(data,{status})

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
    env,fetch:async url => {
      assert.match(url,/\/models\/lite:generateContent$/)
      return response({candidates:[{content:{parts:[{functionCall:call}]}}]})
    }})
  assert.deepEqual(result.call,call)
})
