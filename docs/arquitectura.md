# Cómo interpretar un turno completo en Jarvis

**Decisión.** Mantener la PWA, Vercel, Supabase y los dos proveedores actuales. Antes de añadir autonomía, el sistema debe poder explicar qué entendió de cada encargo, qué comprobó y qué llegó a ejecutar. La siguiente prueba de referencia es un dictado con una cita condicional y otros dos compromisos.

## Estado actual

Texto y voz confluyen en [chat.js](../public/js/chat.js). El dictado llega primero a `transcribe`. El chat envía el mensaje y el historial reciente a la API propia. El botón de planificación fuerza `plan_preview`. Los modelos reciben el mensaje proyectado y el contexto seleccionado para cada paso.

| Parte | Qué funciona | Límite observado en el código |
| --- | --- | --- |
| [Entrada y rutas](../api/index.js) | Autentica al usuario, reconstruye referencias y comparte una lectura de memoria por petición. | Varias decisiones con retorno inmediato compiten antes de analizar el conjunto. Una lectura puede agotar un turno que también pide cambios. |
| [Modelos](../src/services/cloudInference.js) | Gemini y Groq comparten transporte. El chat puede recuperar respuestas inválidas antes de ejecutar acciones. La voz se procesa solo en Groq. | Una salida válida puede omitir encargos. El proveedor de respaldo necesita una señal de que algo falta. |
| [Selección](../src/services/llmProvider.js) y [ejecución](../src/services/executor.js) | Las herramientas se acotan por petición y los recibos se construyen tras ejecutar. | El selector general permite una llamada o un grupo limitado de ediciones y borrados de Tasks. Falta representar condiciones entre operaciones. |
| [Calendar y Tasks](../src/services/googleApi.js) | El chat consulta varias listas y calendarios. El plan usa adaptadores específicos para [Calendar](../src/services/googleCalendarAdapter.js) y [Tasks](../src/services/googleTasksAdapter.js). | Las rutas rápidas y la planificación representan los resultados de forma distinta. Parte del chat vuelve a interpretar líneas ya formateadas para obtener fechas y títulos. |
| [Inventario](../src/services/planInventory.js) y [planificador](../src/services/planner.js) | Las listas uniformes se resuelven sin modelo. Node calcula huecos y conflictos. [El plan firmado](../src/services/planningApi.js) caduca en 30 minutos y pertenece al usuario. | El inventario y el modelo pueden discrepar sobre cantidades, ventanas y dependencias antes de calcular un solo hueco. |
| [Memoria](../src/services/persistentMemory.js) | Conserva preferencias, historial y edición manual. | Editar un mensaje recorta el chat, pero la [clave de una pausa académica](../src/services/memoryLifecycle.js) incluye su fecha inicial. Al corregirla puede aparecer otro recuerdo. |
| [Consejo](../src/services/conversation.js) y datos privados | Se seleccionan fuentes según la pregunta. Node calcula y adjunta los resultados de [Strava](../src/services/stravaInsights.js) fuera del modelo. [Drive](../src/services/driveApi.js) separa listar de abrir una nota. | Una selección parcial de agenda, una etiqueta ambigua o un día sin resultados pueden dar pie a afirmaciones injustificadas. |

La fase 1 retiró el servidor del PC y unificó las llamadas cloud. Se mantienen los permisos de las herramientas, la confirmación de planes, la sincronización por ID y el panel de memoria.

## Fase 2 implementada

El [intérprete](../src/services/semanticTurn.js) numera fragmentos del mensaje y pide al modelo que los agrupe según su significado. Una llamada estructurada sin herramientas externas distingue lectura, consejo, petición de planificación y desglose de compromisos. El servidor comprueba los números citados, las restricciones literales y las fechas. Reutiliza el [lector de horas](../src/services/eventTime.js) de Calendar.

Para un desglose se muestra un borrador en el chat. La respuesta incluye `interpretacion.encargos` con la evidencia de origen, el tipo, el título, la fecha y hora cuando se reconocen, la condición y las restricciones. Una llamada fallida o incompleta puede usar Gemini Lite después de Groq. El modelo de planificación queda fuera de esta decisión. No se envían resultados de herramientas ni el historial al intérprete.

Las rutas simples y las peticiones explícitas de planificación conservan sus flujos. El intérprete no puede garantizar por sí solo que un título resuma todos los matices. Conviene medir la cobertura con el [evaluador de dictados](../scripts/evaluar-turnos.js) además de las pruebas automáticas.

## Fase 2.1 · Revisión en el chat

En un dictado mixto, el servidor devuelve `turn_preview` y la PWA agrupa los encargos por día. Las referencias de orden apuntan a fragmentos del dictado. Así, comprar un regalo antes de una cena conserva el límite de la cena y deja abierta la hora de compra. El servidor comprueba que las referencias existan y que no formen ciclos.

**Aceptar borrador** confirma la interpretación en la sesión de chat y ofrece copiarla o escucharla. **Revisar** recupera el mensaje original y **Descartar** cierra la tarjeta. Ninguna de estas acciones consulta o modifica Google. El historial persistente identifica el texto como borrador sin ejecutar.

En una propuesta de tareas con dudas, **Responder** permite completar la petición original. La PWA reenvía solo esa petición y la aclaración a `plan_preview`. Para ejecutar cambios sigue siendo necesario pulsar **Aplicar plan** con una propuesta firmada.

## Primer caso que debe resolver el nuevo flujo

> Esta noche a las diez y cuarto voy al cine. Si no está en la agenda, apúntalo. Mañana tengo que quedar para entregar un regalo y el miércoles hemos quedado para comer e ir a dos museos.

1. **Interpretar el dictado completo sin permisos de escritura.** Solicitar al modelo una lista de encargos con fragmento de origen, operación, objeto, fecha y hora, restricciones, condición y datos ausentes. Separar hechos de estimaciones. Un encargo posterior solo depende de otro si hay evidencia en el mensaje.
2. **Resolver las referencias en Node.** Fijar una sola fecha base por turno. Conservar las 22:15 para el cine, distinguir la gestión de concertar una cita de una hora confirmada y mantener las dos visitas dentro del compromiso del miércoles.
3. **Leer antes de decidir.** Consultar el intervalo pertinente y comparar título, fecha, hora y calendario. Si ya hay una coincidencia, indicarla. Si falla la lectura, se desconoce si existe. Ante varias posibilidades, pedir precisión. El nombre del proveedor de la agenda nunca identifica el subcalendario.
4. **Preparar el cambio.** Si falta la cita, comprobar el calendario editable y qué datos faltan. Presentar juntos los cambios y las dudas. Permitir aclarar solo los campos pendientes sin repetir todo el audio. Una decisión del modelo por sí sola no concede permiso para modificar Google.
5. **Ejecutar lo aprobado y verificarlo.** Vincular la propuesta al usuario y a sus operaciones, volver a comprobar la condición antes de crear y conciliar los recibos al reintentar. Distinguir por encargo lo ya existente, completado, pendiente de aclaración y fallido. Un fallo de red tras escribir exige comprobar el estado antes de repetir la operación.

Los pasos 1 y 2 corresponden a la fase 2. Los pasos 3 a 5 quedan para la fase de ejecución encadenada. Hasta entonces, el borrador no confirma disponibilidad, comprueba duplicados ni crea citas.

## Cómo medir la mejora

La suite de Node comprueba la lógica con servicios simulados. Por ejemplo, [la prueba de secretaría y Color](../tests/apiModes.test.js) simula que el modelo ya eligió `plan_preview`. Para medir también la interpretación, usar en Preview mensajes sintéticos equivalentes, con las herramientas de escritura simuladas y sin historiales, datos personales ni resultados de Strava. Comparar ambos proveedores sobre las mismas entradas y el mismo reloj. Probar también el dictado sin puntuación, con las cláusulas invertidas y con autocorrecciones.

| Caso | Resultado que se debe comprobar |
| --- | --- |
| P7 · Agenda condicional | Con el cine presente, ausente, ambiguo o con error de lectura se conservan los tres compromisos. Cero altas repetidas y ninguna creación tras una lectura fallida. |
| P6 · Dos acciones | Completar A y borrar B produce dos operaciones distintas sobre sus IDs. Una mención ambigua a una eliminación jamás se convierte en un completado. Si falta identificar un objetivo, se aclara antes de escribir. |
| P3 · Petición indirecta | Pedir huecos para dos gestiones abre una propuesta revisable. Pedir la agenda sigue siendo lectura. |
| P2 · Dictado largo | Seis encargos y doce unidades. Cuatro dibujos de cada tipo, dos horas de porfolio el martes por la mañana y tres recados independientes. Lunes por la tarde libre. Cero dependencias inventadas. |
| P4 · Cantidad rectificada dos veces | Tres, luego cinco y finalmente seis maquetas, más dos pósteres. Ocho unidades de veinte minutos, 160 minutos en total. |
| P1 · Edición de memoria | Corregir el inicio de unas vacaciones deja un único periodo activo y conserva las demás vacaciones. Las clases vuelven el día posterior al fin incluido. |
| P5 · Consejo | Se distingue lo programado de lo realizado. La zona horaria no determina una ciudad. Un título impreciso no justifica inventar una actividad o su duración. |

Medir por separado la ruta elegida, los encargos omitidos o añadidos, los campos corregidos, los intentos por proveedor y la latencia. Registrar solo contadores, códigos técnicos y duración. Un caso que produce una escritura equivocada o duplicada bloquea el paso a la autonomía aunque la media de aciertos sea alta.
