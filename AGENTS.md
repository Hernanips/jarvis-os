# Reglas de trabajo

- Aborda una sola fase por tarea y modifica únicamente los archivos del alcance pedido. Consulta `README.md` para la arquitectura y las comprobaciones del proyecto.
- Trabaja en `v2-refactor`. Nunca trabajes directamente en `main`.
- Mantén el presupuesto en 0 €. No añadas dependencias de pago ni presupongas que una API tiene facturación activa. El asistente funciona en Vercel con Gemini y Groq, sin depender de un servidor en el PC.
- Para cualquier cambio en Supabase, genera archivos SQL explícitos en `supabase/migrations/` para su revisión y ejecución manual. Nunca des por aplicado un cambio en la base de datos.
- Envía a APIs externas gratuitas solo el contexto mínimo necesario. Excluye el historial completo y los datos personales sensibles.
- Nunca leas, imprimas ni expongas secretos de `.env`.
- Antes de cerrar cada tarea, ejecuta `node --check` sobre cada archivo JavaScript tocado y pasa la suite con `node --test`.
