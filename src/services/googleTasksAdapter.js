import { setTimeout as sleep } from 'node:timers/promises'

const base = 'https://tasks.googleapis.com/tasks/v1'
const lists = '/users/@me/lists'
const temporary = new Set([429, 500, 502, 503])

function id(value) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..') {
    throw new TypeError('Falta un ID válido de Google Tasks')
  }
  return value
}

function collection(listId) {
  return '/lists/' + encodeURIComponent(id(listId)) + '/tasks'
}

export function rutaMovimientoTarea(listId, taskId, destination) {
  return collection(listId) + '/' + encodeURIComponent(id(taskId)) + '/move?' +
    new URLSearchParams({destinationTasklist:id(destination)})
}

export async function leerPaginasGoogle(read, path, options = {}) {
  const params = new URLSearchParams(options)
  const items = [], seen = new Set()
  for (;;) {
    const page = await read(path + '?' + params)
    items.push(...(page.items ?? []))
    if (!page.nextPageToken) return items
    if (seen.has(page.nextPageToken)) throw new Error('Google repitió el token de paginación')
    seen.add(page.nextPageToken)
    params.set('pageToken',page.nextPageToken)
  }
}

function googleDate(day) {
  if (day === null) return null
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) throw new RangeError('Fecha planificada inválida')
  return day + 'T00:00:00.000Z'
}

/**
 * One instance per authenticated user. Pass the instance as deps to both workflow
 * functions, and await deps.leerTareasGoogle() as contexto.tareasGoogleActuales
 * on each preview. lista is the stable list ID expected by tasksSync.
 */
export function crearGoogleTasksAdapter({userId, supabaseClient, accessToken, refreshToken, llm,
  fetch: fetchFn = globalThis.fetch, env = process.env, esperar = sleep}) {
  if (!userId) throw new TypeError('Falta userId')
  let token = accessToken
  let refreshing

  async function renew() {
    let credential = refreshToken
    if (!credential) {
      const {data, error} = await supabaseClient.from('user_google_tokens').select('refresh_token')
        .eq('user_id', userId).single()
      if (error) throw new Error('No se pudo consultar la vinculación de Google')
      credential = data?.refresh_token
    }
    if (!credential || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error('Falta vincular Google')
    const response = await fetchFn('https://oauth2.googleapis.com/token', {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID.trim(), client_secret:env.GOOGLE_CLIENT_SECRET.trim(),
        refresh_token:credential.trim(), grant_type:'refresh_token'}),
    })
    if (!response.ok) throw new Error('Falló la renovación de Google')
    const data = await response.json()
    if (!data.access_token) throw new Error('Google no devolvió un token')
    token = data.access_token
  }

  function refresh() {
    refreshing ??= renew().finally(() => { refreshing = undefined })
    return refreshing
  }

  async function request(path, method = 'GET', body) {
    if (!token) await refresh()
    let refreshed = false, retries = 0
    for (;;) {
      const sentToken = token
      const response = await fetchFn(base + path, {method, redirect:'error',
        headers:{Authorization:'Bearer ' + sentToken, 'Content-Type':'application/json'}, body:JSON.stringify(body)})
      if (response.ok) return response.status === 204 ? {} : response.json()
      const status = response.status
      if (status === 401 && !refreshed) {
        refreshed = true
        if (token === sentToken) await refresh()
        continue
      }
      // A server error on insert can follow a successful creation. tasksSync
      // recovers its ID from the notes marker on the next reconciliation.
      if (temporary.has(status) && retries < 3 && (method !== 'POST' || status === 429)) {
        await esperar(400 * 2 ** retries++)
        continue
      }
      throw Object.assign(new Error('Google Tasks HTTP ' + status), {status})
    }
  }

  const pages = (path,options) => leerPaginasGoogle(request,path,{maxResults:'100',...options})

  async function leerTareasGoogle({soloPendientes = false} = {}) {
    const tasks = []
    const catalog = (await pages(lists)).map(list => ({id:id(list.id), title:list.title}))
    for (const list of catalog) {
      const rows = await pages(collection(list.id), soloPendientes ? {showCompleted:'false',showAssigned:'true'} :
        {showCompleted:'true', showHidden:'true', showDeleted:'true', showAssigned:'true'})
      for (const row of rows) {
        tasks.push({id:id(row.id), google_task_id:row.id, list_id:list.id, lista:list.id, lista_nombre:list.title,
          title:row.title, titulo:row.title, status:row.status, deleted:row.deleted === true,
          estado:row.deleted ? 'deleted' : row.status === 'completed' ? 'completed' : 'pending',
          due:row.due ?? null, fecha_planificada:row.due?.slice(0, 10) ?? null, updated:row.updated ?? null,
          notes:row.notes?.match(/^\[jarvis-task:[a-f0-9-]+\]$/m)?.[0]})
      }
    }
    return {tasks, lists:catalog, complete:!soloPendientes}
  }

  async function leerListaPredeterminada() {
    const list = await request(lists + '/@default')
    return {id:id(list.id), title:list.title}
  }

  async function ejecutarAccionGoogleFn(action, args) {
    const create = action === 'crear_tarea'
    if (!create && action !== 'actualizar_tarea_por_id') throw new TypeError('Acción de Google Tasks desconocida')
    const taskId = create ? null : id(args.google_task_id)
    let listId = args.list_id ?? args.lista
    if (!listId || listId === '@default') listId = (await leerListaPredeterminada()).id
    const body = {}
    if (args.title !== undefined) body.title = args.title
    if (!create && args.completed === true) body.status = 'completed'
    if (args.due_date !== undefined) body.due = googleDate(args.due_date)
    if (create && args.description !== undefined) body.notes = args.description
    const path = collection(listId)
    const result = create ? await request(path, 'POST', body) :
      await request(path + '/' + encodeURIComponent(taskId), 'PATCH', body)
    const resultId = create ? id(result.id) : taskId
    return {ok:true, id:resultId, google_task_id:resultId, list_id:listId}
  }

  async function borrarTareaPorId({list_id,google_task_id}) {
    await request(collection(list_id)+'/'+encodeURIComponent(id(google_task_id)),'DELETE')
  }

  return {supabaseClient, llm, leerTareasGoogle, leerListaPredeterminada, ejecutarAccionGoogleFn,borrarTareaPorId}
}
