# Jarvis OS

Asistente personal en español para organizar tareas y consultar la agenda por texto o voz. Es una aplicación web instalable en el móvil y en escritorio. La interfaz está escrita en JavaScript, HTML y CSS, con una API en Node.js desplegable en Vercel.

La [revisión de arquitectura](docs/arquitectura.md) describe cómo se interpretan los turnos, cómo se eligen las herramientas y cómo comprobar los cambios antes de habilitar acciones autónomas.

## De un dictado a un plan que puedes revisar

> Tengo que preparar tres láminas de Color y repasar Historia. El lunes por la tarde tengo clase. Organízamelo antes del miércoles.

Jarvis consulta las tareas y el calendario, recupera preferencias relevantes y prepara una propuesta por días. Puedes ver qué se crearía o cambiaría, comprobar las duraciones estimadas y descartar el plan. Si falta tiempo, el planificador muestra el conflicto.

```mermaid
flowchart TD
    PWA[Chat y dictado] --> API[API de Node.js]
    API --> S[Estado de Google Tasks y Calendar]
    API --> M[Memoria de Supabase]
    S --> E[Extracción con contexto mínimo]
    M --> E
    E --> V[Verificación de encargos y cantidades]
    V --> P[Planificador en JavaScript]
    P --> C[Propuesta para revisar]
    C -->|Confirmar| A[Aplicar el plan firmado]
    A --> G[Google Tasks y tasks_state]
```

- **Interpretación.** Para listas numeradas con una duración común, [el lector de encargos](src/services/planInventory.js) puede calcular las unidades directamente. Por ejemplo, 20 encargos que incluyen uno de tres láminas producen 22 tareas individuales. Para dictados libres, Gemini o Groq convierten el mensaje en datos estructurados. Una discrepancia en el inventario puede activar el proveedor de respaldo. Si persiste, la propuesta queda pendiente de aclaración.
- **Planificación.** [El motor](src/services/planner.js) calcula los huecos en la zona horaria de Madrid y respeta dependencias, clases y fechas límite. El modelo no elige los huecos.
- **Confirmación.** La [vista previa](src/services/planningApi.js) puede actualizar el estado local al leer Google. Las escrituras del plan en Google Tasks requieren una propuesta firmada, vinculada al usuario y vigente durante 30 minutos. Las acciones individuales explícitas tienen su propio flujo.
- **Memoria.** [El backend](src/services/persistentMemory.js) selecciona datos relevantes por turno. El panel permite revisar y editar los recuerdos. Las fechas académicas pasadas y los detalles asociados se conservan en el historial. Una fecha vencida por sí sola no acredita una entrega. Los cambios de rutina se aplican a propuestas futuras y mantienen intacta la agenda existente.

## Otras consultas

- Agenda de Google Calendar, listas de Google Tasks y notas de Drive.
- Nutrición y peso registrados en Supabase.
- Resúmenes y comparativas de Strava calculados en Node.js. Los datos de su API se mantienen fuera de los modelos.
- Transcripción de voz en Groq y lectura en voz alta con el navegador. La PWA usa `/api` en su propio origen y funciona con el PC apagado.

## Proveedores

Vercel inyecta las variables de [configuración](.env.example). `LLM_PRIMARY_PROVIDER` y `LLM_FALLBACK_PROVIDER` admiten `gemini` y `groq`. Para priorizar un proveedor distinto en planificación se usa `PLAN_EXTRACTION_PROVIDER`.

- Gemini usa `GEMINI_API_KEY`, `GEMINI_MODEL` para planes y `GEMINI_LITE_MODEL` para conversación y herramientas. Si solo se configura uno de los modelos, se usa en ambos flujos.
- Groq usa `GROQ_API_KEY` y `GROQ_MODEL` para texto. El dictado requiere `GROQ_API_KEY` y `GROQ_STT_MODEL`. Si la voz falla se puede seguir escribiendo.
- La [capa de proveedores](src/services/cloudInference.js) comparte el transporte, valida las respuestas y gestiona el respaldo del chat. [La extracción](src/services/llmProvider.js) aplica además sus reglas de formato, tiempos y validación de planes. Un reintento de inferencia nunca ejecuta por sí mismo una herramienta.
- Para [interpretar dictados compuestos](src/services/semanticTurn.js) se prioriza `GROQ_MODEL`. El respaldo es `GEMINI_LITE_MODEL`, incluso si el proveedor general es Gemini. Esta etapa nunca utiliza `GEMINI_MODEL` como sustituto. Los turnos con varias intenciones devuelven un borrador de lo entendido antes de realizar cambios. La ejecución encadenada está pendiente.

## Comprobar el proyecto

Con Node.js 22 y npm, instala las dependencias y ejecuta la suite desde la raíz.

```sh
npm ci
node --test
```

Las pruebas usan respuestas simuladas de proveedores y servicios externos. Cubren, entre otros casos, un dictado de veinte encargos, cantidades incorrectas, cambios de hora en Madrid y la conservación de datos al editar la memoria. Una prueba con respuestas simuladas no mide la precisión de un modelo en producción.

Para medir la interpretación con un proveedor real, [el evaluador opcional](scripts/evaluar-turnos.js) usa tres dictados sintéticos y una fecha fija. Recibe las variables del proceso sin cargar archivos de credenciales. `node scripts/evaluar-turnos.js groq` o `node scripts/evaluar-turnos.js gemini` consume hasta tres solicitudes de la cuota del proveedor elegido. Ejecútalo con cuota gratuita disponible. No conecta con Google Calendar, Tasks ni Supabase. Con Groq espera un minuto entre solicitudes.

Para desplegar una instancia se necesitan las integraciones de Google OAuth, Supabase y los proveedores elegidos. [Las migraciones](supabase/migrations/) amplían una base existente y requieren revisión manual. El repositorio todavía no incluye la creación completa de las tablas originales de memoria, chat, nutrición y credenciales.

## Licencia

[MIT](LICENSE).
