// Evaluación opcional sin historial, Supabase, herramientas ni datos de usuarios.
// Cada proveedor se mide por separado para que el respaldo no oculte fallos.
import { setTimeout as wait } from 'node:timers/promises'
import { interpretarTurno } from '../src/services/llmProvider.js'

const casos = [
  'Esta noche a las diez y cuarto voy a ver Dune 3. Si no está en la agenda, apúntalo. Mañana tengo que concertar la entrega de un regalo. El miércoles hemos quedado para comer y ver los museos de Arte y Ciencias.',
  'El miércoles tengo comida y visitas al museo de Arte y al de Ciencias. Queda por acordar para mañana lo del regalo. De hoy solo me interesa Dune 3 a las 22:15, asegúrate de que figure una sola vez en mi agenda.',
  'mañana falta quedar para dar el regalo el miércoles comida más dos museos arte y ciencias y hoy a las diez y cuarto de la noche toca dune 3 añádelo salvo que ya figure',
]

function evaluar({encargos = []}) {
  const cine = encargos.find(e => e.fecha === '2026-12-27')
  const gestion = encargos.find(e => e.fecha === '2026-12-28')
  const visita = encargos.find(e => e.fecha === '2026-12-30')
  return {
    cobertura:encargos.length === 3,
    condicion:cine?.condicion === 'si_falta' && cine.hora === '22:15' && /dune\s*3/i.test(cine.titulo),
    gestion:gestion?.tipo === 'gestion' && !gestion.hora && /regalo/i.test(gestion.titulo),
    visita:visita?.tipo === 'evento' && !visita.hora && /arte/i.test(visita.titulo) && /ciencias/i.test(visita.titulo),
  }
}

const provider = process.argv[2]
if (!['groq','gemini'].includes(provider)) {
  console.log('Sin llamadas. Para evaluar tres dictados sintéticos ejecuta node scripts/evaluar-turnos.js groq o gemini.')
} else {
  const env = provider === 'groq' ?
    {GROQ_MODEL:process.env.GROQ_MODEL,GROQ_API_KEY:process.env.GROQ_API_KEY} :
    {GEMINI_LITE_MODEL:process.env.GEMINI_LITE_MODEL,GEMINI_API_KEY:process.env.GEMINI_API_KEY}
  for (const [index,message] of casos.entries()) {
    if (index) await wait(provider === 'groq' ? 61000 : 5000)
    const start = performance.now()
    try {
      const result = await interpretarTurno(message,'2026-12-27',{env})
      const checks = evaluar(result)
      console.log({caso:index+1,provider,duracionMs:Math.round(performance.now()-start),...checks})
      if (!Object.values(checks).every(Boolean)) process.exitCode = 1
    } catch (error) {
      console.error({caso:index+1,provider,error:error.code ?? 'ERROR'})
      process.exitCode = 1
      if (error.code !== 'INVALID_RESPONSE') break
    }
  }
}
