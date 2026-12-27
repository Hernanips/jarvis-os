// Aritmética de fechas civiles. Convertir a Madrid una vez evita desplazar
// el día de referencia cuando cambia el horario de verano.
const iso = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Madrid'})
const dateLabel = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',day:'numeric',month:'long'})
const dayName = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',weekday:'long'})
export const madridToday = (instant = Date.now()) => iso.format(instant)
export const addDays = (date,n) => new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10)
export const longDate = date => dateLabel.format(Date.parse(date))
const weekday = date => dayName.format(Date.parse(date))
const relative = ['hoy','mañana','pasado mañana']

export function timeContext(today) {
  // La fecha ya se ha calculado en el huso configurado. No aporta información
  // sobre la ubicación física del usuario o de sus citas.
  return 'Fechas de referencia. '+relative.map((name,i) => {
    const date = addDays(today,i)
    return name+' '+weekday(date)+' '+date
  }).join(', ')+'.'
}

export function consistentDates(text,today) {
  // Verificar una afirmación de día, sin corregir menciones independientes
  // como «mañana puedes preparar el examen del jueves».
  const plain = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'')
  const claims = /\b(pasado manana|manana|hoy)[, (]+(?:(?:que )?(?:es|sera|cae|es el|toca)\s+)?(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/g
  for (const [,ref,day] of plain(text).replace(/[*_]/g,'').matchAll(claims)) {
    const offset = relative.findIndex(label => plain(label) === ref)
    if (plain(weekday(addDays(today,offset))) !== day) return false
  }
  return true
}
