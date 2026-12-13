import { createHmac, timingSafeEqual } from 'node:crypto'
import { crearGoogleCalendarAdapter } from './googleCalendarAdapter.js'
import { crearGoogleTasksAdapter } from './googleTasksAdapter.js'
import { prepararPropuestaPlan, aplicarPropuestaPlan } from './planningWorkflow.js'

const dayMs = 86400000
function signature(payload, key) {
  return createHmac('sha256',key).update('jarvis:plan:v1:' + payload).digest('base64url')
}

// planId carries only approved operations, authenticated user and expiry. It is
// signed, not encrypted. Return it to the same authenticated client over HTTPS.
export async function ejecutarModoPlan(body, {userId, supabaseClient, accessToken, refreshToken, memoria,
  fetch: fetchFn = fetch, env = process.env, now = new Date()}) {
  const key = env.GOOGLE_CLIENT_SECRET || env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('Falta una clave de servidor para firmar propuestas')
  const options = {userId,supabaseClient,accessToken,refreshToken,fetch:fetchFn,env}
  const deps = crearGoogleTasksAdapter({...options,llm:{env,fetch:fetchFn, reserveGroq:async amount => {
    try {
      const {data,error} = await supabaseClient.rpc('reserve_groq_tokens',{amount})
      return !error && data === true
    } catch { return false }
  }}})
  if (body.mode === 'plan_apply') {
    const [payload,mac,...rest] = String(body.planId ?? '').split('.')
    const expected = Buffer.from(signature(payload,key))
    const supplied = Buffer.from(mac ?? '')
    if (rest.length || supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) {
      return {status:400,body:{error:'Propuesta inválida.'}}
    }
    const {diff,expires} = JSON.parse(Buffer.from(payload,'base64url').toString('utf8'))
    if (diff.user_id !== userId || expires <= now.getTime()) return {status:409,body:{error:'Vuelve a preparar la propuesta.'}}
    const receipts = await aplicarPropuestaPlan({userId,diffPlan:diff,deps})
    return {status:200,body:{receipts:receipts.map(r => ({id:r.id,google_task_id:r.google_task_id,
      lista:r.lista,titulo:r.titulo,estado:r.estado,fecha_planificada:r.fecha_planificada}))}}
  }
  const mensaje = body.mensaje ?? body.message
  if (typeof mensaje !== 'string' || !mensaje.trim()) return {status:400,body:{error:'Falta el mensaje.'}}
  const today = now.toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
  const endDate = body.config?.endDate ?? new Date(Date.parse(today) + 20 * dayMs).toISOString().slice(0,10)
  if (typeof endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !Number.isFinite(Date.parse(endDate)) ||
      new Date(endDate).toISOString().slice(0,10) !== endDate || endDate < today) return {status:400,body:{error:'Rango de planificación inválido.'}}
  const timeMax = new Date(Date.parse(endDate) + dayMs).toISOString().slice(0,10)
  const [calendar,tareasGoogleActuales] = await Promise.all([
    crearGoogleCalendarAdapter(options).leerCalendarioPlan({timeMin:now.toISOString(),timeMax}),deps.leerTareasGoogle()])
  const proposal = await prepararPropuestaPlan({userId,mensaje,deps:{...deps,memoria},contexto:{now:now.toISOString(),
    ...calendar,tareasGoogleActuales,config:{...body.config,endDate}}})
  if (proposal.error) return {status:502,body:proposal}
  let planId = null
  if (!proposal.questions.length && !proposal.conflicts.length) {
    const {plan_id,user_id,toCreate,toMove,toUpdate,toComplete} = proposal.diff
    const diff = {plan_id,user_id,toCreate,toMove,toUpdate,toComplete,questions:[],conflicts:[]}
    const payload = Buffer.from(JSON.stringify({diff,expires:now.getTime()+30*60000})).toString('base64url')
    planId = payload + '.' + signature(payload,key)
  }
  return {status:200,body:{...proposal,planId}}
}
