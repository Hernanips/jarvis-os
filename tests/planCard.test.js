import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { continuarPlan, mostrarPropuesta, mostrarSiEsPropuesta } from '../public/js/planCard.js';
import { reconciliarDesdeGoogle } from '../src/services/tasksSync.js';
import { planTasks } from '../src/services/planner.js';
import { database } from './helpers/tasksDatabase.js';

class Element {
  children = [];
  textContent = '';
  classList = { add() {}, remove() {} };
  dataset = {};
  style = {};
  attrs = {};
  constructor(tag) { this.tag = tag; }
  appendChild(node) { this.children.push(node); }
  replaceChildren() { this.children = []; this.textContent = ''; }
  addEventListener(type, fn) { this[type] = fn; }
  setAttribute(name,value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name]; }
  focus() { this.focused = true; }
  nodes() { return [this,...this.children.flatMap(n => n.nodes())]; }
  button(text) { return this.nodes().find(n => n.tag === 'button' && n.textContent === text); }
}

test('el chat permite aceptar una sola vez, revisar o descartar un dictado mixto sin enviar órdenes a Google', async t => {
  const requests = [];
  const chat = new Element('section'), userInput = new Element('textarea'), planMode = new Element('button');
  const location = new URL('https://jarvis-preview.vercel.app');
  const dictado = 'Tengo cena con amigos el sábado a las 21:30. Antes tengo que comprar el regalo.';
  const draft = {mode:'turn_preview',reply:'Cena y regalo',interpretacion:{encargos:[
    {titulo:'Comprar el regalo',detalles:['Antes de «Cena con amigos»']},
    {titulo:'Cena con amigos',fecha:'2027-01-02',hora:'21:30'}
  ]}};
  let response = draft;
  const window = {location,fetch:async (url,init) => {
    requests.push(JSON.parse(init.body));
    return Response.json(response);
  }};
  const document = {getElementById:id => ({'chat-box':chat,userInput,planMode})[id],
    createElement:tag => new Element(tag),querySelectorAll:() => []};
  for (const [key,value] of Object.entries({window,location,document,localStorage:{getItem:() => null}})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(() => previous ? Object.defineProperty(globalThis,key,previous) : delete globalThis[key]);
  }
  const {state} = await import('../public/js/state.js');
  const {enviarMensaje} = await import('../public/js/chat.js');
  t.after(() => { state.supabaseClient = null; state.historial = []; });
  state.supabaseClient = {auth:{getSession:async () => ({data:{session:{access_token:'test'}}})}};
  for (const [decision,expected] of [['Aceptar borrador','aceptado'],['Descartar','descartado'],['Revisar','en edición']]) {
    await enviarMensaje(dictado);
    const card = chat.children.at(-1);
    const text = () => card.nodes().map(n => n.textContent).join(' ');
    assert.match(text(),/2 de enero de 2027.*21:30.*Cena con amigos.*Sin fecha fija.*Comprar el regalo/);
    assert.equal(card.button('Aplicar plan'),undefined);
    const action = card.button(decision);
    action.click();
    action.click();
    assert.ok(text().includes(expected));
    assert.equal(card.button('Aceptar borrador'),undefined);
    assert.ok(state.historial.at(-1).parts[0].text.includes(expected));
    if (decision === 'Aceptar borrador') {
      assert.equal(card.dataset.rawText,draft.reply);
      assert.equal(card.nodes().filter(n => n.className === 'msg-tts-bar').length,1);
    }
    if (decision === 'Revisar') {
      assert.equal(userInput.value,dictado);
      assert.equal(planMode.getAttribute('aria-pressed'),'false');
    }
  }
  assert.equal(requests.length,3);
  assert.ok(requests.every(r => !r.mode));

  const question = '¿Qué necesitas hacer exactamente con «secretaría» y «Color»?';
  const original = 'Encájame lo de secretaría y lo de Color en los huecos que quedan.';
  response = {mode:'plan_preview',planId:null,questions:[question]};
  await enviarMensaje(original);
  const blocked = chat.children.at(-1);
  assert.equal(blocked.button('Aplicar plan'),undefined);
  assert.match(continuarPlan(state.historial,'En secretaría tengo que entregar un papel.'),/Encájame/);
  assert.equal(continuarPlan(state.historial,'¿Qué tengo en el calendario?'),null);
  blocked.button('Responder').click();
  assert.equal(continuarPlan(state.historial,'Olvídalo'),null);
  response = {mode:'plan_preview',diff:{},questions:[]};
  const answer = 'Recoger un certificado y acabar las láminas.';
  await enviarMensaje(answer);
  assert.deepEqual(requests.at(-1),{mode:'plan_preview',message:original+'\nAclaración del usuario: '+answer});
  assert.equal(continuarPlan(state.historial,answer),null);
});

function render(t, overrides = {}, apply = assert.fail) {
  globalThis.document = {createElement:tag => new Element(tag)};
  const task = {id:'T',title:'Historia (1/3)',unit:'1/3',lista:'upv-id',lista_nombre:'UPV',estimated:true,
    start:'2026-12-10T23:15:00Z',end:'2026-12-10T23:45:00Z',due_date:'2026-12-14'};
  const data = {diff:{toCreate:[task],toMove:[],unchanged:[{id:'H',title:'Inglés'}]},
    cambiosExternos:{cambios:[{id:'H',cambios:{estado:'completed'}}]},
    planId:Buffer.from(JSON.stringify({expires:Date.now()+1800000})).toString('base64url')+'.mock',...overrides};
  const card = new Element('section');
  t.after(() => {
    card.button('Descartar')?.click();
    delete globalThis.document;
  });
  mostrarPropuesta(card,data,{apply,revise() {}});
  return card;
}

test('agrupa por día de Madrid, muestra entrega y cambios móviles y solo permite una aplicación', async t => {
  let resolve, calls = 0;
  const card = render(t,{},() => { calls++; return new Promise(r => { resolve = r; }); });
  assert.ok(card.nodes().some(n => n.tag === 'h4' && n.textContent.includes('11 de diciembre')));
  const taskText = card.nodes().find(n => n.tag === 'li' && n.textContent.includes('Historia'));
  assert.match(taskText.textContent,/~30 min est\./);
  assert.match(taskText.nodes().map(n => n.textContent).join(''),
    /Historia \(1\/3\)\s+Entrega el lunes, 14 de diciembre de 2026\nLista: UPV/);
  assert.ok(card.nodes().some(n => n.textContent === 'Inglés · completada'));
  const apply = card.button('Aplicar plan');
  const pending = apply.click();
  assert.equal(apply.disabled,true);
  await apply.click();
  assert.equal(calls,1);
  resolve({receipts:[{titulo:'Historia (1/3)',google_task_id:'google-id',lista:'upv-id'}]});
  await pending;
  assert.equal(card.nodes().some(n => n.tag === 'button'),false);
  assert.ok(card.nodes().some(n => n.textContent === 'Historia (1/3) · UPV'));
  assert.ok(!card.nodes().some(n => /google-id|upv-id/.test(n.textContent)));
});

test('distingue encargos y unidades y pliega el histórico de sincronización', t => {
  const toCreate = Array.from({length:22},(_,i) => ({title:'Unidad '+i,id:i,source_id:Math.max(0,i-2),
    start:'2026-12-26T10:00:00Z',end:'2026-12-26T10:10:00Z'}))
  const card = render(t,{diff:{toCreate}})
  assert.ok(card.nodes().some(n => n.textContent.includes('20 encargos · 22 tareas por crear')))
  const changes = card.nodes().find(n => n.tag === 'details')
  assert.ok(!changes.open)
  assert.ok(changes.nodes().some(n => n.tag === 'summary' && n.textContent.includes('Cambios en Google Tasks · 1')))
})

test('los cambios muestran el título guardado de una tarea borrada y la lista queda separada sin entrega', async t => {
  const deleted = {id:'11111111-1111-4111-8111-111111111111',user_id:'user',google_task_id:'google-id',
    titulo:'Boceto de Color',estado:'pending',updated_at:'1'};
  const {resumen} = await reconciliarDesdeGoogle(database([deleted]),deleted.user_id,[{id:'google-id',deleted:true}]);
  const task = {id:'T',title:'Repasar Dibujo',lista_nombre:'UPV',start:'2026-12-14T08:00:00Z',end:'2026-12-14T08:45:00Z'};
  const card = render(t,{diff:{toCreate:[task]},cambiosExternos:resumen,planId:null});
  const lines = card.nodes().filter(n => n.tag === 'li');
  assert.ok(lines.some(n => n.textContent === 'Boceto de Color · eliminada'));
  assert.ok(!lines.some(n => n.textContent.includes(deleted.id)));
  const taskText = lines.find(n => n.textContent.includes(task.title));
  assert.match(taskText.nodes().map(n => n.textContent).join(''), /Repasar Dibujo\nLista: UPV$/);
});

test('una unidad no lleva fracción, avisa de las clases y suma conflictos del mismo encargo', t => {
  const conflicts = [1,2,3,4].map(n => ({id:'dibujos/'+n,title:'Dibujos libres',reason:'capacity',requiredMinutes:30,missingMinutes:30}));
  const task = {id:'p',title:'Porfolio',unit:'1/1',classWarning:true,start:'2026-12-29T08:00:00Z',end:'2026-12-29T10:00:00Z'};
  const card = render(t,{diff:{toCreate:[task],conflicts},planId:null});
  const text = card.nodes().map(n => n.textContent).join(' ');
  assert.doesNotMatch(text,/1\/1|dibujos\//);
  assert.match(text,/horario habitual de clase/);
  assert.match(text,/Dibujos libres · 4 unidades · Faltan 2 h/);
  assert.equal(text.match(/Faltan/g).length,1);
  assert.equal(card.button('Aplicar plan'),undefined);
  assert.equal(conflicts[0].missingMinutes,30);
});
test('la tarjeta distingue la preferencia de dibujar en clase de la franja libre reservada', t => {
  const task = {id:'p',title:'Sketchbook: 2 páginas perspectiva',preferInClass:true,
    start:'2026-12-16T13:00:00Z',end:'2026-12-16T14:00:00Z'};
  const card = render(t,{diff:{toUpdate:[task]}});
  const text = card.nodes().map(n => n.textContent).join('\n');
  assert.match(text,/Actualizar · 14:00–15:00/);
  assert.match(text,/En clase si es posible.*alternativa/);
});

test('una propuesta de solo progreso muestra qué cambia y qué se va a tachar antes de aprobar', async t => {
  const diff = {toComplete:[{id:'color',title:'Trabajo de Color',lista_nombre:'UPV'}],
    toUpdate:[{id:'dibujo',previousTitle:'5 páginas perspectiva',title:'3 páginas perspectiva'}]};
  let applied = false;
  const card = render(t,{diff},async () => {
    applied = true;
    return {receipts:[{titulo:'Trabajo de Color',estado:'completed',google_task_id:'color'}]};
  });
  const labels = card.nodes().map(n => n.textContent);
  assert.ok(labels.includes('Marcar como hechas'));
  assert.ok(labels.includes('Trabajo de Color · UPV'));
  assert.ok(labels.includes('5 páginas perspectiva → 3 páginas perspectiva'));
  assert.equal(applied,false);
  assert.ok(card.button('Descartar'));
  await card.button('Aplicar plan').click();
  assert.ok(applied);
  assert.ok(card.nodes().some(n => n.textContent.includes('Trabajo de Color · Hecha')));
});

test('descartar una propuesta conserva el recibo de una memoria ya guardada', t => {
  const card = render(t);
  const receipt = new Element('div');
  receipt.className = 'action-receipts';
  card.appendChild(receipt);
  card.querySelector = selector => card.children.find(node => '.' + node.className === selector);
  card.button('Descartar').click();
  assert.equal(card.children[0], receipt);
  assert.equal(card.children[1].textContent,'Propuesta descartada.');
  assert.equal(card.button('Aplicar plan'),undefined);
});

test('el chat renderiza una propuesta con preguntas incluso sin diff ni firma', t => {
  globalThis.document = {createElement:tag => new Element(tag)};
  t.after(() => { delete globalThis.document; });
  const question = '¿Cuál es la fecha de entrega?';
  for (const extra of [{}, {diff:{toCreate:[],toMove:[],unchanged:[]}}]) {
    const card = new Element('section');
    const handled = mostrarSiEsPropuesta({mode:'plan_preview',planId:null,questions:[question],...extra},
      () => card, {apply:assert.fail,revise() {}});
    assert.equal(handled,true);
    assert.ok(card.nodes().some(n => n.textContent.includes(question)));
    assert.equal(card.button('Aplicar plan'),undefined);
    assert.ok(card.button('Descartar'));
  }
});

test('bloquea dudas, conflictos, ausencia de firma y propuestas caducadas', t => {
  for (const extra of [{questions:['¿Cuándo?']},{conflicts:[{id:'T',reason:'capacity',missingMinutes:90}]},
    {planId:null},{planId:'eyJleHBpcmVzIjoxfQ.sig'}]) {
    const card = render(t,extra);
    assert.equal(card.button('Aplicar plan'),undefined);
    assert.ok(card.button('Revisar petición'));
    card.button('Descartar').click();
    assert.equal(card.children.length,1);
  }
});

test('un déficit real muestra el título de la tarea que no entró ni siquiera en bloques', t => {
  const diff = planTasks({now:'2026-12-15T21:30:00+01:00',config:{maxDailyMinutes:90,endDate:'2026-12-16'},
    newItems:[{id:'new_3',title:'Sketchbook (14 páginas)',quantity:1,estimated_minutes_per_unit:450,due_date:'2026-12-16'}]});
  assert.equal(diff.conflicts[0].id,'new_3/1');
  assert.equal(diff.conflicts[0].missingMinutes,360);
  const card = render(t,{diff,planId:null});
  const text = card.nodes().map(node => node.textContent).join('\n');
  assert.match(text,/Sketchbook \(14 páginas\) · Faltan 6 h\./);
  assert.doesNotMatch(text,/new_3/);
  assert.equal(card.button('Aplicar plan'),undefined);
});

test('una respuesta de aplicación incierta permite reintentar la misma propuesta o revisarla', async t => {
  const card = render(t,{},async () => { throw new Error('Sin conexión'); });
  await card.button('Aplicar plan').click();
  assert.equal(card.button('Reintentar aplicación').disabled,false);
  assert.ok(card.button('Revisar petición'));
  card.button('Descartar').click();
});

test('la PWA mantiene fetch nativo y /api en Production y Preview incluso con Tailscale en localStorage', async t => {
  const { fetchApi } = await import('../public/js/apiClient.js');
  const html = readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/jarvisLocalApi|jarvis_local_api_port|window\.fetch\s*=/);
  for (const origin of ['https://jarvis.vercel.app','https://jarvis-git-v2-abc.vercel.app','https://jarvis.example.org','http://localhost:8080']) {
    const requests = [];
    const native = (url,init) => requests.push(String(url));
    const window = {fetch:native,jarvisLocalApi:'https://stale.ts.net/api'};
    const location = new URL(origin);
    globalThis.window = window;
    globalThis.location = location;
    t.after(() => {delete globalThis.window; delete globalThis.location;});
    globalThis.localStorage = {getItem:() => 'https://stale.ts.net/api'};
    t.after(() => {delete globalThis.localStorage;});
    assert.equal(window.fetch,native);
    window.fetch('/api');
    for (const mode of ['plan_preview','plan_apply','transcribe']) fetchApi({body:mode});
    const expected = origin + '/api';
    assert.deepEqual(requests,['/api',expected,expected,expected]);
  }
});

test('el 502 de planificación muestra los dos intentos en texto legible', async () => {
  const {formatearErrorApi} = await import('../public/js/apiClient.js');
  const message = formatearErrorApi({code:'EXTRACTION_FAILED',attempts:[
    {provider:'gemini',code:'TIMEOUT'},{provider:'groq',code:'HTTP_400',detail:'Invalid schema.'}]},502);
  assert.match(message,/Gemini: se agotó el tiempo/);
  assert.match(message,/Groq: petición rechazada \(HTTP 400\).*Invalid schema/);
  assert.doesNotMatch(message,/\[object Object\]/);
  assert.equal(formatearErrorApi({code:{},attempts:[{},null]},502),'No se pudo completar la petición (HTTP 502).');
});
