import { supabase } from '../config/clients.js';
import { coincideNombreStrava, deporteStrava, esSesionGimnasio, fechaStrava } from './stravaInsights.js';

const STRAVA_API = 'https://www.strava.com/api/v3';

const stravaNumber = value => Number.isFinite(value) && value >= 0 ? value : null;

export async function obtenerDatosStravaValidos(userId) {
  const { data: fila, error } = await supabase
    .from('user_strava_tokens')
    .select('*')
    .eq('user_id', userId)
    .single();

  if (error || !fila) return null;

  const ahoraSegundos = Math.floor(Date.now() / 1000);
  if (fila.expires_at && fila.expires_at > ahoraSegundos + 300) {
    return { token: fila.access_token, athleteId: fila.athlete_id };
  }

  const res = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: (process.env.STRAVA_CLIENT_ID || '').trim(),
      client_secret: (process.env.STRAVA_CLIENT_SECRET || '').trim(),
      grant_type: 'refresh_token',
      refresh_token: fila.refresh_token
    })
  });

  const nuevo = await res.json().catch(() => ({}));
  if (!res.ok || !nuevo.access_token) {
    console.error('❌ Error renovando token de Strava:', res.status);
    return null;
  }

  await supabase
    .from('user_strava_tokens')
    .update({
      access_token: nuevo.access_token,
      refresh_token: nuevo.refresh_token || fila.refresh_token,
      expires_at: nuevo.expires_at,
      updated_at: new Date().toISOString()
    })
    .eq('user_id', userId);

  return { token: nuevo.access_token, athleteId: fila.athlete_id };
}

export async function intercambiarCodigoStrava(userId, code) {
  const res = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: (process.env.STRAVA_CLIENT_ID || '').trim(),
      client_secret: (process.env.STRAVA_CLIENT_SECRET || '').trim(),
      code: code.trim(),
      grant_type: 'authorization_code'
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.message || 'Error al vincular con Strava');
  }

  const { error } = await supabase
    .from('user_strava_tokens')
    .upsert({
      user_id: userId,
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at,
      athlete_id: data.athlete?.id || null,
      updated_at: new Date().toISOString()
    }, { onConflict: 'user_id' });

  if (error) throw new Error(error.message);
  return true;
}

function medir(row, type) {
  const distance = stravaNumber(row.distance), moving_time = stravaNumber(row.moving_time);
  const average_speed = stravaNumber(row.average_speed) ?? (distance > 0 && moving_time > 0 ? distance / moving_time : null);
  const max_speed = stravaNumber(row.max_speed);
  const run = deporteStrava(type) === 'Run';
  return {
    distance, moving_time, elapsed_time:stravaNumber(row.elapsed_time), average_speed, max_speed,
    average_speed_kmh:!run && average_speed != null ? average_speed * 3.6 : null,
    max_speed_kmh:!run && max_speed != null ? max_speed * 3.6 : null,
    average_pace_seconds_per_km:run && average_speed > 0 ? 1000 / average_speed : null,
    max_pace_seconds_per_km:run && max_speed > 0 ? 1000 / max_speed : null,
  };
}

function actividadParaMostrar(row, detail, detailUnavailable = false) {
  const source = {...row,...detail};
  const sport_type = source.sport_type || source.type || '';
  const item = {
    name:source.name, sport_type, type:source.type, start_date_local:source.start_date_local || fechaStrava(source),
    ...medir(source,sport_type), total_elevation_gain:stravaNumber(source.total_elevation_gain),
    average_heartrate:stravaNumber(source.average_heartrate), max_heartrate:stravaNumber(source.max_heartrate),
    calories:stravaNumber(source.calories) ?? stravaNumber(row.calories),
    average_watts:stravaNumber(source.average_watts), kilojoules:stravaNumber(source.kilojoules),
    suffer_score:stravaNumber(source.suffer_score ?? source.relative_effort),
  };
  if (detailUnavailable) item.detailUnavailable = true;
  if (detail) {
    item.description = typeof detail.description === 'string' ? detail.description.trim().slice(0,1500) : '';
    for (const key of ['splits_metric','laps']) {
      if (Array.isArray(detail[key])) item[key] = detail[key].slice(0,30).map(part => ({
        split:part.split,lap_index:part.lap_index,...medir(part,sport_type),
      }));
    }
  }
  return item;
}

function seleccionarActividades(activities, query) {
  const sport = row => deporteStrava(row.sport_type || row.type || '');
  const filter = query.sport_filter?.toLowerCase();
  const hoy = fechaStrava({start_date:new Date(query.ahora).toISOString()});
  const filtered = activities.filter(row => {
    const start = Date.parse(row.start_date);
    const registrada = Number.isFinite(start) ? start + (stravaNumber(row.elapsed_time) ?? 0) * 1000 <= query.ahora :
      (fechaStrava(row) ?? '9999') <= hoy;
    return registrada && (!filter || filter === 'all' || filter === sport(row).toLowerCase() ||
      filter === row.sport_type?.toLowerCase());
  });
  const enPeriodo = row => {
    const date = fechaStrava(row);
    return !query.periodo || (date && date >= query.periodo.desde && date < query.periodo.hasta);
  };
  const inRange = filtered.filter(enPeriodo);
  if (query.modo === 'periodo') return inRange;
  if (query.modo === 'record') {
    let best, highest = -1;
    for (const row of inRange) {
      const value = query.record === 'average_speed' ? medir(row,sport(row)).average_speed : stravaNumber(row[query.record]);
      if (value != null && value > highest) { highest = value; best = row; }
    }
    return best ? [best] : [];
  }
  if (query.modo === 'tendencia') {
    const latest = inRange[0];
    return latest ? inRange.filter(row => sport(row) === sport(latest)).slice(0,query.limit) : [];
  }
  if (query.modo !== 'actividad') return inRange.slice(0,query.limit);
  const index = filtered.findIndex(row => enPeriodo(row) && coincideNombreStrava(row.name,query));
  const target = filtered[index];
  if (!target) return [];
  return [target,...filtered.slice(index+1).filter(row => sport(row) === sport(target)).slice(0,query.limit-1)];
}

export async function consultarEntrenosStrava(userId, args = {}) {
  try {
    const auth = await obtenerDatosStravaValidos(userId);
    if (!auth?.token) return {conectado:false,mensaje:'Strava aún no está conectado. Puedes vincularlo desde el icono de Strava.'};
    const signal = AbortSignal.timeout(args.soloRecuento ? 6000 : 15000);
    const query = {...args,modo:args.modo ?? 'listado',ahora:args.ahora ?? Date.now(),
      limit:Math.min(200,Math.max(1,Number(args.limit) || 60))};
    const fetchStrava = path => fetch(STRAVA_API + path,{
      headers:{Authorization:'Bearer '+auth.token},signal,redirect:'error',
    });
    const completo = query.modo === 'periodo' || query.modo === 'record';
    const buscarTendencia = query.modo === 'tendencia';
    const buscarTitulo = query.modo === 'actividad' && (query.titulo || query.grupo_muscular);
    const activities = new Map();
    let rows = [];
    const ordered = () => [...activities.values()].sort((a,b) =>
      (b.start_date || b.start_date_local || '').localeCompare(a.start_date || a.start_date_local || ''));
    for (let page = 1; completo || ((buscarTendencia || page <= 4 || (buscarTitulo && !rows.length)) && rows.length < query.limit); page++) {
      const params = new URLSearchParams({per_page:completo || buscarTendencia || buscarTitulo ? '200' : '50',page:String(page)});
      // Widen the server's UTC search by one day; enforce the exact local-date range below.
      if (query.periodo && query.modo !== 'actividad') {
        params.set('after',String(Date.parse(query.periodo.desde)/1000 - 86400));
        params.set('before',String(Date.parse(query.periodo.hasta)/1000 + 86400));
      }
      const response = await fetchStrava('/athlete/activities?' + params);
      if (!response.ok) return {conectado:false,mensaje:'Strava no pudo devolver las actividades (HTTP '+response.status+').'};
      const received = await response.json();
      if (!Array.isArray(received)) throw new TypeError('Respuesta de actividades inválida');
      if (!received.length) break;
      const before = activities.size;
      for (const row of received) {
        const key = row.id_str ?? row.id ?? JSON.stringify([row.start_date,row.start_date_local,row.name,row.distance]);
        activities.set(key,row);
      }
      if (activities.size === before) throw new Error('Strava repitió la página');
      if (query.soloRecuento && received.length < Number(params.get('per_page'))) break;
      if (!completo) rows = seleccionarActividades(ordered(),query);
    }
    if (completo) rows = seleccionarActividades(ordered(),query);
    if (query.soloRecuento) {
      return {conectado:true,entrenos:rows.map(row => ({sport_type:row.sport_type || row.type}))};
    }
    let detail, detailUnavailable = false;
    const target = rows[0];
    const targetId = target?.id;
    if (query.modo === 'actividad' && targetId != null && (query.include_latest_details || esSesionGimnasio(target))) {
      try {
        const response = await fetchStrava('/activities/' + encodeURIComponent(targetId));
        if (response.ok) detail = await response.json();
      } catch { /* Summary metrics remain available. */ }
      detailUnavailable = !detail || typeof detail !== 'object' || Array.isArray(detail);
      if (detailUnavailable) detail = undefined;
    }
    return {conectado:true,modo:query.modo,periodo:query.periodo,record:query.record,pulso:query.pulso,
      entrenos:rows.map((row,i) => i === 0 ? actividadParaMostrar(row,detail,detailUnavailable) : actividadParaMostrar(row))};
  } catch {
    return {conectado:false,mensaje:'No se pudo completar la consulta a Strava.'};
  }
}
