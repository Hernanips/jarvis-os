# Reglas de trabajo

- Sigue `ROADMAP_V2.md`. Aborda una sola fase por tarea y modifica únicamente los archivos del alcance pedido.
- Por ahora, trabaja directamente en `main`, salvo que el usuario indique otra rama.
- Mantén el presupuesto en 0 €. No añadas dependencias de pago ni presupongas que una API tiene facturación activa. Conserva `localLlm.js` y el soporte local de Ollama y Whisper como modo opcional.
- Para cualquier cambio en Supabase, genera archivos SQL explícitos en `supabase/migrations/` para su revisión y ejecución manual. Nunca des por aplicado un cambio en la base de datos.
- Envía a APIs externas gratuitas solo el contexto mínimo necesario. Excluye el historial completo y los datos personales sensibles.
- Nunca leas, imprimas ni expongas secretos de `.env`.
- Antes de cerrar cada tarea, ejecuta `node --check` sobre cada archivo JavaScript tocado y pasa la suite con `node --test`.
