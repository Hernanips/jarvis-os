import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { database } from './helpers/tasksDatabase.js'

test('el chat rápido busca Sketchbook en los títulos y valida las cuatro tareas antes de borrar', async t => {
  const settings = {DOTENV_CONFIG_PATH:fileURLToPath(new URL('../.env.example',import.meta.url)),
    SUPABASE_URL:'https://fixture.invalid',SUPABASE_KEY:'fixture',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    VERCEL:'1',LLM_PRIMARY_PROVIDER:'gemini',GEMINI_LITE_MODEL:'lite',GEMINI_API_KEY:'fake-gemini'}
  for (const [name,value] of Object.entries(settings)) {
    const previous = process.env[name]
    process.env[name] = value
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous })
  }
  const {supabase} = await import('../src/config/clients.js')
  const {default:handler} = await import('../api/index.js')
  const userId = randomUUID()
  t.mock.method(supabase.auth,'getUser',async () => ({data:{user:{id:userId}}}))
  const message = 'Elimina las 4 tareas del sketchbook que tengo atrasadas'
  const lists = [{id:'uni-id',title:'UPV'},{id:'main-id',title:'Mis tareas'},
    {id:'pets-id',title:'Mascotas'},{id:'jarvis-id',title:'Project Jarvis'}]
  for (const total of [4,6]) {
    await t.test(total === 4 ? 'borra solo las cuatro atrasadas y sincroniza los IDs' :
      'enumera las seis coincidencias y solicita confirmación con cero borrados', async t => {
      const late = Array.from({length:total},(_, i) => ({
        id:'late-'+i,title:'Sketchbook: dibujo '+(i+1),status:'needsAction',due:'2000-01-10T00:00:00Z',
      }))
      const extras = [
        {id:'today',title:'Sketchbook: para hoy',status:'needsAction',
          due:new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})+'T00:00:00Z'},
        {id:'complete',title:'Sketchbook: terminado',status:'completed',due:late[0].due},
        {id:'undated',title:'Sketchbook: sin fecha',status:'needsAction'},
        {id:'other',title:'Trabajo de Color',status:'needsAction',due:late[0].due},
      ]
      const local = [...late,...extras].map(task => ({
        id:randomUUID(),user_id:userId,google_task_id:task.id,titulo:task.title,
        estado:task.status === 'completed' ? 'completed' : 'pending',updated_at:'1',
      }))
      const foreign = {...local[0],id:randomUUID(),user_id:randomUUID()}
      const db = database([...local,foreign]), deletes = [], readLists = []
      let requestedMessage = message
      t.mock.method(supabase,'from',name => name === 'chat_messages' ? {insert() {}} : db.from(name))
      t.mock.method(globalThis,'fetch',async (url,init = {}) => {
        const {hostname,pathname,searchParams} = new URL(url)
        if (hostname === 'generativelanguage.googleapis.com') {
          const prompt = JSON.parse(init.body)
          const declaration = prompt.tools[0].functionDeclarations.find(tool => tool.name === 'borrar_tarea')
          assert.deepEqual(declaration.parameters.properties.lista.enum,lists.map(list => list.title))
          assert.ok(declaration.parameters.properties.query)
          assert.ok(declaration.parameters.properties.solo_atrasadas)
          assert.match(prompt.systemInstruction.parts[0].text,/Project Jarvis/)
          assert.doesNotMatch(init.body,/uni-id|pets-id|Sketchbook: dibujo/)
          assert.equal(prompt.contents[0].parts[0].text,requestedMessage)
          // Reproduce an invalid list, a wrong count and a missing overdue flag.
          const args = {lista:'Sketchbook',query:'Sketchbook',cantidad:6}
          return Response.json({candidates:[{content:{parts:[{functionCall:{name:'borrar_tarea',args}}]}}]})
        }
        assert.equal(hostname,'www.googleapis.com')
        if (pathname.endsWith('/users/@me/lists')) return Response.json(searchParams.has('pageToken')
          ? {items:lists.slice(2)} : {items:lists.slice(0,2),nextPageToken:'lists-2'})
        const [,listId,taskId] = pathname.match(/\/lists\/([^/]+)\/tasks(?:\/([^/]+))?$/)
        if (init.method === 'DELETE') {
          deletes.push({listId,taskId})
          return new Response(null,{status:204})
        }
        readLists.push(listId)
        if (listId !== 'uni-id') return Response.json({items:[]})
        return Response.json(searchParams.has('pageToken') ? {items:[...late.slice(3),...extras]} :
          {items:late.slice(0,3),nextPageToken:'tasks-2'})
      })
      async function send() {
        const res = {status(code){this.code=code;return this},json(body){return body}}
        const body = await handler({method:'POST',headers:{authorization:'Bearer test','x-google-token':'fixture'},
          body:{message:requestedMessage}},res)
        assert.equal(res.code,200)
        return body
      }
      const result = await send()
      assert.doesNotMatch(result.reply,/No existe la lista/)
      assert.deepEqual(new Set(readLists),new Set(lists.map(list => list.id)))
      for (const row of late) assert.ok(result.reply.includes('[UPV] '+row.title))
      for (const row of extras) assert.ok(!result.reply.includes(row.title))
      assert.deepEqual(db.records.at(-1),foreign)
      if (total === 4) {
        assert.deepEqual(deletes,late.map(t => ({listId:'uni-id',taskId:t.id})))
        assert.equal(result.actions.length,4)
        assert.equal(db.records.filter(r => r.estado === 'deleted').length,4)
        assert.equal(result.reply.includes('No se ha borrado nada'),false)
      } else {
        assert.deepEqual(deletes,[])
        assert.deepEqual(result.actions,[])
        assert.deepEqual(db.records,[...local,foreign])
        assert.match(result.reply,/Pediste borrar 4 y encontré 6/)
        assert.match(result.reply,/Para confirmar/)
        requestedMessage = 'Elimina las seis tareas del sketchbook que tengo atrasadas'
        const confirmed = await send()
        assert.equal(confirmed.actions.length,6)
        assert.equal(deletes.length,6)
      }
    })
  }
})
