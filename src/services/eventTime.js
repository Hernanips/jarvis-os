const horasEscritas = ['una','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce'];
const AM_PM = String.raw`[ap]\.?[ \t]*m\.?`;
const complementoHora = String.raw`y[ \t]+(?:media|cuarto)|menos[ \t]+cuarto`;
const sufijoHora = String.raw`(?:${AM_PM}|h(?:oras?)?|${complementoHora})`;
const reloj = String.raw`(?:\d{1,2}(?:[:.]\d{2})?|${horasEscritas.join('|')}|mediodia|medianoche)(?:[ \t]*${sufijoHora})?`;
export const rangoHoras = new RegExp(String.raw`(?<![\w:.-])((?:desde|de)[ \t]+(?:las?[ \t]+)?)?(${reloj})[ \t]*(?:\ba\b|\bhasta\b|[-–—])[ \t]*(?:las?[ \t]+)?(${reloj})(?![\w:]|[.-]\d)`);
const horaConPrefijo = new RegExp(String.raw`\b(?:a|sobre|desde)\s+(?:las?\s+)?(${reloj})(?![\w:]|[.-]\d)`, 'g');
const horaConFormato = new RegExp(String.raw`(?<![\w:.-])(\d{1,2}(?:[:.]\d{2}(?:[ \t]*${AM_PM})?|[ \t]*(?:${AM_PM}|h(?:oras?)?)))(?![\w:]|[.-]\d)`, 'g');
const partesHora = new RegExp(String.raw`^(\d{1,2}|${horasEscritas.join('|')})(?:[:.](\d{2}))?(?:[ \t]*(${sufijoHora}))?$`);
const meridianoFinal = new RegExp(String.raw`(${AM_PM})$`);
export const respuestaConHora = new RegExp(String.raw`^(?:de\s+(?:las?\s+)?)?${reloj}(?=$|\s|[-–—,.;!?])`);
const horaAislada = new RegExp(String.raw`^(${reloj})[.!?]?$`);
export const sinMuletilla = texto => texto.replace(/^(?:(?:pues|vale|ok|mejor)[,\s]+)+/, '');

function minutosHora(valor, franja, otroMeridiano) {
  if (valor === 'mediodia') return 720;
  if (valor === 'medianoche') return 0;
  const [,hora,minuto,sufijo] = partesHora.exec(valor) ?? [];
  if (!hora) return null;
  let hh = /^\d/.test(hora) ? Number(hora) : horasEscritas.indexOf(hora) + 1;
  const mm = Number(minuto ?? 0);
  const meridiano = /^[ap]/.test(sufijo ?? '') ? sufijo[0] : '';
  if (hh > 23 || mm > 59 || (meridiano && (hh < 1 || hh > 12))) return null;
  if (meridiano) hh = hh % 12 + (meridiano === 'p' ? 12 : 0);
  else if (!sufijo?.startsWith('h') && !(minuto && hora.length === 2) && hh > 0 && hh < 12) {
    if (otroMeridiano === 'p' || (!otroMeridiano && /^(?:tarde|noche)$/.test(franja))) hh += 12;
  }
  const ajuste = /^y\s+media$/.test(sufijo) ? 30 : /^y\s+cuarto$/.test(sufijo) ? 15 : /^menos\s+cuarto$/.test(sufijo) ? -15 : 0;
  return (hh * 60 + mm + ajuste + 1440) % 1440;
}

export const hhmm = minutos => String(Math.floor(minutos % 1440 / 60)).padStart(2,'0') + ':' + String(minutos % 60).padStart(2,'0');
const meridianoDe = valor => meridianoFinal.exec(valor)?.[1][0];

export function horarioEvento(texto, franja) {
  const duracion = /\b(?:durante|dura|durara)\s+(\d{1,2})\s*(h(?:oras?)?|min(?:utos?)?)\b/.exec(texto);
  const minutosDuracion = duracion ? Number(duracion[1]) * (duracion[2].startsWith('h') ? 60 : 1) : 60;
  for (const turno of texto.split(/\r?\n/).reverse()) {
    const linea = sinMuletilla(turno.trim());
    const rango = rangoHoras.exec(linea);
    if (rango && (rango[1] || rango.index === 0 || !/^\d{1,2}$/.test(rango[2]))) {
      const inicio = minutosHora(rango[2],franja,meridianoDe(rango[3]));
      const fin = minutosHora(rango[3],franja,meridianoDe(rango[2]));
      if (inicio == null || fin == null || inicio === fin) return null;
      return {inicio:hhmm(inicio),fin:hhmm(fin),terminaAlDiaSiguiente:fin < inicio};
    }
    const horas = [...linea.matchAll(horaConPrefijo),...linea.matchAll(horaConFormato)]
      // «Voy a una exposición» y «vamos a dos museos» indican cantidades.
      // Una hora escrita con palabras necesita artículo o formato horario.
      .filter(match => !horasEscritas.includes(match[1]) || /\blas?\s/.test(match[0]))
      .filter(match => !/\b(?:durante|dura|durara|unos|unas)\s*$/.test(linea.slice(0,match.index)))
      .sort((a,b) => a.index - b.index);
    const hora = horas[0]?.[1] ?? horaAislada.exec(linea)?.[1];
    if (hora) {
      const inicio = minutosHora(hora,franja);
      if (inicio == null) return null;
      const fin = inicio + (minutosDuracion > 0 && minutosDuracion < 1440 ? minutosDuracion : 60);
      return {inicio:hhmm(inicio),fin:hhmm(fin),terminaAlDiaSiguiente:fin >= 1440};
    }
  }
  return undefined;
}
