import { supabase } from '../config/clients.js';
import { reconciliarDesdeGoogle } from './tasksSync.js';
import { cantidades, numero } from './taskProgress.js';
import { leerPaginasGoogle, rutaMovimientoTarea } from './googleTasksAdapter.js';
import { instant, isoEnZona } from './googleCalendarAdapter.js';

const CAL_BASE = 'https://www.googleapis.com/calendar/v3';
const TASKS_BASE = 'https://www.googleapis.com/tasks/v1';

function normalizar(texto) {
  return (texto || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function calendarioMencionado(mensaje, nombres, soloDestino = false) {
  const turnos = String(mensaje ?? '').split(/\r?\n/);
  for (let i = turnos.length - 1; i >= 0; i--) {
    const turno = turnos[i];
    if (i > 0 && !soloDestino) {
      // Una aclaración puede empezar directamente por «Personal, a las 5pm».
      const linea = sinMuletilla(normalizar(turno));
      const posibles = nombres.filter(nombre => {
        const clave = normalizar(nombre);
        return linea.startsWith(clave) && /^(?:$|[,.;!?]|\s+(?:y\s+)?(?:a|de|desde|sobre)\b)/.test(linea.slice(clave.length));
      });
      if (posibles.length) return posibles.sort((a,b) => b.length - a.length)[0];
    }
    const destino = [...turno.matchAll(/\b(?:en|al|a)\s+(?:(?:el|mi|otro)\s+)?calendario\s+(?!que\b|el\b|para\b|hoy\b|mañana\b)(?:«([^»]+)»|"([^"]+)"|([^,.!?]+?)(?=\s+(?:que|el|para|a las|hoy|mañana|al calendario)\b|[,.!?]|$))/giu)]
      .filter(coincidencia => !soloDestino || !/^en\s/i.test(coincidencia[0])).at(-1);
    const nombre = (destino?.[1] ?? destino?.[2] ?? destino?.[3])?.trim();
    if (nombre) return nombre;
    const frase = ' ' + normalizar(turno).replace(/[^\p{L}\p{N}]+/gu,' ').replace(/\b(en|a) (?:el|la|mi) /g,'$1 ').trim() + ' ';
    const preposiciones = soloDestino ? ['a','al'] : ['en','a','al'];
    const directos = nombres.filter(cal => preposiciones.some(prep => frase.includes(` ${prep} ${normalizar(cal)} `)));
    if (directos.length === 1) return directos[0];
    if (directos.length > 1) return '';
  }
  return '';
}

const horasEscritas = ['una','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce'];
const AM_PM = String.raw`[ap]\.?[ \t]*m\.?`;
const complementoHora = String.raw`y[ \t]+(?:media|cuarto)|menos[ \t]+cuarto`;
const sufijoHora = String.raw`(?:${AM_PM}|h(?:oras?)?|${complementoHora})`;
const reloj = String.raw`(?:\d{1,2}(?:[:.]\d{2})?|${horasEscritas.join('|')}|mediodia|medianoche)(?:[ \t]*${sufijoHora})?`;
const rangoHoras = new RegExp(String.raw`(?<![\w:.-])((?:desde|de)[ \t]+(?:las?[ \t]+)?)?(${reloj})[ \t]*(?:\ba\b|\bhasta\b|[-–—])[ \t]*(?:las?[ \t]+)?(${reloj})(?![\w:]|[.-]\d)`);
const horaConPrefijo = new RegExp(String.raw`\b(?:a|sobre|desde)\s+(?:las?\s+)?(${reloj})(?![\w:]|[.-]\d)`, 'g');
const horaConFormato = new RegExp(String.raw`(?<![\w:.-])(\d{1,2}(?:[:.]\d{2}(?:[ \t]*${AM_PM})?|[ \t]*(?:${AM_PM}|h(?:oras?)?)))(?![\w:]|[.-]\d)`, 'g');
const partesHora = new RegExp(String.raw`^(\d{1,2}|${horasEscritas.join('|')})(?:[:.](\d{2}))?(?:[ \t]*(${sufijoHora}))?$`);
const meridianoFinal = new RegExp(String.raw`(${AM_PM})$`);
const respuestaConHora = new RegExp(String.raw`^(?:de\s+(?:las?\s+)?)?${reloj}(?=$|\s|[-–—,.;!?])`);
const horaAislada = new RegExp(String.raw`^(${reloj})[.!?]?$`);
const sinMuletilla = texto => texto.replace(/^(?:(?:pues|vale|ok|mejor)[,\s]+)+/, '');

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

const hhmm = minutos => String(Math.floor(minutos % 1440 / 60)).padStart(2,'0') + ':' + String(minutos % 60).padStart(2,'0');
const meridianoDe = valor => meridianoFinal.exec(valor)?.[1][0];

function horarioEvento(texto, franja) {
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

export function esRespuestaEventoPendiente(mensaje) {
  const texto = sinMuletilla(normalizar(mensaje));
  return /^(?:(?:en|al)(?:\s|$)|(?:a|sobre) las?\s)/.test(texto) || respuestaConHora.test(texto);
}

const preguntaHora = '¿A qué hora exacta quieres que ponga el evento?';
const preguntaCalendario = '¿En qué calendario quieres que lo ponga?';
const preguntaHoraYCalendario = '¿A qué hora exacta y en qué calendario quieres que lo ponga?';

export function esAclaracionCrearEvento(texto) {
  const pregunta = texto?.split(' Calendarios editables: ',1)[0];
  return [preguntaHora,preguntaCalendario,preguntaHoraYCalendario].includes(pregunta);
}

export function borradorEventoNuevo(mensaje, calendarios = []) {
  if (!mensaje) return {pregunta:''};
  if (!calendarios.length) return {pregunta:'No encontré calendarios editables en tu cuenta de Google.'};
  const texto = normalizar(mensaje);
  const franja = [...texto.matchAll(/\b(?:(?:por la|esta|de(?: la)?) (manana|tarde|noche)|a (?:primera|ultima) hora)\b/g)].at(-1);
  const horario = horarioEvento(texto,franja?.[1]);
  const mencionado = calendarioMencionado(mensaje,calendarios);
  const calendario = mencionado ? calendarios.find(nombre => normalizar(nombre) === normalizar(mencionado)) ?? mencionado :
    calendarios.length === 1 ? calendarios[0] : '';
  const faltaHora = horario === null || (Boolean(franja) && !horario);
  const faltaCalendario = !calendario;
  let pregunta = '';
  if (faltaCalendario) {
    pregunta = (faltaHora ? preguntaHoraYCalendario : preguntaCalendario) +
      ' Calendarios editables: ' + calendarios.join(', ') + '.';
  } else if (faltaHora) {
    pregunta = preguntaHora;
  }
  return {pregunta,calendario,horario};
}

const diasSemana = ['domingo','lunes','martes','miercoles','jueves','viernes','sabado'];
const fechaIso = /^\d{4}-\d{2}-\d{2}$/;
const prefijoDestino = /(?:(?:al|para(?: el)?|a(?: el)?|el)\s+(?:(?:dia|este|proximo)\s+)?|(?:este|proximo)\s+)/;
// «Mañana» indica fecha, salvo en franjas como «por la mañana».
const destinoFecha = new RegExp('\\b(?:' + prefijoDestino.source +
  '(\\d{4}-\\d{2}-\\d{2}|' + diasSemana.join('|') + '|\\d{1,2})(?:\\s+que viene)?' +
  '|(?<!\\bla )(pasado manana|manana|hoy))(?=[\\s,.!?]|$)', 'g');
const milisegundosDia = 86400000;

function moverFechaCivil(fecha, dias) {
  return new Date(Date.parse(fecha + 'T00:00:00Z') + dias * milisegundosDia).toISOString().slice(0,10);
}

// Resolve common reads without asking a model to guess dates. Leave other
// date expressions and specific calendar names to the existing selector.
export function consultaAgenda(message, today) {
  const text = normalizar(message).replace(/[¿?¡!.,]/g,'').trim().replace(/^(?:jarvis |por favor )+/,'').replace(/ por favor$/,'');
  const match = /^(?:(?:dime |muestrame |ensename )?que (?:eventos? )?(?:tengo|hay)(?: (hoy|manana|pasado manana|esta semana|la semana que viene))? en (?:mi |el |la )?|(?:dime|muestrame|ensename|consulta|abre|revisa) (?:mi |el |la )?)(?:calendario|agenda)(?: (?:de |para )?(hoy|manana|pasado manana|esta semana|la semana que viene|la proxima semana|los proximos 7 dias))?$/.exec(text);
  if (!match || (match[1] && match[2])) return null;
  const period = match[1] ?? match[2];
  const sunday = (7 - new Date(today).getUTCDay()) % 7;
  const offset = {hoy:0,manana:1,'pasado manana':2}[period];
  let start = 0, end = 6;
  if (offset != null) start = end = offset;
  else if (period === 'esta semana') end = sunday;
  else if (period?.includes('semana')) { start = sunday + 1; end = start + 6; }
  return {name:'consultar_calendario',args:{start_date:moverFechaCivil(today,start),end_date:moverFechaCivil(today,end)}};
}

// El calendario civil de la cita determina la semana, incluso al cruzar el domingo.
function fechaEnSemanaDelEvento(evento, zona, hora, dia, ahora) {
  const inicio = evento.start.date ?? isoEnZona(instant(evento.start.dateTime,zona),zona);
  const origen = inicio.slice(0,10);
  const desdeLunes = fecha => (new Date(fecha).getUTCDay() + 6) % 7;
  const objetivo = (dia + 6) % 7;
  const candidato = moverFechaCivil(origen,objetivo - desdeLunes(origen));
  const hoy = isoEnZona(ahora,zona).slice(0,10);
  const reloj = hora ?? inicio.slice(11,23);
  const quedaTiempoHoy = candidato === hoy && reloj && instant(candidato + 'T' + reloj,zona) > ahora;
  if (candidato !== origen && (candidato > hoy || quedaTiempoHoy)) return candidato;

  const siguiente = moverFechaCivil(hoy,(objetivo - desdeLunes(hoy) + 7) % 7 || 7);
  return siguiente === origen ? moverFechaCivil(siguiente,7) : siguiente;
}

export function pistasEdicionEvento(mensaje, evento, zona = 'Europe/Madrid') {
  const texto = normalizar(mensaje);
  const mencionado = [...texto.matchAll(destinoFecha)].at(-1);
  const palabra = mencionado?.[1] ?? mencionado?.[2] ?? '';
  const despues = mencionado ? texto.slice(mencionado.index + mencionado[0].length) : '';
  const ahora = Date.now();
  const hoy = isoEnZona(ahora).slice(0,10);
  const indiceDia = diasSemana.indexOf(palabra);
  const calificador = indiceDia >= 0 ? /^\s+\d{1,2}(?![\d:])(?:\s+de\s+[a-z]+(?:\s+de\s+\d{4})?)?/.exec(despues)?.[0] : null;
  const tramo = mencionado ? despues.slice(calificador?.length ?? 0) : texto;
  const franja = /\b(?:por la|de la) (manana|tarde|noche)\b/.exec(tramo)?.[1];
  const horario = horarioEvento(tramo,franja);
  let fecha;
  if (fechaIso.test(palabra)) fecha = palabra;
  else if (indiceDia >= 0 && !calificador) {
    const proximo = /\b(?:proximo|que viene)\b/.test(mencionado[0]);
    if (evento && !proximo && !/\beste\b/.test(mencionado[0])) {
      fecha = fechaEnSemanaDelEvento(evento,zona,horario?.inicio,indiceDia,ahora);
    } else {
      const diferencia = (indiceDia - new Date(hoy).getUTCDay() + 7) % 7;
      fecha = moverFechaCivil(hoy,diferencia || (proximo ? 7 : 0));
    }
  } else if (['hoy','manana','pasado manana'].includes(palabra)) {
    fecha = moverFechaCivil(hoy,['hoy','manana','pasado manana'].indexOf(palabra));
  }
  const rangoConfirmado = rangoHoras.test(tramo);
  return {fecha,mencionaFecha:Boolean(mencionado),hora:horario?.inicio,
    fin:rangoConfirmado ? horario?.fin : null,diaSiguiente:rangoConfirmado && horario?.terminaAlDiaSiguiente};
}

function franjaEvento({start,end}, zona) {
  if (start?.date) return `${start.date} (todo el día)`;
  if (!start?.dateTime || !end?.dateTime) return '';
  const inicio = isoEnZona(instant(start.dateTime,zona),zona);
  const fin = isoEnZona(instant(end.dateTime,zona),zona);
  return `${inicio.slice(0,10)} de ${inicio.slice(11,16)} a ${fin.slice(11,16)}` +
    (inicio.slice(0,10) === fin.slice(0,10) ? '' : ` del ${fin.slice(0,10)}`);
}

function nuevosHorariosEvento(evento, args, zona, pistas) {
  const inicioModelo = String(args.start_time ?? '');
  const fechaModelo = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(inicioModelo)?.[1];
  const horaModelo = /^(?:\d{4}-\d{2}-\d{2}T)?(\d{2}:\d{2}(?::\d{2})?)/.exec(inicioModelo)?.[1];
  const fecha = pistas.fecha || (pistas.mencionaFecha || !pistas.hora ? fechaModelo : null);
  const hora = pistas.hora || (!pistas.mencionaFecha ? horaModelo : null);
  const finPedido = pistas.fin ?? (!pistas.mencionaFecha && !pistas.hora ? args.end_time : null);
  if ((pistas.mencionaFecha && !fecha) || (inicioModelo && !fecha && !hora)) throw new RangeError('Fecha u hora de destino inválida');
  if (fecha && moverFechaCivil(fecha,0) !== fecha) throw new RangeError('Fecha de destino inválida');
  if (!fecha && !hora && !finPedido) return {};
  const fechaFin = dia => pistas.diaSiguiente ? moverFechaCivil(dia,1) : dia;
  if (evento.start?.date && !hora) {
    const dias = (Date.parse(evento.end.date) - Date.parse(evento.start.date)) / milisegundosDia;
    return {start:{date:fecha},end:{date:moverFechaCivil(fecha,dias)}};
  }
  const anterior = instant(evento.start?.dateTime ?? evento.start?.date,zona);
  const inicioLocal = isoEnZona(anterior,zona);
  const dia = fecha ?? inicioLocal.slice(0,10);
  const inicio = instant(`${dia}T${hora ?? inicioLocal.slice(11,23)}`,zona);
  if (evento.start.date && !finPedido) throw new RangeError('Un evento de día completo necesita una franja nueva');
  const fin = finPedido ? instant(String(finPedido).includes('T') ? finPedido : `${fechaFin(dia)}T${finPedido}`,zona) :
    inicio + (instant(evento.end?.dateTime,evento.end?.timeZone ?? zona) - anterior);
  if (fin <= inicio) throw new RangeError('La hora de fin debe ser posterior al inicio');
  return {start:{dateTime:isoEnZona(inicio,zona),timeZone:zona},end:{dateTime:isoEnZona(fin,zona),timeZone:zona}};
}

const palabrasTituloEvento = new Set(['a','al','con','de','del','el','en','la','las','los','mi','mis','para','por','un','una','y']);
const claveEvento = titulo => normalizar(titulo).replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const palabrasEvento = titulo => [...new Set(claveEvento(titulo).split(/\s+/).filter(p => p && !palabrasTituloEvento.has(p)))];

// Inserción, borrado o sustitución. Solo se exploran ramas de hasta dos ediciones.
function distanciaAcotada(a,b,limite) {
  if (Math.abs(a.length - b.length) > limite) return Infinity;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length || i === b.length) return Math.abs(a.length - b.length);
  if (!limite) return Infinity;
  return 1 + Math.min(
    distanciaAcotada(a.slice(i+1),b.slice(i+1),limite-1),
    distanciaAcotada(a.slice(i+1),b.slice(i),limite-1),
    distanciaAcotada(a.slice(i),b.slice(i+1),limite-1));
}

function costePalabra(a,b) {
  if (a === b) return 0;
  if (/\d/.test(a+b)) return Infinity;
  const [corta,larga] = a.length <= b.length ? [a,b] : [b,a];
  if (corta.length >= 3 && (larga === corta+'s' || larga === corta+'es' ||
      (corta.endsWith('z') && larga === corta.slice(0,-1)+'ces'))) return 1;
  const limite = corta.length >= 6 ? 2 : corta.length >= 4 ? 1 : 0;
  const distancia = distanciaAcotada(a,b,limite);
  if (Number.isFinite(distancia)) return distancia;
  // «Entreno» / «entrenamiento», «programar» / «programación».
  const sufijo = /(?:amientos?|imientos?|aciones|acion|ar|er|ir|[oa]s?)$/;
  const raiz = a.replace(sufijo,'');
  return raiz.length >= 5 && raiz === b.replace(sufijo,'') ? 2 : Infinity;
}

function costeTituloEvento(titulo, palabras, candidato) {
  if (claveEvento(candidato) === titulo) return 0;
  const disponibles = new Set(palabrasEvento(candidato));
  if (disponibles.size < palabras.length) return Infinity;
  // Reserva las coincidencias exactas antes de asignar una palabra a cada variante.
  const restantes = palabras.filter(palabra => !disponibles.delete(palabra));
  let coste = 0;
  for (const palabra of restantes) {
    let mejor, minimo = Infinity;
    for (const opcion of disponibles) {
      const distancia = costePalabra(palabra,opcion);
      if (distancia < minimo) { mejor = opcion; minimo = distancia; }
    }
    if (!mejor) return Infinity;
    disponibles.delete(mejor);
    coste += minimo;
  }
  // A igual distancia, prioriza el mismo conjunto de palabras sobre un título más amplio.
  return coste + (disponibles.size ? 0.5 : 0.25);
}

function reciboCreacionEvento(evento, calendario) {
  return `Evento "${evento.summary}" creado en el calendario "${calendario}" el ${franjaEvento(evento,'Europe/Madrid')}.`;
}

function aclararEvento(coincidencias, verbo) {
  const opciones = coincidencias.map(({evento,calendario,zona}) =>
    `• ${evento.summary} · ${franjaEvento(evento,zona)} · ${calendario.summaryOverride || calendario.summary}`);
  return {ok:false,requiere_confirmacion:true,error:`Encontré varios eventos que coinciden. ¿Cuál quieres ${verbo}? Indica su fecha y calendario.\n\n` + opciones.join('\n')};
}

function limpiarTituloBusqueda(texto) {
  return normalizar(
    String(texto || '')
      .replace(/\[(?:pendiente|hecha)\]/gi, ' ')
      .replace(/\(fecha:[^)]*\)/gi, ' ')
      .replace(/\[detalles:[^\]]*\]/gi, ' ')
      .replace(/^↳\s*\(subtarea\)\s*/i, ' ')
      .replace(/\s+/g, ' ')
  );
}

const cantidadTareas = new RegExp('\\b' + numero + '\\s+(?:tareas?|subtareas?|pendientes?|atrasad[ao]s?)\\b');
const verboBorrar = '\\b(?:borr(?:a|ar|ame|es)|elimin(?:a|ar|ame|es)|quit(?:a|ar|ame|es)(?=\\b.*\\bde(?:l| la| mi) (?:lista|calendario)\\b)|suprim(?:e|ir|eme|as))\\b';
const peticionBorrado = new RegExp(verboBorrar);
const cantidadTrasVerbo = new RegExp(verboBorrar + '\\s+(?:(?:las?|los?)\\s+)?' + numero + '\\b');

async function borrarTareasFiltradas(args, mensaje, listas, leerTareas, borrar, ejecutarEnLotes, userId, exacta) {
  const texto = normalizar(mensaje);
  const ordenBreve = exacta && /^(?:borra|elimina|suprime)(?:la|lo)$/.test(texto);
  if ((!ordenBreve && !peticionBorrado.test(texto)) || /\bno\s+(?:me\s+)?(?:borr|elimin|quit|suprim)\p{L}*\b/u.test(texto)) {
    return {ok:false, error:'Indica explícitamente qué tareas quieres borrar.'};
  }
  const explicitCount = (cantidadTareas.exec(texto) ?? cantidadTrasVerbo.exec(texto))?.[1];
  // The model's count cannot authorize a larger deletion than the current message.
  const todas = /\btod[ao]s? (?:las |los |mis )?(?:tareas|subtareas|pendientes|atrasad[ao]s)\b/.test(texto);
  const cantidad = explicitCount != null ? cantidades.get(explicitCount) ?? Number(explicitCount) : todas ? null : 1;
  const listaPedida = normalizar(args.lista || args.category);
  const listasExactas = listas.filter(lista => listaPedida && normalizar(lista.title) === listaPedida);
  if (exacta && listaPedida && listasExactas.length !== 1) return {ok:false,error:'¿Puedes confirmar la lista de la tarea?'};
  const titulo = limpiarTituloBusqueda(args.query || args.title || args.titulo);
  const filtros = [titulo, listasExactas.length ? '' : listaPedida].filter(value => /[\p{L}\p{N}]/u.test(value));
  if (!filtros.length) return {ok:false, error:'Indica el título o las palabras del título de las tareas que quieres borrar.'};

  const atrasadas = args.solo_atrasadas === true || /\b(?:atrasad|vencid)[ao]s?\b/.test(texto);
  const pendientes = atrasadas || /\bpendientes?\b/.test(texto);
  const estado = !pendientes && args.estado === 'completed' ? 'completed' : 'needsAction';
  const fecha = args.due_date ? String(args.due_date).slice(0, 10) : null;
  const hoy = new Date().toLocaleDateString('sv-SE', {timeZone:'Europe/Madrid'});
  const catalogo = (await ejecutarEnLotes(listasExactas.length ? listasExactas : listas, async lista => {
    const tareas = await leerTareas(lista.id);
    return tareas.filter(t => !t.deleted && t.id).map(t => ({t, lista}));
  })).flat();
  const coincidencias = catalogo.filter(({t}) => {
    const dia = t.due?.slice(0, 10);
    if (t.status !== estado || (fecha && dia !== fecha) || (atrasadas && (!dia || dia >= hoy))) return false;
    return exacta ? normalizar(t.title) === normalizar(args.query) : filtros.every(f => limpiarTituloBusqueda(t.title).includes(f));
  });
  if (exacta && coincidencias.length !== 1) {
    const problema = coincidencias.length ? 'Hay varias tareas' : 'No encontré una tarea';
    return {ok:false,error:problema + ' con el título «' + args.query + '». ¿Puedes confirmar el título y la lista?'};
  }
  if (!coincidencias.length) return {ok:false, error:'No encontré tareas que coincidan con el título y los filtros indicados.'};

  const describir = ({t, lista}) => '[' + lista.title + '] ' + t.title;
  const sinCantidadClara = explicitCount == null && !todas &&
    (args.cantidad > 1 || /\b(?:tareas|subtareas)\b/.test(texto));
  if (sinCantidadClara || (cantidad !== null && coincidencias.length !== cantidad)) {
    const diferencia = sinCantidadClara ? 'Encontré ' + coincidencias.length + ' coincidencias.' :
      'Pediste borrar ' + cantidad + ' y encontré ' + coincidencias.length + ' coincidencias.';
    return {ok:false, requiere_confirmacion:true, mensaje:diferencia + ' No se ha borrado nada.\n\n' +
      coincidencias.map(t => '• ' + describir(t)).join('\n') +
      '\n\nPara confirmar el borrado de todas las coincidencias, vuelve a pedirlo indicando ' +
      coincidencias.length + ' y los mismos filtros, o indica los títulos exactos que quieres borrar.'};
  }

  const clave = (lista, id) => JSON.stringify([lista.id,id]);
  const seleccionadas = new Set(coincidencias.map(({t,lista}) => clave(lista,t.id)));
  const conSubtareas = new Set();
  for (const {t,lista} of catalogo) {
    if (!t.parent || !seleccionadas.has(clave(lista,t.parent))) continue;
    if (!seleccionadas.has(clave(lista,t.id))) {
      return {ok:false,error:'Hay subtareas fuera del filtro bajo una tarea seleccionada. Indica también qué subtareas quieres borrar.'};
    }
    conSubtareas.add(clave(lista,t.parent));
  }
  const sinSubtareas = ({t,lista}) => !conSubtareas.has(clave(lista,t.id));
  const tareas_borradas = [];
  for (const grupo of [coincidencias.filter(sinSubtareas), coincidencias.filter(t => !sinSubtareas(t))]) {
    tareas_borradas.push(...await ejecutarEnLotes(grupo, async ({t,lista}) => {
      const recibo = {google_task_id:t.id,tarea:t.title,lista:lista.title,fecha:t.due?.slice(0, 10) ?? null};
      try {
        await borrar(lista.id, t.id);
        return {...recibo,ok:true};
      } catch {
        return {...recibo,ok:false};
      }
    }));
  }
  const eliminadas = tareas_borradas.filter(t => t.ok);
  const fallidas = tareas_borradas.filter(t => !t.ok);
  let respuesta = eliminadas.length ? 'Tareas eliminadas de Google Tasks\n' +
    eliminadas.map(t => '• [' + t.lista + '] ' + t.tarea).join('\n') : 'No se pudo confirmar ningún borrado.';
  if (fallidas.length) respuesta += '\n\nBorrados sin confirmar\n' +
    fallidas.map(t => '• [' + t.lista + '] ' + t.tarea).join('\n');
  if (userId && eliminadas.length) {
    try {
      await reconciliarDesdeGoogle(supabase,userId,{complete:false,
        tasks:eliminadas.map(t => ({id:t.google_task_id,deleted:true}))});
    } catch {
      respuesta += '\n\nLos borrados de Google quedan pendientes de reconciliar con Supabase.';
    }
  }
  return {ok:eliminadas.length > 0,mensaje:respuesta,tareas_borradas};
}

function formatearFechaConDia(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return isoDate || null;
  const [y, m, d] = isoDate.substring(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dia = dt.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', weekday: 'short' }).replace('.', '');
  return `${isoDate.substring(0, 10)} (${dia})`;
}

// Renueva el access_token de Google automáticamente usando el refresh_token guardado
async function renovarTokenGoogleSilencioso(userId, refreshTokenDirecto) {
  try {
    let refreshToken = refreshTokenDirecto;

    if (!refreshToken && userId) {
      const { data } = await supabase
        .from('user_google_tokens')
        .select('refresh_token')
        .eq('user_id', userId)
        .single();
      if (data?.refresh_token) refreshToken = data.refresh_token;
    }

    if (!refreshToken || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return null;
    }

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID.trim(),
        client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
        refresh_token: refreshToken.trim(),
        grant_type: 'refresh_token'
      })
    });

    const data = await res.json();
    if (res.ok && data.access_token) {
      console.log('🔄 Token de Google renovado automáticamente en segundo plano.');
      return data.access_token;
    }
    return null;
  } catch (e) {
    console.error('Error renovando token de Google:', e.message);
    return null;
  }
}

export async function ejecutarAccionGoogle(accion, args, googleTokenInicial, userId = null, googleRefreshToken = null, contexto = {}) {
  let activeToken = googleTokenInicial;
  let tokenRenovadoEnEstaLlamada = null;

  if (!activeToken) {
    activeToken = await renovarTokenGoogleSilencioso(userId, googleRefreshToken);
    tokenRenovadoEnEstaLlamada = activeToken;
  }

  if (!activeToken) {
    return {
      ok: false,
      error: 'Falta vincular el token de Google. Pulsa el botón de Cerrar sesión (arriba a la derecha) y vuelve a entrar con Google.'
    };
  }

  async function gFetch(url, {noRetry, ...options} = {}, intento = 0) {
    let res = await fetch(url, {
      signal:contexto.signal,
      ...options,
      headers: {
        'Authorization': `Bearer ${activeToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });

    if (res.status === 401) {
      const nuevo = await renovarTokenGoogleSilencioso(userId, googleRefreshToken);
      if (nuevo) {
        activeToken = nuevo;
        tokenRenovadoEnEstaLlamada = nuevo;
        res = await fetch(url, {
          signal:contexto.signal,
          ...options,
          headers: {
            'Authorization': `Bearer ${activeToken}`,
            'Content-Type': 'application/json',
            ...(options.headers || {})
          }
        });
      } else {
        throw new Error('GOOGLE_TOKEN_EXPIRED');
      }
    }

    if ((res.status === 429 || (!noRetry && [500, 502, 503].includes(res.status))) && intento < 3) {
      await new Promise(r => setTimeout(r, 400 * Math.pow(2, intento)));
      return gFetch(url, {...options,noRetry}, intento + 1);
    }

    if (res.status === 204) return {};
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error?.message || `Error Google API (${res.status})`), {
        status:res.status, reason:data.error?.errors?.[0]?.reason
      });
    }
    return data;
  }

  async function ejecutarEnLotes(items, fn, concurrencia = 5, pausaMs = 150) {
    const resultados = [];
    for (let i = 0; i < items.length; i += concurrencia) {
      const bloque = items.slice(i, i + concurrencia);
      const resBloque = await Promise.all(bloque.map(fn));
      resultados.push(...resBloque);
      if (i + concurrencia < items.length && pausaMs > 0) {
        await new Promise(r => setTimeout(r, pausaMs));
      }
    }
    return resultados;
  }

  try {
    const tareasPaginas = (path,options) => leerPaginasGoogle(gFetch,TASKS_BASE + path,{maxResults:'100',...options});
    const rutaTareas = lista => '/lists/' + encodeURIComponent(lista) + '/tasks';
    const calendarioPaginas = (path, options) => leerPaginasGoogle(gFetch,CAL_BASE + path,options);
    const nombreCalendario = cal => cal.summaryOverride || cal.summary;
    const esEditable = cal => ['owner','writer','writerWithoutPrivateAccess'].includes(cal.accessRole) || cal.primary;
    const listarCalendarios = async () => (await calendarioPaginas('/users/me/calendarList',{showHidden:'true'}))
      .filter(cal => !cal.deleted && cal.accessRole !== 'none');

    if (accion === 'listar_listas_tasks' || accion === 'borrar_tarea') {
      const listas = contexto.listas ?? await tareasPaginas('/users/@me/lists');
      if (accion === 'listar_listas_tasks') return {ok:true,listas,_newGoogleAccessToken:tokenRenovadoEnEstaLlamada};
      const resultado = await borrarTareasFiltradas(args,contexto.mensaje,listas,
        lista => tareasPaginas(rutaTareas(lista),{showCompleted:'true',showHidden:'true'}),
        (lista,id) => gFetch(TASKS_BASE + rutaTareas(lista) + '/' + encodeURIComponent(id),{method:'DELETE'}),
        ejecutarEnLotes,userId,contexto.tareaExacta);
      return {...resultado,_newGoogleAccessToken:tokenRenovadoEnEstaLlamada};
    }

    const usaCalendario = /calendario|evento/.test(accion);
    const [listasGoogle, calendariosGoogle] = await Promise.all([
      usaCalendario ? [] : contexto.listas ?? tareasPaginas('/users/@me/lists'),
      usaCalendario || accion === 'leer_tareas' ? contexto.calendarios ?? listarCalendarios() : []
    ]);
    const ambito = accion === 'leer_tareas' || accion === 'consultar_calendario' ? contexto.ambito : null;
    const todasLasListas = ambito ? listasGoogle.filter(lista => ambito.listas.includes(normalizar(lista.title))) : listasGoogle;
    const calendarios = ambito ? calendariosGoogle.filter(cal => ambito.calendarios.includes(normalizar(nombreCalendario(cal)))) : calendariosGoogle;

    const misCalendarios = calendarios.filter(esEditable);
    const nombresEditables = misCalendarios.map(nombreCalendario);
    if (accion === 'listar_calendarios_google') {
      return {ok:true,calendarios,nombresEditables,_newGoogleAccessToken:tokenRenovadoEnEstaLlamada};
    }

    function buscarCalendarioPorNombre(nombreCal) {
      const q = normalizar(nombreCal);
      if (!q) return null;
      const matches = calendarios.filter(c => [c.summaryOverride,c.summary].some(name => name && normalizar(name) === q));
      if (!matches.length && ['principal','primary'].includes(q)) return misCalendarios.find(c => c.primary) ?? null;
      return matches.length === 1 && esEditable(matches[0]) ? matches[0] : null;
    }

    function aclararCalendario(nombre) {
      const motivo = nombre ? `No puedo identificar «${nombre}» como un calendario editable único. ` : '';
      const opciones = nombresEditables.length ? ' Calendarios editables: ' + nombresEditables.join(', ') + '.' : '';
      return {ok:false,requiere_confirmacion:true,error:motivo + '¿Qué calendario quieres usar?' + opciones};
    }

    function destinoPedido(nombre) {
      return calendarioMencionado(contexto.mensaje,nombresEditables) || nombre;
    }

    function buscarListaPorNombre(nombreCategoria) {
      const cat = normalizar(nombreCategoria);
      if (!cat || ['general', 'mis tareas', 'principal', 'default', 'my tasks'].includes(cat)) {
        return todasLasListas[0];
      }
      for (const lista of todasLasListas) {
        const tituloLista = normalizar(lista.title);
        if (tituloLista.includes(cat) || cat.includes(tituloLista)) {
          return lista;
        }
      }
      return null;
    }

    function elegirMejorCoincidencia(candidatos, query, listaPreferidaId = null) {
      if (!query || candidatos.length === 0) return null;
      const ordenar = (arr) => {
        if (!listaPreferidaId) return arr;
        return [...arr].sort((a, b) => (a.listaId === listaPreferidaId ? 0 : 1) - (b.listaId === listaPreferidaId ? 0 : 1));
      };

      const ordenados = ordenar(candidatos);
      const exacto = ordenados.find(x => x.norm === query);
      if (exacto) return exacto;

      const contiene = ordenados.find(x => x.norm.includes(query));
      if (contiene) return contiene;

      const inverso = ordenados.find(x => x.norm.length >= 4 && query.includes(x.norm));
      if (inverso) return inverso;

      const palabrasQ = query.split(/\s+/).filter(w => w.length >= 3);
      if (palabrasQ.length > 0) {
        const porPalabras = ordenados.find(x => palabrasQ.every(w => x.norm.includes(w)));
        if (porPalabras) return porPalabras;
      }
      return null;
    }

    async function buscarTareaPorNombre(nombreBuscado, categoriaPreferida = null) {
      const query = limpiarTituloBusqueda(nombreBuscado);
      if (!query) return null;

      if (contexto.tareaExacta) {
        const listas = categoriaPreferida ? todasLasListas.filter(lista => normalizar(lista.title) === normalizar(categoriaPreferida)) : todasLasListas;
        if (categoriaPreferida && listas.length !== 1) return null;
        const coincidencias = (await Promise.all(listas.map(async lista => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),{showCompleted:'true',showHidden:'true'});
          return tareas.filter(tarea => !tarea.deleted && normalizar(tarea.title) === normalizar(nombreBuscado))
            .map(tarea => ({tarea,listaId:lista.id,listaNombre:lista.title}));
        }))).flat();
        return coincidencias.length === 1 ? coincidencias[0] : null;
      }

      const listaPref = categoriaPreferida ? buscarListaPorNombre(categoriaPreferida) : null;
      const listaPrefId = listaPref ? listaPref.id : null;

      // Fase 1: buscar SOLO entre pendientes (evita que completadas antiguas oculten tareas recurrentes)
      const cargasPendientes = await Promise.all(
        todasLasListas.map(async (lista) => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),{showCompleted:'false'});
          return tareas
            .filter(t => t && t.title && t.title.trim())
            .map(t => ({
              tarea: t,
              listaId: lista.id,
              listaNombre: lista.title,
              norm: normalizar(t.title)
            }));
        })
      );

      const matchPendiente = elegirMejorCoincidencia(cargasPendientes.flat(), query, listaPrefId);
      if (matchPendiente) return matchPendiente;

      // Fase 2: si no hay pendiente, buscar incluyendo completadas (por si pide desmarcar)
      const cargasTodas = await Promise.all(
        todasLasListas.map(async (lista) => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),{showCompleted:'true',showHidden:'true'});
          return tareas
            .filter(t => t && t.title && t.title.trim())
            .map(t => ({
              tarea: t,
              listaId: lista.id,
              listaNombre: lista.title,
              norm: normalizar(t.title)
            }));
        })
      );

      return elegirMejorCoincidencia(cargasTodas.flat(), query, listaPrefId);
    }

    async function buscarEventosEnTodos(nombreBuscado, {fecha, calendario} = {}) {
      const titulo = claveEvento(nombreBuscado);
      const palabras = palabrasEvento(nombreBuscado);
      const exacto = contexto.eventoExacto;
      if (!titulo || (!exacto && !palabras.length)) return [];
      const timeMin = new Date(Date.now() - 180 * 86400000).toISOString();
      const timeMax = new Date(Date.now() + 550 * 86400000).toISOString();
      const origenes = calendario ? misCalendarios.filter(cal => [cal.summary,cal.summaryOverride].some(label =>
        label && claveEvento(label) === claveEvento(calendario))) : misCalendarios;

      const candidatos = new Map();
      let mejorCoste = Infinity;
      async function consultar(q) {
        await Promise.all(origenes.map(async cal => {
          const eventos = await calendarioPaginas(`/calendars/${encodeURIComponent(cal.id)}/events`,
            {timeMin,timeMax,singleEvents:'true',maxResults:'2500',...(q && {q}),
              fields:'nextPageToken,items(id,summary,start,end,status,recurringEventId,etag)'});
          for (const ev of eventos) {
            if (!ev.id || ev.status === 'cancelled') continue;
            if (exacto && normalizar(ev.summary) !== normalizar(nombreBuscado)) continue;
            const coste = costeTituloEvento(titulo,palabras,ev.summary);
            if (!Number.isFinite(coste) || coste > mejorCoste) continue;
            const zona = ev.start?.timeZone || cal.timeZone || 'Europe/Madrid';
            const fechaEvento = ev.start?.date || (ev.start?.dateTime && isoEnZona(instant(ev.start.dateTime,zona),zona).slice(0,10));
            if (fecha && fecha !== fechaEvento) continue;
            if (exacto?.hora && (!ev.start?.dateTime || isoEnZona(instant(ev.start.dateTime,zona),zona).slice(11,16) !== exacto.hora)) continue;
            if (coste < mejorCoste) candidatos.clear();
            mejorCoste = coste;
            candidatos.set(JSON.stringify([cal.id,ev.id]),{evento:ev,calendario:cal,zona});
          }
        }));
      }

      if (exacto) {
        await consultar(nombreBuscado);
        return [...candidatos.values()];
      }
      // Google filtra antes que Node. Un título que falla dos palabras necesita al menos dos ediciones.
      const terminos = [...palabras].sort((a,b) => b.length - a.length).slice(0,2);
      let consultados = 0;
      for (const termino of terminos) {
        await consultar(termino);
        consultados++;
        if (mejorCoste < consultados) break;
      }
      if (mejorCoste >= consultados) await consultar();
      const mejores = [...candidatos.values()];
      if (mejores.length > 1 && contexto.reciboEventoReciente) {
        const recientes = mejores.filter(({evento,calendario}) =>
          (palabras.length > 1 || palabrasEvento(evento.summary).length === 1) &&
          reciboCreacionEvento(evento,nombreCalendario(calendario)) === contexto.reciboEventoReciente);
        if (recientes.length === 1) return recientes;
      }
      return mejores;
    }

    function construirRRULE(tipo, intervalo, diasSemanaStr) {
      const t = (tipo || '').toUpperCase().trim();
      if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(t)) return null;
      const intVal = Number(intervalo) || 1;
      let rrule = `RRULE:FREQ=${t};INTERVAL=${intVal}`;
      if (t === 'WEEKLY' && diasSemanaStr) {
        const mapa = {
          MONDAY: 'MO', TUESDAY: 'TU', WEDNESDAY: 'WE',
          THURSDAY: 'TH', FRIDAY: 'FR', SATURDAY: 'SA', SUNDAY: 'SU'
        };
        const dias = String(diasSemanaStr)
          .split(',')
          .map(d => mapa[d.trim().toUpperCase()])
          .filter(Boolean);
        if (dias.length > 0) rrule += `;BYDAY=${dias.join(',')}`;
      }
      return [rrule];
    }

    function formatearFechaHoraEvento(str, sumarUnaHora = false, refInicio = null) {
      if (!str && refInicio) {
        const d = new Date(new Date(refInicio).getTime() + 3600000);
        return { dateTime: d.toISOString(), timeZone: 'Europe/Madrid' };
      }
      const limpio = String(str).trim();
      if (!limpio.includes('T')) {
        if (sumarUnaHora) {
          const [y, m, d] = limpio.split('-').map(Number);
          const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().substring(0, 10);
          return { date: nextDay };
        }
        return { date: limpio.substring(0, 10) };
      }
      const isoLocal = limpio.length === 16 ? `${limpio}:00` : limpio.replace('Z', '');
      return { dateTime: isoLocal, timeZone: 'Europe/Madrid' };
    }

    async function obtenerEventosTodosLosCalendarios(startStr, endStr) {
      const start = startStr?.slice(0,10) || new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'});
      const end = endStr?.slice(0,10) || moverFechaCivil(start,accion === 'leer_tareas' && !startStr ? 20 : 6);
      // Google timeMax is exclusive. Offset changes at DST boundaries.
      const inicio = new Date(instant(start));
      const limite = new Date(instant(moverFechaCivil(end,1)));

      const resumenCalendarios = Object.create(null);

      await Promise.all(
        calendarios.map(async (cal) => {
          const etiquetaCal = nombreCalendario(cal);
          const range = {timeMin:inicio.toISOString(),timeMax:limite.toISOString(),timeZone:'Europe/Madrid'};
          const path = `/calendars/${encodeURIComponent(cal.id)}/events`;
          let eventos;
          if (cal.accessRole === 'freeBusyReader') {
            const availability = await gFetch(CAL_BASE + '/freeBusy',{method:'POST',body:JSON.stringify({...range,items:[{id:cal.id}]})});
            const busy = availability.calendars?.[cal.id];
            if (busy?.errors?.length || !Array.isArray(busy?.busy)) throw new Error('No se pudo leer la disponibilidad del calendario ' + etiquetaCal);
            eventos = busy.busy.map(({start,end}) => ({summary:'Ocupado',start:{dateTime:start},end:{dateTime:end}}));
          } else {
            eventos = await calendarioPaginas(path,{...range,singleEvents:'true',orderBy:'startTime',
              ...(contexto.soloContexto && {fields:'nextPageToken,items(summary,start,end,status,recurringEventId)'})});
          }

          const lineas = eventos.filter(ev => ev.status !== 'cancelled' && ev.start && ev.end &&
            (!contexto.agendaDirecta || (instant(ev.start.date ?? ev.start.dateTime) < limite &&
              instant(ev.end.date ?? ev.end.dateTime) > inicio))).map(ev => {
            const esTodoElDia = Boolean(ev.start?.date);
            let horario = '';
            if (esTodoElDia) {
              horario = `${formatearFechaConDia(ev.start.date)} (Todo el día)`;
            } else {
              const ini = new Date(ev.start.dateTime);
              const fin = new Date(ev.end.dateTime);
              const fIni = ini.toLocaleString('sv-SE', { timeZone: 'Europe/Madrid' }).substring(0, 16);
              const fDia = formatearFechaConDia(fIni.substring(0, 10));
              const hIni = fIni.substring(11, 16);
              const fFin = fin.toLocaleTimeString('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' });
              horario = `${fDia} ${hIni} a ${fFin}`;
            }
            const recTag = ev.recurringEventId ? ' 🔄(Recurrente)' : '';
            const desc = ev.description && !contexto.agendaDirecta ? ` [Notas: ${ev.description}]` : '';
            return `${ev.summary || 'Sin título'}${recTag} -> ${horario}${desc}`;
          });
          (resumenCalendarios[etiquetaCal] ??= []).push(...lineas);
        })
      );

      return resumenCalendarios;
    }

    // 1. GESTIÓN DE CALENDARIOS
    if (accion === 'crear_calendario') {
      const nuevo = await gFetch(`${CAL_BASE}/calendars`, {
        method: 'POST',
        body: JSON.stringify({
          summary: (args.title || '').trim(),
          description: args.description || '',
          timeZone: 'Europe/Madrid'
        })
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: `Calendario "${nuevo.summary}" creado` };
    }

    if (accion === 'editar_calendario') {
      const cal = buscarCalendarioPorNombre(args.search_title);
      if (!cal) return { ok: false, error: 'Calendario no encontrado' };
      const body = {};
      if (args.new_title) body.summary = args.new_title;
      if (args.description !== undefined) body.description = args.description;
      await gFetch(`${CAL_BASE}/calendars/${encodeURIComponent(cal.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body)
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: 'Calendario actualizado' };
    }

    if (accion === 'borrar_calendario') {
      const cal = buscarCalendarioPorNombre(args.title);
      if (!cal || cal.primary) return { ok: false, error: 'No se encontró o es el calendario principal' };
      await gFetch(`${CAL_BASE}/calendars/${encodeURIComponent(cal.id)}`, {
        method: 'DELETE'
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: 'Calendario eliminado' };
    }

    // 2. EVENTOS DE CALENDARIO
    if (accion === 'crear_evento') {
      const borrador = contexto.borradorEvento ?? borradorEventoNuevo(contexto.mensaje,nombresEditables);
      if (borrador.pregunta) return {ok:false,requiere_confirmacion:true,error:borrador.pregunta};
      const destino = borrador.calendario || args.calendar_name || (misCalendarios.length === 1 ? nombresEditables[0] : null);
      const calDestino = buscarCalendarioPorNombre(destino);
      if (!calDestino) return aclararCalendario(destino);
      const fechaObj = String(args.start_time ?? '').slice(0,10);
      const inicioDia = new Date(fechaObj + 'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaObj) || !Number.isFinite(inicioDia.getTime()) ||
          inicioDia.toISOString().slice(0,10) !== fechaObj) {
        return {ok:false,requiere_confirmacion:true,error:'¿Qué fecha quieres para el evento?'};
      }
      const horario = borrador.horario;
      const diaSiguiente = () => new Date(inicioDia.getTime() + 86400000).toISOString().slice(0,10);
      const inicio = horario ? `${fechaObj}T${horario.inicio}` : args.start_time;
      const fin = horario ? `${horario.terminaAlDiaSiguiente ? diaSiguiente() : fechaObj}T${horario.fin}` : args.end_time;
      const esTodoElDia = !String(inicio).includes('T');

      const startObj = formatearFechaHoraEvento(inicio, false);
      let endObj;
      if (esTodoElDia) {
        endObj = formatearFechaHoraEvento(inicio, true);
      } else if (fin) {
        endObj = formatearFechaHoraEvento(fin, false);
      } else {
        const [hh,mm] = String(inicio).slice(11,16).split(':').map(Number);
        const minutos = hh * 60 + mm + 60;
        endObj = formatearFechaHoraEvento(`${minutos >= 1440 ? diaSiguiente() : fechaObj}T${hhmm(minutos)}`, false);
      }

      const titulo = args.title?.trim() || 'Nuevo evento';
      const mensaje = contexto.mensaje ?? '';
      const esTituloCitado = [`«${titulo}»`,`"${titulo}"`,`'${titulo}'`].some(literal => mensaje.includes(literal));
      const desdeConversacion = !esTituloCitado && /\b(?:he|hemos) quedado\b/i.test(mensaje);
      const payload = {
        summary: desdeConversacion ? titulo.replace(/^(?:(?:he|hemos)\s+)?quedado(?=\s+con\b)/i,'Quedada') : titulo,
        description: args.description || '',
        location: args.location || '',
        start: startObj,
        end: endObj
      };

      const rrule = construirRRULE(args.recurrence_type, args.recurrence_interval, args.days_of_week);
      if (rrule) payload.recurrence = rrule;

      if (args.reminders && String(args.reminders).toLowerCase() !== 'none') {
        const mins = String(args.reminders)
          .split(',')
          .map(m => Number(m.trim()))
          .filter(m => !isNaN(m) && m > 0);
        if (mins.length > 0) {
          payload.reminders = {
            useDefault: false,
            overrides: mins.map(m => ({ method: 'popup', minutes: m }))
          };
        }
      } else if (String(args.reminders).toLowerCase() !== 'none') {
        payload.reminders = {
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: 60 },
            { method: 'popup', minutes: 1440 }
          ]
        };
      }

      // Anti-duplicado real: comprobamos si ya existe un evento equivalente ese día en cualquier calendario
      {
        const minCheck = new Date(inicioDia.getTime() - 12 * 3600 * 1000).toISOString();
        const maxCheck = new Date(inicioDia.getTime() + 36 * 3600 * 1000).toISOString();
        const limpiarTituloEv = (s) => normalizar(s).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        const qNuevo = limpiarTituloEv(payload.summary);
        const palabrasNuevo = qNuevo.split(' ').filter(w => w.length >= 3);

        const existentesPorCal = await Promise.all(
          misCalendarios.map(async (cal) => {
            const eventos = await calendarioPaginas(`/calendars/${encodeURIComponent(cal.id)}/events`,
              {timeMin:minCheck,timeMax:maxCheck,singleEvents:'true'});
            return eventos.map(ev => ({ ev, cal }));
          })
        );

        const duplicado = existentesPorCal.flat().find(({ ev }) => {
          const fechaEv = ev.start?.date || (
            ev.start?.dateTime
              ? new Date(ev.start.dateTime).toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })
              : ''
          );
          if (fechaEv !== fechaObj) return false;
          const qEx = limpiarTituloEv(ev.summary);
          if (!qEx || !qNuevo) return false;
          if (qEx === qNuevo || qEx.includes(qNuevo) || qNuevo.includes(qEx)) return true;
          if (palabrasNuevo.length >= 2) {
            const coincidencias = palabrasNuevo.filter(w => qEx.includes(w));
            if (coincidencias.length >= 2 && (coincidencias.length / palabrasNuevo.length) >= 0.6) {
              return true;
            }
          }
          return false;
        });

        if (duplicado) {
          return {
            ok: false,
            duplicado_evitado: true,
            _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
            error: `Evento duplicado evitado: ya existe "${duplicado.ev.summary}" el ${fechaObj} en "${duplicado.cal.summaryOverride || duplicado.cal.summary}".`
          };
        }
      }

      const recibo = reciboCreacionEvento(payload,nombreCalendario(calDestino));
      await gFetch(`${CAL_BASE}/calendars/${encodeURIComponent(calDestino.id)}/events`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        titulo:payload.summary,
        inicio:startObj.dateTime ?? startObj.date,
        fin:endObj.dateTime ?? endObj.date,
        mensaje: recibo
      };
    }

    if (accion === 'editar_evento') {
      const destino = contexto.editarEvento ? calendarioMencionado(contexto.mensaje,nombresEditables,true) : destinoPedido(args.calendar_name);
      const nuevoCal = destino ? buscarCalendarioPorNombre(destino) : null;
      if (destino && !nuevoCal) return aclararCalendario(destino);
      const coincidencias = await buscarEventosEnTodos(args.search_title,{fecha:args.search_date,calendario:args.search_calendar});
      if (!coincidencias.length) return {ok:false,error:`No encontré un evento que coincida con «${args.search_title || ''}».`};
      if (coincidencias.length > 1) return aclararEvento(coincidencias,'mover');

      let [{evento:ev,calendario:calActual,zona}] = coincidencias;
      const patch = {};

      if (args.new_title) patch.summary = args.new_title;
      if (args.description !== undefined) patch.description = args.description;
      if (args.location !== undefined) patch.location = args.location;

      try {
        Object.assign(patch,nuevosHorariosEvento(ev,args,zona,contexto.editarEvento ? pistasEdicionEvento(contexto.mensaje,ev,zona) : {}));
      } catch (error) {
        if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
        return {ok:false,requiere_confirmacion:true,error:ev.start?.date ?
          'El evento actual dura todo el día. Confirma la nueva fecha o indica la hora de inicio y la de fin.' :
          'No pude determinar un horario válido para el cambio. ¿Puedes confirmar la nueva fecha o la hora?'};
      }

      if (args.reminder_minutes !== undefined) {
        const min = Number(args.reminder_minutes);
        if (!isNaN(min) && min > 0) {
          patch.reminders = {
            useDefault: false,
            overrides: [{ method: 'popup', minutes: min }]
          };
        }
      }

      if (!Object.keys(patch).length && (!nuevoCal || nuevoCal.id === calActual.id)) {
        return {ok:false,requiere_confirmacion:true,error:`¿Qué fecha, hora o calendario quieres para «${ev.summary}»?`};
      }
      let actualizado = ev;
      if (Object.keys(patch).length) {
        try {
          actualizado = await gFetch(`${CAL_BASE}/calendars/${encodeURIComponent(calActual.id)}/events/${encodeURIComponent(ev.id)}`,
            {method:'PATCH',body:JSON.stringify(patch),...(ev.etag && {headers:{'If-Match':ev.etag}})});
        } catch (error) {
          if (error.status !== 412) throw error;
          return {ok:false,error:'El evento cambió mientras lo preparaba. Vuelve a pedir el cambio para usar su horario actual.'};
        }
      }

      if (nuevoCal && nuevoCal.id !== calActual.id) {
        await gFetch(
          `${CAL_BASE}/calendars/${encodeURIComponent(calActual.id)}/events/${encodeURIComponent(ev.id)}/move?destination=${encodeURIComponent(nuevoCal.id)}`,
          {method:'POST',noRetry:true}
        );
        calActual = nuevoCal;
      }

      const resultado = {...ev,...patch,...actualizado};
      const franja = franjaEvento(resultado,zona);
      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        titulo:resultado.summary,
        inicio:resultado.start?.dateTime ?? resultado.start?.date,
        mensaje: `Evento «${resultado.summary}» actualizado${franja ? ` el ${franja}` : ''} en «${nombreCalendario(calActual)}».`
      };
    }

    if (accion === 'borrar_evento') {
      const coincidencias = await buscarEventosEnTodos(args.title,{fecha:args.search_date,calendario:args.search_calendar});
      const [encontrado] = coincidencias;
      if (!encontrado) return {ok:false,error:'No encontré un evento que coincida con «' + (args.title || '') + '». ¿Puedes confirmar el título y la fecha?'};
      const { evento: ev, calendario: cal } = encontrado;
      const mismaSerie = args.delete_series && ev.recurringEventId && coincidencias.every(item =>
        item.calendario.id === cal.id && item.evento.recurringEventId === ev.recurringEventId);
      if (coincidencias.length > 1 && !mismaSerie) return aclararEvento(coincidencias,'borrar');
      const targetId = args.delete_series && ev.recurringEventId ? ev.recurringEventId : ev.id;

      await gFetch(
        `${CAL_BASE}/calendars/${encodeURIComponent(cal.id)}/events/${encodeURIComponent(targetId)}`,
        { method: 'DELETE' }
      );
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: `Evento "${ev.summary}" eliminado` };
    }

    if (accion === 'consultar_calendario') {
      return {
        ok: true,
        ...(contexto.agendaDirecta && {periodo:{desde:args.start_date,hasta:args.end_date}}),
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        calendarios_disponibles: calendarios.map(nombreCalendario),
        calendarios_editables: nombresEditables,
        eventos_por_calendario: await obtenerEventosTodosLosCalendarios(args.start_date, args.end_date)
      };
    }

    // 3. GOOGLE TASKS
    if (accion === 'crear_lista') {
      const nueva = await gFetch(`${TASKS_BASE}/users/@me/lists`, {
        method: 'POST',
        body: JSON.stringify({ title: (args.title || '').trim() })
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: `Lista "${nueva.title}" creada` };
    }

    if (accion === 'editar_lista') {
      const lista = buscarListaPorNombre(args.search_title);
      if (!lista) return { ok: false, error: 'Lista no encontrada' };
      await gFetch(`${TASKS_BASE}/users/@me/lists/${encodeURIComponent(lista.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: (args.new_title || '').trim() })
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: 'Lista actualizada' };
    }

    if (accion === 'borrar_lista') {
      const lista = buscarListaPorNombre(args.title);
      if (!lista) return { ok: false, error: 'Lista no encontrada' };
      await gFetch(`${TASKS_BASE}/users/@me/lists/${encodeURIComponent(lista.id)}`, {
        method: 'DELETE'
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: 'Lista eliminada' };
    }

    if (accion === 'limpiar_completadas') {
      const lista = buscarListaPorNombre(args.category) || todasLasListas[0];
      await gFetch(`${TASKS_BASE}/lists/${encodeURIComponent(lista.id)}/clear`, {
        method: 'POST'
      });
      return { ok: true, _newGoogleAccessToken: tokenRenovadoEnEstaLlamada, mensaje: 'Tareas completadas limpiadas' };
    }

    async function crearSubtareasEnOrden() { return []; }

    if (accion === 'crear_tarea') {
      const tituloLimpio = (args.title || args.titulo || '').toString().trim();
      if (!tituloLimpio) {
        return {
          ok: false,
          error: 'Falta el campo obligatorio "title". No se ha creado la tarea; vuelve a llamar con "title", "category" y "due_date".'
        };
      }

      let listaDestino = todasLasListas[0];
      let parentId = null;

      if (args.category || args.lista) {
        const encontrada = buscarListaPorNombre(args.category || args.lista);
        if (!encontrada) {
          return {
            ok: false,
            error: `No existe la lista "${args.category || args.lista}". Listas disponibles exactas: ${todasLasListas.map(l => l.title).join(', ')}. Vuelve a llamar con el nombre exacto.`
          };
        }
        listaDestino = encontrada;
      }

      const fechaRaw = (args.due_date || args.fecha || '').toString().trim();
      const body = {
        title: tituloLimpio,
        notes: (args.description || args.descripcion || '').toString().trim()
      };
      if (fechaRaw && /^\d{4}-\d{2}-\d{2}/.test(fechaRaw)) {
        body.due = `${fechaRaw.substring(0, 10)}T09:00:00.000Z`;
      }

      const queryParams = parentId ? `?parent=${encodeURIComponent(parentId)}` : '';
      const creada = await gFetch(
        `${TASKS_BASE}/lists/${encodeURIComponent(listaDestino.id)}/tasks${queryParams}`,
        { method: 'POST', body: JSON.stringify(body) }
      );
      const subtareasCreadas = (!parentId && Array.isArray(args.subtasks))
        ? await crearSubtareasEnOrden(listaDestino.id, creada.id, args.subtasks, body.due || null)
        : [];

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        mensaje: `Tarea "${creada.title}" creada en la lista "${listaDestino.title}"`,
        tarea: creada.title,
        lista: listaDestino.title,
        fecha: fechaRaw ? fechaRaw.substring(0, 10) : null,
        detalles_guardados: body.notes,
        id: creada.id,
        subtareas: subtareasCreadas
      };
    }

    if (accion === 'crear_tareas_lote') {
      let listaNuevas = args.tareas;
      if (typeof listaNuevas === 'string') {
        try { listaNuevas = JSON.parse(listaNuevas); } catch (e) { listaNuevas = []; }
      }

      const nombresListas = todasLasListas.map(l => l.title).join(', ');

      if (!Array.isArray(listaNuevas) || listaNuevas.length === 0) {
        return {
          ok: false,
          error: `El parámetro "tareas" debe ser un array con al menos 1 objeto { title, category, due_date }. Listas disponibles: ${nombresListas}.`
        };
      }

      const tareasValidadas = [];
      for (const item of listaNuevas) {
        const title = (item?.title || item?.titulo || item?.name || '').toString().trim();
        const category = (item?.category || item?.lista || item?.list || '').toString().trim();
        const dueDate = (item?.due_date || item?.fecha || item?.date || '').toString().trim();
        const description = (item?.description || item?.descripcion || item?.notes || '').toString().trim();
        const subtasks = Array.isArray(item?.subtasks || item?.subtareas) ? (item.subtasks || item.subtareas) : [];

        if (!title) {
          return {
            ok: false,
            error: `Hay un elemento en "tareas" sin "title" válido (recibido: ${JSON.stringify(item)}). No se ha creado ninguna tarea. Vuelve a llamar pasando objetos completos con { "title": "...", "category": "...", "due_date": "YYYY-MM-DD" }.`
          };
        }

        const listaDestino = category ? buscarListaPorNombre(category) : todasLasListas[0];
        if (!listaDestino) {
          return {
            ok: false,
            error: `La lista "${category}" no existe. Listas disponibles exactas: ${nombresListas}. Vuelve a llamar usando uno de esos nombres exactos.`
          };
        }

        tareasValidadas.push({ title, listaDestino, dueDate, description, subtasks });
      }

      const resultados = await Promise.all(
        tareasValidadas.map(async (t) => {
          try {
            const body = {
              title: t.title,
              notes: t.description
            };
            if (t.dueDate && /^\d{4}-\d{2}-\d{2}/.test(t.dueDate)) {
              body.due = `${t.dueDate.substring(0, 10)}T09:00:00.000Z`;
            }

            const creada = await gFetch(
              `${TASKS_BASE}/lists/${encodeURIComponent(t.listaDestino.id)}/tasks`,
              { method: 'POST', body: JSON.stringify(body) }
            );

            const subtareasCreadas = await crearSubtareasEnOrden(t.listaDestino.id, creada.id, t.subtasks, body.due || null);
            return {
              ok: true,
              tarea: creada.title,
              lista: t.listaDestino.title,
              fecha: t.dueDate ? t.dueDate.substring(0, 10) : null,
              subtareas: subtareasCreadas
            };
          } catch (e) {
            return { ok: false, tarea: t.title, error: e.message };
          }
        })
      );

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        tareas_creadas: resultados
      };
    }

    if (accion === 'editar_tarea') {
      const encontrada = await buscarTareaPorNombre(args.search_title, args.category || args.lista || null);
      if (!encontrada) {
        return {
          ok: false,
          error: `No pude identificar una tarea con el título «${args.search_title || ''}». ¿Puedes confirmar el título exacto y la lista?`
        };
      }

      const { tarea: t, listaId, listaNombre } = encontrada;
      const nuevoTitulo = (args.new_title || t.title).replace(/^\[.*?\]\s*/, '');
      const nuevasNotas = args.description !== undefined ? args.description : (t.notes || '');
      const tieneNuevaFecha = Boolean(args.due_date && /^\d{4}-\d{2}-\d{2}/.test(args.due_date));
      const nuevaFechaIso = tieneNuevaFecha ? `${args.due_date.substring(0, 10)}T09:00:00.000Z` : t.due;

      let nuevoEstado = t.status || 'needsAction';
      if (args.completed === true || args.completed === 'true') nuevoEstado = 'completed';
      if (args.completed === false || args.completed === 'false') nuevoEstado = 'needsAction';

      if (args.new_category) {
        const destinos = todasLasListas.filter(lista => normalizar(lista.title) === normalizar(args.new_category));
        if (destinos.length !== 1) return {ok:false,error:'Indica el nombre exacto de una única lista de destino.'};
        const [nuevaLista] = destinos;

        if (nuevaLista.id !== listaId) {
          let movida;
          try {
            movida = await gFetch(TASKS_BASE + rutaMovimientoTarea(listaId,t.id,nuevaLista.id),{method:'POST',noRetry:true});
          } catch (error) {
            if ([400,403,422].includes(error.status) && /recurr|repeat|unsupported|not.?supported|cannot be moved/i.test(error.reason + ' ' + error.message)) {
              return {ok:false,error:'Google no permite mover esta tarea entre listas. La tarea original sigue en «' + listaNombre + '».'};
            }
            if (!error.status || error.status >= 500) return {ok:false,error:'Google no confirmó el movimiento. Revisa las listas antes de reintentar.'};
            throw error;
          }
          const taskId = movida.id ?? t.id;
          let actual = {...t,...movida,id:taskId};
          let mensaje = `Tarea "${actual.title}" movida de "${listaNombre}" a "${nuevaLista.title}"`;
          const cambios = {};
          if (args.new_title) cambios.title = nuevoTitulo;
          if (args.description !== undefined) cambios.notes = nuevasNotas;
          if (tieneNuevaFecha) cambios.due = nuevaFechaIso;
          if (args.completed !== undefined) {
            cambios.status = nuevoEstado;
            if (nuevoEstado === 'needsAction') cambios.completed = null;
          }
          if (Object.keys(cambios).length) {
            try {
              const editada = await gFetch(TASKS_BASE + rutaTareas(nuevaLista.id) + '/' + encodeURIComponent(taskId),
                {method:'PATCH',body:JSON.stringify(cambios)});
              actual = {...actual,...cambios,...editada};
            } catch {
              mensaje += '. Google no confirmó los cambios adicionales.';
            }
          }
          if (userId) {
            try {
              await reconciliarDesdeGoogle(supabase,userId,{complete:false,tasks:[{...actual,lista:nuevaLista.id}]});
            } catch {
              mensaje += '. El cambio en Google queda pendiente de reconciliar con Supabase.';
            }
          }
          return {
            ok: true,
            _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
            tarea: actual.title,
            google_task_id: taskId,
            lista: nuevaLista.title,
            mensaje
          };
        }
      }

      const patch = {
        title: nuevoTitulo,
        notes: nuevasNotas,
        status: nuevoEstado
      };
      if (nuevoEstado === 'needsAction') {
        patch.completed = null;
      }
      if (tieneNuevaFecha) {
        patch.due = nuevaFechaIso;
      }

      await gFetch(`${TASKS_BASE}/lists/${encodeURIComponent(listaId)}/tasks/${encodeURIComponent(t.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      });

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        tarea: nuevoTitulo,
        lista: listaNombre,
        estado: nuevoEstado,
        mensaje: `Tarea "${nuevoTitulo}" actualizada en "${listaNombre}" (${nuevoEstado === 'completed' ? 'completada' : 'pendiente'})`
      };
    }

    if (accion === 'reorganizar_tareas_lote') {
      const listaCambios = Array.isArray(args.cambios) ? args.cambios : [];

      const cargasListas = await Promise.all(
        todasLasListas.map(async (lista) => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),{showCompleted:'false'});
          return tareas.map(t => ({
            tarea: t,
            listaId: lista.id,
            listaNombre: lista.title,
            norm: normalizar(t.title),
            fecha: t.due ? t.due.substring(0, 10) : null
          }));
        })
      );
      const catalogo = cargasListas.flat();

      const usados = new Set();
      const operaciones = listaCambios.map((item) => {
        const q = limpiarTituloBusqueda(item.search_title);
        const fActual = item.current_due_date ? String(item.current_due_date).substring(0, 10) : null;
        const disponibles = catalogo.filter(c => !usados.has(c.tarea.id));

        let match = null;
        if (fActual) {
          match = disponibles.find(c => c.norm === q && c.fecha === fActual) ||
                  disponibles.find(c => (c.norm.includes(q) || q.includes(c.norm)) && c.fecha === fActual);
        }
        if (!match) {
          match = disponibles.find(c => c.norm === q) ||
                  disponibles.find(c => c.norm.includes(q) || (c.norm.length >= 4 && q.includes(c.norm))) ||
                  null;
        }

        if (match) usados.add(match.tarea.id);
        return { item, match };
      });

      const resultados = await Promise.all(
        operaciones.map(async ({ item, match }) => {
          try {
            if (!match) {
              return { tarea: item.search_title, ok: false, error: 'No encontrada (o ya reasignada en este lote)' };
            }

            const tituloFinal = (item.new_title && String(item.new_title).trim())
              ? String(item.new_title).trim()
              : match.tarea.title;
            const nuevaFecha = String(item.due_date).substring(0, 10) + 'T09:00:00.000Z';

            await gFetch(
              TASKS_BASE + '/lists/' + encodeURIComponent(match.listaId) + '/tasks/' + encodeURIComponent(match.tarea.id),
              {
                method: 'PATCH',
                body: JSON.stringify({
                  title: tituloFinal,
                  notes: match.tarea.notes || '',
                  status: match.tarea.status || 'needsAction',
                  due: nuevaFecha
                })
              }
            );

            return {
              ok: true,
              tarea: tituloFinal,
              lista: match.listaNombre,
              fecha_anterior: match.fecha,
              nueva_fecha: String(item.due_date).substring(0, 10)
            };
          } catch (e) {
            return { tarea: item.search_title, ok: false, error: e.message };
          }
        })
      );

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        tareas_reorganizadas: resultados
      };
    }

    if (accion === 'borrar_tareas_lote') {
      const texto = normalizar(contexto.mensaje);
      if (!peticionBorrado.test(texto) || /\bno\s+(?:me\s+)?(?:borr|elimin|quit|suprim)/.test(texto)) {
        return {ok:false,error:'No hay una petición explícita de borrado.'};
      }
      const catGlobal = args.category || args.lista || null;
      const listaGlobal = catGlobal ? buscarListaPorNombre(catGlobal) : null;

      if (catGlobal && !listaGlobal) {
        return {
          ok: false,
          error: 'No existe la lista "' + catGlobal + '". No se ha borrado nada.'
        };
      }

      const listasAConsultar = listaGlobal ? [listaGlobal] : todasLasListas;

      const cargasListas = await Promise.all(
        listasAConsultar.map(async (lista) => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),{showCompleted:'false'});
          return tareas.map(t => ({
            tarea: t,
            listaId: lista.id,
            listaNombre: lista.title,
            norm: normalizar(t.title),
            palabras: ' ' + normalizar(t.title).replace(/[^a-z0-9]+/g, ' ').trim() + ' ',
            fecha: t.due ? t.due.substring(0, 10) : null
          }));
        })
      );
      const catalogo = cargasListas.flat();

      const coincideSeguro = (cand, q) => {
        if (!q) return false;
        const qPalabra = ' ' + q.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
        if (q.length < 4) return cand.palabras.includes(qPalabra);
        return cand.norm.includes(q) || (cand.norm.length >= 4 && q.includes(cand.norm));
      };

      const elegirCoincidenciaUnica = (tituloBuscado, fechaBuscada, catItem, usados) => {
        const q = limpiarTituloBusqueda(tituloBuscado);
        if (!q) return null;
        const f = fechaBuscada ? String(fechaBuscada).substring(0, 10) : null;
        const listaItem = catItem ? buscarListaPorNombre(catItem) : null;

        const disponibles = catalogo.filter(c => {
          if (usados.has(c.tarea.id)) return false;
          if (listaItem && c.listaId !== listaItem.id) return false;
          return true;
        });

        if (f) {
          const exactoFecha = disponibles.find(c => c.norm === q && c.fecha === f);
          if (exactoFecha) return exactoFecha;
          const parcialFecha = disponibles.find(c => coincideSeguro(c, q) && c.fecha === f);
          if (parcialFecha) return parcialFecha;
        }
        const exacto = disponibles.find(c => c.norm === q);
        if (exacto) return exacto;
        return disponibles.find(c => coincideSeguro(c, q)) || null;
      };

      const objetivos = [];
      const usados = new Set();

      const listaPedida = Array.isArray(args.tareas) ? args.tareas : [];
      for (const item of listaPedida) {
        const match = elegirCoincidenciaUnica(
          item?.title || item?.titulo,
          item?.due_date || item?.fecha,
          item?.category || item?.lista || catGlobal,
          usados
        );
        if (match) {
          usados.add(match.tarea.id);
          objetivos.push(match);
        }
      }

      if (objetivos.length === 0) {
        return {
          ok: false,
          error: 'No se encontró ninguna tarea pendiente que coincida para borrar.'
        };
      }

      const idsObjetivo = new Set(objetivos.map(o => o.tarea.id));
      const objetivosFinales = objetivos.filter(o => !o.tarea.parent || !idsObjetivo.has(o.tarea.parent));

      const resultados = await Promise.all(
        objetivosFinales.map(async (obj) => {
          try {
            await gFetch(
              TASKS_BASE + '/lists/' + encodeURIComponent(obj.listaId) + '/tasks/' + encodeURIComponent(obj.tarea.id),
              { method: 'DELETE' }
            );
            return {
              ok: true,
              tarea: obj.tarea.title,
              lista: obj.listaNombre,
              fecha: obj.fecha
            };
          } catch (e) {
            return { ok: false, tarea: obj.tarea.title, error: e.message };
          }
        })
      );

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        tareas_borradas: resultados
      };
    }

    if (accion === 'leer_tareas') {
      const hace48h = Date.now() - 48 * 3600 * 1000;
      const resumenPorCajon = {};
      const opciones = contexto.soloContexto ? {showCompleted:'false',showHidden:'false',fields:'nextPageToken,items(title,status,due)'} :
        {showCompleted:'true',showHidden:'true'};
      await Promise.all(
        todasLasListas.map(async (lista) => {
          const tareas = await tareasPaginas(rutaTareas(lista.id),opciones);
          const tareasLista = tareas.filter(t => {
            if (!t.title || !t.title.trim()) return false;
            if (t.status !== 'completed') return true;
            return t.completed ? new Date(t.completed).getTime() >= hace48h : false;
          });
          resumenPorCajon[lista.title] = tareasLista.map(t => {
            const obj = {
              titulo: t.title,
              estado: t.status === 'completed' ? 'HECHA' : 'PENDIENTE',
              fecha: t.due ? formatearFechaConDia(t.due.substring(0, 10)) : null
            };
            if (t.notes) obj.detalles = t.notes;
            if (t.parent) obj.es_subtarea = true;
            return obj;
          });
        })
      );

      const eventosCalendario = await obtenerEventosTodosLosCalendarios(args.start_date,args.end_date);

      return {
        ok: true,
        _newGoogleAccessToken: tokenRenovadoEnEstaLlamada,
        listas_disponibles: todasLasListas.map(l => l.title),
        calendarios_disponibles: calendarios.map(nombreCalendario),
        tareas: resumenPorCajon,
        eventos: eventosCalendario
      };
    }

    return { ok: false, error: 'Acción no reconocida' };
  } catch (err) {
    console.error(`❌ Error Google API (${accion}):`, err.message);
    return {
      ok: false,
      error: `Error de conexión con Google (${err.message}). Cierra sesión y vuelve a entrar con Google.`
    };
  }
}
