import { handleSchedule } from '@vercel/schedules'

// Private schedule target. Check the same Data API used by Tasks without loading the chat stack.
export const POST = handleSchedule(async () => {
  const base = process.env.SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_KEY?.trim()
  if (!base || !key || !URL.canParse(base) || new URL(base).protocol !== 'https:') {
    throw new Error('Supabase sin configurar para la comprobación de disponibilidad.')
  }

  // The primary key is NOT NULL. Even with server credentials this query matches no users' rows.
  const url = new URL('/rest/v1/tasks_state?select=id&id=is.null&limit=1', base)
  let response
  const signal = AbortSignal.timeout(5000)
  try {
    response = await fetch(url, {
      method: 'HEAD',
      headers: { apikey: key },
      cache: 'no-store',
      redirect: 'error',
      signal,
    })
  } catch {
    throw new Error(signal.aborted ? 'Supabase no respondió en 5 s.' : 'Error de conexión con Supabase.')
  }
  if (!response.ok) throw new Error('Comprobación de Supabase fallida (HTTP ' + response.status + ').')
})
