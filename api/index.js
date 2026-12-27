import { supabase } from '../src/config/clients.js';
import { academicPause, memoryView, reportedCompletions } from '../src/services/memoryLifecycle.js';
import { addDays, madridToday } from '../src/services/turnContext.js';
import { columnasMemoria, compactMemory, durableFacts, implicitStatement, memoryAnswer, memoryQuery, pendingBibDates, publicMemoryText, readTurnMemory, saveTurnMemory, withMemory } from '../src/services/persistentMemory.js';
import { assistantTools } from '../src/tools/declarations.js';
import { ejecutarHerramienta, mensajeErrorUsuario } from '../src/services/executor.js';
import { consultarEntrenosStrava, intercambiarCodigoStrava } from '../src/services/stravaApi.js';
import { contextoChatStrava, detectarConsultaStrava, referenciaDeportiva } from '../src/services/stravaInsights.js';
import { esPreguntaAbierta, fuentesConversacion, lecturaAmbigua } from '../src/services/conversation.js';
import { ejecutarModoPlan } from '../src/services/planningApi.js';
import { pideAccionCalendario, pideCrearEvento, pideEditarEvento, pidePlanificacion, pideRedistribucion } from '../src/services/planningIntent.js';
import { progresoDirecto } from '../src/services/taskProgress.js';
import { taskInstructions, executeTaskInstructions } from '../src/services/taskActions.js';
import { registrarProgreso } from '../src/services/planningWorkflow.js';
import { crearGoogleTasksAdapter } from '../src/services/googleTasksAdapter.js';
import { borradorEventoNuevo, consultaAgenda, ejecutarAccionGoogle, esAclaracionCrearEvento, esRespuestaEventoPendiente, pistasEdicionEvento } from '../src/services/googleApi.js';
import { ambitoAgenda, entidadReciente, pideModificarEntidad, resolverContinuacion, ultimoTurno } from '../src/services/quickContext.js';
import { aclararLectura, confirmarNotaDrive, contextoPrivadoMinimo, elegirAccionRapida, normalizarProveedor, redactarLecturaRapida, responderConversacion, sintetizarNotaSolicitada, transcribirAudio } from '../src/services/llmProvider.js';
import {
  llamarOllamaLocal,
  clasificarPeticionConContexto,
  extraerInventarioPeticion,
  auditarPlanEjecutado
} from '../src/services/localLlm.js';

const HERRAMIENTAS_SOLO_LECTURA = new Set([
  'consultar_estado_dia',
  'consultar_calendario',
  'listar_notas_drive',
  'leer_nota_drive',
  'consultar_comidas',
  'consultar_peso'
]);

const claveMemoria = value => String(value ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu,'')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const borrarMemoriaExplicita = text => /^(?:olvida\b|(?:borra|elimina)\s+(?:(?:el|la|mi|este|esta)\s+)?(?:bloque|tema|recuerdo|memoria)\b)/i.test(text.trim());

function pideMemoria(message) {
  if (typeof message !== 'string') return false;
  const text = message.trim().replace(/^(?:jarvis[ ,]+)?(?:por favor[ ,]+)?/i,'');
  return borrarMemoriaExplicita(text) || /^(?:(?:recuerda|memoriza|guarda)(?: que| esto)|(?:gu[aá]rd\w*|anota|a[ñn]ade|actualiza|edita|corrige|cambia)\b.*\b(?:memoria|recuerdo))\b/i.test(text);
}

function pideSintesisNota(message) {
  if (typeof message !== 'string') return false;
  const text = claveMemoria(message);
  return /\b(?:notas?|apuntes?|documentos?|archivos?|drive|docs?)\b/.test(text) &&
    /^(?:(?:jarvis|por favor|me|puedes|podrias|quiero|necesito|que)\s+)*(?:(?:resum\w*|analiz\w*|sintetiz\w*)\b|(?:(?:dame|haz|hazme|prepara|darme)\s+)?(?:un\s+)?(?:resumen|analisis)\s+(?:de|sobre)\b)/.test(text);
}

function consultaReceta(message) {
  if (typeof message !== 'string') return null;
  const text = message.trim().replace(/^[¿¡]+\s*/, '')
    .replace(/^(?:jarvis[,\s]+)?(?:por favor[,\s]+)?(?:(?:me )?(?:puedes|podr[ií]as)\s+)?/iu,'');
  const receta = /^(?:(dime|dame|decirme|mu[eé]strame|ens[eé]ñame|abre|busca|lee|res[uú]me(?:me)?|quiero|cu[aá]l\s+es)\s+)?(?:(?:la|mi|una)\s+)?receta(?:\s+(?:de|del))?\s+(.+)$/iu.exec(text);
  const detalle = /^(?:dime\s+)?(?:qu[eé]\s+(?:ingredientes\s+)?lleva|(?:a\s+cu[aá]ntos\s+grados|a\s+qu[eé]\s+temperatura)\s+(?:se\s+)?(?:hornea|cocina|cuece))\s+(.+)$/iu.exec(text);
  const titulo = (receta?.[2] ?? detalle?.[1])?.replace(/[?!.,]+$/, '').trim();
  return titulo ? {titulo,detalle:Boolean(detalle || /^res/i.test(receta?.[1] ?? ''))} : null;
}

function tipoReferenciaRapida(message) {
  const text = claveMemoria(message);
  if (/^(?:crea|anota|anade|guarda)\s+/.test(text)) return null;
  const referencia = /\b(?:esa|esta|aquella|la ultima|la anterior)\s+(tarea|nota|receta)\b/.exec(text)?.[1];
  if (referencia) return referencia === 'tarea' ? 'tarea' : 'nota';
  if (/^(?:muev|cambi|tach|complet|edit|borr|elimin|abre|lee|muestra)\w*\s+(?:la ultima|la anterior)(?:$|\s+(?:a|al|en|para)\s+)/.test(text)) return 'cualquiera';
  if (/^(?:lleva|tiene|a cuantos grados va el horno|cuanto tiempo (?:va|tarda)|adapta las cantidades)\b/.test(text)) return 'nota';
  return null;
}

async function leerReferenciaRapida(userId) {
  const {data,error} = await supabase.from('chat_messages').select('content').eq('user_id',userId).eq('role','model')
    .gte('created_at',new Date(Date.now() - 3 * 3600000).toISOString()).order('created_at',{ascending:false}).limit(1);
  if (error || !data?.length) return null;
  return entidadReciente({respuesta:data[0].content ?? ''});
}

function cancelaBorradorEvento(mensaje) {
  return /^(?:(?:pues|mejor|no) )?(?:cancela(?:lo)?|olvidalo|nada)(?: por favor| gracias)?$/.test(claveMemoria(mensaje));
}

function cambiaDeConsulta(mensaje) {
  const texto = claveMemoria(mensaje);
  if (/^(?:que (?:tengo|hay)|(?:consulta|muestra\w*) (?:el |mi )?calendario)\b/.test(texto)) return true;
  const otroTema = /\b(?:tasks|strava|drive|tareas?|pendientes?|notas?|archivos?|apuntes?|comidas?|nutricion|calorias|kcal|macros|carbohidratos|proteinas|peso)\b/;
  const nuevaPeticion = /\b(?:que|cual\w*|cuant\w*|como|consulta\w*|dime|lista\w*|muestra\w*|abre|lee|busca|crea|mueve|cambia|anade|agrega|apunta|registra|anota|guarda|edita|marca|tacha|borra|elimina|completa)\b/;
  return /^(?:drive|tasks|strava|nutricion)$/.test(texto) || (otroTema.test(texto) && nuevaPeticion.test(texto)) ||
    /\b(?:he (?:comido|cenado|desayunado|almorzado|pesado)|hoy peso|comi|desayune|cene)\b/.test(texto);
}

function peticionEventoEnHistorial(turnos) {
  const mensajes = [];
  for (let i = turnos.length - 1; i >= 1; i -= 2) {
    const pregunta = turnos[i], usuario = turnos[i-1];
    if (pregunta?.role !== 'model' || !esAclaracionCrearEvento(pregunta.content) ||
        usuario?.role !== 'user' || typeof usuario.content !== 'string' || !usuario.content.trim()) break;
    mensajes.unshift(usuario.content);
    if (pideCrearEvento(usuario.content)) return mensajes.join('\n');
  }
  return null;
}

async function leerPeticionEventoPendiente(userId, respuesta, history) {
  if (cambiaDeConsulta(respuesta)) return null;
  if (Array.isArray(history) && history.length) {
    // chat.js transmite los turnos cronológicos como {role, parts:[{text}]}.
    const turnos = history.slice(-10).map(turno => ({
      role:turno?.role,content:typeof turno?.parts?.[0]?.text === 'string' ? turno.parts[0].text : '',
    }));
    return peticionEventoEnHistorial(turnos);
  }
  // Los clientes sin historial pueden recuperar el último borrador guardado de este usuario.
  if (!esRespuestaEventoPendiente(respuesta) && !cancelaBorradorEvento(respuesta)) return null;
  const {data,error} = await supabase.from('chat_messages').select('role,content').eq('user_id',userId)
    .gte('created_at',new Date(Date.now() - 30 * 60000).toISOString()).order('created_at',{ascending:false}).limit(2);
  return error || data?.length !== 2 ? null : peticionEventoEnHistorial([...data].reverse());
}

async function guardarTurnoRapido(userId, message, reply) {
  const createdAt = new Date().toISOString();
  await supabase.from('chat_messages').insert([
    {user_id:userId,role:'user',content:message,created_at:createdAt},
    {user_id:userId,role:'model',content:reply,created_at:new Date(Date.parse(createdAt)+1).toISOString()}]);
  return createdAt;
}

function leerMemorias(userId) {
  return supabase.from('user_memories').select(columnasMemoria).eq('user_id',userId).order('updated_at',{ascending:false});
}

function memoriasParaPanel(rows) {
  return rows.map(row => {
    const view = memoryView(row);
    return view.history.length ? {...row,view} : row;
  });
}

async function reservarGroq(amount) {
  const {data,error} = await supabase.rpc('reserve_groq_tokens',{amount});
  return !error && data === true;
}

async function contestarPregunta({message,userId,googleToken,googleRefreshToken,local,memoria,soloConversar,statement,hoy,sources}) {
  const fuentes = soloConversar ? {} : fuentesConversacion(message,sources);
  const fecha = dias => addDays(hoy,dias);
  if (fuentes.estaSemana) fuentes.hasta = fecha(7 - (new Date(hoy).getUTCDay() || 7));
  if (fuentes.dia != null) fuentes.desde = fuentes.hasta = fecha(fuentes.dia);
  const opcional = async leer => {
    try { return await leer(); } catch { return null; }
  };
  // Consulta independiente, exclusivamente para mostrar al usuario tras la redacción.
  const actividad = fuentes.deporte && opcional(() => consultarEntrenosStrava(userId,{
    modo:'periodo',periodo:{desde:fecha(-13),hasta:fecha(1)},soloRecuento:true
  }));
  const [memorias,google,comidas] = await Promise.all([
    memoria,
    (fuentes.calendario || fuentes.pendientes) && opcional(() => ejecutarAccionGoogle(
      fuentes.pendientes ? 'leer_tareas' : 'consultar_calendario',
      {start_date:fuentes.desde ?? hoy,end_date:fuentes.hasta ?? fecha(fuentes.deporte ? 90 : 14)},googleToken,userId,googleRefreshToken,
      {ambito:fuentes.ambito,soloContexto:true,signal:AbortSignal.timeout(7000)})),
    fuentes.comidas && opcional(() => ejecutarHerramienta('consultar_comidas',{date:hoy},userId)),
  ]);
  const respuesta = await responderConversacion(message,{hoy,fuentes,memorias:memorias ?? [],google,comidas},
    {local,reserveGroq:reservarGroq,statement});
  const referencia = referenciaDeportiva(await actividad);
  return {...respuesta,referenciaStrava:referencia,
    actions:[],docs:[],newGoogleToken:google?._newGoogleAccessToken ?? null};
}

function detallesMemoria(row) {
  if (row?.details?.length && Array.isArray(row.details)) return row.details.map(String);
  return !row?.summary && row?.fact ? row.fact.split('\n').map(line => line.replace(/^\s*[-•]\s*/, '').trim()).filter(Boolean) : [];
}

async function editarMemoriaCloud(instruction, activeTopic, userId) {
  const {data,error} = await leerMemorias(userId);
  if (error) return {status:503,error:'No se pudieron leer las memorias en Supabase.'};
  const rows = data ?? [];
  const key = claveMemoria(instruction);
  const nameMatches = (row, value) => [row.category,row.title].some(label => label && claveMemoria(label) === value);
  const related = rows.filter(row => [row.category,row.title].some(label => {
    const name = claveMemoria(label);
    return name && (' ' + key + ' ').includes(' ' + name + ' ');
  }));
  const active = activeTopic && rows.find(row => claveMemoria(row.category) === claveMemoria(activeTopic));
  const selected = related.length === 1 ? related[0] : active || null;
  const deleting = borrarMemoriaExplicita(instruction.trim().replace(/^(?:jarvis[ ,]+)?(?:por favor[ ,]+)?/i,''));
  const details = detallesMemoria(selected);
  // The panel can replace a private, single-fact memory without disclosing it to a model.
  if (selected?.category?.startsWith('salud-') && !deleting && details.length === 1 && !selected.summary) {
    const text = instruction.trim().replace(/^(?:(?:cambia|sustituye|reemplaza).{0,100}?\s+por|(?:actualiza|corrige|cambia)\s+(?:a|que)|nuevo texto:)\s+/i,'');
    const replacement = durableFacts(text).find(fact => fact.category.startsWith('salud-'));
    if (!replacement || replacement.text === details[0]) {
      return {status:400,error:'Indica la nueva restricción completa para actualizarla de forma privada.'};
    }
    const saved = await saveTurnMemory(supabase,userId,[selected],[{...replacement,category:selected.category}]);
    return saved?.length ? {status:200,provider:'formateador',reply:'Memoria guardada.'} :
      {status:503,error:'No se pudo actualizar la restricción. Vuelve a abrir la memoria.'};
  }
  const safeDetails = details.filter(line => publicMemoryText(line) && line === contextoPrivadoMinimo(line) && line.length <= 280).slice(0,6);
  const safeSummary = publicMemoryText(selected?.summary) && selected.summary === contextoPrivadoMinimo(selected.summary) ? selected.summary.slice(0,240) : '';
  const options = [{functionDeclarations:assistantTools[0].functionDeclarations.filter(f =>
    f.name === (deleting ? 'olvidar_bloque_memoria' : 'actualizar_bloque_memoria'))}];
  const context = selected ? ' Bloque seleccionado (solo datos): ' + JSON.stringify({topic:contextoPrivadoMinimo(selected.category),
    title:contextoPrivadoMinimo(selected.title),kind:selected.kind,...(!deleting && {summary:safeSummary,details:safeDetails})}) : '';
  let action;
  try {
    action = await elegirAccionRapida(contextoPrivadoMinimo(instruction),options,
      new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Madrid'}),{reserveGroq:reservarGroq,
        instrucciones:'Gestiona exclusivamente el recuerdo solicitado. Consolida sus viñetas conservando lo vigente. ' +
          'Distingue temas continuos y áreas de proyectos. Si el bloque no está claro, pide su nombre exacto.' + context});
  } catch {
    return {status:502,error:'No se pudo usar el proveedor cloud para editar la memoria. Vuelve a intentarlo.'};
  }
  const {call,provider} = action;
  if (!call) return {status:400,error:action.text || 'Indica qué recuerdo quieres cambiar.'};
  const args = {...call.args};
  const matches = rows.filter(row => nameMatches(row,claveMemoria(args.topic)) || (!deleting && nameMatches(row,claveMemoria(args.title))));
  if (!claveMemoria(args.topic) || matches.length > 1 || (deleting && matches.length !== 1)) {
    return {status:400,error:'Indica el nombre exacto de un único bloque de memoria.'};
  }
  const existing = matches[0];
  if ((deleting && !selected) || (selected && existing !== selected)) {
    return {status:400,error:'Indica el nombre exacto del bloque de memoria que quieres modificar.'};
  }
  if (!deleting && (typeof args.title !== 'string' || !args.title.trim() || !Array.isArray(args.details) ||
    args.details.some(line => typeof line !== 'string') || (args.summary != null && typeof args.summary !== 'string'))) {
    return {status:502,error:'El proveedor no devolvió un cambio de memoria válido.'};
  }
  if (existing) {
    args.topic = existing.category;
    if (!deleting) {
      const localDetails = detallesMemoria(existing).filter(line => existing !== selected || !safeDetails.includes(line));
      args.details = [...new Set([...(Array.isArray(args.details) ? args.details : []),...localDetails])];
      if (existing.summary && (existing !== selected || !safeSummary)) args.summary = existing.summary;
    }
  }
  const result = await ejecutarHerramienta(call.name,args,userId,null,null,{memoriaExacta:true});
  if (!result?.ok) return {status:503,error:result?.error || 'No se pudo guardar el cambio en Supabase.'};
  return {status:200,provider,reply:deleting ? 'He olvidado el bloque «' + result.bloques_eliminados[0] + '».' : 'Memoria guardada.'};
}

function construirTablaCalendario(dias = 21) {
  const hoyIso = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
  const [y, m, d] = hoyIso.split('-').map(Number);
  const lineas = [];
  for (let i = 0; i < dias; i++) {
    const dt = new Date(Date.UTC(y, m - 1, d + i, 12, 0, 0));
    const iso = dt.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
    const diaSem = dt.toLocaleDateString('es-ES', { timeZone: 'Europe/Madrid', weekday: 'long' });
    const etiqueta = i === 0 ? ' (HOY)' : (i === 1 ? ' (MAÑANA)' : '');
    lineas.push(`- ${iso} = ${diaSem}${etiqueta}`);
  }
  return lineas.join('\n');
}

function esComplejaHeuristica(texto = '') {
  return /reorgani|repart|distribuy|planific|organ[ií]z|strava|entreno|carrera|marat[oó]n|\b5k\b|\b10k\b|\b21k\b|sub\s*\d+|ritmo|pulsacion|cronograma|corrig|equivoc/i.test(texto);
}

function filtrarHerramientas(mensaje = '', soloConsulta = false) {
  const txt = String(mensaje || '');
  const todas = (assistantTools[0] && assistantTools[0].functionDeclarations) || [];

  const activas = new Set(['consultar_estado_dia']);

  const esDrive = /receta|nota|drive|doc\b|docs|apunte|carpeta|archivo|documento|ens[eé]ñame|ingredientes|cocin|plato|notion|\b(?:apunt[eé]|anot[eé]|escrib[ií])\s+(?:de|sobre)\b/i.test(txt) || Boolean(consultaReceta(txt));
  const esNutricion = /comid|com[ií]|cen[aeoé]|desayun|meriend|almuerz|kcal|calor|prote|(?:carbo)?hidratos|macro|peso|kilo|\bkg\b|grasa|m[uú]scul|composici[oó]n corporal|dieta/i.test(txt) && !/peces|perro|gato|mascota|arenero/i.test(txt);
  const esStrava = /strava|entren|corr[eioí]|carrera|bici|mtb|gimnasio|gym|pesas|pulsacion|ritmo|\bkm\b|marat[oó]n|\b5k\b|\b10k\b|\b21k\b|ciclismo/i.test(txt);
  const esCalendario = /calendario|evento|examen|cita|clase|hora|reuni[oó]n|quedada|cumple|recordatorio|agend|hoy|mañana|semana/i.test(txt);
  const esTareas = /tarea|tacha|completa|lista|upv|sketchbook|plan|reorgani|repart|pendiente|hecho|termin|acab|quit|borra|añad|crea|mueve|cambi|hoy|mañana|semana|entreg|trabaj|estudi|repas|ta4|\bte\b|peces|mascota|arenero|ya le|ya he/i.test(txt);

  if (esDrive) {
    ['listar_notas_drive', 'leer_nota_drive', 'crear_nota_drive', 'editar_nota_drive', 'organizar_nota_drive', 'borrar_nota_drive']
      .forEach(n => activas.add(n));
  }
  if (esNutricion) {
    ['registrar_comida', 'editar_comida', 'borrar_comida', 'consultar_comidas', 'registrar_peso', 'consultar_peso']
      .forEach(n => activas.add(n));
  }
  if (esCalendario || (!esDrive && !esNutricion && !esStrava)) {
    ['crear_evento', 'editar_evento', 'borrar_evento', 'consultar_calendario'].forEach(n => activas.add(n));
    if (/calendario/i.test(txt)) {
      ['crear_calendario', 'editar_calendario', 'borrar_calendario'].forEach(n => activas.add(n));
    }
  }
  if (esTareas || (!esDrive && !esNutricion && !esStrava)) {
    ['crear_tarea', 'editar_tarea', 'borrar_tarea', 'crear_tareas_lote', 'reorganizar_tareas_lote', 'borrar_tareas_lote']
      .forEach(n => activas.add(n));
    if (/lista|completad|limpi/i.test(txt)) {
      ['crear_lista', 'editar_lista', 'borrar_lista', 'limpiar_completadas'].forEach(n => activas.add(n));
    }
  }

  let filtradas = todas.filter(f => activas.has(f.name));
  if (soloConsulta) {
    filtradas = filtradas.filter(f => HERRAMIENTAS_SOLO_LECTURA.has(f.name));
  }
  return [{ functionDeclarations: filtradas.length > 0 ? filtradas : todas.filter(f => !soloConsulta || HERRAMIENTAS_SOLO_LECTURA.has(f.name)) }];
}

function construirToolsDesdeDominios(dominios = [], mensaje = '', soloConsulta = false) {
  if (!Array.isArray(dominios) || dominios.length === 0) {
    return filtrarHerramientas(mensaje, soloConsulta);
  }

  const txt = String(mensaje || '');
  const todas = (assistantTools[0] && assistantTools[0].functionDeclarations) || [];
  const domSet = new Set(dominios);

  if (/peces|perro|gato|mascota|arenero|ya he |ya le |ya lo |ya la /i.test(txt)) {
    domSet.add('tasks');
  }

  const activas = new Set(['consultar_estado_dia']);

  if (domSet.has('drive')) {
    ['listar_notas_drive', 'leer_nota_drive', 'crear_nota_drive', 'editar_nota_drive', 'organizar_nota_drive', 'borrar_nota_drive']
      .forEach(n => activas.add(n));
  }
  if (domSet.has('nutricion')) {
    ['registrar_comida', 'editar_comida', 'borrar_comida', 'consultar_comidas', 'registrar_peso', 'consultar_peso']
      .forEach(n => activas.add(n));
  }
  if (domSet.has('calendar')) {
    ['crear_evento', 'editar_evento', 'borrar_evento', 'consultar_calendario'].forEach(n => activas.add(n));
    if (/calendario/i.test(txt)) {
      ['crear_calendario', 'editar_calendario', 'borrar_calendario'].forEach(n => activas.add(n));
    }
  }
  if (domSet.has('tasks')) {
    ['crear_tarea', 'editar_tarea', 'borrar_tarea', 'crear_tareas_lote', 'reorganizar_tareas_lote', 'borrar_tareas_lote']
      .forEach(n => activas.add(n));
    if (/lista|completad|limpi/i.test(txt)) {
      ['crear_lista', 'editar_lista', 'borrar_lista', 'limpiar_completadas'].forEach(n => activas.add(n));
    }
  }

  let filtradas = todas.filter(f => activas.has(f.name));
  if (soloConsulta) {
    filtradas = filtradas.filter(f => HERRAMIENTAS_SOLO_LECTURA.has(f.name));
  }
  return [{ functionDeclarations: filtradas.length > 0 ? filtradas : todas.filter(f => !soloConsulta || HERRAMIENTAS_SOLO_LECTURA.has(f.name)) }];
}

function formatearErrorAmigable(error) {
  const msg = String((error && error.message) || error || '');
  if (/ECONNREFUSED|fetch failed/i.test(msg)) {
    return 'No se pudo conectar con el servicio configurado.';
  }
  if (/AbortError|aborted/i.test(msg)) {
    return 'El servicio superó el tiempo máximo de espera para esta petición.';
  }
  return mensajeErrorUsuario(msg);
}

function extraerRecibos(nombre, args, res) {
  if (!res || res.ok === false || res.error) return [];

  if (nombre === 'crear_evento') {
    return [{ type: 'CALENDAR', label: (res.titulo || args.title) + ' · ' + (res.inicio || args.start_time) }];
  }
  if (nombre === 'editar_evento') {
    return [{type:'CALENDAR',label:'Editado: ' + (res.titulo || args.new_title || args.search_title) + (res.inicio ? ' · ' + res.inicio : '')}];
  }
  if (nombre === 'borrar_evento') {
    return [{ type: 'CALENDAR', label: 'Borrado: ' + args.title }];
  }
  if (nombre === 'crear_tarea') {
    const lista = res.lista ? '[' + res.lista + '] ' : '';
    const f = res.fecha ? ' · ' + res.fecha : (args.due_date ? ' · ' + args.due_date : '');
    return [{ type: 'TASKS', label: lista + (res.tarea || args.title) + f }];
  }
  if (nombre === 'crear_tareas_lote' && Array.isArray(res.tareas_creadas)) {
    return res.tareas_creadas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: '[' + t.lista + '] ' + t.tarea + (t.fecha ? ' · ' + t.fecha : '')
      }));
  }
  if (nombre === 'editar_tarea') {
    const lista = res.lista ? '[' + res.lista + '] ' : '';
    const extra = args.completed ? ' (Hecha)' : (args.due_date ? ' → ' + args.due_date : '');
    return [{ type: 'TASKS', label: lista + (res.tarea || args.new_title || args.search_title) + extra }];
  }
  if (nombre === 'reorganizar_tareas_lote' && Array.isArray(res.tareas_reorganizadas)) {
    return res.tareas_reorganizadas
      .filter(t => t.ok)
      .map(t => ({ type: 'TASKS', label: t.tarea + ' → ' + t.nueva_fecha }));
  }
  if ((nombre === 'borrar_tarea' || nombre === 'borrar_tareas_lote') && Array.isArray(res.tareas_borradas)) {
    return res.tareas_borradas
      .filter(t => t.ok)
      .map(t => ({
        type: 'TASKS',
        label: 'Borrada: [' + t.lista + '] ' + t.tarea + (t.fecha ? ' · ' + t.fecha : '')
      }));
  }
  if (nombre === 'crear_nota_drive') {
    return [{ type: 'DRIVE', label: 'Creada: ' + (res.titulo || args.titulo) + ' [' + (res.carpeta || 'General') + ']' }];
  }
  if (nombre === 'editar_nota_drive') {
    return [{ type: 'DRIVE', label: 'Editada: ' + (res.titulo || args.titulo) }];
  }
  if (nombre === 'organizar_nota_drive') {
    return [{ type: 'DRIVE', label: (res.titulo || args.titulo) + ' → ' + (res.carpeta_nueva || args.nueva_carpeta) }];
  }
  if (nombre === 'borrar_nota_drive') {
    return [{ type: 'DRIVE', label: 'Papelera: ' + (res.titulo || args.titulo) }];
  }
  if (nombre === 'actualizar_bloque_memoria') {
    return [{ type: 'MEMORIA', label: args.title || args.topic || 'Actualizada' }];
  }
  if (nombre === 'registrar_comida') {
    return [{ type: 'NUTRICIÓN', label: args.description + ' (' + args.calories + ' kcal)' }];
  }
  if (nombre === 'registrar_peso') {
    return [{ type: 'PESO', label: args.weight_kg + ' kg' }];
  }
  return [];
}

function sanitizarHistorial(mensajes) {
  const limpio = [];
  for (const m of mensajes) {
    if (!m.content || !m.content.trim()) continue;
    if (limpio.length === 0 && m.role !== 'user') continue;
    if (limpio.length > 0 && limpio[limpio.length - 1].role === m.role) {
      limpio[limpio.length - 1].parts[0].text += '\n' + m.content;
    } else {
      limpio.push({ role: m.role, parts: [{ text: m.content }] });
    }
  }
  if (limpio.length > 0 && limpio[limpio.length - 1].role === 'user') {
    limpio.pop();
  }
  return limpio;
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({
      supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
      supabaseAnonKey: (process.env.SUPABASE_KEY || '').trim(),
      stravaClientId: (process.env.STRAVA_CLIENT_ID || '').trim()
    });
  }

  if (req.method === 'POST') {
    try {
      const authHeader = req.headers['authorization'];
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: '🔒 No autorizado. Inicia sesión.' });
      }

      const token = authHeader.split(' ')[1];
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);

      if (authError || !user) {
        return res.status(401).json({ error: '🔒 Sesión inválida o caducada.' });
      }

      const userId = user.id;
      const googleToken = req.headers['x-google-token'] || null;
      const googleRefreshToken = req.headers['x-google-refresh-token'] || null;

      if (googleRefreshToken) {
        await supabase
          .from('user_google_tokens')
          .upsert(
            {
              user_id: userId,
              refresh_token: googleRefreshToken,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'user_id' }
          );
      }

      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const memoriaChat = !body.mode && !body.syncTokenOnly && pideMemoria(body.message);
      const chat = !body.mode && !body.syncTokenOnly && typeof body.message === 'string';
      const messageForMemory = body.mode === 'plan_preview' ? body.mensaje ?? body.message :
        chat && !memoriaChat ? body.message : '';
      const facts = durableFacts(messageForMemory);
      const abierta = chat && esPreguntaAbierta(body.message);
      const completed = chat && !memoriaChat ? reportedCompletions(body.message) : [];
      const statement = chat && !facts.length ? implicitStatement(messageForMemory) : null;
      // One snapshot per authenticated request, shared by every model step and the final write.
      let snapshot;
      const memoria = () => snapshot ??= readTurnMemory(supabase,userId);
      async function responder(data, guardarConversacion = false, referenciaStrava = null) {
        if ((facts.length || completed.length) && !data.error) {
          const receipts = await saveTurnMemory(supabase,userId,await memoria(),facts,{completed});
          if (receipts?.length) {
            data = {...data,memoryUpdated:true,actions:[...(data.actions ?? []),...receipts]};
            if (guardarConversacion && !abierta && facts.length === 1 && facts[0].category.startsWith('rutina-')) {
              data.reply = 'He actualizado tu rutina en la memoria. La tendré en cuenta al preparar planes. Las tareas y citas existentes siguen igual.';
            }
          }
        }
        if (guardarConversacion) data.turnCreatedAt = await guardarTurnoRapido(userId,body.message,data.reply).catch(() => null);
        if (referenciaStrava) data = {...data,reply:data.reply + '\n\n' + referenciaStrava};
        if (snapshot && (await snapshot) === null) {
          data = {...data,memoryWarning:'No he podido leer tu memoria en este turno. Revisa las preferencias y los horarios.'};
        }
        return res.status(200).json(data);
      }
      const turno = chat ? ultimoTurno(body.history) : null;
      const today = madridToday();
      const primaryProvider = normalizarProveedor(process.env.LLM_PRIMARY_PROVIDER);
      const localChat = primaryProvider === 'local' || (!process.env.VERCEL && !primaryProvider);
      const peticionPlan = chat && pidePlanificacion(body.message);
      const peticionEvento = chat && pideAccionCalendario(body.message);
      async function guardarPausa(pause) {
        const rows = await memoria();
        const {fact,description,resume} = pause;
        const known = rows?.some(row => row.details?.includes(fact.text));
        const actions = known ? [] : await saveTurnMemory(supabase,userId,rows,[fact]);
        const reply = known || actions.length ?
          (known ? 'Ya tenía anotadas tus vacaciones ' : 'He guardado tus vacaciones ')+description+
          '. Durante esos días omitiré el horario habitual de clases. Volveré a aplicarlo el '+resume+'. Las citas del calendario siguen vigentes.' :
          'No he podido guardar el periodo sin clases. Revisa el panel de memoria antes de planificar.';
        const turnCreatedAt = await guardarTurnoRapido(userId,body.message,reply).catch(() => null);
        return res.status(200).json({reply,actions,docs:[],turnCreatedAt,provider:'formateador',...(actions.length && {memoryUpdated:true})});
      }
      const pausa = chat && !memoriaChat && !abierta && !peticionEvento && !peticionPlan && academicPause(body.message,today);
      if (pausa) return guardarPausa(pausa);
      const preguntaMemoria = chat && !memoriaChat && memoryQuery(body.message);
      if (preguntaMemoria) {
        const rows = await memoria();
        const dorsales = preguntaMemoria === 'revision' && rows && pendingBibDates(rows,today);
        let calendar;
        if (dorsales?.length) {
          calendar = await ejecutarAccionGoogle('consultar_calendario',{
            start_date:dorsales.map(d => d.start).sort()[0],end_date:dorsales.map(d => d.end).sort().at(-1)
          },googleToken,userId,googleRefreshToken,{
            ambito:ambitoAgenda('agenda de deporte'),soloContexto:true,signal:AbortSignal.timeout(7000)
          }).catch(() => ({ok:false}));
        }
        const reply = memoryAnswer(preguntaMemoria,rows,today,calendar);
        return responder({reply,actions:[],docs:[],provider:'formateador',newGoogleToken:calendar?._newGoogleAccessToken ?? null},true);
      }
      const receta = chat && consultaReceta(body.message);
      async function procesarTareas(orders) {
        const deps = crearGoogleTasksAdapter({userId,supabaseClient:supabase,accessToken:googleToken,refreshToken:googleRefreshToken});
        const result = await executeTaskInstructions(orders ?? [],userId,deps);
        return responder({...result,docs:[],provider:'formateador'},true);
      }
      const orders = chat && !abierta && !memoriaChat && !receta && !peticionEvento && !peticionPlan && taskInstructions(body.message);
      if (orders) {
        if (orders.every(order => order.title)) return procesarTareas(orders);
        if (localChat) return procesarTareas([]);
        const tasks = assistantTools[0].functionDeclarations.filter(f => ['editar_tarea','borrar_tarea'].includes(f.name));
        const {taskCalls} = await elegirAccionRapida(body.message,[{functionDeclarations:tasks}],today,{
          multiple:true,memory:compactMemory(await memoria() ?? [],body.message),reserveGroq:reservarGroq,
          instrucciones:'Devuelve una llamada por cada acción, indicando el título literal. Solo se admite completar o borrar una tarea concreta por frase. Ante dudas pide aclaración.'
        }).catch(() => ({}));
        return procesarTareas(taskCalls ? taskInstructions(body.message,taskCalls) : []);
      }
      const avances = chat && !abierta && !memoriaChat && !receta && progresoDirecto(body.message);
      const redistribuir = chat && !abierta && !memoriaChat && !receta && pideRedistribucion(body.message);
      const tipoReferencia = chat && !receta && !abierta && tipoReferenciaRapida(body.message);
      const entidad = turno ? entidadReciente(turno) : tipoReferencia ? await leerReferenciaRapida(userId) : null;
      const continuacion = chat && !facts.length && !statement && !avances && !redistribuir && (!cancelaBorradorEvento(body.message) || entidad?.tipo === 'evento')
        ? resolverContinuacion(body.message,turno,entidad,pistasEdicionEvento) : null;
      if (continuacion?.pregunta) return res.status(200).json({reply:continuacion.pregunta,actions:[],docs:[]});
      const accionCalendario = continuacion ? continuacion.referencia.tipo === 'evento' : peticionEvento;
      const crearEvento = accionCalendario && pideCrearEvento(body.message);
      const editarEvento = continuacion ? continuacion.call.name === 'editar_evento' : accionCalendario && pideEditarEvento(body.message);
      const analizarNota = !body.mode && pideSintesisNota(body.message);
      const declaracion = chat && Boolean(facts.length || statement) && !redistribuir && !peticionPlan;
      const conversacion = (abierta || declaracion) && !continuacion && !memoriaChat && !accionCalendario && !analizarNota && !receta;
      const ambito = chat && !continuacion && !conversacion && ambitoAgenda(body.message);
      const agendaDirecta = chat && !continuacion && consultaAgenda(body.message,today);
      const lecturaDirigida = continuacion || conversacion || agendaDirecta || ambito || analizarNota || receta || tipoReferencia;
      const planSolicitado = peticionPlan && !avances && !memoriaChat && !lecturaDirigida;
      const consultaStrava = !planSolicitado && !body.mode && !body.syncTokenOnly && !memoriaChat && !accionCalendario && !lecturaDirigida && detectarConsultaStrava(body.message);
      const directo = avances && !lecturaDirigida && !consultaStrava && !accionCalendario;
      const mode = (redistribuir && !accionCalendario) || planSolicitado
        ? 'plan_preview' : body.mode;
      async function procesarPlan(mode) {
        const result = await ejecutarModoPlan({...body, mode}, {userId, supabaseClient:supabase,
          memoria:mode === 'plan_preview' ? memoria() : undefined,
          accessToken:googleToken, refreshToken:googleRefreshToken});
        const payload = mode === 'plan_preview' ? {...result.body, mode} : result.body;
        return result.status === 200 ? responder(payload) : res.status(result.status).json(payload);
      }
      if (mode === 'plan_preview' || mode === 'plan_apply') return procesarPlan(mode);

      if (body.syncTokenOnly) {
        const { data: st } = await supabase
          .from('user_strava_tokens')
          .select('user_id')
          .eq('user_id', userId)
          .single();
        return res.status(200).json({ ok: true, stravaConnected: Boolean(st) });
      }

      if (body.mode === 'strava_exchange' && body.code) {
        await intercambiarCodigoStrava(userId, body.code);
        return res.status(200).json({ ok: true, stravaConnected: true });
      }

      if (body.mode === 'list_memories') {
        const {data:mems,error} = await leerMemorias(userId);
        if (error) return res.status(503).json({error:'No se pudieron leer las memorias en Supabase.'});
        return res.status(200).json({memories:memoriasParaPanel(mems || [])});
      }

      if (body.mode === 'delete_memory') {
        if (typeof body.memoryId !== 'string' || !body.memoryId.trim()) return res.status(400).json({error:'Falta el ID de la memoria.'});
        const {data,error} = await supabase.from('user_memories').delete()
          .eq('id',body.memoryId).eq('user_id',userId).select('id');
        if (error) return res.status(503).json({error:'No se pudo borrar la memoria en Supabase.'});
        if (!data?.length) return res.status(404).json({error:'El bloque de memoria ya no está disponible.'});
        return res.status(200).json({ok:true});
      }

      if (body.mode === 'edit_memory_prompt' || memoriaChat) {
        const instruction = memoriaChat ? body.message : body.instruction;
        if (typeof instruction !== 'string' || !instruction.trim()) return res.status(400).json({error:'Falta la instrucción para editar la memoria.'});
        const {status,error,reply,provider} = await editarMemoriaCloud(instruction,memoriaChat ? null : body.activeTopic,userId);
        if (error) return memoriaChat ? res.status(status === 400 ? 200 : status).json({reply:error,error,actions:[],docs:[]}) :
          res.status(status).json({error});
        if (memoriaChat) return res.status(200).json({reply,provider,actions:[],docs:[]});
        const {data:memories,error:errorLectura} = await leerMemorias(userId);
        return res.status(200).json({ok:true,reply,provider,memories:memories ? memoriasParaPanel(memories) : undefined,
          aviso:errorLectura ? 'El cambio se guardó, pero no se pudo recargar la memoria.' : undefined});
      }

      if (body.mode === 'transcribe') {
        if (!body.audioBase64) return res.status(400).json({error:'Falta el audio.'});
        const cleanMime = (body.mimeType || 'audio/webm').split(';')[0];
        return res.status(200).json(await transcribirAudio(body.audioBase64, cleanMime));
      }

      if (body.truncateFromIso) {
        await supabase
          .from('chat_messages')
          .delete()
          .eq('user_id', userId)
          .gte('created_at', body.truncateFromIso);
      }

      if (directo) {
        const deps = crearGoogleTasksAdapter({userId,supabaseClient:supabase,accessToken:googleToken,refreshToken:googleRefreshToken});
        const {reply,actions} = await registrarProgreso(userId,avances,deps);
        const turnCreatedAt = await guardarTurnoRapido(userId,body.message,reply);
        return responder({reply,actions,docs:[],turnCreatedAt,provider:'formateador'});
      }

      if (chat && /^(?:vale )?(?:ya )?(?:lo tengo todo|tengo todo esto|esta todo) (?:entregado|terminado|enviado)$/.test(claveMemoria(body.message))) {
        return res.status(200).json({reply:'¿Qué entregas has terminado? Dime los títulos o códigos para actualizar solo esas.',actions:[],docs:[]});
      }

      // A standalone delivery report is a statement, not an instruction to
      // mutate an unrelated Google task or list the entire agenda.
      if (completed.length && !facts.length && !accionCalendario && !lecturaDirigida &&
          !/[,;\n]|[.!]\s+\S/.test(body.message)) {
        const actions = await saveTurnMemory(supabase,userId,await memoria(),[],{completed});
        const reply = actions.length ? 'He pasado la entrega de '+completed[0].toUpperCase()+' al historial de memoria.' :
          'No he podido confirmar un cambio en la memoria. Puedes revisar la entrega en el panel. Tus tareas siguen igual.';
        const turnCreatedAt = await guardarTurnoRapido(userId,body.message,reply);
        return res.status(200).json({reply,actions,docs:[],turnCreatedAt,provider:'formateador',
          ...(actions.length > 0 && {memoryUpdated:true})});
      }

      if (chat && !localChat && !continuacion && !accionCalendario && !conversacion && !receta && !analizarNota &&
          (consultaStrava || ambito || agendaDirecta) && lecturaAmbigua(body.message)) {
        const intent = await aclararLectura(body.message,today,{
          memory:compactMemory(await memoria() ?? [],body.message,{topical:true}),reserveGroq:reservarGroq
        }).catch(() => null);
        if (intent?.destino === 'plan_preview') return procesarPlan('plan_preview');
        if (intent?.destino === 'consejo') return conversar(intent.fuentes);
      }
      if (consultaStrava) {
        const result = await consultarEntrenosStrava(userId,consultaStrava);
        const reading = await redactarLecturaRapida('consultar_entrenos_strava',result,body.message);
        // Keep the user's activity data out of both model context and stored chat turns.
        return res.status(200).json({...reading,actions:[],docs:[]});
      }

      async function conversar(sources) {
        const {suggestion,referenciaStrava,...respuesta} = await contestarPregunta({
          message:body.message,userId,googleToken,googleRefreshToken,local:localChat,memoria:memoria(),
          soloConversar:declaracion && !abierta,statement,hoy:today,sources:Array.isArray(sources) ? sources : []
        });
        if (suggestion) facts.push(suggestion);
        return responder(respuesta,true,referenciaStrava);
      }
      if (conversacion) return conversar();
      if (!localChat || continuacion || ambito || agendaDirecta) {
        const mensajeActual = body.message;
        if (typeof mensajeActual !== 'string' || !mensajeActual.trim()) return res.status(400).json({error:'Falta el mensaje.'});
        const pendiente = !body.mode && !lecturaDirigida && !accionCalendario &&
          await leerPeticionEventoPendiente(userId,mensajeActual,body.history);
        if (pendiente && cancelaBorradorEvento(mensajeActual)) {
          const reply = 'He descartado la creación del evento.';
          const turnCreatedAt = await guardarTurnoRapido(userId,mensajeActual,reply);
          return res.status(200).json({reply,actions:[],docs:[],provider:'formateador',turnCreatedAt});
        }
        const peticionCalendario = accionCalendario || Boolean(pendiente);
        const peticionEventoNuevo = crearEvento || Boolean(pendiente);
        const message = pendiente ? pendiente + '\n' + mensajeActual : mensajeActual;
        const referencia = continuacion?.referencia ?? (tipoReferencia && (tipoReferencia === 'cualquiera' || entidad?.tipo === tipoReferencia) ? entidad : null);
        if (tipoReferencia && !referencia) {
          const objeto = tipoReferencia === 'tarea' ? 'de la tarea' : tipoReferencia === 'nota' ? 'de la nota o receta' : 'de la tarea o nota';
          return res.status(200).json({reply:`¿Puedes confirmar el título ${objeto}?`,actions:[],docs:[]});
        }
        const consultarNotaAnterior = referencia?.tipo === 'nota' && (analizarNota ||
          /^(?:abre|muestra|lee|busca|dime|lleva|tiene|cuanto tiempo|a cuantos grados|adapta las cantidades)\w*\b/.test(claveMemoria(message)));
        const mostrarContenido = analizarNota || receta?.detalle || (consultarNotaAnterior &&
          /^(?:lleva|tiene|cuanto tiempo|a cuantos grados|adapta las cantidades)\b/.test(claveMemoria(message)));
        const notaSeleccionada = receta ? {titulo:receta.titulo,carpeta:'Recetas'} :
          consultarNotaAnterior ? {titulo:referencia.titulo,carpeta:referencia.carpeta} : null;
        let declaraciones = filtrarHerramientas(message)[0].functionDeclarations;
        if (peticionCalendario) {
          const borrarEvento = /^(?:y )?(?:borr|elimin|cancel)\w*\b/.test(claveMemoria(message)) &&
            !/^(?:y )?\w+ (?:el |mi )?calendario\b/.test(claveMemoria(message));
          const herramienta = peticionEventoNuevo ? 'crear_evento' : editarEvento ? 'editar_evento' : borrarEvento ? 'borrar_evento' : null;
          declaraciones = assistantTools[0].functionDeclarations.filter(f => herramienta ? f.name === herramienta :
            /calendario|evento/.test(f.name) && f.name !== 'consultar_calendario');
        }
        else if (analizarNota) declaraciones = declaraciones.filter(f => f.name === 'leer_nota_drive');
        else if (referencia?.tipo === 'tarea') {
          const accion = /^(?:borr|elimin|quit|suprim)\w*\b/.test(claveMemoria(message)) ? 'borrar_tarea' : 'editar_tarea';
          declaraciones = assistantTools[0].functionDeclarations.filter(f => f.name === accion);
        }
        else declaraciones = declaraciones.filter(f => !/memoria|_lote$|limpiar_completadas|borrar_lista/.test(f.name));
        const accionSobreTareas = referencia?.tipo === 'tarea' || (declaraciones.some(f => f.name === 'borrar_tarea') &&
          /\b(?:borr|elimin|quit|suprim|tach|marc|complet|edit|cambi|muev|mov|cre|anad|añad|agreg)\p{L}*\b/iu.test(message) &&
          /\b(?:tareas?|subtareas?|listas?|sketchbook|upv|tach\p{L}*|pendientes?|atrasad[ao]s?)\b/iu.test(message));
        const [catalogo,memorias] = await Promise.all([
          peticionCalendario ? ejecutarHerramienta('listar_calendarios_google',{},userId,googleToken,googleRefreshToken) :
            accionSobreTareas && !notaSeleccionada ? ejecutarHerramienta('listar_listas_tasks',{},userId,googleToken,googleRefreshToken) : null,
          agendaDirecta ? [] : memoria(),
        ]);
        if (peticionCalendario && !catalogo?.ok) return res.status(200).json({reply:catalogo?.error || 'No pude consultar los calendarios de Google.',actions:[],docs:[]});
        const borradorEvento = peticionEventoNuevo ? borradorEventoNuevo(message,catalogo.nombresEditables) : null;
        if (borradorEvento?.pregunta) {
          const turnCreatedAt = await guardarTurnoRapido(userId,message,borradorEvento.pregunta);
          return res.status(200).json({reply:borradorEvento.pregunta,actions:[],docs:[],provider:'formateador',turnCreatedAt});
        }
        const directa = continuacion?.call ?? (agendaDirecta || (ambito ? {name:'consultar_estado_dia',args:{}} : null));
        const memory = compactMemory(memorias ?? [],mensajeActual);
        const {call,taskCalls,text,provider} = directa ? {call:directa} : notaSeleccionada ? {call:{name:'leer_nota_drive',args:notaSeleccionada}} :
          await elegirAccionRapida(message,[{functionDeclarations:declaraciones}],today,
          {memory,orientar:chat && !peticionCalendario && !analizarNota && !referencia,
            listasGoogle:catalogo?.listas?.map(lista => lista.title),calendariosGoogle:catalogo?.nombresEditables,borradorEvento,referencia,reserveGroq:reservarGroq})
          .catch(error => {
            // Recover only an unambiguous, read-only daily status request.
            if (/^\s*¿?\s*(?:qu[eé] (?:tareas? )?tengo(?: pendientes?)?|cu[aá]les son mis tareas pendientes)(?: para)? hoy\s*[?!.]*\s*$/i.test(message)) {
              return {call:{name:'consultar_estado_dia',args:{}}};
            }
            throw error;
          });
        if (taskCalls) return procesarTareas(taskInstructions(mensajeActual,taskCalls));
        if (call?.name === 'orientar_peticion') {
          const {destino,fuentes} = call.args ?? {};
          if (destino === 'plan_preview') return procesarPlan('plan_preview');
          if (destino === 'consejo') return conversar(fuentes);
          const pause = destino === 'pausa_academica' && academicPause(mensajeActual,today,true);
          if (pause) return guardarPausa(pause);
          return res.status(200).json({reply:'¿Qué días concretos estarás sin clase?',actions:[],docs:[]});
        }
        if (['consultar_calendario','consultar_estado_dia'].includes(call?.name) && pideModificarEntidad(message)) {
          return res.status(200).json({reply:'¿Puedes confirmar el título exacto y el cambio que quieres hacer?',actions:[],docs:[]});
        }
        if (peticionCalendario && !call) {
          const pregunta = text?.match(/¿[^?\n]+\?/)?.[0];
          const reply = pregunta && !/\b(?:acceso|permiso|puedo modificar)\b/i.test(pregunta) ? mensajeErrorUsuario(pregunta) :
            peticionEventoNuevo ? '¿Puedes confirmar el título, la fecha y la hora del evento?' :
              '¿Puedes confirmar qué evento quieres cambiar y cómo?';
          return res.status(200).json({reply,actions:[],docs:[],provider:provider ?? 'formateador'});
        }
        if (analizarNota && !notaSeleccionada && call) {
          const tituloPedido = claveMemoria(call.args?.titulo);
          if (!tituloPedido || !(' ' + claveMemoria(message) + ' ').includes(' ' + tituloPedido + ' ')) {
            return res.status(200).json({reply:'Indica el título exacto de la nota que quieres analizar.',actions:[],docs:[]});
          }
        }
        const args = {...call?.args};
        if (referencia?.tipo === 'tarea' && call?.name === 'editar_tarea') {
          args.search_title = referencia.titulo;
          args.category = referencia.lista;
        } else if (referencia?.tipo === 'tarea' && call?.name === 'borrar_tarea') {
          args.query = referencia.titulo;
          args.lista = referencia.lista;
        }
        const result = call ? await ejecutarHerramienta(call.name,args,userId,
          catalogo?._newGoogleAccessToken || googleToken,googleRefreshToken,
          {mensaje:continuacion?.mensaje ?? message,listas:catalogo?.listas,calendarios:catalogo?.calendarios,borradorEvento,editarEvento,
            reciboEventoReciente:turno?.respuesta,eventoExacto:continuacion?.referencia.tipo === 'evento' ? referencia : null,ambito,
            agendaDirecta:Boolean(agendaDirecta),soloContexto:Boolean(agendaDirecta),
            notaExacta:!receta && (analizarNota || consultarNotaAnterior || referencia?.tipo === 'nota'),tareaExacta:referencia?.tipo === 'tarea'}) : null;
        const actions = result ? extraerRecibos(call.name,args,result) : [];
        const docs = result?._docPreview ? [result._docPreview] : [];
        const reading = mostrarContenido && result ?
          result.ok ? await sintetizarNotaSolicitada(message,result.contenido_markdown,{memory,reserveGroq:reservarGroq,receta:Boolean(receta)}) :
            {reply:mensajeErrorUsuario(result.error) || 'No pude leer la nota solicitada.',provider:'formateador'} :
          HERRAMIENTAS_SOLO_LECTURA.has(call?.name) ? await redactarLecturaRapida(call.name,result,message,today,{memory,memorias,reserveGroq:reservarGroq,ambito}) : null;
        const reply = mensajeErrorUsuario(result?.error) || reading?.reply || (result ? (result.mensaje || actions.map(a => a.label).join('\n') ||
          'Acción completada.') : (mensajeErrorUsuario(text) || 'Indica la acción que quieres realizar.'));
        const respuestaGuardada = call?.name === 'leer_nota_drive' && result?.ok ? confirmarNotaDrive(result) : mostrarContenido ? null : reply;
        const turnCreatedAt = respuestaGuardada ? await guardarTurnoRapido(userId,mensajeActual,respuestaGuardada) : undefined;
        return responder({reply,actions,docs,turnCreatedAt,provider:reading?.provider ?? provider ?? 'formateador',
          ...(reading?.referencia && {referencia:reading.referencia}),
          newGoogleToken:result?._newGoogleAccessToken ?? catalogo?._newGoogleAccessToken ?? null});
      }
      const hace3Horas = new Date(Date.now() - 3 * 3600 * 1000).toISOString();

      const [memoriasUsuario, ctxRes] = await Promise.all([
        memoria(),
        supabase
          .from('chat_messages')
          .select('role, content')
          .eq('user_id', userId)
          .gte('created_at', hace3Horas)
          .order('created_at', { ascending: false })
          .limit(6)
      ]);

      const historialRecienteBD = sanitizarHistorial((ctxRes.data || []).reverse());
      const bloqueMemoriaTexto = withMemory('',compactMemory(memoriasUsuario ?? [],body.message));

      const { message } = body;
      const inicioReq = Date.now();

      const ahora = new Date();
      const hoyIso = ahora.toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' });
      const fechaLegible = ahora.toLocaleDateString('es-ES', {
        timeZone: 'Europe/Madrid',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
      const horaLegible = ahora.toLocaleTimeString('es-ES', {
        timeZone: 'Europe/Madrid',
        hour: '2-digit',
        minute: '2-digit'
      });
      const horaNum = Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Madrid',
          hour: '2-digit',
          hour12: false
        }).format(ahora)
      );
      const avisoHorario = horaNum >= 21
        ? 'ATENCIÓN HORARIA: Ya son las ' + horaLegible + ' (noche). El día de HOY ya terminó: NO programes bloques de trabajo para HOY salvo que el usuario diga expresamente que lo hará esta misma noche; empieza a repartir desde MAÑANA.'
        : (horaNum >= 18
          ? 'ATENCIÓN HORARIA: Ya son las ' + horaLegible + ' (tarde/noche). Pon en HOY solo 1-2 tareas ligeras o lo que el usuario diga que hará hoy, y reparte el resto desde MAÑANA.'
          : 'Son las ' + horaLegible + '. Reparte la carga de HOY de forma realista según las horas restantes.');

      const tablaCalendario = construirTablaCalendario(21);

      const reiniciarContexto = /ignora.*anterior|desde cero|olvida lo anterior/i.test(message);
      const historialUsado = reiniciarContexto ? [] : historialRecienteBD;

      const decisionRouter = await clasificarPeticionConContexto(message, historialUsado,{memoria:bloqueMemoriaTexto});

      const contextoHeuristica = historialUsado.slice(-2)
        .map(m => (m.parts || []).map(p => p.text || '').join(' '))
        .join(' ') + ' ' + message;

      const pareceSoloConsulta = /^(?:dime|ens[eé]ñame|mu[eé]strame|lista|qu[eé]\s+tengo|cu[aá]les\s+son|p[aá]same|res[uú]meme|c[oó]mo\s+(?:tengo|est[aá]|va))/i.test(message.trim())
        && !/\b(?:reorganiza|reorgan[ií]zame|reparte|rep[aá]rteme|distribuye|distrib[uú]yeme|planifica|planif[ií]came|mueve|mu[eé]veme|borra|b[oó]rrame|elimina|crea|cr[eé]ame|añade|añ[aá]deme|marca|m[aá]rcame|tacha|completa|pon|ponme|cambia|actualiza|edita|guarda|registra)\b/i.test(message);

      const esSoloConsulta = pareceSoloConsulta || Boolean(decisionRouter && decisionRouter.soloConsulta);

      const esPeticionCompleja = !esSoloConsulta && (
        decisionRouter
          ? decisionRouter.compleja
          : (esComplejaHeuristica(contextoHeuristica) || message.length > 350)
      );

      const usarPensamiento = esPeticionCompleja && !esSoloConsulta;
      const domsRouter = decisionRouter ? decisionRouter.dominios : [];

      const esPlanificacionCompleja = usarPensamiento && (
        domsRouter.includes('tasks') ||
        /tarea|reorgani|repart|planific|sketchbook|entrega|trabajo|estudi|puente|libre|asignatura|upv/i.test(message)
      ) && !domsRouter.includes('strava');

      const toolsActivas = decisionRouter
        ? construirToolsDesdeDominios(decisionRouter.dominios, message, esSoloConsulta)
        : filtrarHerramientas(message, esSoloConsulta);

      // Pre-carga automática de Google Tasks y Calendar
      let refreshedGoogleToken = null;
      let bloqueEstadoTiempoReal = '';
      let estadoPrevio = null;

      const necesitaEstadoGoogle =
        esPeticionCompleja ||
        domsRouter.includes('tasks') ||
        domsRouter.includes('calendar') ||
        /tarea|lista|upv|calendario|evento|agenda|reorgani|hoy|mañana|semana|examen|entrega|peces|mascota|arenero/i.test(message);

      if (necesitaEstadoGoogle) {
        estadoPrevio = await ejecutarHerramienta(
          'consultar_estado_dia',
          {},
          userId,
          googleToken,
          googleRefreshToken
        );
        if (estadoPrevio && estadoPrevio._newGoogleAccessToken) {
          refreshedGoogleToken = estadoPrevio._newGoogleAccessToken;
        }
        if (estadoPrevio && estadoPrevio.google_conectado) {
          bloqueEstadoTiempoReal = [
            '',
            '=== ESTADO ACTUAL EN TIEMPO REAL (GOOGLE TASKS Y CALENDAR) ===',
            'Listas de Tasks disponibles: ' + JSON.stringify(estadoPrevio.listas_tasks_disponibles_del_usuario || []),
            'Tareas actuales por lista: ' + JSON.stringify(estadoPrevio.tareas_por_lista || {}),
            'Calendarios disponibles: ' + JSON.stringify(estadoPrevio.calendarios_disponibles_del_usuario || []),
            'Eventos actuales en Calendar (próximos 21 días): ' + JSON.stringify(estadoPrevio.eventos_calendario || {}),
            'REGLA DE USO: Ya tienes arriba las tareas y eventos reales. Úsalos directamente (no hace falta llamar a consultar_estado_dia al inicio) y NUNCA crees en Calendar un evento que ya figure arriba.',
            '=============================================================='
          ].join('\n');
        } else if (estadoPrevio && estadoPrevio.error_google) {
          bloqueEstadoTiempoReal = '\n=== ESTADO GOOGLE ===\nError de conexión con Google: ' + estadoPrevio.error_google + '\n=====================';
        }
      }

      // PASO 1 (solo en planificaciones complejas): extraer checklist exhaustivo desde el audio/texto en bruto
      let inventarioExtraido = null;
      let bloqueInventario = '';

      if (esPlanificacionCompleja && estadoPrevio && estadoPrevio.google_conectado) {
        inventarioExtraido = await extraerInventarioPeticion(message, {
          tablaCalendario,
          memoria: bloqueMemoriaTexto,
          listasTasks: estadoPrevio.listas_tasks_disponibles_del_usuario || [],
          eventosCalendar: estadoPrevio.eventos_calendario || {},
          avisoHorario
        });

        if (inventarioExtraido && Array.isArray(inventarioExtraido.items_pendientes) && inventarioExtraido.items_pendientes.length > 0) {
          bloqueInventario = [
            '',
            '=== INVENTARIO VERIFICADO EXTRAÍDO DEL MENSAJE (CHECKLIST OBLIGATORIO) ===',
            JSON.stringify(inventarioExtraido, null, 2),
            'Respeta las cantidades, fechas y títulos de los pendientes. Reorganizar una lista no autoriza a borrarla ni a eliminar sus tareas. Si eventos_nuevos_calendar está vacío [], NO llames a crear_evento.',
            '=========================================================================='
          ].join('\n');
        }
      }

      const systemInstruction = [
        'Eres Jarvis, un asistente personal inteligente, adaptable y multiusuario.',
        'Hoy es ' + fechaLegible + ' y son las ' + horaLegible + '.',
        avisoHorario,
        '',
        '=== CALENDARIO EXACTO (PRÓXIMOS 21 DÍAS) ===',
        tablaCalendario,
        'REGLA DE FECHAS: NUNCA calcules días de la semana de cabeza. Consulta SIEMPRE esta tabla exacta para escribir el día de la semana correcto de cada fecha YYYY-MM-DD.',
        '============================================',
        bloqueEstadoTiempoReal,
        bloqueInventario,
        '',
        '=== MEMORIA VIVA DEL USUARIO (POR TEMAS) ===',
        bloqueMemoriaTexto,
        '============================================',
        '',
        'ESTILO Y CONSCIENCIA TEMPORAL:',
        '- Tono natural, cercano, directo y resolutivo. Sin sermones ni relleno.',
        '- Breve en acciones rápidas; claro y estructurado en planificaciones o análisis.',
        '- Al resumir hoy, céntrate en lo que queda pendiente a partir de las ' + horaLegible + '; no recuerdes clases ni eventos ya terminados.',
        '',
        'REGLAS DE EJECUCIÓN (OBLIGATORIAS):',
        '1. Agrupa solo las acciones independientes solicitadas. Nunca borres y recrees una tarea para actualizarla.',
        '2. QUÉ HERRAMIENTA USAR SEGÚN EL MENSAJE:',
        '   - Si el usuario informa de que YA HA HECHO algo que coincide con una tarea pendiente (ej: "ya le he dado de comer a los peces"), marca la tarea como completada con editar_tarea(search_title, category, completed: true) SIN preguntar.',
        '   - Si el usuario solo pide VER o LISTAR tareas/calendario (aunque diga "porque vamos a reorganizarlas"), muestra el resumen claro y NO modifiques nada.',
        '   - GOOGLE CALENDAR (crear_evento): úsalo ÚNICAMENTE si el usuario pide añadir un evento/cita/examen NUEVO que NO aparezca ya en "Eventos actuales en Calendar" (aunque tenga un nombre parecido). NUNCA crees eventos ni dupliques carreras/exámenes/entregas ya agendados al reorganizar Google Tasks. Si creas un evento académico nuevo (examen, exposición, clase), consulta SIEMPRE el horario real de esa asignatura en la Memoria Viva (ej: si la clase es de 12:00 a 14:00, ponlo en ese horario, jamás inventes las 09:00).',
        '   - Conserva los ID al reprogramar. Solo borra por orden explícita. «Me he quitado» o «ya he hecho» expresan progreso, nunca borrado.',
        '   - Notas, recetas, apuntes o documentos: usa las herramientas de Google Drive (*_nota_drive).',
        '',
        '3. GOOGLE TASKS:',
        '   - Conserva los bloques ya creados. Descuenta solo las unidades realizadas y completa el bloque cuando no quede ninguna.',
        '   - Usa SOLO las categorías y nombres que mencione el usuario; nunca inventes subtipos que no haya pedido.',
        '   - Para borrar por palabras del título o por cantidad usa borrar_tarea con query, cantidad y filtros. Indica lista solo si el usuario nombra una lista real. Para borrar_tareas_lote indica category.',
        '   - En search_title pasa SOLO el campo "titulo" literal devuelto en las tareas actuales.',
        '',
        '4. PLANIFICACIÓN, DUDAS REALES, ANTICIPACIÓN Y EQUILIBRIO:',
        '   - DUDAS REALES: Si en una planificación compleja faltan datos clave (fechas sin definir, proyectos grandes cuya división depende del usuario, o dudas en dudas_criticas del inventario), pregunta primero en 2-3 puntos ultra concretos ANTES de crear las tareas. Si todo está claro (o el usuario acaba de resolver tus dudas), ejecuta los cambios directamente sin pedir confirmación genérica.',
        '   - PRIORIDAD DEL MENSAJE ACTUAL: Manda siempre lo que dice el usuario ahora sobre cualquier cifra antigua de la memoria.',
        '   - ANTICIPACIÓN: Aprovecha los días libres o vacíos entre hitos para adelantar trabajos grandes (1 a 3 días antes de la entrega, dividiendo un proyecto grande en 2-3 bloques de trabajo si hace falta) en lugar de dejarlo todo para el mismo día de entrega.',
        '   - ESTUDIO: Añade sesiones explícitas de estudio/repaso en los días previos a cada examen.',
        '   - EQUILIBRIO DIARIO: Reparte la carga de forma equilibrada entre TODOS los días disponibles respetando días preferidos y el aviso horario.',
        '   - En tu razonamiento interno sé breve y directo: haz el reparto una sola vez y llama enseguida a las herramientas.',
        '',
        '5. GOOGLE DRIVE, RECETAS Y NOTAS AUTO-ORGANIZADAS (Carpeta Jarvis/):',
        '   - Cuando uses leer_nota_drive, crear_nota_drive o editar_nota_drive, la app renderiza automáticamente un visor interactivo con el documento LITERAL debajo de tu mensaje. Por tanto, NO copies ni repitas toda la receta o nota en tu respuesta de texto: limítate a confirmar brevemente ("Aquí tienes la receta..." o "Guardada en Jarvis/Recetas...") y comenta solo lo específico que te pregunte.',
        '   - Auto-organización: clasifica siempre las notas en subcarpetas claras (Recetas, Académico, Proyectos, Personal, etc.). Si al consultar o editar notas detectas que una encaja claramente mejor en otra carpeta, muévela con organizar_nota_drive y avisa brevemente.',
        '',
        '6. CONTINUIDAD, CORRECCIONES Y COHERENCIA:',
        '   - Atiende ÚNICAMENTE al ÚLTIMO mensaje; usa el historial solo como contexto y jamás re-ejecutes turnos pasados.',
        '   - Tu resumen final al usuario debe coincidir 100% con las tareas, fechas y eventos REALES devueltos en el JSON de las herramientas: nunca enumeres tareas que no creaste ni cambies sus fechas en el texto.',
        '',
        '7. MEMORIA VIVA Y OTROS SERVICIOS:',
        '   - La aplicación gestiona la memoria. No confirmes escrituras de memoria.',
        '   - Si hay error de conexión con Google, muéstralo exactamente.',
        contextoChatStrava,
        '   - NUTRICIÓN/PESO: usa las herramientas de comidas y peso solo cuando el usuario mencione SU propia comida o peso.'
      ].join('\n');

      let contents = historialUsado.concat([
        { role: 'user', parts: [{ text: message }] }
      ]);

      const pensarPrimeraLlamada = usarPensamiento && Boolean(bloqueEstadoTiempoReal);
      let response = await llamarOllamaLocal({
        contents,
        config: { systemInstruction, tools: toolsActivas }
      }, {
        think: pensarPrimeraLlamada,
        timeoutMs: pensarPrimeraLlamada ? 240000 : 90000
      });

      const actionsExecuted = [];
      const docsToPreview = [];
      const tareasPlanActual = [];

      function registrarEnPlanActual(nombre, res) {
        if (!res || res.ok === false) return;
        if (nombre === 'crear_tarea') {
          tareasPlanActual.push({ lista: res.lista, tarea: res.tarea, fecha: res.fecha });
        } else if (nombre === 'crear_tareas_lote' && Array.isArray(res.tareas_creadas)) {
          for (const t of res.tareas_creadas) {
            if (t.ok) tareasPlanActual.push({ lista: t.lista, tarea: t.tarea, fecha: t.fecha });
          }
        } else if (nombre === 'reorganizar_tareas_lote' && Array.isArray(res.tareas_reorganizadas)) {
          for (const t of res.tareas_reorganizadas) {
            if (!t.ok) continue;
            const existente = tareasPlanActual.find(x => x.tarea === t.tarea && x.fecha === t.fecha_anterior);
            if (existente) {
              existente.fecha = t.nueva_fecha;
            } else {
              tareasPlanActual.push({ lista: t.lista, tarea: t.tarea, fecha: t.nueva_fecha });
            }
          }
        }
      }

      async function ejecutarLlamadaIndividual(call) {
        const resultadoBD = await ejecutarHerramienta(
          call.name,
          call.args,
          userId,
          refreshedGoogleToken || googleToken,
          googleRefreshToken,
          {mensaje:message,reciboEventoReciente}
        );

        if (resultadoBD && resultadoBD._newGoogleAccessToken) {
          refreshedGoogleToken = resultadoBD._newGoogleAccessToken;
        }

        if (resultadoBD && resultadoBD._docPreview) {
          const idxExist = docsToPreview.findIndex(d => d.id === resultadoBD._docPreview.id);
          if (idxExist >= 0) {
            docsToPreview[idxExist] = resultadoBD._docPreview;
          } else {
            docsToPreview.push(resultadoBD._docPreview);
          }
        }

        actionsExecuted.push(...extraerRecibos(call.name, call.args, resultadoBD));
        registrarEnPlanActual(call.name, resultadoBD);

        const limpioModelo = (resultadoBD && typeof resultadoBD === 'object')
          ? Object.assign({}, resultadoBD)
          : resultadoBD;
        if (limpioModelo && typeof limpioModelo === 'object') {
          delete limpioModelo._newGoogleAccessToken;
          delete limpioModelo._docPreview;
        }

        if ((call.name === 'borrar_tarea' || call.name === 'borrar_tareas_lote' || call.name === 'vaciar_tareas_lista') && limpioModelo && Array.isArray(limpioModelo.tareas_borradas)) {
          const borradasOk = limpioModelo.tareas_borradas.filter(t => t.ok).length;
          const fallidas = limpioModelo.tareas_borradas.filter(t => !t.ok).length;
          delete limpioModelo.tareas_borradas;
          limpioModelo.resumen_borrado = 'Se eliminaron ' + borradasOk + ' tareas' + (fallidas > 0 ? ' (fallaron ' + fallidas + ')' : '') + '. Si el usuario solo pidió borrar, confírmalo brevemente sin crear nada nuevo.';
        }

        if (resultadoBD && resultadoBD._docPreview && limpioModelo && typeof limpioModelo === 'object') {
          limpioModelo.nota_ui = 'El visor de abajo YA muestra el documento completo al usuario. NO copies ni repitas la receta entera; responde solo a la pregunta concreta en 1 o 2 frases.';
        }

        return {
          functionResponse: {
            name: call.name,
            response: { result: limpioModelo }
          }
        };
      }

      function requiereAnalisisPosteriorDoc(msg, tipoAccion) {
        const txt = String(msg || '');
        if (tipoAccion === 'leer_nota_drive') {
          return /edit|cambi|añad|agreg|quit|borr|elimin|modific|corrig|actualiz|reescrib|mueve|organiz|renombr|cu[aá]nt|tiempo|grado|horno|macro|calor|prote|sustitu|reemplaz|en vez de|para\s+\d|calcul|resum|compar|lista|tarea|calendario|memoria|compra|traduc|qu[eé]\s+(?:lleva|tiene|ingrediente|hace falta)|puedo\s+(?:usar|poner|cambiar|hacer)/i.test(txt);
        }
        return /macro|calor|prote|calcul|tarea|calendario|memoria|compra|borra|elimina|organiza|mueve/i.test(txt);
      }

      async function procesarBucleHerramientas() {
        let iteraciones = 0;

        while (response.functionCalls && response.functionCalls.length > 0 && iteraciones < 6 && (Date.now() - inicioReq) < 420000) {
          iteraciones++;
          if (response.candidates && response.candidates[0] && response.candidates[0].content) {
            contents.push(response.candidates[0].content);
          }

          const nombresLlamadas = response.functionCalls.map(c => c.name);
          const huboLectura = nombresLlamadas.some(n => /^(?:consultar_|listar_|leer_)/i.test(n));
          const huboBorrado = nombresLlamadas.some(n => /^borrar_/i.test(n));

          const llamadas = response.functionCalls.map((call, idx) => ({ call, idx }));
          const borrados = llamadas.filter(x => /^borrar_/i.test(x.call.name));
          const resto = llamadas.filter(x => !/^borrar_/i.test(x.call.name));
          const resultados = new Array(llamadas.length);

          if (borrados.length > 0) {
            await Promise.all(
              borrados.map(async ({ call, idx }) => {
                resultados[idx] = await ejecutarLlamadaIndividual(call);
              })
            );
          }

          if (resto.length > 0) {
            await Promise.all(
              resto.map(async ({ call, idx }) => {
                resultados[idx] = await ejecutarLlamadaIndividual(call);
              })
            );
          }

          const soloVisorDrive = nombresLlamadas.length > 0 &&
            nombresLlamadas.every(n => n === 'leer_nota_drive' || n === 'crear_nota_drive' || n === 'editar_nota_drive');
          const todoOk = resultados.every(r =>
            r && r.functionResponse && r.functionResponse.response &&
            r.functionResponse.response.result && r.functionResponse.response.result.ok !== false
          );

          if (soloVisorDrive && todoOk && docsToPreview.length > 0) {
            const accionPrincipal = nombresLlamadas[0];
            if (!requiereAnalisisPosteriorDoc(message, accionPrincipal)) {
              const etiquetas = docsToPreview.map(d => '**' + d.titulo + '** (`Jarvis/' + (d.carpeta || 'General') + '`)');
              const prefijo = accionPrincipal === 'crear_nota_drive'
                ? 'Guardada '
                : (accionPrincipal === 'editar_nota_drive' ? 'Actualizada ' : 'Aquí tienes ');
              response = {
                text: prefijo + etiquetas.join(', ') + '.',
                _provider: 'local'
              };
              break;
            }
          }

          contents.push({ role: 'user', parts: resultados });

          const pensarSiguiente = usarPensamiento && (huboLectura || huboBorrado) && iteraciones <= 3;
          response = await llamarOllamaLocal({
            contents,
            config: { systemInstruction, tools: toolsActivas }
          }, {
            think: pensarSiguiente,
            timeoutMs: pensarSiguiente ? 240000 : 90000
          });
        }
      }

      await procesarBucleHerramientas();

      const pidioOrganizar = /reorgani|repart|distribuy|muev|pospon|cambi.*fecha|organ[ií]zame|no me ha dado tiempo/i.test(message);
      const terminoPreguntando = /\?|quieres que|prefieres|especifica|dime qué|cómo quieres/i.test(response.text || '');
      const pideConfirmacionGenerica = /(?:¿|\b)(?:quieres que|te parece si|prefieres que|confirmo|lo aplico|lo creo|lo guardo|lo reorganizo)\b/i.test(response.text || '');
      const preguntaDudasConcretas = /duda|confirmar estos puntos|antes de (?:crear|organizar|repartir)|necesito saber/i.test(response.text || '');
      const ejecutoEnGoogle = actionsExecuted.some(a => a.type === 'TASKS' || a.type === 'CALENDAR' || a.type === 'DRIVE');
      const esSoloBorrado = /^(?:borra|elimina|vac[ií]a|limpia)\b/i.test(message.trim()) && !pidioOrganizar;

      if (!esSoloConsulta && !esSoloBorrado && (usarPensamiento || pidioOrganizar) && huboBorradoTareas && !huboCreacionTareas && (Date.now() - inicioReq) < 360000) {
        if (response.candidates && response.candidates[0] && response.candidates[0].content) {
          contents.push(response.candidates[0].content);
        }
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO: No pidas confirmación. Decide tú mismo el reparto más lógico verificando todas las sumas exactas, fechas límite y días de la semana de la tabla, y llama inmediatamente a las herramientas para aplicar los cambios reales ahora.'
          }]
        });

        response = await llamarOllamaLocal({
          contents,
          config: { systemInstruction, tools: toolsActivas }
        }, { think: usarPensamiento, timeoutMs: 240000 });

        await procesarBucleHerramientas();
      }

      const afirmoEjecutar = /\bhe\s+(?:actualizado|guardado|añadido|creado|editado|modificado|cambiado|borrado|eliminado|corregido|registrado|movido|reorganizado|agendado)\b|ya\s+(?:está|están|queda|quedan)\s+(?:actualizad|guardad|añadid|cread|editad|corregid|modificad)/i.test(response.text || '');

      if (!esSoloConsulta && actionsExecuted.length === 0 && docsToPreview.length === 0 && afirmoEjecutar && (Date.now() - inicioReq) < 360000) {
        if (response.candidates && response.candidates[0] && response.candidates[0].content) {
          contents.push(response.candidates[0].content);
        }
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO CRÍTICO: Acabas de afirmar al usuario que has guardado o modificado datos, pero NO has llamado a ninguna herramienta real. Ejecuta INMEDIATAMENTE las herramientas correspondientes y luego responde brevemente.'
          }]
        });

        response = await llamarOllamaLocal({
          contents,
          config: { systemInstruction, tools: toolsActivas }
        }, { think: false, timeoutMs: 90000 });

        await procesarBucleHerramientas();
      }

      const huboBorradoTareas = actionsExecuted.some(a => a.type === 'TASKS' && a.label.startsWith('Borrada:'));
      const huboCreacionTareas = actionsExecuted.some(a => a.type === 'TASKS' && !a.label.startsWith('Borrada:'));

      if (!esSoloConsulta && (usarPensamiento || pidioOrganizar) && huboBorradoTareas && !huboCreacionTareas && (Date.now() - inicioReq) < 360000) {
        if (response.candidates && response.candidates[0] && response.candidates[0].content) {
          contents.push(response.candidates[0].content);
        }
        contents.push({
          role: 'user',
          parts: [{
            text: 'SISTEMA INTERNO CRÍTICO: Ya borraste las tareas antiguas, pero todavía NO has llamado a crear_tareas_lote para crear el nuevo reparto. Llama INMEDIATAMENTE a crear_tareas_lote cubriendo TODOS los ítems del inventario verificado y luego responde con el resumen.'
          }]
        });

        response = await llamarOllamaLocal({
          contents,
          config: { systemInstruction, tools: toolsActivas }
        }, { think: true, timeoutMs: 240000 });

        await procesarBucleHerramientas();
      }

      // PASO 3 (Auditor automático): verifica que no falte ningún ítem, suma ni fecha límite; si falta algo, lo parchea solo
      if (esPlanificacionCompleja && inventarioExtraido && tareasPlanActual.length > 0 && (Date.now() - inicioReq) < 360000) {
        const auditoria = await auditarPlanEjecutado(inventarioExtraido, tareasPlanActual, {
          hoyIso,
          horaNum,
          tablaCalendario
        });

        if (auditoria && !auditoria.ok && auditoria.problemas.length > 0) {
          if (response.candidates && response.candidates[0] && response.candidates[0].content) {
            contents.push(response.candidates[0].content);
          }
          contents.push({
            role: 'user',
            parts: [{
              text: [
                'SISTEMA INTERNO (AUDITORÍA AUTOMÁTICA): El reparto que acabas de crear está incompleto o tiene errores:',
                auditoria.problemas.map(p => '- ' + p).join('\n'),
                auditoria.instrucciones_correccion ? '\nCorrecciones exactas a aplicar: ' + auditoria.instrucciones_correccion : '',
                '\nTareas que YA creaste correctamente (NO las borres ni las dupliques): ' + JSON.stringify(tareasPlanActual),
                '\nLlama INMEDIATAMENTE a crear_tareas_lote (para lo que falta) y/o reorganizar_tareas_lote (si alguna fecha está mal), SIN borrar lo válido y SIN crear eventos en Calendar. Después presenta al usuario el resumen completo y coherente de TODO el plan final.'
              ].join('\n')
            }]
          });

          response = await llamarOllamaLocal({
            contents,
            config: { systemInstruction, tools: toolsActivas }
          }, { think: false, timeoutMs: 120000 });

          await procesarBucleHerramientas();
        }
      }

      const respuestaVacia = !response.text && actionsExecuted.length === 0 && docsToPreview.length === 0;
      const replyText = respuestaVacia
        ? 'El modelo devolvió una respuesta vacía sin ejecutar acciones. Intenta reenviar el mensaje.'
        : (response.text || 'He aplicado los cambios que verás abajo. Revisa si falta algún ajuste.');

      const ahoraUser = new Date();
      const ahoraModel = new Date(ahoraUser.getTime() + 1000);

      if (!respuestaVacia) {
        await supabase
          .from('chat_messages')
          .insert([
            { user_id: userId, role: 'user', content: message, created_at: ahoraUser.toISOString() },
            { user_id: userId, role: 'model', content: replyText, created_at: ahoraModel.toISOString() }
          ]);
      }

      return responder({
        reply: replyText,
        provider: 'local',
        thoughtMode: usarPensamiento,
        newGoogleToken: refreshedGoogleToken || null,
        actions: actionsExecuted,
        docs: docsToPreview,
        turnCreatedAt: ahoraUser.toISOString(),
        memoryUpdated: actionsExecuted.some(a => a.type === 'MEMORIA')
      });
    } catch (error) {
      console.error('❌ Error crítico en el servidor:', error);
      return res.status(500).json({ error: formatearErrorAmigable(error) });
    }
  }

  return res.status(405).json({ error: 'Método no permitido' });
}
