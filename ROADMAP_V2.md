### 1. Principios de arquitectura (las 6 reglas base)

1. **Supabase como fuente de verdad (`tasks_state`):** Google Tasks y Google Calendar pasan a ser la capa de ejecución y notificaciones móviles, no la única base de datos. Cada tarea vive en Supabase con `id` interno, `google_task_id`, `lista`, `asignatura`, `estado`, `fecha_limite`, `minutos_estimados`, `estimated` (`true`/`false` para diferenciar duraciones reales de supuestas e ir afinando con tu ritmo), `dependencias`, `prioridad`, `plan_id` y `updated_at`.
2. **Sincronización inversa obligatoria (antes de planificar):** como vas a tachar o mover tareas desde la app de Google Tasks en el móvil, el primer paso antes de cualquier planificación o replanificación es leer el estado real de Google Tasks y Calendar y reconciliarlo con `tasks_state`. Así nunca se replanifica algo que ya completaste.
3. **El LLM solo interpreta y redacta, nunca hace cuentas ni calendarios:** su única función es traducir voz/texto desordenado a un JSON estructurado (ítems atómicos, cantidades, entregas, restricciones, dudas concretas y estimaciones marcadas como `estimated: true`) y redactar el resumen final.
4. **Motor determinista en JavaScript + suite de tests:** el reparto lo hace código en Node/JS (sin levantar microservicios Python ni OR-Tools en v2.0). Se programa un algoritmo *greedy* por etapas con detección honesta de conflictos y se valida con 6–8 escenarios reales automatizados; solo se añade *backtracking* ligero si alguno de esos tests demuestra que hace falta.
5. **Previsualización y confirmación + escrituras idempotentes:** antes de tocar Google Tasks o Calendar en lote, la PWA muestra un resumen claro de los cambios propuestos (*"Crear 14 tareas, mover 3, mantener 5 completadas"*) con botón **"Aplicar"**. Las escrituras usan `google_task_id` guardado (*upsert* / `PATCH`) y `ejecutarEnLotes` con reintentos ante `429/503`, evitando borrar y recrear la lista entera cada vez.
6. **Capa de abstracción (`llmProvider.js`), coste 0 € y minimización de datos:**
* Un único adaptador para cambiar de proveedor LLM en una línea, con un proveedor gratuito principal y uno secundario de respaldo (al apagar el PC ya no tienes el 9B local como red de seguridad).
* **Sin tarjeta en APIs de inferencia durante v2.0:** usar únicamente cuotas gratuitas sin facturación activada, sumado a límites en tu propio backend (máximo de iteraciones, contador diario en Supabase e interruptor global).
* **Minimización de datos:** enviar a las APIs gratuitas únicamente el contexto mínimo necesario para la petición (tareas pendientes, huecos, fechas y restricciones), nunca el historial entero, todos tus documentos de Drive ni datos personales sensibles de la memoria.
* **Voz desacoplada:** no eliminar `faster-whisper` del repo; dejar Ollama + Whisper como modo local opcional de desarrollo/privacidad y evaluar la mejor vía cloud para el móvil sin mandar audios personales crudos a capas gratuitas que entrenan con ellos.



---

### 2. Hoja de ruta paso a paso

| Fase | Cuándo | Qué hacer exactamente | Entregable / Criterio de cierre |
| --- | --- | --- | --- |
| **Fase 0 · Congelación** | **8–18 dic** | No tocar código de Jarvis. Usar Google Tasks a mano, NotebookLM para Historia y ChatGPT Business para el Transversal. | Exámenes y entregas cerrados sin perder horas en soporte técnico. |
| **Fase 1 · Verificación previa** | **19 dic (30 min)** | Comprobar en documentación y paneles oficiales (no asumir cuotas antiguas):<br>

<br>• Modelos y límites gratuitos vigentes en **Google AI Studio** y política de privacidad.<br>

<br>• Límites gratuitos y política de datos de **Groq** (LLM + Whisper).<br>

<br>• Límites actuales de **Vercel Hobby** (timeout con Fluid Compute, tamaño de subida).<br>

<br>• Benchmark rápido (15 min) de qué hace hoy tu app de Gemini Pro con Tasks/Calendar. | Decisión cerrada de proveedor principal, proveedor de respaldo y estrategia de voz. |
| **Fase 2 · Abstracción LLM y privacidad** | **Bloque 1** | Crear `src/services/llmProvider.js` desacoplado de Ollama con fallback automático y sanitizador de contexto mínimo. Mantener `localLlm.js` + Whisper como modo opcional por variable de entorno. | Puedes cambiar entre Gemini gratis, Groq gratis u Ollama local cambiando una variable sin romper nada. |
| **Fase 3 · Estado en Supabase + Sync inversa** | **Bloque 2** | Crear tabla `tasks_state` en Supabase. Programar:<br>

<br>1. `reconciliarDesdeGoogle()` (lee Google Tasks → actualiza estados completados/editados en Supabase).<br>

<br>2. `sincronizarHaciaGoogle()` (crea/actualiza usando `google_task_id` en lotes de 5 con reintento ante `429`). | Tachas una tarea en el móvil, lanzas reconciliación y Supabase refleja el cambio sin duplicar nada. |
| **Fase 4 · Motor determinista + Tests** | **Bloque 3** | Implementar el planificador en JS por etapas:<br>

<br>1. Calcular huecos libres reales desde Calendar + hora actual (`Europe/Madrid`, sin bloques nuevos hoy si es `>= 21:00`).<br>

<br>2. Expandir a tareas atómicas 1:1 (`1/N`).<br>

<br>3. Ordenar por fecha límite, prioridad y menor flexibilidad.<br>

<br>4. Asignar anticipando trabajos grandes 1–3 días antes del límite.<br>

<br>5. Detectar si físicamente no cabe y devolver conflicto claro.<br>

<br>6. Crear suite de **6–8 tests automáticos** (ver sección 3). Añadir *backtracking* solo si falla algún test. | Los 6–8 escenarios pasan en milisegundos con 0 tareas perdidas, 0 duplicadas y 0 fechas imposibles. |
| **Fase 5 · Confirmación en PWA** | **Bloque 4** | Separar la petición de planificación en dos fases en `public/index.html`: mostrar tarjeta interactiva de cambios propuestos (*diff*: crear / mover / conflictos / dudas) y ejecutar `sincronizarHaciaGoogle()` solo al pulsar **"Aplicar"**. | Ningún malentendido del audio modifica tu Google Tasks sin tu OK previo. |
| **Fase 6 · Voz y vuelta a Vercel** | **Bloque 5** | Elegir vía de voz para móvil (dictado nativo del móvil → texto mínimo al LLM, STT separado como Groq si encajan sus condiciones, o audio directo minimizado). Auditar `api/index.js` para asegurar que es 100 % *stateless* (sin estado en RAM, sin timers, sin `127.0.0.1`). Desplegar en Vercel Hobby y desactivar las tareas programadas del PC. | Jarvis funciona desde el móvil en 4G/5G con el sobremesa apagado y a coste 0 €. |
| **Fase 7 · Portfolio GitHub** | **Paralelo** | Limpiar el repositorio, añadir diagrama de arquitectura, `.env.example` y un `README.md` explicando el porqué de las decisiones técnicas (extractor LLM + planificador determinista + sincronización inversa idempotente). | Repositorio público presentable para empresas. |

---

### 3. Suite mínima de pruebas para el motor determinista (Fase 4)

Antes de dar por bueno el planificador en JS, todos estos casos deben pasar en un script (`npm test` o `node tests/planner.test.js`):

1. **5 tareas sencillas:** crea las 5 atómicas sin perder ninguna.
2. **20 tareas desordenadas de voz:** suma exacta de unidades (cero tareas perdidas y cero duplicadas).
3. **30 tareas en 3 asignaturas con entregas distintas:** respeta todas las fechas límite y anticipa trabajos grandes 1–3 días antes.
4. **Replanificación tras día incompleto (con sync inversa):** si marcas 1 de 3 tareas como hecha en Google Tasks y dices que no acabaste las otras 2, mantiene la hecha y mueve solo las 2 pendientes sin tocar el resto del plan.
5. **Hora límite nocturna (22:00):** no programa ningún bloque de trabajo para hoy, empieza mañana.
6. **Calendario ocupado:** respeta clases, exámenes y entrenos existentes sin solapar bloques.
7. **Sobrecarga imposible:** si metes 40 horas de trabajo para un examen pasado mañana con solo 12 horas libres, avisa del déficit en vez de fingir que cabe.
8. **Entrada ambigua:** devuelve `dudas_criticas` concretas en lugar de inventarse fechas o subcategorías.

---

### 4. Qué queda fuera de v2.0 (aparcado para v3.0)

* **Suscripciones de 20 €/mes (Claude Pro / ChatGPT Plus):** no contratarlas para arreglar Jarvis; reevaluar más adelante solo si las necesitas a diario para programar o trabajos de carrera.
* **Alexa+ / Home Assistant / Spotify / NAS:** proyectos aparte cuando v2.0 ya funcione estable. Si algún día pagas un plan con conectores MCP personalizados, podrás envolver este mismo backend de Jarvis como servidor MCP remoto para aprovecharlo desde ahí.

---

### 5. Checklist rápido para el 19 de diciembre

1. Crear `ROADMAP_V2.md` en el repo con este contenido.
2. Comprobar cuotas reales del día en AI Studio, Groq y tu panel de Vercel Hobby.
3. Si ChatGPT Business sigue vivo ese día, abrir Codex conectado al repo `jarvis-os` y empezar por la **Fase 2 + Fase 3**; si ya expiró, abrir un chat nuevo aquí o en Claude pasando `ROADMAP_V2.md` y el árbol de archivos del repo.