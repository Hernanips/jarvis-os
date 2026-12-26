import {numero, valor} from './taskProgress.js'

const fold = text => text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
const count = new RegExp('\\b'+numero+' (?:tareas|cosas|encargos)(?: nuevas?| distintos?| distintas?)?\\b')
const units = new RegExp('\\b'+numero+' (laminas?|ejercicios?|modelos?|bocetos?|dibujos?|paginas?|temas?|fichas?|tas?)\\b')
const pages = new RegExp('\\b'+numero+' paginas?\\b','g')
const actions = /\b(?:preparar|comprar|estudiar|repasar|leer|hacer|terminar|escribir|llamar|entregar|revisar|limpiar|enviar|recoger|reservar|dibujar)\b/g
const stop = /^(?:del|las|los|con|para|una|unos|unas|por|que|hoy|manana|minutos?|horas?|cada|tengo|luego|tambien|necesito|quiero|primero|despues)$/
const words = text => (text.replace(actions,' ').replace(/\b\d+\s*(?:min(?:utos?)?|h(?:oras?)?)\b/g,' ').match(/[a-z0-9]+/g) ?? [])
  .filter(w => (w.length > 2 || /\d/.test(w)) && !stop.test(w)).map(w => w.replace(/s$/,''))

// Keep an independent account of explicit items before asking a provider.
// Counts of tasks and quantities inside one task are different things.
export function inventory(message) {
  const text = fold(message)
  const bullets = text.split(/(?:^|\n)[ \t]*[-•*]\s+/).slice(1)
  const numbered = [...text.matchAll(/(?:^|\s)([1-9]\d?)[.)]\s+/g)]
  const listed = bullets.length >= 3 ? bullets : numbered.every((m,i) => +m[1] === i+1) ?
    numbered.map((m,i) => text.slice(m.index+m[0].length,numbered[i+1]?.index).trim()) : []
  const explicit = count.exec(text)
  const total = explicit ? valor(explicit[1]) : 0
  const spoken = text.split(/[:,;.!?\n]+|\s+y\s+(?=\w+(?:ar|er|ir)\b)/)
    .map(s => s.trim().replace(/^(?:y |luego |tambien |despues |tengo que |necesito )+/,''))
    .filter(s => s.search(actions) === 0)
  const entries = listed.length >= 3 ? listed : spoken.length >= 5 ? spoken : []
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
    if (!matches.length) issues.push('No he podido verificar la tarea '+(i+1)+' de tu lista.')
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
