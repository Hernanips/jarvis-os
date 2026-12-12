import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { crc32, inflateSync } from 'node:zlib';

const read = path => readFileSync(new URL('../public' + path, import.meta.url));
const html = read('/index.html').toString();
const links = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) =>
  Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])));

function checkPng(path, size, maskable = false) {
  const file = read(path);
  assert.equal(file.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', path);
  assert.equal(file.toString('ascii', 12, 16), 'IHDR');
  assert.equal(file.readUInt32BE(16), size, path);
  assert.equal(file.readUInt32BE(20), size, path);
  assert.deepEqual([...file.subarray(24, 29)], [8, 2, 0, 0, 0], 'RGB opaco sin entrelazar');

  const data = [];
  for (let i = 8; i < file.length;) {
    const end = i + 8 + file.readUInt32BE(i);
    const type = file.toString('ascii', i + 4, i + 8);
    assert.equal(crc32(file.subarray(i + 4, end)), file.readUInt32BE(end), path + ' ' + type);
    if (type === 'IDAT') data.push(file.subarray(i + 8, end));
    i = end + 4;
  }
  assert.equal(file.subarray(-8, -4).toString('ascii'), 'IEND');

  const pixels = inflateSync(Buffer.concat(data));
  const stride = 1 + size * 3;
  assert.equal(pixels.length, stride * size);
  assert.ok(pixels.includes(Buffer.from([215, 25, 33])) && pixels.includes(Buffer.from([255, 255, 255])), path);

  if (!maskable) return;
  // Los iconos adaptativos usan filas RGB sin filtro. Comprueba también los bordes suavizados.
  let top = size, bottom = 0, radius = 0;
  for (let y = 0; y < size; y++) {
    assert.equal(pixels[y * stride], 0);
    for (let x = 0; x < size; x++) {
      if (!pixels.readUIntBE(y * stride + 1 + x * 3, 3)) continue;
      radius = Math.max(radius, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2));
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  assert.ok(radius <= 0.4 * size, 'El símbolo debe quedar en el círculo seguro de Android');
  assert.equal(top, size - 1 - bottom);
  const height = (bottom - top + 1) / size;
  assert.ok(height >= 0.65 && height <= 0.75);
}

test('la pestaña y el acceso de iOS enlazan imágenes válidas en sus tamaños reales', () => {
  const icons = links.filter(link => link.rel === 'icon' || link.rel === 'apple-touch-icon');
  assert.equal(icons.length, 5);
  for (const n of [16, 32, 180]) {
    const rel = n === 180 ? 'apple-touch-icon' : 'icon';
    const link = icons.find(i => i.rel === rel && i.sizes === n + 'x' + n);
    checkPng(link.href, n);
  }
  const svg = read(icons.find(i => i.type === 'image/svg+xml').href).toString();
  assert.match(svg, /<svg\b[^>]*viewBox="0 0 64 64"/);
  assert.match(svg, /<g id="mark"[\s\S]+<circle[\s\S]+<\/svg>/);

  const ico = read(icons.find(i => i.href.endsWith('.ico')).href);
  assert.deepEqual([...ico.subarray(0, 6)], [0, 0, 1, 0, 3, 0]);
  for (const [index, size] of [16, 32, 48].entries()) {
    const entry = 6 + index * 16;
    assert.equal(ico[entry], size);
    assert.equal(ico[entry + 1], size);
    const offset = ico.readUInt32LE(entry + 12);
    const length = ico.readUInt32LE(entry + 8);
    assert.ok(length >= 40 + size * size * 4 && offset + length <= ico.length);
    assert.equal(ico.readUInt32LE(offset), 40);
    assert.equal(ico.readUInt32LE(offset + 4), size);
    assert.equal(ico.readUInt32LE(offset + 8), size * 2); // Imagen y máscara.
    assert.equal(ico.readUInt16LE(offset + 14), 32);
  }
});

test('el manifest de Jarvis OS separa iconos normales y adaptativos con zona segura', () => {
  const manifest = JSON.parse(read(links.find(link => link.rel === 'manifest').href));
  assert.equal(manifest.name, 'Jarvis OS');
  assert.equal(manifest.short_name, 'Jarvis OS');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#141414');
  assert.equal(manifest.theme_color, manifest.background_color);
  assert.equal(manifest.theme_color, html.match(/<meta name="theme-color" content="([^"]+)"/)[1]);
  assert.equal(manifest.icons.length, 4);
  for (const purpose of ['any', 'maskable']) {
    for (const size of [192, 512]) {
      const icon = manifest.icons.find(i => i.purpose === purpose && i.sizes === size + 'x' + size);
      assert.equal(icon.type, 'image/png');
      checkPng(icon.src, size, purpose === 'maskable');
    }
  }
});

test('el Service Worker renueva los recursos locales de la interfaz y los iconos', async () => {
  const cached = new Set();
  const listeners = {};
  const self = { addEventListener(type, fn) { listeners[type] = fn; }, skipWaiting() {} };
  const caches = {
    async open(name) {
      assert.match(name, /^jarvis-shell-v\d+$/);
      assert.ok(Number(name.split('-v')[1]) >= 17);
      return { addAll(requests) {
        for (const request of requests) {
          assert.equal(request.cache, 'reload');
          const path = new URL(request.url).pathname;
          read(path === '/' ? '/index.html' : path);
          cached.add(path);
        }
      } };
    }
  };
  class LocalRequest extends Request {
    constructor(path, init) { super(new URL(path, 'https://jarvis.test'), init); }
  }
  runInNewContext(read('/sw.js').toString(), { self, caches, Request: LocalRequest });
  let install;
  listeners.install({ waitUntil(promise) { install = promise; } });
  await install;
  for (const { href } of links.filter(link => link.href.startsWith('/'))) {
    assert.ok(cached.has(href), href);
  }
  for (const { src } of JSON.parse(read('/manifest.json')).icons) assert.ok(cached.has(src), src);
});
