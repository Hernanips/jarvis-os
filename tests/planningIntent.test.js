import test from 'node:test'
import assert from 'node:assert/strict'
import {pideEditarEvento,pidePlanificacion} from '../src/services/planningIntent.js'

test('órdenes de planificar y dictados con varias entregas', () => {
  for (const text of ['Planifica mis tareas', 'Replanifica lo pendiente', '¿Puedes reprogramar mi semana?',
    'Repárteme el trabajo', 'Hazme un plan', 'Necesito estudiar Color el jueves y comprar una carpeta el viernes',
    'Tengo dos entregas: Color el jueves (2 horas) y Dibujo el viernes (30 min)']) {
    assert.equal(pidePlanificacion(text),true,text)
  }
})

test('consultas y acciones puntuales conservan la ruta rápida', () => {
  for (const text of ['¿Qué tengo pendiente hoy?', '¿Qué hay esta semana?', 'Muéstrame las entregas y tareas del viernes',
    'Organízame la carpeta de Drive', 'Registra mi comida de hoy', 'Hoy peso 72 kg', 'Tacha la tarea de entregar Color',
    'Consulta las actividades de Strava de ayer y hoy', 'Necesito comprar una carpeta mañana, unos 30 minutos']) {
    assert.equal(pidePlanificacion(text),false,text)
  }
})

test('una lista explícita de varios encargos se revisa incluso sin fechas', () => {
  assert.equal(pidePlanificacion('Tengo estas tareas: 1) Revisar el plano 2) Comprar folios 3) Llamar a Pablo'),true)
  assert.equal(pidePlanificacion('Qué tareas tengo de estas 20 cosas: 1) Viajes 2) Prácticas 3) Compras'),false)
})

test('las órdenes de reprogramar citas usan la edición de Calendar', () => {
  for (const text of ['Mueve la quedada con los de clase al jueves','Cambia la quedada al día 20',
    'Pasa Dentista a las 19:00','Reprograma la reunión para mañana']) {
    assert.equal(pideEditarEvento(text),true,text)
    assert.equal(pidePlanificacion(text),false,text)
  }
  assert.equal(pideEditarEvento('Mueve la tarea Lavar la ropa al jueves'),false)
  assert.equal(pideEditarEvento('Pasa la tarea Lavar la ropa a las 19:00'),false)
  assert.equal(pideEditarEvento('¿Qué eventos tengo el jueves?'),false)
})
