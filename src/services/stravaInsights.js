const madrid = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Madrid' });
const decimal = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
const fold = text => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export function deporteStrava(type = '') {
  if (/ride|cycling|bike/i.test(type)) return 'Ride';
  if (/run/i.test(type)) return 'Run';
  return type;
}

export function detectarConsultaStrava(message, now = new Date()) {
  if (typeof message !== 'string') return null;
  const text = fold(message).trim().replace(/^[¿¡]+/, '');
  const semana = /\besta semana\b/.test(text);
  const pregunta = /\b(?:que tal|como (?:voy|fue|estuvo)|analiza\w*|compar\w*|revisa\w*|resume\w*|dime|ensena\w*|muestra\w*|lista\w*|enumera\w*|cuantas?|cuantos?|que hice)\b/;
  const ultima = /\b(?:mi |el |la )?ultim[oa]\s+(?:salida|rodaje|entreno|entrenamiento|carrera|actividad)\b/.test(text);
  const dominio = /\b(?:strava|entren(?:o|amiento)s?|rodajes?|ciclismo|bicis?|bicicletas?|mtb|running|correr|carreras?|gimnasio|pulso|parciales|vueltas)\b/.test(text);
  if (!(ultima || /^como voy esta semana[?!.\s]*$/.test(text) || (dominio && pregunta.test(text)))) return null;
  const valoracion = /\b(?:que tal|como (?:voy|fue|estuvo)|analiza\w*|compar\w*)\b/.test(text);
  const listado = !valoracion && /\b(?:listame|listado|lista|enumera\w*)\b/.test(text);
  const sport_filter = /\b(?:bicis?|bicicletas?|ciclismo|mtb|btt)\b/.test(text) ? 'Ride' :
    /\b(?:correr|carreras?|running)\b/.test(text) ? 'Run' : /\bgimnasio\b/.test(text) ? 'WeightTraining' : null;
  const title = message.match(/«([^»]+)»|"([^"]+)"/);
  const detail = /\b(?:parciales|vueltas|laps|splits|descripcion|notas)\b/.test(text);
  const explicitCount = /\b(\d{1,2})\s+(?:(?:ultimos?|ultimas?)\s+)?(?:entrenos?|entrenamientos?|actividades|salidas|carreras)\b/.exec(text);
  const desde = semana ? inicioSemana(now) : null;
  return {
    modo: listado ? 'listado' : semana && !ultima && !title ? 'semana' : 'actividad',
    sport_filter, titulo: title?.[1] ?? title?.[2] ?? null, include_latest_details:detail && !listado, desde,
    limit: listado ? Math.min(20,Math.max(1,Number(explicitCount?.[1]) || 5)) : semana && !ultima ? 20 : 5,
  };
}

function inicioSemana(now) {
  const today = new Date(madrid.format(now) + 'T12:00:00Z');
  today.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7));
  return today.toISOString().slice(0,10);
}

export function fechaStrava(activity) {
  const time = Date.parse(activity.start_date);
  return Number.isFinite(time) ? madrid.format(time) : activity.start_date_local?.slice(0,10);
}

function duracion(seconds) {
  const i = Math.round(seconds);
  const hours = Math.floor(i / 3600), mins = Math.floor(i / 60) % 60, secs = i % 60;
  return [hours && hours + ' h', mins && mins + ' min', secs && secs + ' s'].filter(Boolean).join(' ') || '0 min';
}

function velocidad(row, max = false) {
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
const distancia = row => row.distance != null ? decimal.format(row.distance / 1000) + ' km' : '';
const desnivel = row => row.total_elevation_gain != null ? decimal.format(row.total_elevation_gain) + ' m D+' : '';

function ficha(row) {
  return [titulo(row),dia(row),distancia(row),row.moving_time != null ? duracion(row.moving_time) : '',
    velocidad(row),desnivel(row)].filter(Boolean).join(' · ');
}

function comparar(activity, prior) {
  if (!prior) return '';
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
  if (activity.moving_time != null && activity.elapsed_time != null) {
    const difference = Math.max(0,activity.elapsed_time - activity.moving_time);
    lines.push('Estuviste ' + duracion(activity.moving_time) + ' en movimiento de ' + duracion(activity.elapsed_time) +
      ' totales' + (difference ? ', con ' + duracion(difference) + ' de diferencia.' : '.'));
  } else if (activity.moving_time != null) lines.push('Tiempo en movimiento de ' + duracion(activity.moving_time) + '.');
  else if (activity.elapsed_time != null) lines.push('Tiempo total de ' + duracion(activity.elapsed_time) + '.');
  const intensity = [
    activity.average_heartrate != null ? Math.round(activity.average_heartrate) + ' ppm de media' : '',
    activity.max_heartrate != null ? Math.round(activity.max_heartrate) + ' ppm de máxima' : '',
    activity.average_watts != null ? decimal.format(activity.average_watts) + ' W medios' : '',
    activity.kilojoules != null ? decimal.format(activity.kilojoules) + ' kJ de trabajo' : '',
    activity.suffer_score != null ? decimal.format(activity.suffer_score) + ' de esfuerzo relativo' : '',
  ].filter(Boolean);
  if (intensity.length) lines.push('Strava registró ' + intensity.join(', ') + '.');
  return lines.join(' ');
}

export function resumirConsultaStrava(result) {
  if (!result?.conectado) return result?.mensaje || 'No he podido consultar Strava.';
  const rows = result.entrenos ?? [];
  if (!rows.length) return 'No encontré entrenamientos en Strava para esa consulta.';
  const listado = list => list.map(row => '• ' + ficha(row)).join('\n');
  if (result.modo === 'listado') return 'Entrenamientos de Strava\n\n' + listado(rows);
  const [activity,...previous] = rows;
  const prior = previous.find(row => deporteStrava(row.sport_type) === deporteStrava(activity.sport_type));
  const paragraphs = [result.modo === 'semana' ? 'Esta semana en Strava\n\n' + explicar(activity) : explicar(activity)];
  const comparison = comparar(activity,prior);
  if (comparison) paragraphs.push(comparison + ' Para comparar ritmos o velocidades, fíjate también en el desnivel y en el tipo de recorrido.');
  if (previous.length) paragraphs.push((result.modo === 'semana' ? 'Otros entrenamientos de esta semana' : 'Sesiones previas del mismo deporte') + '\n' + listado(previous));
  if (activity.description) paragraphs.push('Nota de la actividad\n' + activity.description);
  for (const [label, splits] of [['Parciales',activity.splits_metric],['Vueltas',activity.laps]]) {
    if (splits?.length) paragraphs.push(label + '\n' + splits.map((split,index) =>
      '• ' + [String(split.split ?? split.lap_index ?? index+1),distancia(split),
        split.moving_time != null ? duracion(split.moving_time) : '',velocidad(split)].filter(Boolean).join(' · ')).join('\n'));
  }
  return paragraphs.join('\n\n');
}
