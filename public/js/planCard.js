const zone = 'Europe/Madrid';
const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const dayLabel = new Intl.DateTimeFormat('es-ES', { timeZone: zone, dateStyle: 'full' });
const hour = new Intl.DateTimeFormat('es-ES', { timeZone: zone, timeStyle: 'short' });

function append(parent, tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.appendChild(node);
  return node;
}

function button(parent, text, click) {
  const node = append(parent, 'button', text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

function dayText(day) {
  return dayLabel.format(new Date(day + 'T12:00:00Z'));
}

function title(row) {
  const label = row.title || row.titulo || 'Tarea sin título';
  return row.unit && row.unit !== '1/1' && !label.endsWith(' (' + row.unit + ')') ? label + ' · ' + row.unit : label;
}

function changeText(entry) {
  const edits = entry.cambios || {};
  const details = [];
  if (entry.importada) details.push('añadida desde Google');
  if (edits.estado) details.push(({ completed: 'completada', deleted: 'eliminada', pending: 'pendiente' })[edits.estado]);
  if (Object.hasOwn(edits, 'fecha_planificada')) details.push(edits.fecha_planificada ? 'movida al ' + dayText(edits.fecha_planificada) : 'fecha retirada');
  if (edits.titulo) details.push('título actualizado');
  if (edits.lista) details.push('lista actualizada');
  return details.join(' · ') || 'actualizada';
}

function conflictText(c,names) {
  if (c.reason === 'dependency') {
    const pending = [...new Set(c.dependencies.map(id => names.get(id)).filter(Boolean))];
    return pending.length ? 'Pendiente de completar: ' + pending.join(', ') : 'Queda una tarea previa por completar.';
  }
  if (c.reason === 'fragmentation') return 'Necesita un hueco continuo de ' + c.requiredMinutes + ' min.';
  const hours = Math.floor(c.missingMinutes / 60), minutes = c.missingMinutes % 60;
  return 'Faltan ' + [hours && hours + ' h', minutes && minutes + ' min'].filter(Boolean).join(' ') + '.';
}

function conflictLines(conflicts,names) {
  const groups = new Map();
  for (const c of conflicts) {
    const label = names.get(c.id) || 'Tarea sin título';
    const key = JSON.stringify([c.id?.replace(/\/\d+$/,''),label,c.reason,c.requiredMinutes,c.dependencies]);
    const group = groups.get(key);
    if (!group) groups.set(key,{...c,label,count:1});
    else {
      group.count++;
      if (c.reason === 'capacity') group.missingMinutes += c.missingMinutes;
    }
  }
  return [...groups.values()].map(c => [c.label,c.count > 1 && c.count+' unidades',conflictText(c,names)].filter(Boolean).join(' · '));
}

export function esPropuestaPlan(data) {
  return data.mode === 'plan_preview' || Boolean(data.diff) || Object.hasOwn(data,'planId');
}

// Solo se recupera el encargo de la tarjeta pendiente inmediatamente anterior.
// Una aclaración siempre vuelve a la vista previa, incluso si contiene verbos de acción.
export function continuarPlan(history, text) {
  const last = history.at(-1), original = history.at(-2);
  if (!last?.aclaracionPlan || last.role !== 'model' || original?.role !== 'user') return null;
  const request = original.parts?.[0]?.text;
  if (!request || !text.trim()) return null;
  const fold = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
  const answer = fold(text);
  if (/^(?:cancela|descarta|olvidalo|nada|dejalo|otra cosa|cambiando de tema)\b/.test(answer) ||
      /^[¿?]|^(?:que |cuando |dime |muestr|consulta)/.test(answer)) return null;
  if (last.aclaracionPlan !== 'responder') {
    if (/^(?:borra|elimina|mueve|crea|abre |organiza|planifica|registra|anota)/.test(answer)) return null;
    const terms = new Set(fold(last.parts[0].text).match(/[a-z]{4,}/g));
    const related = (answer.match(/[a-z]{4,}/g) ?? []).some(word => terms.has(word) &&
      !/^(?:para|hacer|necesit\w+|tengo|tareas?|quiero|puedes|concreto|sobre|antes|despues)$/.test(word));
    if (!related && !/^(?:lo de |me refiero |seria |son |el primero |la primera |en concreto |a las |\d+\b)/.test(answer)) return null;
  }
  return request+'\nAclaración del usuario: '+text.trim();
}

export function mostrarSiEsPropuesta(data, crearTarjeta, handlers, manual = false) {
  if (Array.isArray(data.interpretacion?.encargos) && data.interpretacion.encargos.length) {
    mostrarBorrador(crearTarjeta(), data.interpretacion.encargos, handlers);
    return true;
  }
  if (!manual && !esPropuestaPlan(data)) return false;
  mostrarPropuesta(crearTarjeta(), data, handlers);
  return true;
}

// Confirmar una interpretación solo la conserva en el chat. Este componente
// no recibe planId ni una función que pueda aplicar cambios en Google.
function mostrarBorrador(card, items, { acceptDraft, reviseDraft, discardDraft }) {
  card.classList.add('plan-card','draft-card');
  const heading = append(card,'h3','Revisar borrador');
  const groups = new Map();
  for (const item of items) {
    const key = item.fecha || '';
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(item);
  }
  for (const day of [...groups.keys()].sort((a,b) => (a || '9999').localeCompare(b || '9999'))) {
    append(card,'h4',day ? dayText(day) : 'Sin fecha fija').className = 'plan-day';
    const list = append(card,'ul','');
    list.className = 'draft-items';
    const ordered = groups.get(day).sort((a,b) => (a.hora || '24').localeCompare(b.hora || '24'));
    for (const item of ordered) {
      const row = append(list,'li','');
      const time = item.hora || item.alternativas?.join(' o ') || (item.franja && 'Por la '+item.franja);
      if (time) append(row,'span',time+' ').className = 'draft-time';
      append(row,'strong',item.titulo);
      for (const line of item.detalles ?? []) append(row,'small','\n'+line);
    }
  }
  const status = append(card,'p','Al aceptar, el resumen queda en este chat. Google Calendar y Tasks seguirán sin cambios.');
  status.setAttribute('role','status');
  const actions = append(card,'div','');
  actions.className = 'plan-actions';
  let closed = false;
  function finish(decision) {
    if (closed) return;
    closed = true;
    if (decision === 'accept') {
      heading.textContent = 'Borrador aceptado';
      status.textContent = 'Confirmado en este chat. Sin cambios en Google.';
      actions.replaceChildren();
      acceptDraft?.(card);
    } else {
      card.replaceChildren();
      append(card,'p',decision === 'revise' ? 'Borrador en edición.' : 'Borrador descartado.');
      if (decision === 'revise') reviseDraft?.();
      else discardDraft?.();
    }
  }
  button(actions,'Aceptar borrador',() => finish('accept'));
  button(actions,'Revisar',() => finish('revise'));
  button(actions,'Descartar',() => finish('discard'));
}

export function mostrarPropuesta(card, data, { apply, revise, clarify, dismiss }) {
  card.classList.add('plan-card');
  const { planId } = data;
  const diff = {toCreate:[], toMove:[], toUpdate:[], toComplete:[], unchanged:[], ...data.diff};
  const questions = data.questions ?? diff.questions ?? [];
  const conflicts = data.conflicts ?? diff.conflicts ?? [];
  append(card, 'h3', questions.length ? 'Completar el plan' : 'Propuesta de planificación');
  const counts = [diff.toCreate.length + ' por crear', diff.toMove.length + ' por mover'];
  const sources = new Set(diff.toCreate.map(t => t.source_id));
  if (!sources.has(undefined) && sources.size < diff.toCreate.length) {
    counts[0] = sources.size + (sources.size === 1 ? ' encargo' : ' encargos') + ' · ' + diff.toCreate.length + ' tareas por crear';
  }
  if (diff.toUpdate.length) counts.push(diff.toUpdate.length + ' por actualizar');
  if (diff.toComplete.length) counts.push(diff.toComplete.length + ' por completar');
  if (!questions.length || counts.some(s => !s.startsWith('0 '))) {
    append(card, 'p', counts.join(' · ')).className = 'plan-summary';
  }
  const names = new Map([...diff.unchanged, ...diff.toCreate, ...diff.toMove, ...diff.toUpdate, ...diff.toComplete].map(t => [t.id, title(t)]));
  const rows = [...diff.toCreate.map(task => ({ task, action: 'Crear' })), ...diff.toMove.map(task => ({ task, action: 'Mover' })),
    ...diff.toUpdate.filter(t => t.start && t.end).map(task => ({task,action:'Actualizar'}))];
  const hasChanges = rows.length || diff.toUpdate.length || diff.toComplete.length;
  rows.sort((a,b) => Date.parse(a.task.start) - Date.parse(b.task.start));
  let currentDay, list;
  for (const { task, action } of rows) {
    const start = new Date(task.start), day = dayKey.format(start);
    if (day !== currentDay) {
      append(card, 'h4', dayText(day)).className = 'plan-day';
      list = append(card, 'ul', '');
      list.className = 'plan-tasks';
      currentDay = day;
    }
    const end = new Date(task.end);
    const estimate = task.estimated === true ? ' (~' + Math.round((end - start) / 60000) + ' min est.)' : '';
    const item = append(list, 'li', action + ' · ' + hour.format(start) + '–' + hour.format(end) + estimate + '\n' + title(task));
    item.className = action === 'Crear' ? 'plan-create' : 'plan-move';
    if (task.previousTitle && task.previousTitle !== task.title) append(item,'small','\nAntes: ' + task.previousTitle);
    if (task.preferInClass) append(item,'small','\nEn clase si es posible. El horario indicado queda como alternativa.');
    if (task.classWarning) append(item,'small','\nEsta franja coincide con tu horario habitual de clase. Comprueba que ese día estás libre antes de aplicar.').className = 'plan-warning';
    if (task.due_date) append(item, 'small', '\nEntrega el ' + dayText(task.due_date));
    if (task.lista_nombre || action === 'Crear') {
      append(item, 'small', '\nLista: ' + (task.lista_nombre || 'Predeterminada')).className = 'plan-list';
    }
  }
  function section(label, lines, className = 'plan-changes') {
    if (!lines.length) return;
    append(card, 'h4', label).className = className;
    const ul = append(card, 'ul', '');
    ul.className = className;
    for (const line of lines) append(ul, 'li', line);
  }
  section('Actualizar', diff.toUpdate.filter(t => !t.start || !t.end).map(t =>
    [t.previousTitle, title(t)].filter(Boolean).join(' → ')));
  section('Marcar como hechas', diff.toComplete.map(t => [title(t),t.lista_nombre].filter(Boolean).join(' · ')));
  section('Por aclarar', questions, 'plan-questions');
  for (const c of conflicts) if (c.title) names.set(c.id,c.title);
  section('Conflictos', conflictLines(conflicts,names), 'plan-conflicts');
  const external = data.cambiosExternos?.cambios ?? [];
  if (external.length) {
    const details = append(card,'details','');
    append(details,'summary','Cambios en Google Tasks · ' + external.length);
    const list = append(details,'ul','');
    for (const e of external) {
      append(list,'li',(e.title?.trim() || e.cambios?.titulo || names.get(e.id) || 'Tarea sin título') + ' · ' + changeText(e));
    }
  }

  const status = append(card, 'p', '');
  status.setAttribute('role','status');
  const actions = append(card, 'div', '');
  actions.className = 'plan-actions';
  let timer, applying = false;
  function discard() {
    clearTimeout(timer);
    dismiss?.();
    const saved = card.querySelector?.('.action-receipts');
    card.replaceChildren();
    if (saved) card.appendChild(saved);
    append(card, 'p', 'Propuesta descartada.');
  }
  function reviseButton() {
    button(actions, 'Revisar petición', () => { discard(); revise(); });
  }
  function blocked(message) {
    clearTimeout(timer);
    actions.replaceChildren();
    status.textContent = message;
    if (questions.length && clarify) button(actions,'Responder',clarify);
    reviseButton();
    button(actions, 'Descartar', discard);
  }
  if (questions.length || conflicts.length || !planId || !hasChanges) {
    blocked(questions.length && clarify ? 'Puedes responder aquí mismo sin repetir la petición.' :
      questions.length || conflicts.length ? 'Resuelve los puntos pendientes y vuelve a pedir el plan.' :
      !hasChanges ? 'No hay cambios que aplicar.' : 'Falta una propuesta aplicable. Vuelve a pedir el plan.');
    return;
  }
  // Only for the countdown. The backend verifies the signature, user and expiry.
  let expires;
  try {
    const payload = planId.split('.')[0].replace(/-/g,'+').replace(/_/g,'/');
    expires = JSON.parse(atob(payload)).expires;
  } catch { /* Invalid previews cannot be applied. */ }
  const expire = () => blocked('La propuesta ha caducado. Pide una nueva para actualizar tareas y horarios.');
  if (!Number.isFinite(expires) || expires <= Date.now()) { expire(); return; }
  function armExpiry() { timer = setTimeout(expire, Math.max(0,expires - Date.now())); }
  status.textContent = 'Disponible hasta las ' + hour.format(expires) + ' (Madrid).';
  const applyButton = button(actions, 'Aplicar plan', async () => {
    if (applying) return;
    if (Date.now() >= expires) { expire(); return; }
    applying = true;
    clearTimeout(timer);
    for (const b of actions.children) b.disabled = true;
    status.textContent = 'Aplicando el plan…';
    try {
      const { receipts } = await apply(planId);
      if (!Array.isArray(receipts)) throw new Error('No se han recibido los recibos de Google Tasks.');
      actions.replaceChildren();
      status.textContent = 'Plan aplicado.';
      const lists = new Map([...diff.toCreate,...diff.toMove,...diff.toUpdate,...diff.toComplete]
        .filter(t => t.lista && t.lista_nombre).map(t => [t.lista,t.lista_nombre]));
      section('Recibos de Google Tasks', receipts.map(r =>
        [r.titulo, r.estado === 'completed' ? 'Hecha' : r.fecha_planificada && dayText(r.fecha_planificada), lists.get(r.lista)].filter(Boolean).join(' · ')));
    } catch (e) {
      if (e.status === 409 || Date.now() >= expires) { expire(); return; }
      if (e.status === 400) { blocked('La propuesta ya no es válida. Vuelve a pedir el plan.'); return; }
      status.textContent = 'No se pudo confirmar la aplicación. ' + e.message;
      applyButton.textContent = 'Reintentar aplicación';
      for (const b of actions.children) b.disabled = false;
      if (actions.children.length === 2) reviseButton();
      applying = false;
      armExpiry();
    }
  });
  button(actions, 'Descartar', discard);
  armExpiry();
}
