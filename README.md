# Jarvis OS

Asistente personal en español para organizar tareas y consultar la agenda por texto o voz. Es una aplicación web instalable en el móvil y en escritorio. La interfaz está escrita en JavaScript, HTML y CSS, con una API en Node.js desplegable en Vercel.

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

- **Interpretación.** Para listas numeradas con una duración común, [el lector de encargos](src/services/planInventory.js) puede calcular las unidades directamente. Por ejemplo, 20 encargos que incluyen uno de tres láminas producen 22 tareas individuales. Para dictados libres, Gemini, Groq u Ollama convierten el mensaje en datos estructurados. Una discrepancia en el inventario puede activar el proveedor de respaldo. Si persiste, la propuesta queda pendiente de aclaración.
- **Planificación.** [El motor](src/services/planner.js) calcula los huecos en la zona horaria de Madrid y respeta dependencias, clases y fechas límite. El modelo no elige los huecos.
- **Confirmación.** La [vista previa](src/services/planningApi.js) puede actualizar el estado local al leer Google. Las escrituras del plan en Google Tasks requieren una propuesta firmada, vinculada al usuario y vigente durante 30 minutos. Las acciones individuales explícitas tienen su propio flujo.
- **Memoria.** [El backend](src/services/persistentMemory.js) selecciona datos relevantes por turno. El panel permite revisar y editar los recuerdos. Las fechas académicas pasadas y los detalles asociados se conservan en el historial. Una fecha vencida por sí sola no acredita una entrega. Los cambios de rutina se aplican a propuestas futuras y mantienen intacta la agenda existente.

## Otras consultas

- Agenda de Google Calendar, listas de Google Tasks y notas de Drive.
- Nutrición y peso registrados en Supabase.
- Resúmenes y comparativas de Strava calculados en Node.js. Los datos de su API se mantienen fuera de los modelos.
- Transcripción por Groq o Whisper local. El flujo en la nube puede funcionar con el PC apagado.

## Comprobar el proyecto

Con Node.js 22 y npm, instala las dependencias y ejecuta la suite desde la raíz.

```sh
npm ci
node --test
```

Las pruebas usan respuestas simuladas de proveedores y servicios externos. Cubren, entre otros casos, un dictado de veinte encargos, cantidades incorrectas, cambios de hora en Madrid y la conservación de datos al editar la memoria. Una prueba con respuestas simuladas no mide la precisión de un modelo en producción.

Para desplegar una instancia se necesitan las integraciones de Google OAuth, Supabase y los proveedores elegidos. [Las migraciones](supabase/migrations/) amplían una base existente y requieren revisión manual. El repositorio todavía no incluye la creación completa de las tablas originales de memoria, chat, nutrición y credenciales.

## Licencia

[MIT](LICENSE).
