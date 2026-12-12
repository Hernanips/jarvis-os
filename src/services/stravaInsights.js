import { esPreguntaAbierta } from './conversation.js';

const madrid = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' });
const decimal = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const fold = text => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const meses = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const mesMencionado = new RegExp('\\b(' + meses.join('|') + ')(?:\\s+(?:de\\s+)?(\\d{4}))?\\b');
const diaIso = date => date.toISOString().slice(0,10);
const unDia = 86400000;
const tiposGimnasio = new Set(['WeightTraining','Crossfit','Yoga','Pilates','HighIntensityIntervalTraining','Elliptical','StairStepper']);
const gruposMusculares = {
  brazo:/\b(?:braz|bicep|tricep)/, biceps:/\bbicep/, triceps:/\btricep/,
  pecho:/\b(?:pech|pectoral|empuje)/, espalda:/\b(?:espald|dorsal|tiron)/,
  pierna:/\b(?:piern|cuadricep|femoral|isquio|glute|gemel)/, hombro:/\b(?:hombr|deltoid)/,
  abdominal:/\b(?:abdominal|abdomen|core)/, core:/\b(?:abdominal|abdomen|core)/,
  empuje:/\b(?:empuje|push)\b/, tiron:/\b(?:tiron|pull)\b/,
};

export const contextoChatStrava = 'Jarvis integra Strava mediante su consulta deportiva independiente. ' +
  'Si una consulta deportiva no llegó a esa ruta, pide que concrete el deporte, periodo o actividad. ' +
  'Reconoce la integración y evita afirmar que no existe o que no tienes acceso a ella. Los eventos de Calendar son agenda, no entrenamientos registrados.';

export function deporteStrava(type = '') {
  if (/ride|cycling|bike/i.test(type)) return 'Ride';
  if (/run/i.test(type)) return 'Run';
  if (type === 'Workout') return 'WeightTraining';
  return type;
}

export const esSesionGimnasio = row => tiposGimnasio.has(deporteStrava(row.sport_type || row.type));
const sinMetricasDeRecorrido = row => row.distance === 0 || esSesionGimnasio(row);

export function coincideNombreStrava(name, {titulo, grupo_muscular}) {
  const normalizado = fold(name || '');
  return (!titulo || normalizado.includes(fold(titulo))) &&
    (!grupo_muscular || gruposMusculares[grupo_muscular]?.test(normalizado));
}

export function detectarConsultaStrava(message, now = new Date()) {
  if (typeof message !== 'string' || esPreguntaAbierta(message)) return null;
  const text = fold(message).trim().replace(/^[¿¡]+/, '').replace(/^(?:jarvis[ ,]+)?(?:por favor[ ,]+)?/, '');
  if (/^(?:planifi\w*|programa\w*|agend\w*|crea\w*|organiza\w*|anota\w*|registra\w*|borra\w*|tacha\w*|mueve\w*)\b/.test(text) ||
      /\b(?:entren\w*|salidas?) (?:programad\w*|previst\w*|de manana|del calendario)\b|\bque (?:tengo|voy a) entrenar\b/.test(text) ||
      /\bproxim[oa]s? (?:entren\w*|salidas?|carreras?)\b/.test(text) ||
      /\b(?:que|cual(?:es)?)\s+(?:entren\w*|salidas?)\s+(?:tengo|hay|voy a hacer)\s+(?:hoy|manana|esta semana|la proxima semana)\b/.test(text)) return null;
  const periodo = periodoStrava(text,now);
  const pregunta = /\b(?:que|cual(?:es)?|cuando|como|analiza\w*|compar\w*|revisa\w*|resume\w*|dime|ensena\w*|muestra\w*|lista\w*|enumera\w*|cuant[oa]s?|historial|rendimiento)\b/;
  const contextoEntreno = /\b(?:entren\w*|sesion(?:es)?|rutinas?|dias?|ejercicios?)\b/.test(text);
  const consultaPasada = contextoEntreno || Boolean(periodo) || /\b(?:hice|he hecho|ultim[oa]s?|historial)\b/.test(text);
  const fuerza = /\b(?:gimnasio|gym|pesas|musculacion)\b/.test(text) || (consultaPasada && /\bfuerza\b/.test(text));
  const gimnasio = fuerza || /\b(?:crossfit|yoga|pilates|hiit)\b/.test(text);
  const grupo = /\b(brazo|biceps|triceps|pecho|pierna|espalda|hombro|abdominal|core|empuje|tiron)(?:s|es)?\b/.exec(text)?.[1];
  const grupoMuscular = consultaPasada && Boolean(grupo);
  const ultima = /\bultim[oa]\s+(?:salida|rodaje|entren\w*|carrera|actividad)\b/.test(text) ||
    ((gimnasio || grupoMuscular) && /\b(?:ultima (?:sesion|rutina)|ultimo dia)\b/.test(text));
  const otroDominio = /\b(?:comidas?|nutricion|peso|gastos?|trabajos?|tareas?|clases?|academico|proyecto|upv|facturas?|estudio)\b/.test(text);
  const dominio = gimnasio || grupoMuscular || /\b(?:strava|entren\w*|rodajes?|ciclismo|bicis?|bicicletas?|mtb|btt|running|correr|corr(?:i|iendo|ido)|carreras?|sesiones deportivas)\b/.test(text) ||
    (!otroDominio && /\b(?:pulso|pulsaciones|frecuencia cardiaca|parciales|vueltas|ritmo|velocidad|desnivel|mis? salidas?)\b/.test(text));
  const valorDeTiempo = /\b(?:mas tiempo|mayor duracion|mas duracion|que mas duro|mas duraron?|mas largo en tiempo)\b/.test(text);
  const tendencia = /\b(?:evolucion|progreso|ritmo ultimamente|velocidad ultimamente|he mejorado|mejorando)\b/.test(text) ||
    (/\b(?:ultimamente|estoy yendo|estoy corriendo|voy|he ido|mis ultimas)\b/.test(text) &&
      /\b(?:mas rapid[oa]|mas lent[oa]|ritmo|velocidad|desnivel|pulso)\b/.test(text));
  const record = /\b(?:mayor desnivel|mas desnivel|mas subida)\b/.test(text) ? 'total_elevation_gain' :
    /\b(?:mayor velocidad maxima|mayor pico|pico mas alto)\b/.test(text) ? 'max_speed' :
      valorDeTiempo ? (/en movimiento/.test(text) ? 'moving_time' : 'elapsed_time') :
        /\b(?:mas larg[oa]|mayor distancia|mas kilometros|mas km)\b/.test(text) ? 'distance' :
          /\b(?:mas rapid[oa]|mejor ritmo|mayor velocidad media)\b/.test(text) ? 'average_speed' : null;
  const pulso = /\b(?:pulso|pulsaciones|frecuencia cardiaca|ppm)\b/.test(text);
  const resumenPeriodo = periodo && !otroDominio && /^(?:resumen|balance|como voy|como me fue)\b/.test(text);
  if (!(ultima || resumenPeriodo || (dominio && (pregunta.test(text) || periodo || tendencia || record || pulso)))) return null;
  const valoracion = /\b(?:que tal|como (?:voy|fue|estuvo)|analiza\w*|compar\w*)\b/.test(text);
  const sport_filter = /\bcrossfit\b/.test(text) ? 'Crossfit' : /\byoga\b/.test(text) ? 'Yoga' :
    /\bpilates\b/.test(text) ? 'Pilates' : /\bhiit\b/.test(text) ? 'HighIntensityIntervalTraining' : fuerza ? 'WeightTraining' :
      /\b(?:bicis?|bicicletas?|ciclismo|mtb|btt)\b/.test(text) ? 'Ride' :
        /\b(?:correr|corr(?:i|iendo)|carreras?|running|maraton|5k|10k)\b/.test(text) ? 'Run' :
          grupoMuscular ? 'WeightTraining' : null;
  const title = message.match(/«([^»]+)»|"([^"]+)"/);
  const titulo = title?.[1] ?? title?.[2] ?? message.match(/\b(?:llamad[oa]|titulad[oa])\s+([^?!]+)[?!]*$/iu)?.[1]?.trim();
  const detail = /\b(?:parciales|vueltas|laps|splits|descripcion|notas|ejercicios?)\b/.test(text);
  const explicitCount = /\b(\d{1,2})\s+(?:ultim[oa]s?\s+)?(?:entren\w*|actividades|salidas|carreras|sesion(?:es)?|rutinas)\b/.exec(text);
  const listado = !valoracion && (/\b(?:listame|listado|lista|enumera\w*)\b/.test(text) ||
    /\b(?:ensena\w*|muestra\w*)\b.*\b(?:sesiones|entrenos|entrenamientos|actividades|salidas)\b/.test(text));
  const plural = /\bultim[oa]s (?:\d{1,2} )?(?:entren\w*|actividades|salidas|carreras|sesiones|rutinas)\b/.test(text);
  const modo = tendencia ? 'tendencia' : (listado || plural || Number(explicitCount?.[1]) > 1) && (!periodo || explicitCount) ? 'listado' :
    record && !ultima && !titulo ? 'record' : periodo && !ultima && !titulo ? 'periodo' : 'actividad';
  return {
    modo, sport_filter, titulo:titulo ?? null,
    grupo_muscular:sport_filter === 'WeightTraining' && grupoMuscular && !titulo ? grupo : null,
    include_latest_details:modo === 'actividad' && Boolean(detail || titulo),
    periodo:periodo ?? (/\bhoy\b/.test(text) ? {desde:madrid.format(now),
      hasta:diaIso(new Date(Date.parse(madrid.format(now)) + unDia)),etiqueta:'el día de hoy'} : null),
    record, pulso, ahora:now.getTime(),
    limit: modo === 'listado' ? Math.min(20,Math.max(1,Number(explicitCount?.[1]) || 5)) : tendencia ? 6 : 5,
  };
}

// Solo se muestra al usuario. No forma parte del prompt ni del historial persistido.
export function referenciaDeportiva(result) {
  if (!result?.conectado || !result.entrenos?.length) return ''
  const grupos = new Map()
  for (const actividad of result.entrenos) {
    const tipo = deporteDe(actividad)
    const nombre = nombresDeporte[tipo]?.toLowerCase() || 'otros deportes'
    grupos.set(nombre,(grupos.get(nombre) || 0) + 1)
  }
  const recuentos = [...grupos].map(([tipo,n]) => n + (n === 1 ? ' sesión de ' : ' sesiones de ') + tipo)
  return 'En los últimos 14 días registraste en Strava ' + new Intl.ListFormat('es').format(recuentos) + '.'
}

function periodoStrava(text, now) {
  const today = new Date(madrid.format(now) + 'T00:00:00Z');
  if (/\b(?:esta semana|(?:la )?semana pasada)\b/.test(text)) {
    const pasada = /\bsemana pasada\b/.test(text);
    const start = today.getTime() - ((today.getUTCDay() + 6) % 7 + (pasada ? 7 : 0)) * unDia;
    return {desde:diaIso(new Date(start)),hasta:diaIso(new Date(start + 7 * unDia)),etiqueta:pasada ? 'la semana pasada' : 'esta semana'};
  }
  const named = mesMencionado.exec(text);
  const year = today.getUTCFullYear(), month = today.getUTCMonth();
  if (!named && !/\b(?:este mes|(?:el )?mes pasado)\b/.test(text)) return null;
  const requested = named ? meses.indexOf(named[1]) : month - Number(/\bmes pasado\b/.test(text));
  const referenceYear = named?.[2] ? Number(named[2]) : year - Number(requested > month);
  const start = new Date(Date.UTC(referenceYear,requested,1)), end = new Date(Date.UTC(referenceYear,requested+1,1));
  return {desde:diaIso(start),hasta:diaIso(end),etiqueta:meses[start.getUTCMonth()] + ' de ' + start.getUTCFullYear()};
}

export function fechaStrava(activity) {
  const local = activity.start_date_local?.slice(0,10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(local ?? '')) return local;
  const time = Date.parse(activity.start_date);
  return Number.isFinite(time) ? madrid.format(time) : null;
}

function duracion(seconds) {
  const i = Math.round(seconds);
  const hours = Math.floor(i / 3600), mins = Math.floor(i / 60) % 60, secs = i % 60;
  return [hours && hours + ' h', mins && mins + ' min', secs && secs + ' s'].filter(Boolean).join(' ') || '0 min';
}

function velocidad(row, max = false) {
  if (sinMetricasDeRecorrido(row)) return '';
  const kmh = max ? row.max_speed_kmh : row.average_speed_kmh;
  const pace = max ? row.max_pace_seconds_per_km : row.average_pace_seconds_per_km;
  if (pace != null) {
    const seconds = Math.round(pace);
    return Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0') + ' min/km';
  }
  return kmh != null ? decimal.format(kmh) + ' km/h' : '';
}

const titulo = row => row.name || row.sport_type || 'Actividad';
const dia = row => row.start_date_local?.slice(0,10);
const distancia = row => !sinMetricasDeRecorrido(row) && row.distance != null ? decimal.format(row.distance / 1000) + ' km' : '';
const desnivel = row => !sinMetricasDeRecorrido(row) && row.total_elevation_gain != null ? decimal.format(row.total_elevation_gain) + ' m D+' : '';
const positivo = value => Number.isFinite(value) && value > 0;
const duracionSesion = row => sinMetricasDeRecorrido(row) ? row.elapsed_time ?? row.moving_time : row.moving_time ?? row.elapsed_time;

function medidasEsfuerzo(row) {
  return [
    positivo(row.average_heartrate) ? Math.round(row.average_heartrate) + ' ppm de media' : '',
    positivo(row.max_heartrate) ? Math.round(row.max_heartrate) + ' ppm de máxima' : '',
    positivo(row.calories) ? decimal.format(row.calories) + ' kcal' : '',
    row.suffer_score != null ? decimal.format(row.suffer_score) + ' de esfuerzo relativo' : '',
  ].filter(Boolean);
}

function ficha(row) {
  const duration = duracionSesion(row);
  const details = sinMetricasDeRecorrido(row) ? medidasEsfuerzo(row) : [velocidad(row),desnivel(row)];
  return [titulo(row),dia(row),distancia(row),duration != null ? duracion(duration) : '',...details].filter(Boolean).join(' · ');
}

function comparar(activity, prior) {
  if (!prior || sinMetricasDeRecorrido(activity) || sinMetricasDeRecorrido(prior)) return '';
  const pace = activity.average_pace_seconds_per_km;
  const beforePace = prior.average_pace_seconds_per_km;
  const speed = activity.average_speed_kmh, beforeSpeed = prior.average_speed_kmh;
  const metrics = [];
  if (pace != null && beforePace != null) {
    const difference = Math.round(pace - beforePace);
    metrics.push(difference ? Math.abs(difference) + ' s/km ' + (difference < 0 ? 'más rápido' : 'más lento') : 'el mismo ritmo medio');
  } else if (speed != null && beforeSpeed != null) {
    const difference = Math.round((speed - beforeSpeed) * 10) / 10;
    metrics.push(difference ? decimal.format(Math.abs(difference)) + ' km/h ' + (difference > 0 ? 'más de media' : 'menos de media') : 'la misma velocidad media');
  }
  if (activity.total_elevation_gain != null && prior.total_elevation_gain != null) {
    const difference = Math.round(activity.total_elevation_gain - prior.total_elevation_gain);
    metrics.push(difference ? Math.abs(difference) + ' m ' + (difference > 0 ? 'más' : 'menos') + ' de desnivel' : 'el mismo desnivel');
  }
  if (!metrics.length) return '';
  return 'En comparación con «' + titulo(prior) + '», registraste ' + metrics.join(' y ') + '.';
}

function explicar(activity) {
  const activitySpeed = velocidad(activity);
  const peak = velocidad(activity,true);
  const heading = 'En «' + titulo(activity) + '»' + (dia(activity) ? ' (' + dia(activity) + ')' : '');
  const numbers = [distancia(activity),desnivel(activity),activitySpeed && activitySpeed + ' de media',peak && peak + ' de pico'].filter(Boolean);
  const lines = [numbers.length ? heading + ' registraste ' + numbers.join(', ') + '.' : heading + ' guardaste una actividad en Strava.'];
  if (sinMetricasDeRecorrido(activity)) {
    const duration = duracionSesion(activity);
    if (duration != null) lines.push('Duración de ' + duracion(duration) + '.');
  } else if (activity.moving_time != null && activity.elapsed_time != null) {
    const difference = Math.max(0,activity.elapsed_time - activity.moving_time);
    lines.push('Estuviste ' + duracion(activity.moving_time) + ' en movimiento de ' + duracion(activity.elapsed_time) +
      ' totales' + (difference ? ', con ' + duracion(difference) + ' de diferencia.' : '.'));
  } else if (activity.moving_time != null) lines.push('Tiempo en movimiento de ' + duracion(activity.moving_time) + '.');
  else if (activity.elapsed_time != null) lines.push('Tiempo total de ' + duracion(activity.elapsed_time) + '.');
  const intensity = [
    ...medidasEsfuerzo(activity),
    activity.average_watts != null ? decimal.format(activity.average_watts) + ' W medios' : '',
    activity.kilojoules != null ? decimal.format(activity.kilojoules) + ' kJ de trabajo' : '',
  ].filter(Boolean);
  if (intensity.length) lines.push('Strava registró ' + intensity.join(', ') + '.');
  return lines.join(' ');
}

const nombresDeporte = {
  Ride:'Bici',Run:'Carrera',WeightTraining:'Fuerza',Crossfit:'CrossFit',Yoga:'Yoga',Pilates:'Pilates',
  HighIntensityIntervalTraining:'HIIT',Elliptical:'Elíptica',StairStepper:'Escaladora',Walk:'Caminata',Hike:'Senderismo',Swim:'Natación',
};
const nombresRecord = {
  distance:'Mayor distancia',moving_time:'Mayor tiempo en movimiento',elapsed_time:'Mayor duración total',
  total_elevation_gain:'Mayor desnivel',average_speed:'Mayor velocidad media',max_speed:'Mayor velocidad punta',
};
const deporteDe = row => deporteStrava(row.sport_type || row.type) || 'Otro deporte';
const listado = rows => rows.map(row => '• ' + ficha(row)).join('\n');

function numMedido(rows, field, predicate = Number.isFinite) {
  const values = rows.map(row => row[field]).filter(predicate);
  return {total:values.reduce((sum,value) => sum + value,0),count:values.length};
}

function mediaMedida(rows, field, predicate) {
  const {total,count} = numMedido(rows,field,predicate);
  return {media:count ? total / count : null,count};
}

function totalesStrava(rows) {
  const recorridos = rows.filter(row => !sinMetricasDeRecorrido(row));
  const distance = numMedido(recorridos,'distance'), elevation = numMedido(recorridos,'total_elevation_gain');
  const moving = numMedido(rows,'moving_time'), elapsed = numMedido(rows,'elapsed_time');
  const esfuerzo = recorridos.length ? [] : totalesEsfuerzo(rows);
  return [
    rows.length + (rows.length === 1 ? ' sesión' : ' sesiones'),
    distance.count ? decimal.format(distance.total / 1000) + ' km totales' : '',
    elapsed.count ? duracion(elapsed.total) + ' de tiempo total' + (elapsed.count === rows.length ? '' : ' registrado') : '',
    moving.count && (recorridos.length || !elapsed.count) ? duracion(moving.total) + ' en movimiento' : '',
    elevation.count ? decimal.format(elevation.total) + ' m de desnivel acumulado' : '',
    ...esfuerzo,
  ].filter(Boolean).join(' · ');
}

function totalesEsfuerzo(rows) {
  const avg = mediaMedida(rows,'average_heartrate',positivo).media;
  const peak = rows.reduce((max,row) => positivo(row.max_heartrate) ? Math.max(max,row.max_heartrate) : max,0);
  const kcal = numMedido(rows,'calories',positivo).total;
  const effort = mediaMedida(rows,'suffer_score').media;
  return [
    avg != null ? Math.round(avg) + ' ppm de media' : '',
    peak ? Math.round(peak) + ' ppm de máxima' : '',
    kcal ? decimal.format(kcal) + ' kcal registradas' : '',
    effort != null ? decimal.format(effort) + ' de esfuerzo relativo medio' : '',
  ];
}

function resumirPeriodo(rows, periodo) {
  const sports = new Map();
  for (const row of rows) {
    const sport = deporteDe(row);
    if (!sports.has(sport)) sports.set(sport,[]);
    sports.get(sport).push(row);
  }
  const bySport = [...sports].map(([sport,group]) => '• ' + (nombresDeporte[sport] ?? sport) + ' · ' + totalesStrava(group));
  return 'Resumen de Strava — ' + periodo.etiqueta + '\n\n' + totalesStrava(rows) +
    '\n\nPor deporte\n' + bySport.join('\n') + '\n\nSesiones del periodo\n' + listado(rows);
}

function resumirTendencia(rows) {
  if (rows.length < 2) return 'Solo encontré una sesión de ese deporte en Strava. Hace falta otra sesión para comparar el ritmo o la velocidad.\n\n' + ficha(rows[0]);
  const size = Math.min(3,Math.floor(rows.length / 2));
  const recent = rows.slice(0,size), earlier = rows.slice(size,2*size);
  const pace = deporteDe(rows[0]) === 'Run';
  const field = pace ? 'average_pace_seconds_per_km' : 'average_speed_kmh';
  const withRoute = group => group.filter(row => !sinMetricasDeRecorrido(row));
  const now = mediaMedida(withRoute(recent),field,positivo), before = mediaMedida(withRoute(earlier),field,positivo);
  const label = pace ? 'ritmo medio' : 'velocidad media';
  const sport = nombresDeporte[deporteDe(rows[0])] ?? deporteDe(rows[0]);
  const describeGroup = (group, measured, title) => {
    const d = mediaMedida(withRoute(group),'total_elevation_gain');
    const metric = measured.media == null ? 'sin ' + label + ' registrado' :
      velocidad({[field]:measured.media}) + ' de ' + label + (measured.count === group.length ? '' : ' en ' + measured.count + ' sesiones');
    return '• ' + title + ' (' + group.length + ' sesiones) · ' + metric +
      (d.media != null ? ' · ' + decimal.format(d.media) + ' m D+ de media' : '');
  };
  let summary = 'Faltan mediciones de ' + label + ' en uno de los dos grupos para comparar.';
  if (now.media != null && before.media != null) {
    const difference = pace ? Math.round(before.media - now.media) : Math.round((now.media - before.media) * 100) / 100;
    summary = difference ? 'Las sesiones recientes fueron ' + decimal.format(Math.abs(difference)) +
      (pace ? ' s/km' : ' km/h') + (difference > 0 ? ' más rápidas.' : ' más lentas.') :
      'El ' + label + ' de ambos grupos fue prácticamente igual.';
  }
  return 'Evolución en Strava — ' + sport + '\n\n' + summary + '\n\n' +
    describeGroup(recent,now,'Más recientes') + '\n' + describeGroup(earlier,before,'Anteriores') +
    '\n\nEl desnivel y el recorrido ayudan a interpretar la diferencia.';
}

function compararPulso(activity, previous) {
  const readings = [];
  for (const [field,label] of [['average_heartrate','medio'],['max_heartrate','máximo']]) {
    if (!(activity[field] > 0)) continue;
    const prior = mediaMedida(previous,field,positivo);
    if (prior.media == null) continue;
    const diff = Math.round(activity[field] - prior.media);
    const comparison = diff ? Math.abs(diff) + ' ppm ' + (diff > 0 ? 'por encima' : 'por debajo') : 'en línea';
    const sessions = prior.count === 1 ? '1 sesión previa' : prior.count + ' sesiones previas';
    readings.push('Pulso ' + label + ' de ' + Math.round(activity[field]) + ' ppm, ' + comparison +
      ' de tu media de ' + decimal.format(prior.media) + ' ppm (' + sessions + ').');
  }
  if (readings.length) return readings.join(' ') + ' Compara sesiones de esfuerzo y desnivel parecidos.';
  return activity.average_heartrate > 0 || activity.max_heartrate > 0 ?
    'No hay registros previos de pulso del mismo deporte para comparar.' : 'Strava no registró pulso en esta actividad.';
}

export function resumirConsultaStrava(result) {
  if (!result?.conectado) return result?.mensaje || 'No he podido consultar Strava.';
  const rows = result.entrenos ?? [];
  if (!rows.length) return result.periodo ? 'No encontré entrenamientos en Strava en ' + result.periodo.etiqueta + '.' :
    'No encontré entrenamientos en Strava para esa consulta.';
  if (result.modo === 'periodo') return resumirPeriodo(rows,result.periodo);
  if (result.modo === 'tendencia') return resumirTendencia(rows);
  if (result.modo === 'listado') return 'Entrenamientos de Strava' +
    (result.periodo ? ' — ' + result.periodo.etiqueta : '') + '\n\n' + listado(rows);
  const [activity,...previous] = rows;
  const sameSport = previous.filter(row => deporteDe(row) === deporteDe(activity));
  const heading = result.modo === 'record' ? (nombresRecord[result.record] ?? 'Récord') + ' en Strava' : '';
  const paragraphs = [heading ? heading + '\n\n' + explicar(activity) : explicar(activity)];
  if (result.pulso) paragraphs.push(compararPulso(activity,sameSport));
  const comparison = comparar(activity,sameSport[0]);
  if (comparison) paragraphs.push(comparison + ' Para comparar ritmos o velocidades, fíjate también en el desnivel y en el tipo de recorrido.');
  if (previous.length) paragraphs.push('Sesiones previas del mismo deporte\n' + listado(previous));
  if (activity.description) {
    const label = esSesionGimnasio(activity) ? 'Ejercicios anotados' : 'Nota de la actividad';
    paragraphs.push(label + '\n' + activity.description);
  } else if (activity.detailUnavailable) paragraphs.push('No pude consultar el detalle de esta actividad en Strava.');
  else if (activity.description === '') {
    paragraphs.push(deporteDe(activity) === 'WeightTraining' ?
      'Esta actividad no tiene una descripción. La API pública de Strava no expone las series de Garmin. Si anotas los ejercicios en la descripción, aparecerán aquí.' :
      'Esta actividad no tiene una descripción guardada en Strava.');
  }
  const vueltas = esSesionGimnasio(activity) ? [] : activity.laps;
  for (const [label, splits] of [['Parciales',activity.splits_metric],['Vueltas',vueltas]]) {
    const medidas = splits?.flatMap((split,index) => {
      const duration = split.moving_time || split.elapsed_time;
      const fields = [distancia(split),positivo(duration) && duracion(duration),
        positivo(split.average_speed) && velocidad(split)].filter(Boolean);
      return fields.length ? ['• ' + [split.split ?? split.lap_index ?? index+1,...fields].join(' · ')] : [];
    });
    if (medidas?.length) paragraphs.push(label + '\n' + medidas.join('\n'));
  }
  return paragraphs.join('\n\n');
}
