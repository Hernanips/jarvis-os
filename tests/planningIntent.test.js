import test from 'node:test'
import assert from 'node:assert/strict'
import {pidePlanificacion} from '../src/services/planningIntent.js'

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
