import {numero, valor} from './taskProgress.js'
import {addDays,madridToday} from './turnContext.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const count = new RegExp('\\b'+numero+' (?:tareas|cosas|encargos)(?: nuevas?| distintos?| distintas?)?\\b')
const unitNames = 'laminas?|ejercicios?|modelos?|bocetos?|dibujos?|paginas?|temas?|fichas?|tas?'
const units = new RegExp('\\b'+numero+' ('+unitNames+')\\b')
const pages = new RegExp('\\b'+numero+' paginas?\\b','g')
const actions = /\b(?:preparar|comprar|estudiar|repasar|leer|hacer|terminar|escribir|llamar|entregar|revisar|limpiar|enviar|recoger|reservar|dibujar)\b/g
const stop = /^(?:del|las|los|con|para|una|unos|unas|por|que|hoy|manana|minutos?|horas?|cada|tengo|luego|tambien|necesito|quiero|primero|despues)$/
const words = text => (text.replace(/\bportfolio\b/g,'porfolio').replace(actions,' ').replace(/\b\d+\s*(?:min(?:utos?)?|h(?:oras?)?)\b/g,' ').match(/[a-z0-9]+/g) ?? [])
  .filter(w => (w.length > 2 || /\d/.test(w)) && !stop.test(w)).map(w => w.replace(/s$/,''))

// El mismo inventario puede llegar dictado. Solo convertirlo en líneas si
// hay un día, un tiempo común y tantos infinitivos como encargos declarados.
const repartoOral = new RegExp('^(?:organiza|planifica|distribuye|reparte)\\w* (?:para )?(hoy|manana|pasado manana) '+
  numero+' (?:tareas|cosas|encargos)(?: de prueba)? de '+numero+
  ' (?:minutos|min) (?:por (?:unidad|tarea|encargo)|cada un[ao])\\s*[:,]?\\s+')
export function listaDictada(message) {
  const clean = message.trim().normalize('NFC').replace(/\s+/g,' ')
  const header = repartoOral.exec(fold(clean))
  if (!header) return null
  const titles = clean.slice(header[0].length).replace(/\.$/,'').split(/\s*[,;]\s*|\s+(?:y|e)\s+/i)
  if (titles.length < 2 || titles.length !== valor(header[2]) ||
      titles.some(title => !/^[a-z]+(?:ar|er|ir) .+/.test(fold(title)))) return null
  return {offset:['hoy','manana','pasado manana'].indexOf(header[1]),minutes:valor(header[3]),
    titles:titles.map(title => title[0].toLocaleUpperCase('es')+title.slice(1))}
}

function listaNumerada(mensaje) {
  const lines = mensaje.replace(/\\(?=[.)]|\r?\n)/g,'').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  const start = lines.findIndex(line => /^1[.)]\s/.test(line))
  if (start < 1 || lines.length - start < 3) return null
  const header = fold(lines.slice(0,start).join(' ')).replace(/[.,:]+/g,' ').replace(/\s+/g,' ').trim()
  const form = new RegExp('^(?:organizame|planifica(?:me)?|reparteme|distribuye(?:me)?) (?:estas |las )?'+numero+
    ' (?:tareas|cosas|encargos)(?: (?:durante |en )?(?:los )?proximos '+numero+' dias)?'+
    ' (?:calcula |estima |usa |de )?'+numero+' (?:minutos|min) (?:por (?:unidad|tarea)|cada una)(?: para todas)?$')
  const match = form.exec(header)
  if (!match) return null
  const count = valor(match[1]), days = valor(match[2]), minutes = valor(match[3])
  if (count !== lines.length-start || (match[2] && !(days > 0 && days <= 21))) return null
  const titles = []
  for (const [index,line] of lines.slice(start).entries()) {
    const item = /^(\d+)[.)]\s+(.+)$/.exec(line)
    if (!item || Number(item[1]) !== index+1) return null
    titles.push(item[2].replace(/\.$/,''))
  }
  return {titles,days,minutes}
}

// Con minutos uniformes, cada elemento ya es una fuente verificable.
// Si hay excepciones o ediciones, se usa el extractor.
export function uniformChecklist({mensaje,now,config,listasGoogle}, existingTasks) {
  const list = listaDictada(mensaje) ?? listaNumerada(mensaje)
  if (!list || list.titles.length > 80 || !(list.minutes > 0 && list.minutes <= 180)) return null
  const {titles,minutes,days,offset} = list
  const today = madridToday(Date.parse(now))
  const seen = new Set(existingTasks.filter(t => t.status === 'pending').map(t => fold(t.title ?? t.titulo ?? '').replace(/ \(\d+\/\d+\)$/,'')))
  const newItems = []
  for (const raw of titles) {
    const text = fold(raw)
    if (text.length > 150 || /[;:?]|\b(?:para|antes|despues|excepto|salvo|lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|minutos?|horas?|lista|mueve|borra|actualiza|marca|reprograma)\b/.test(text)) return null
    const amount = units.exec(text)
    const quantity = amount ? valor(amount[1]) : 1
    const title = amount ? raw.slice(0,amount.index)+raw.slice(amount.index+amount[1].length+1) : raw
    if (!quantity || quantity > 50 || /\d/.test(title) || units.test(fold(title)) || seen.has(fold(title))) return null
    seen.add(fold(title))
    const list = /\b(?:color|historia|laminas?|universidad|upv|asignatura|examen)\b/.test(text) ? 'upv' :
      /\b(?:pienso|gatos?|perros?|acuario|peces|mascotas?)\b/.test(text) ? 'mascotas' : 'mis tareas'
    newItems.push({title,quantity,estimated_minutes_per_unit:minutes,estimated:false,
      ...(offset != null && {work_date:addDays(today,offset)}),
      lista:listasGoogle.find(name => fold(name) === list) ?? null})
  }
  const limits = {...config}
  if (days) {
    const last = addDays(today,days-1)
    if (!limits.endDate || last < limits.endDate) limits.endDate = last
  }
  return {newItems,config:limits}
}

// Reconoce rectificaciones habladas aun sin puntuación. Solo corrige una
// coincidencia inequívoca, antes de que el planificador expanda las unidades.
const correction = new RegExp('\\b(?:(?:los|las) |(?=(?:'+unitNames+')\\b))'+
  '([a-z]+(?: (?!los |las )[a-z]+){0,4}?) son '+numero+'\\b(?! (?:horas?|minutos?|dias?)\\b)','g')
function corrections(text) {
  const changes = new Map()
  for (const match of text.matchAll(correction)) {
    const [,name,n] = match
    // También admite objetos ajenos al vocabulario de la universidad. Exigir
    // una cantidad anterior vinculada al mismo grupo evita confundir medidas
    // y fechas con encargos. El nombre solo contiene letras y espacios.
    const before = text.slice(0,match.index)
    if (/^(?:minutos|horas|dias|semanas|meses|anos|veces|tareas|cosas|encargos)\b/.test(name)) continue
    if (new RegExp('\\b'+numero+' '+name+'\\b').test(before) || units.test(n+' '+name)) changes.set(name,n)
  }
  return changes
}
export function correctQuantities(message,items) {
  const issues = []
  for (const [subject,value] of corrections(fold(message))) {
    const terms = words(subject)
    const matches = items.filter(item => {
      const title = words(fold(item.title))
      return terms.every(term => title.includes(term))
    })
    const wanted = valor(value)
    if (matches.length > 1 && matches.length === wanted && matches.every(t => t.quantity === 1 && !units.test(fold(t.title)))) continue
    if (matches.length !== 1 || wanted < 1 || wanted > 100) {
      issues.push('Revisa la corrección de «'+subject+'». No he podido verificar las unidades.')
      continue
    }
    const [item] = matches
    const count = new RegExp('\\b'+numero+' '+subject+'\\b').exec(fold(item.title)) ?? units.exec(fold(item.title))
    if (count && item.quantity === 1) {
      // Si el proveedor agrupó todo en un bloque, conservar el tiempo por unidad.
      const previous = valor(count[1])
      if (!previous) { issues.push('Confirma el reparto de «'+subject+'».'); continue }
      item.estimated_minutes_per_unit = Math.ceil(item.estimated_minutes_per_unit * wanted / previous)
      item.title = item.title.slice(0,count.index)+wanted+item.title.slice(count.index+count[1].length)
    } else {
      if (count) item.title = item.title.slice(0,count.index)+item.title.slice(count.index+count[1].length+1)
      item.quantity = wanted
    }
  }
  return issues
}

// En una enumeración puede omitirse la unidad del segundo grupo. Heredarla
// solo de su vecino inmediato y nunca de una duración, una fecha u otra acción.
const counted = new RegExp('^'+numero+' (.+)$')
function coordinatedUnit(line,previous) {
  if (!previous?.endsWith('s') || units.test(line)) return line
  const short = counted.exec(line)
  if (!short || /\b(?:horas?|minutos?|dias?|semanas?|meses?|veces|mas|menos|no|para|de (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre))\b/.test(short[2]) ||
      short[2].search(actions) !== -1 || short[2].split(' ').length > 4) return line
  return short[1]+' '+previous+' '+short[2]
}

function spokenList(text) {
  if (/\b(?:mueve|mover|cambia|pasa|adelanta|aplaza|pospon|reprograma\w*|replanifica\w*|reordena\w*|redistribu\w*|ya he|me he quitado|he terminado|en vez de|sustituye)\b/.test(text)) return []
  const corrected = corrections(text)
  const parts = text.split(/[,;.!?\n]|\b(?:ademas|tambien|bueno|entonces|para el|el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo))\b|\s+y\s+|\s+(?=(?:comprar|limpiar|revisar|preparar|terminar|estudiar|llamar)\b)/)
  const entries = []
  let previous
  for (const part of parts) {
    const raw = part.trim().replace(/^(?:y |luego |tengo que |necesito )+/,'')
    if (!raw) continue
    const line = coordinatedUnit(raw,previous)
    const amount = units.exec(line)
    previous = amount?.[2]
    if (amount) {
      const subject = line.slice(amount.index+amount[1].length+1)
      entries.push(amount[1]+' '+subject)
    } else if (line.search(actions) === 0 && words(line).length) entries.push(line)
  }
  // Un total seguido de su desglose son dos niveles, no tres encargos.
  const amounts = entries.map(line => units.exec(line))
  // «Las pequeñas son cinco» corrige solo el grupo que tiene ese
  // calificativo. No es necesario reconocer la frase introductoria.
  for (const [subject,value] of [...corrected]) {
    const matches = entries.filter((entry,i) => amounts[i] && entry.endsWith(' '+subject))
    if (matches.length === 1) corrected.set(matches[0].split(' ').slice(1).join(' '),value)
  }
  for (const [i,amount] of amounts.entries()) {
    if (!amount) continue
    const subject = entries[i].slice(amount[1].length+1)
    if (corrected.has(subject)) entries[i] = corrected.get(subject)+' '+subject
  }
  if (amounts.some((amount,i) => amount && amounts[i+2] &&
    [amounts[i+1],amounts[i+2]].every(a => a?.[2] === amount[2]) &&
    valor(amount[1]) === valor(amounts[i+1][1]) + valor(amounts[i+2][1]))) return []
  return entries.length >= 4 && (corrected.size ||
    /\b(?:organiza|planifica|distribuye|reparte)r?lo\b/.test(text)) ? entries : []
}

// Solo se descartan las fechas propuestas por el modelo si todas las
// indicaciones temporales se resuelven en workInDictation. Conservar otras
// fechas, horas concretas y restricciones que necesiten el extractor.
function knownWindows(text) {
  const remaining = text
    .replace(/\bel (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo) (?:por|de) la (?:manana|tarde|noche) (?:no quiero (?:hacer nada|tareas)|no puedo trabajar|sin tareas|quiero (?:dejarlo|reservarlo|guardarlo) (?:solo |exclusivamente )?para)\b/g,' ')
    .replace(/\b((?:dibujos|laminas|paginas) [^.;!?]{1,80}?) para el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b(?!\s+\d)/g,'$1')
  const day = /\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|manana|hoy|tarde|noche|finde|fin de semana|que viene|proxim[oa]s?|entrega\w*|plazo|vence|fecha|antes|despues|desde|hasta|dias?)\b/
  const time = /\b(?:a las|a la una|el \d+|de \d+ a \d+|\d+ de [a-z]+|\d{1,2}[:/]\d{1,2}|\d{1,2}(?:h|am|pm)|20\d\d)\b/
  return !day.test(remaining) && !time.test(remaining)
}

// Mantén la correspondencia con los encargos del dictado. Un modelo puede
// repetir la cantidad en el título o agrupar varios verbos en una sola tarea.
export function alignDictation(source,items,message,allocate) {
  if (!source.dictated) return items
  const text = fold(message)
  const lines = source.entries.map(line => {
    const amount = units.exec(line)
    const name = amount ? line.slice(amount.index+amount[1].length+1) : line
    const index = text.indexOf(name)
    // Recuperar también la ortografía de las palabras que no estaban juntas
    // en el dictado («láminas grandes y tres pequeñas»).
    const literal = index >= 0 ? message.slice(index,index+name.length) : name.split(' ').map(word => {
      const start = text.indexOf(word)
      return start < 0 ? word : message.slice(start,start+word.length)
    }).join(' ')
    return {title:literal[0].toUpperCase()+literal.slice(1),terms:words(name),quantity:amount && valor(amount[1])}
  })
  const terms = lines.flatMap(line => line.terms)
  // Una permutación completa vincula cada estimación del modelo a un
  // encargo dictado sin depender del vocabulario elegido para parafrasearlo.
  const bySource = items.length === lines.length && lines.every((_,i) => items.some(item => item.id === 'e'+(i+1)))
  const mappings = items.map(item => {
    const labels = words(fold(item.title))
    const found = lines.filter(line => line.terms.some(term => labels.includes(term) && terms.indexOf(term) === terms.lastIndexOf(term)))
    return bySource && !found.length ? [lines[Number(item.id.slice(1))-1]] : found
  })
  const linked = new Set(items.flatMap(item => item.dependencies))
  return items.flatMap((item,i) => {
    const matches = mappings[i]
    if (!matches.length || matches.some(line => mappings.some((other,j) => i !== j && other.includes(line)))) return [item]
    if (matches.length > 1 && (linked.has(item.id) || item.dependencies.length || item.quantity !== 1 ||
        matches.some(m => m.quantity || !/^(?:limpiar|comprar|revisar|llamar|recoger|reservar)\b/i.test(m.title)))) return [item]
    return matches.map(({title,quantity},index) => {
      const task = {...item}
      if (bySource && source.knownWindows) task.title = title
      // «Esta semana» es un horizonte, no una orden de fijar cada unidad
      // el mismo día. El flujo aplica después las franjas explícitas.
      if (source.knownWindows) {
        delete task.work_date
        delete task.work_start
        delete task.work_end
        task.preferred_date = null
        task.due_date = null
      }
      if (matches.length > 1) {
        task.id = index ? allocate() : item.id
        task.title = title
        task.estimated_minutes_per_unit = Math.ceil(item.estimated_minutes_per_unit/matches.length)
        task.estimated = true
        task.lista = /\b(?:gatos?|perros?|peces|acuario|pienso)\b/i.test(title) ? 'Mascotas' : null
      } else if (quantity && quantity <= 100) {
        task.title = title
        const total = units.exec(fold(item.title))?.[1] ?? /\((\d+)\)/.exec(item.title)?.[1]
        // El contrato del extractor expresa minutos por unidad. Solo dividir
        // si ha enviado un lote mayor que una sesión junto con su total.
        if (total && item.quantity === 1 && valor(total) > 1 && item.estimated_minutes_per_unit > 180) {
          task.estimated_minutes_per_unit = Math.ceil(item.estimated_minutes_per_unit/valor(total))
        }
        task.quantity = quantity
      }
      return task
    })
  })
}

// Keep an independent account of explicit items before asking a provider.
// Counts of tasks and quantities inside one task are different things.
export function inventory(message) {
  const text = fold(message).replace(/\\(?=[.)]|\r?\n)/g,'')
  const bullets = text.split(/(?:^|\n)[ \t]*[-•*]\s+/).slice(1)
  const numbered = [...text.matchAll(/(?:^|\s)([1-9]\d?)[.)]\s+/g)]
  const listed = bullets.length >= 3 ? bullets : numbered.every((m,i) => +m[1] === i+1) ?
    numbered.map((m,i) => text.slice(m.index+m[0].length,numbered[i+1]?.index).trim()) : []
  const explicit = count.exec(text)
  const total = explicit ? valor(explicit[1]) : 0
  const spoken = text.split(/[:,;.!?\n]+|\s+y\s+(?=\w+(?:ar|er|ir)\b)/)
    .map(s => s.trim().replace(/^(?:y |luego |tambien |despues |tengo que |necesito )+/,''))
    .filter(s => s.search(actions) === 0)
  const voice = listed.length >= 3 ? [] : spokenList(text)
  const entries = listed.length >= 3 ? listed : voice.length ? voice : spoken.length >= 5 ? spoken : []
  const expected = total >= 4 ? total : listed.length >= 3 ? listed.length : 0
  const large = expected >= 7 || entries.length >= 7
  // Only compare an unambiguous total. A dictation reconciling existing
  // pages may describe what is already done as well as what remains.
  const pageCounts = [...text.matchAll(pages)]
  const sketchbook = pageCounts.length === 1 && /\bsketchbook\b/.test(text) &&
    !/\b(?:apuntad[oa]s?|hech[oa]s?|avance|quitado|reorganiza\w*|redistribu\w*)\b/.test(text) &&
    /(?:sketchbook[^.!?\n]{0,55}\bpaginas?|paginas? (?:del? |en el )?sketchbook)\b/.test(text)
    ? valor(pageCounts[0][1]) : null
  const dictated = voice.length > 0
  return {expected,entries,large,complex:large || text.length >= 900,sketchbook,dictated,knownWindows:dictated && knownWindows(text)}
}

// An unmatched source line or a changed unit count blocks signing even if
// the response was valid JSON. Do not silently add inferred tasks.
export function inventoryIssues({expected,entries,sketchbook,dictated}, plan, beforeGrouping) {
  if ((!expected && !entries.length && !sketchbook) || plan.dudas_criticas.length) return []
  const items = [...beforeGrouping,...plan.existingTasks.filter(t => plan.replanTaskIds.includes(t.id))]
  const issues = []
  if (sketchbook && !plan.existingTasks.some(t => t.status === 'pending' && /\bsketchbook\b/i.test(t.title))) {
    const blocks = plan.newItems.filter(t => /\bsketchbook\b/i.test(t.title))
    const totals = blocks.map(t => [...fold(t.title).matchAll(pages)].map(m => valor(m[1])))
    if (!blocks.length || totals.every(counts => counts.length === 1)) {
      const actual = totals.reduce((sum,[n],i) => sum + n * blocks[i].quantity,0)
      if (actual !== sketchbook) issues.push(`Pediste ${sketchbook} páginas de Sketchbook y los bloques suman ${actual}. Revisa el reparto.`)
    }
  }
  if (expected && items.length !== expected) {
    issues.push(`He identificado ${items.length} de las ${expected} tareas indicadas. Revisa la lista antes de volver a prepararla.`)
  }
  const targets = items.map(item => ({item,terms:new Set(words(fold(item.title ?? item.titulo ?? '')))}))
  const matched = new Set()
  const frequencies = new Map()
  const sources = entries.map(line => {
    const quantity = units.exec(line)
    const terms = new Set(words(quantity ? line.replace(quantity[0],quantity[2]) : line))
    for (const term of terms) frequencies.set(term,(frequencies.get(term) ?? 0)+1)
    return {terms,quantity}
  })
  for (const [i,{terms,quantity}] of sources.entries()) {
    const unique = [...terms].filter(term => frequencies.get(term) === 1)
    if (!unique.length && !quantity) continue
    const matches = targets.filter(t => unique.length ? unique.some(term => t.terms.has(term)) :
      [...terms].every(term => t.terms.has(term)))
    if (!matches.length) issues.push('No he podido verificar la tarea '+(i+1)+' de tu lista («'+entries[i].slice(0,90)+'»).')
    else if (dictated && matches.length > 1 && (!quantity || matches.reduce((n,m) => n + m.item.quantity,0) !== valor(quantity[1]))) {
      issues.push('Revisa las posibles repeticiones de «'+entries[i]+'».')
    } else if (matches.length === 1) {
      const {item} = matches[0]
      if (matched.has(item)) issues.push('Hay varios encargos agrupados en «'+item.title+'». Revisa su separación.')
      matched.add(item)
      if (!quantity) continue
      const inTitle = units.exec(fold(item.title ?? item.titulo ?? ''))
      const wanted = valor(quantity[1])
      const actual = (item.quantity ?? 1) * (inTitle ? valor(inTitle[1]) : 1)
      const label = quantity[2].replace('lamina','lámina').replace('pagina','página')
      if (wanted !== actual) issues.push(`En la tarea ${i+1} pediste ${wanted} ${label} y he detectado ${actual}. Confirma la cantidad.`)
    }
  }
  if (dictated && !issues.length && targets.some(t => !sources.some(s => [...s.terms].some(term => t.terms.has(term))))) {
    issues.push('La propuesta incluye un encargo que no he podido vincular al dictado.')
  }
  return issues.slice(0,4)
}
