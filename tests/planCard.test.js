import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mostrarPropuesta } from '../public/js/planCard.js';

class Element {
  children = [];
  textContent = '';
  classList = { add() {} };
  constructor(tag) { this.tag = tag; }
  appendChild(node) { this.children.push(node); }
  replaceChildren() { this.children = []; this.textContent = ''; }
  addEventListener(type, fn) { this[type] = fn; }
  setAttribute() {}
  nodes() { return [this,...this.children.flatMap(n => n.nodes())]; }
  button(text) { return this.nodes().find(n => n.tag === 'button' && n.textContent === text); }
}

function render(t, overrides = {}, apply = assert.fail) {
  globalThis.document = {createElement:tag => new Element(tag)};
  t.after(() => { delete globalThis.document; });
  const task = {id:'T',title:'Historia',start:'2026-12-10T23:15:00Z',end:'2026-12-10T23:45:00Z',due_date:'2026-12-14'};
  const data = {diff:{toCreate:[task],toMove:[],unchanged:[{id:'H',title:'Inglés'}]},
    cambiosExternos:{cambios:[{id:'H',cambios:{estado:'completed'}}]},
    planId:Buffer.from(JSON.stringify({expires:Date.now()+1800000})).toString('base64url')+'.mock',...overrides};
  const card = new Element('section');
  mostrarPropuesta(card,data,{apply,revise() {}});
  return card;
}

test('agrupa por día de Madrid, muestra entrega y cambios móviles y solo permite una aplicación', async t => {
  let resolve, calls = 0;
  const card = render(t,{},() => { calls++; return new Promise(r => { resolve = r; }); });
  assert.ok(card.nodes().some(n => n.tag === 'h4' && n.textContent.includes('11 de diciembre')));
  assert.ok(card.nodes().some(n => n.textContent.includes('Entrega el lunes, 14 de diciembre')));
  assert.ok(card.nodes().some(n => n.textContent === 'Inglés · completada'));
  const apply = card.button('Aplicar plan');
  const pending = apply.click();
  assert.equal(apply.disabled,true);
  await apply.click();
  assert.equal(calls,1);
  resolve({receipts:[{titulo:'Historia',google_task_id:'google-id'}]});
  await pending;
  assert.equal(card.nodes().some(n => n.tag === 'button'),false);
  assert.ok(card.nodes().some(n => n.textContent.includes('google-id')));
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

test('una respuesta de aplicación incierta permite reintentar la misma propuesta o revisarla', async t => {
  const card = render(t,{},async () => { throw new Error('Sin conexión'); });
  await card.button('Aplicar plan').click();
  assert.equal(card.button('Reintentar aplicación').disabled,false);
  assert.ok(card.button('Revisar petición'));
  card.button('Descartar').click();
});

test('el script de la PWA conserva /api en Production y Preview aunque exista una preferencia local', () => {
  const html = readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const origin of ['https://jarvis.vercel.app','https://jarvis-git-v2-abc.vercel.app','http://localhost:8080']) {
    const requests = [];
    const window = {fetch:(url,init) => requests.push([url,init.body])};
    runInNewContext(script,{window,URL,location:new URL(origin),localStorage:{getItem:() => '11435'}});
    for (const mode of ['plan_preview','plan_apply','transcribe']) window.fetch('/api',{body:mode});
    const expected = origin.startsWith('http:') ? 'http://localhost:11435/api' : '/api';
    assert.deepEqual(requests.map(r => r[0]),[expected,expected,expected]);
  }
});
