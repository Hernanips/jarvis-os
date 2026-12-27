import { ambitoAgenda } from './quickContext.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
  .replace(/^[¿¡\s]+/,'').replace(/^(?:jarvis[ ,]+)?(?:por favor[ ,]+)?/,'')

// Una coincidencia de tema en un dictado largo no basta para decidir qué
// quiere el usuario. Separar también dictados sin puntuación.
export function lecturaAmbigua(message) {
  const text = fold(message)
  const clauses = text.split(/[.,;:!?\n]+|\s+(?:y|e)\s+/).filter(part => part.trim().split(/\s+/).length >= 3)
  return clauses.length >= 3 || text.split(/\s+/).length >= 24
}

// Una pregunta sobre cómo decidir no es una orden de escritura ni una lectura de registros.
export function esPreguntaAbierta(message) {
  if (typeof message !== 'string') return false
  const text = fold(message)
  if (/^(?:crea|pon|anota|registra|borra|mueve|edita|marca|tacha|reprograma|(?:re)?planifica\w*|organiza\w*|recuerda|guarda)\b/.test(text)) return false
  if (disponibilidad.test(text) && (/^si .+[,?]/.test(text) || /\b(?:en que|como|que har|que me)\b/.test(text))) return true
  const consejo = /\b(?:me (?:va|viene|iria|vendria) bien|me conviene|me recomendarias|me recomiendas|me aconsejas|que (?:me )?(?:recomiendas|aconsejas|opinas|piensas|harias|priorizarias)|deberia\w*|como (?:lo |la |los |las )?ves|te parece|crees que|que tal si|que priorizo)\b/
  const estrategia = /\b(?:es (?:buena idea|mejor|recomendable|suficiente)|tiene sentido|merece la pena|que (?:es|seria) mejor|como (?:puedo|podria|me organizo|mejorar|combinar|organizar|preparar|equilibrar|repartir|encajar)|que (?:puedo|podria) (?:hacer|comer|cenar|entrenar|mejorar))\b/
  const explicacion = /^(?:explica\w*|aconseja\w*|recomienda\w*|dame (?:un consejo|ideas|consejos)|que (?:diferencias?|significa|son|ventajas|beneficios|es\b(?! lo que))|cual es la diferencia|en que se diferenci\w*|por que|como (?:se|funciona)|se puede)\b/
  if (consejo.test(text) || estrategia.test(text) || explicacion.test(text)) return true
  // Hablar de un deporte no implica que se esté pidiendo una actividad del historial.
  const pregunta = /^(?:que|como|cuant\w*|cual\w*|cuando|quien|donde|es|puedo)\b/.test(text)
  const registro = /\b(?:mis?|hoy|ayer|manana|semana|este|esta|ultim\w*|historial|strava|sesiones|tengo|hay|fue|hice|he|llevo|llevaba|corri|entrene|entrenado|registrad\w*|tuve|estuve|fui|voy|entrenos?|entrenamientos?)\b/
  const consulta = /\b(?:drive|notas?|recetas?|memoria|peso|comidas?|calendario|agenda|clase|deporte|carreras?|entregas?|tareas?|pendientes?|upv|project|examenes|reuniones|eventos?)\b/
  return pregunta && !registro.test(text) && !consulta.test(text)
}

const sports = /\b(?:deport\w*|entren\w*|bicis?|bicicleta|ciclismo|correr|corriendo|running|carreras?|maraton|rodajes?|tiradas?|gimnasio|fuerza|carga deportiva|ritmo|tempo|zona 2|\d+\s?km?)\b/
const food = /\b(?:comer|comi|comidas?|comido|desayun\w*|cenar|cene|cenado|cenas?|alimentacion|nutricion|dieta|calorias|proteinas?|macros|carbohidratos|grasas)\b/
const tasks = /\b(?:tareas?|pendientes?|proyectos?|project|upv|entregas?|examenes|examen|clases?|estudios?|prioriz\w*)\b/
const agenda = /\b(?:calendarios?|agenda|horarios?|huecos?|citas?|reuniones|eventos?)\b/

// Una decisión sobre un tiempo disponible necesita las obligaciones de ese
// día incluso si el usuario no nombra sus herramientas.
const disponibilidad = /\b(?:tiempo libre|hueco|rato libre|libres?|dispongo de|aprovecha\w*|invertir\w*)\b/
export function fuentesConversacion(message, sources = []) {
  const text = fold(message)
  const priorities = /\bprioriz\w*\b/.test(text) || (disponibilidad.test(text) &&
    /\b(?:horas?|minutos?|hoy|manana|tiempo|rato|hueco)\b/.test(text))
  const day = /\b(pasado manana|manana|hoy)\b/.exec(text.replace(/\b(?:por|de) la manana\b/g,''))?.[1]
  const personal = priorities || /\b(?:mis?|tengo|llevo|he (?:comido|entrenado|hecho|cenado|desayunado)|comi|que me quedan|me va bien|me viene bien|estoy|pendientes?|project|upv|lo (?:comido|entrenado) hoy)\b/.test(text)
  const deporte = sources.includes('deporte') || personal && (sports.test(text) || (/\bmi carga\b/.test(text) && !/\b(?:trabajo|tareas?|clase)\b/.test(text)))
  const comidas = sources.includes('comidas') || personal && food.test(text)
  const pendientes = sources.includes('tareas') || priorities || personal && tasks.test(text)
  const calendario = sources.includes('agenda') || priorities || deporte || (personal && agenda.test(text))
  const ambito = deporte && !pendientes ? ambitoAgenda('agenda de deporte') : ambitoAgenda('agenda ' + text)
  return {deporte,comidas,pendientes,calendario,ambito,priorities,estaSemana:/\besta semana\b/.test(text),
    dia:day && (priorities || calendario || pendientes) ? ['hoy','manana','pasado manana'].indexOf(day) : null}
}

// Selecciona hechos por tema y por línea. Nunca se envían filas completas de Supabase.
export function memoriaRelevante(rows, fuentes, sanitize) {
  const temas = [fuentes.deporte && sports,fuentes.comidas && food,fuentes.pendientes && tasks,
    fuentes.calendario && !fuentes.deporte && agenda].filter(Boolean)
  const proyecto = fuentes.ambito?.listas.find(name => name.startsWith('project '))
  const hechos = new Set()
  for (const row of rows ?? []) {
    const tema = fold(String(row.title || row.category || ''))
    if (/\b(?:strava|garmin|salud|medicacion|historial medico)\b/.test(tema)) continue
    const values = [row.summary,...(Array.isArray(row.details) ? row.details : [])]
    if (!values.some(v => typeof v === 'string' && v.trim())) values.push(row.fact)
    for (const value of values) {
      if (typeof value !== 'string') continue
      for (const line of value.split(/[\n;|]/)) {
        const key = fold(line)
        if (proyecto && !(tema + ' ' + key).includes(proyecto)) continue
        if (fuentes.priorities && /\b(?:tareas atomicas|tarea independiente|una tarea por|google tasks)\b/.test(key)) continue
        if (!temas.some(re => re.test(key)) && !(temas.some(re => re.test(tema)) &&
          /\b(?:objetivo|prefiero|preferencia|evitar|meta|disponibilidad|plazo|prioridad)\b/.test(key))) continue
        const fact = sanitize(line)
        if (fact) hechos.add(fact)
        if (hechos.size === 4) return [...hechos]
      }
    }
  }
  return [...hechos]
}

export function agendaRelevante(google, fuentes, hoy, sanitize) {
  const eventos = []
  let proximoPlazo
  const seen = new Set()
  for (const rows of Object.values(google?.eventos_por_calendario ?? google?.eventos ?? {})) {
    for (const row of rows) {
      const [titulo,fecha] = row.split(' [Notas:')[0].split(' -> ')
      if (!/^\d{4}-\d\d-\d\d \([^)]+\) (?:\d\d:\d\d a \d\d:\d\d|\(Todo el día\))$/.test(fecha) || fecha.slice(0,10) < hoy) continue
      const nombre = sanitize(titulo)
      // Solo un hito posterior puede orientar qué preparar con el rato libre.
      // Se mantiene separado de las reservas que sí ocupan el día consultado.
      const dia = fecha.slice(0,10)
      if (fuentes.horizonte && dia > fuentes.hasta && dia <= fuentes.horizonte &&
          (!proximoPlazo || dia < proximoPlazo.fecha) && /\b(?:entrega|examen|parcial|defensa|vencimiento|fecha limite)\b/.test(fold(nombre))) {
        proximoPlazo = {nombre,fecha:dia}
      }
      if (fuentes.desde && fecha.slice(0,10) < fuentes.desde || fuentes.hasta && fecha.slice(0,10) > fuentes.hasta) continue
      const key = JSON.stringify([nombre,fecha])
      if (nombre && !seen.has(key)) eventos.push({nombre,fecha})
      seen.add(key)
    }
  }
  eventos.sort((a,b) => a.fecha.localeCompare(b.fecha))
  if (fuentes.deporte) {
    // Un entreno recurrente no debe ocultar la carrera para la que se está preparando.
    const importance = ({nombre}) => {
      const name = fold(nombre)
      if (/\b(?:carrera (?:larga|facil|suave)|rodaje|series|intervalos|entreno|tirada)\b/.test(name)) return 0
      if (/\bdorsal(?:es)?\b/.test(name)) return 1
      return /\b(?:carrera|maraton|competicion|trail|triatlon|\d+\s?k)\b/.test(name) ? 2 : 0
    }
    // Reservar hueco también para las sesiones más próximas.
    const races = eventos.filter(e => importance(e)).sort((a,b) => importance(b)-importance(a)).slice(0,2)
    eventos.splice(0,eventos.length,...races,...eventos.filter(e => !races.includes(e)))
  }
  const tareas = []
  for (const rows of Object.values(google?.tareas ?? {})) {
    for (const row of rows) {
      if (row.estado !== 'PENDIENTE') continue
      if (fuentes.hasta && row.fecha?.slice(0,10) > fuentes.hasta) continue
      const nombre = sanitize(row.titulo)
      const fecha = row.fecha?.slice(0,10) || null
      if (nombre) tareas.push({nombre,fecha,atrasada:Boolean(fecha && fecha < hoy)})
    }
  }
  // Las tareas del día solicitado tienen prioridad frente al backlog.
  tareas.sort((a,b) => Number(b.fecha === fuentes.desde)-Number(a.fecha === fuentes.desde) ||
    (a.fecha || '9999').localeCompare(b.fecha || '9999'))
  return {agenda:eventos.slice(0,5),pendientes:tareas.slice(0,5),proximoPlazo}
}
