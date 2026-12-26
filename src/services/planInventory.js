import {numero, valor} from './taskProgress.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const count = new RegExp('\\b'+numero+' (?:tareas|cosas|encargos)(?: nuevas?| distintos?| distintas?)?\\b')
const units = new RegExp('\\b'+numero+' (laminas?|ejercicios?|modelos?|bocetos?|dibujos?|paginas?|temas?|fichas?|tas?)\\b')
const pages = new RegExp('\\b'+numero+' paginas?\\b','g')
const actions = /\b(?:preparar|comprar|estudiar|repasar|leer|hacer|terminar|escribir|llamar|entregar|revisar|limpiar|enviar|recoger|reservar|dibujar)\b/g
const stop = /^(?:del|las|los|con|para|una|unos|unas|por|que|hoy|manana|minutos?|horas?|cada|tengo|luego|tambien|necesito|quiero|primero|despues)$/
const words = text => (text.replace(/\bportfolio\b/g,'porfolio').replace(actions,' ').replace(/\b\d+\s*(?:min(?:utos?)?|h(?:oras?)?)\b/g,' ').match(/[a-z0-9]+/g) ?? [])
  .filter(w => (w.length > 2 || /\d/.test(w)) && !stop.test(w)).map(w => w.replace(/s$/,''))

// Con una lista numerada y minutos uniformes, cada línea ya es una fuente
// verificable. Si hay fechas, excepciones o ediciones, se usa el extractor.
export function uniformChecklist({mensaje,now,config,listasGoogle}, existingTasks) {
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
  if (count !== lines.length-start || count > 80 || !(minutes > 0 && minutes <= 180) ||
      (match[2] && !(days > 0 && days <= 21))) return null
  const seen = new Set(existingTasks.filter(t => t.status === 'pending').map(t => fold(t.title ?? t.titulo ?? '').replace(/ \(\d+\/\d+\)$/,'')))
  const newItems = []
  for (const [index,line] of lines.slice(start).entries()) {
    const item = /^(\d+)[.)]\s+(.+)$/.exec(line)
    if (!item || Number(item[1]) !== index+1) return null
    const raw = item[2].replace(/\.$/,'')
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
      lista:listasGoogle.find(name => fold(name) === list) ?? null})
  }
  const limits = {...config}
  if (days) {
    const today = new Date(now).toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'})
    const last = new Date(Date.parse(today)+(days-1)*86400000).toISOString().slice(0,10)
    if (!limits.endDate || last < limits.endDate) limits.endDate = last
  }
  return {newItems,config:limits}
}

// Reconoce rectificaciones habladas aun sin puntuación. Solo corrige una
// coincidencia inequívoca, antes de que el planificador expanda las unidades.
const correction = new RegExp('\\b(?:en realidad|perdon|mejor dicho|rectifico)[, ]+(?:los |las )?'+
  '((?:dibujos|paginas|laminas|ejercicios|bocetos|fichas)(?: [a-z]+){0,4}?) son '+numero+'\\b','g')
export function correctQuantities(message,items) {
  const issues = []
  for (const [,subject,value] of fold(message).matchAll(correction)) {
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
    const count = units.exec(fold(item.title))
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

// Cuando el dictado termina en «organízalo» puede no haber comas ni saltos
// de línea. Conserva los objetos de los verbos y las cantidades rectificadas.
function spokenList(text) {
  if (!/\b(?:organizalo|planificalo|distribuyelo|repartelo)\b/.test(text)) return []
  const corrected = new Map([...text.matchAll(correction)].map(([,name,n]) => [name,n]))
  const parts = text.split(/[,;.!?\n]|\b(?:ademas|tambien|bueno|entonces|para el|el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo))\b|\s+y\s+|\s+(?=(?:comprar|limpiar|revisar|preparar|terminar|estudiar|llamar)\b)/)
  const entries = []
  for (const part of parts) {
    const line = part.trim()
    const amount = units.exec(line)
    if (amount) {
      const subject = line.slice(amount.index+amount[1].length+1)
      entries.push((corrected.get(subject) ?? amount[1])+' '+subject)
    } else if (line.search(actions) === 0 && words(line).length) entries.push(line)
  }
  return entries.length >= 4 ? entries : []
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
  const entries = listed.length >= 3 ? listed : spoken.length >= 5 ? spoken : spokenList(text)
  const expected = total >= 4 ? total : listed.length >= 3 ? listed.length : 0
  const large = expected >= 7 || entries.length >= 7
  // Only compare an unambiguous total. A dictation reconciling existing
  // pages may describe what is already done as well as what remains.
  const pageCounts = [...text.matchAll(pages)]
  const sketchbook = pageCounts.length === 1 && /\bsketchbook\b/.test(text) &&
    !/\b(?:apuntad[oa]s?|hech[oa]s?|avance|quitado|reorganiza\w*|redistribu\w*)\b/.test(text) &&
    /(?:sketchbook[^.!?\n]{0,55}\bpaginas?|paginas? (?:del? |en el )?sketchbook)\b/.test(text)
    ? valor(pageCounts[0][1]) : null
  return {expected,entries,large,complex:large || text.length >= 900,sketchbook}
}

// An unmatched source line or a changed unit count blocks signing even if
// the response was valid JSON. Do not silently add inferred tasks.
export function inventoryIssues({expected,entries,sketchbook}, plan, beforeGrouping) {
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
    else if (quantity && matches.length === 1) {
      const {item} = matches[0]
      const inTitle = units.exec(fold(item.title ?? item.titulo ?? ''))
      const wanted = valor(quantity[1])
      const actual = (item.quantity ?? 1) * (inTitle ? valor(inTitle[1]) : 1)
      const label = quantity[2].replace('lamina','lámina').replace('pagina','página')
      if (wanted !== actual) issues.push(`En la tarea ${i+1} pediste ${wanted} ${label} y he detectado ${actual}. Confirma la cantidad.`)
    }
  }
  return issues.slice(0,4)
}
