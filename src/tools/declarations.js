import { Type } from '@google/genai';

export const assistantTools = [
  {
    functionDeclarations: [
      // --- GESTIÓN DE CALENDARIOS ---
      {
        name: 'crear_calendario',
        description: 'Crea un nuevo calendario secundario en Google Calendar.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Nombre del nuevo calendario' },
            description: { type: Type.STRING, description: 'Descripción opcional del calendario' }
          },
          required: ['title']
        }
      },
      {
        name: 'editar_calendario',
        description: 'Cambia el nombre o la descripción de un calendario secundario existente en Google Calendar.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_title: { type: Type.STRING, description: 'Nombre actual del calendario a modificar' },
            new_title: { type: Type.STRING, description: 'Nuevo nombre para el calendario' },
            description: { type: Type.STRING, description: 'Nueva descripción' }
          },
          required: ['search_title']
        }
      },
      {
        name: 'borrar_calendario',
        description: 'Elimina por completo un calendario secundario de Google Calendar.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Nombre del calendario que se quiere eliminar' }
          },
          required: ['title']
        }
      },

      // --- EVENTOS DE GOOGLE CALENDAR ---
      {
        name: 'crear_evento',
        description: 'Agenda un evento en Google Calendar. IMPORTANTE: Elige siempre el calendar_name que mejor encaje por temática entre los calendarios que tenga creados el usuario.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Título natural y breve. Para «he quedado con X», usa «Quedada con X». Respeta los títulos explícitos.' },
            calendar_name: { type: Type.STRING, description: 'Nombre exacto del calendario de destino según la temática del evento.' },
            start_time: { type: Type.STRING, description: 'Inicio en formato YYYY-MM-DDTHH:mm (o YYYY-MM-DD si es todo el día)' },
            end_time: { type: Type.STRING, description: 'Fin en formato YYYY-MM-DDTHH:mm' },
            description: { type: Type.STRING, description: 'Descripción, notas o detalles del evento' },
            location: { type: Type.STRING, description: 'Ubicación' },
            recurrence_type: { type: Type.STRING, description: '"DAILY", "WEEKLY", "MONTHLY" o "YEARLY"' },
            recurrence_interval: { type: Type.NUMBER, description: 'Intervalo de repetición (ej: 1)' },
            days_of_week: { type: Type.STRING, description: 'Días si es WEEKLY (ej: "TUESDAY,FRIDAY")' },
            reminders: { type: Type.STRING, description: 'Minutos antes separados por comas (ej: "25, 120, 4320")' }
          },
          required: ['title', 'start_time', 'calendar_name']
        }
      },
      {
        name: 'editar_evento',
        description: 'Modifica un evento existente: cambia título, fecha/hora, descripción, lo mueve a otro calendario o cambia su recordatorio.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_title: { type: Type.STRING, description: 'Título actual del evento, sin incluir su nueva fecha ni hora' },
            search_date: { type: Type.STRING, description: 'Fecha original YYYY-MM-DD, solo si el usuario la indica para identificar el evento' },
            search_calendar: { type: Type.STRING, description: 'Calendario original, solo si el usuario lo indica para identificar el evento' },
            new_title: { type: Type.STRING, description: 'Nuevo título' },
            calendar_name: { type: Type.STRING, description: 'Nombre del calendario de destino si el usuario pide mover el evento de calendario' },
            description: { type: Type.STRING, description: 'Nueva descripción o notas del evento' },
            location: { type: Type.STRING, description: 'Nueva ubicación' },
            start_time: { type: Type.STRING, description: 'Nueva fecha YYYY-MM-DD si solo cambia el día, HH:mm si solo cambia la hora, o YYYY-MM-DDTHH:mm si cambian ambos' },
            end_time: { type: Type.STRING, description: 'Nuevo fin YYYY-MM-DDTHH:mm o HH:mm, solo si el usuario especifica un fin' },
            reminder_minutes: { type: Type.NUMBER, description: 'Nuevos minutos antes para el recordatorio' }
          },
          required: ['search_title']
        }
      },
      {
        name: 'borrar_evento',
        description: 'Elimina un evento de cualquier calendario de Google Calendar.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Nombre del evento a eliminar' },
            search_date: { type: Type.STRING, description: 'Fecha del evento YYYY-MM-DD si el usuario la indica' },
            search_calendar: { type: Type.STRING, description: 'Calendario del evento si el usuario lo indica' },
            delete_series: { type: Type.BOOLEAN, description: 'Pon true si es un evento recurrente y quiere borrar todas las repeticiones' }
          },
          required: ['title']
        }
      },
      {
        name: 'consultar_calendario',
        description: 'Lee los eventos de TODOS los calendarios del usuario y devuelve también la lista de calendarios disponibles.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            start_date: { type: Type.STRING, description: 'Fecha de inicio en formato YYYY-MM-DD' },
            end_date: { type: Type.STRING, description: 'Fecha de fin en formato YYYY-MM-DD' }
          }
        }
      },

      // --- HERRAMIENTAS DE GOOGLE TASKS ---
      {
        name: 'crear_lista',
        description: 'Crea una nueva lista o cajón de tareas en Google Tasks.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Nombre de la nueva lista de tareas' }
          },
          required: ['title']
        }
      },
      {
        name: 'editar_lista',
        description: 'Cambia el nombre de una lista de tareas existente en Google Tasks.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_title: { type: Type.STRING, description: 'Nombre actual de la lista' },
            new_title: { type: Type.STRING, description: 'Nuevo nombre para la lista' }
          },
          required: ['search_title', 'new_title']
        }
      },
      {
        name: 'borrar_lista',
        description: 'Elimina por completo una lista de tareas de Google Tasks.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Nombre de la lista a eliminar' }
          },
          required: ['title']
        }
      },
      {
        name: 'limpiar_completadas',
        description: 'Limpia todas las tareas ya completadas de una lista de Google Tasks.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            category: { type: Type.STRING, description: 'Nombre de la lista a limpiar' }
          },
          required: ['category']
        }
      },
      {
        name: 'crear_tarea',
        description: 'Crea una tarea independiente en Google Tasks asignándola a la lista que mejor encaje.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Título claro y concreto de la tarea' },
            category: { type: Type.STRING, description: 'Nombre exacto de la lista de destino.' },
            description: { type: Type.STRING, description: 'Descripción, notas o detalles adicionales de la tarea' },
            due_date: { type: Type.STRING, description: 'Fecha de vencimiento en formato YYYY-MM-DD' }
          },
          required: ['title', 'category']
        }
      },
      {
        name: 'editar_tarea',
        description: 'Modifica una tarea existente en Google Tasks: cambia título, descripción, fecha, lista o estado (completed).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_title: { type: Type.STRING, description: 'Título exacto de la tarea (sin prefijos ni fechas, ej: "Alimentar Peces")' },
            category: { type: Type.STRING, description: 'Opcional: nombre de la lista donde buscar primero (ej: "Mascotas", "UPV")' },
            new_title: { type: Type.STRING, description: 'Nuevo título si se quiere renombrar' },
            new_category: { type: Type.STRING, description: 'Nombre de la lista de destino si pide moverla de lista' },
            description: { type: Type.STRING, description: 'Descripción, notas o detalles a añadir o modificar en la tarea' },
            due_date: { type: Type.STRING, description: 'Nueva fecha en formato YYYY-MM-DD' },
            completed: { type: Type.BOOLEAN, description: 'true para marcar como completada, false para pendiente' }
          },
          required: ['search_title']
        }
      },
      {
        name: 'reorganizar_tareas_lote',
        description: 'Cambia la fecha (y opcionalmente el título) de MÚLTIPLES tareas existentes a la vez en paralelo.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            cambios: {
              type: Type.ARRAY,
              description: 'Lista de tareas existentes a mover con su nueva fecha',
              items: {
                type: Type.OBJECT,
                properties: {
                  search_title: { type: Type.STRING, description: 'Título actual de la tarea a mover' },
                  current_due_date: { type: Type.STRING, description: 'Fecha actual YYYY-MM-DD de la tarea' },
                  due_date: { type: Type.STRING, description: 'Nueva fecha en formato YYYY-MM-DD' },
                  new_title: { type: Type.STRING, description: 'Opcional: nuevo título si también cambia la cantidad o contenido' }
                },
                required: ['search_title', 'due_date']
              }
            }
          },
          required: ['cambios']
        }
      },
      {
        name: 'crear_tareas_lote',
        description: 'Crea MÚLTIPLES tareas independientes a la vez en Google Tasks en paralelo.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            tareas: {
              type: Type.ARRAY,
              description: 'Array de objetos { title, category, due_date, description }.',
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING, description: 'Título descriptivo de la tarea (obligatorio, nunca vacío)' },
                  category: { type: Type.STRING, description: 'Nombre exacto de la lista de Google Tasks del usuario (ej: "UPV")' },
                  due_date: { type: Type.STRING, description: 'Fecha opcional en formato YYYY-MM-DD.' },
                  description: { type: Type.STRING, description: 'Detalles o notas opcionales' }
                },
                required: ['title', 'category']
              }
            }
          },
          required: ['tareas']
        }
      },
      {
        name: 'borrar_tarea',
        description: 'Busca por título y elimina las tareas de Google Tasks que coincidan con los filtros y con la cantidad pedida.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Título o palabras clave del título. Para «tareas del sketchbook», usa «Sketchbook».' },
            lista: { type: Type.STRING, description: 'Opcional. Nombre exacto de una lista real indicada por el usuario. No uses aquí el tema de la tarea.' },
            solo_atrasadas: { type: Type.BOOLEAN, description: 'True para tareas pendientes con fecha anterior a hoy.' },
            estado: { type: Type.STRING, enum: ['pending','completed'], description: 'Estado de las tareas. Por defecto, pendientes.' },
            cantidad: { type: Type.INTEGER, description: 'Cantidad exacta de tareas si el usuario la indicó. No recortes las coincidencias a esa cifra.' },
            due_date: { type: Type.STRING, description: 'Opcional: fecha concreta YYYY-MM-DD' },
          },
          required: ['query']
        }
      },
      {
        name: 'borrar_tareas_lote',
        description: 'Borra MÚLTIPLES tareas concretas en una sola llamada de forma segura. Pasa SIEMPRE category para restringir el borrado a esa lista.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            category: { type: Type.STRING, description: 'Nombre exacto de la lista a la que restringir todos los borrados (ej: "UPV")' },
            tareas: {
              type: Type.ARRAY,
              description: 'Lista de tareas a eliminar',
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING, description: 'Título exacto de la tarea' },
                  category: { type: Type.STRING, description: 'Lista opcional específica de esta tarea' },
                  due_date: { type: Type.STRING, description: 'Fecha YYYY-MM-DD opcional para distinguir títulos repetidos' }
                },
                required: ['title']
              }
            }
          },
          required: ['tareas']
        }
      },

      // --- NOTAS Y DOCUMENTOS EN GOOGLE DRIVE (Carpeta raíz "Jarvis") ---
      {
        name: 'listar_notas_drive',
        description: 'Lista todas las carpetas y Google Docs guardados dentro de la carpeta raíz "Jarvis" en Google Drive. Úsala para saber qué carpetas y notas existen antes de leer, crear o reorganizar.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            carpeta: { type: Type.STRING, description: 'Opcional: filtrar por el nombre de una subcarpeta (ej: "Recetas", "Académico")' }
          }
        }
      },
      {
        name: 'leer_nota_drive',
        description: 'Abre y lee el contenido exacto de un Google Doc de la carpeta Jarvis/ y lo muestra automáticamente al usuario en un visor interactivo dentro del chat.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            titulo: { type: Type.STRING, description: 'Título o palabras clave del documento a abrir (ej: "Salmón con pesto")' },
            carpeta: { type: Type.STRING, description: 'Opcional: subcarpeta donde buscar primero (ej: "Recetas")' }
          },
          required: ['titulo']
        }
      },
      {
        name: 'crear_nota_drive',
        description: 'Crea un nuevo Google Doc con formato Markdown limpio dentro de Jarvis/<carpeta> (crea la subcarpeta automáticamente si no existe) y lo muestra en el visor del chat.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            titulo: { type: Type.STRING, description: 'Título limpio del documento (ej: "Salmón con pesto y soja")' },
            carpeta: { type: Type.STRING, description: 'Subcarpeta temática dentro de Jarvis (ej: "Recetas", "Académico", "Proyectos", "Personal"). Elige la más lógica o crea una nueva si hace falta.' },
            contenido: { type: Type.STRING, description: 'Contenido completo del documento en Markdown (# Títulos, ## Subtítulos, listas - o 1., **negritas**).' }
          },
          required: ['titulo', 'contenido']
        }
      },
      {
        name: 'editar_nota_drive',
        description: 'Actualiza el contenido (reemplazándolo o añadiendo al final) y opcionalmente el título de un Google Doc existente en Jarvis/, mostrando el resultado en el visor.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            titulo: { type: Type.STRING, description: 'Título actual de la nota a editar' },
            carpeta: { type: Type.STRING, description: 'Opcional: carpeta donde está la nota' },
            contenido: { type: Type.STRING, description: 'Nuevo contenido Markdown completo (si modo="reemplazar") o bloque a añadir al final (si modo="anadir")' },
            modo: { type: Type.STRING, description: '"reemplazar" (por defecto) o "anadir" para agregar al final sin borrar lo anterior' },
            nuevo_titulo: { type: Type.STRING, description: 'Opcional: nuevo nombre para el documento' }
          },
          required: ['titulo', 'contenido']
        }
      },
      {
        name: 'organizar_nota_drive',
        description: 'Mueve una nota existente a otra subcarpeta dentro de Jarvis/ (creándola automáticamente si no existe) y/o la renombra. Úsala también de forma proactiva si ves que una nota encaja mejor en otra carpeta temática.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            titulo: { type: Type.STRING, description: 'Título actual de la nota a mover' },
            nueva_carpeta: { type: Type.STRING, description: 'Nombre de la subcarpeta de destino dentro de Jarvis/' },
            nuevo_titulo: { type: Type.STRING, description: 'Opcional: nuevo título más limpio' }
          },
          required: ['titulo', 'nueva_carpeta']
        }
      },
      {
        name: 'borrar_nota_drive',
        description: 'Envía una nota de Jarvis/ a la papelera de Google Drive.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            titulo: { type: Type.STRING, description: 'Título de la nota a eliminar' },
            carpeta: { type: Type.STRING, description: 'Opcional: carpeta donde está la nota' }
          },
          required: ['titulo']
        }
      },

      // --- NUTRICIÓN, MACROS Y PESO CORPORAL (Supabase) ---
      {
        name: 'registrar_comida',
        description: 'Registra una comida estimando sus calorías y macronutrientes (proteínas, carbohidratos y grasas).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            description: { type: Type.STRING, description: 'Descripción clara de la comida y cantidades' },
            calories: { type: Type.NUMBER, description: 'Calorías totales estimadas' },
            protein_g: { type: Type.NUMBER, description: 'Gramos de proteína estimados' },
            carbs_g: { type: Type.NUMBER, description: 'Gramos de carbohidratos estimados' },
            fat_g: { type: Type.NUMBER, description: 'Gramos de grasas estimados' }
          },
          required: ['description', 'calories', 'protein_g', 'carbs_g', 'fat_g']
        }
      },
      {
        name: 'editar_comida',
        description: 'Modifica una comida ya registrada (por si hubo un error en cantidades, nombre o macros).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_description: { type: Type.STRING, description: 'Nombre o texto de la comida que se quiere modificar' },
            new_description: { type: Type.STRING, description: 'Nueva descripción corregida' },
            calories: { type: Type.NUMBER, description: 'Nuevas calorías' },
            protein_g: { type: Type.NUMBER, description: 'Nuevos gramos de proteína' },
            carbs_g: { type: Type.NUMBER, description: 'Nuevos gramos de carbohidratos' },
            fat_g: { type: Type.NUMBER, description: 'Nuevos gramos de grasa' }
          },
          required: ['search_description']
        }
      },
      {
        name: 'borrar_comida',
        description: 'Elimina una comida registrada en la base de datos.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            search_description: { type: Type.STRING, description: 'Nombre o descripción de la comida a eliminar' }
          },
          required: ['search_description']
        }
      },
      {
        name: 'consultar_comidas',
        description: 'Consulta las comidas y el total de calorías y macronutrientes de una fecha específica (YYYY-MM-DD).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            date: { type: Type.STRING, description: 'Fecha en formato YYYY-MM-DD (si no se envía, consulta hoy)' }
          }
        }
      },
      {
        name: 'registrar_peso',
        description: 'Registra el peso corporal del usuario y opcionalmente su porcentaje de grasa, masa muscular o notas.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            weight_kg: { type: Type.NUMBER, description: 'Peso en kilogramos (ej: 74.5)' },
            body_fat_pct: { type: Type.NUMBER, description: 'Porcentaje de grasa corporal opcional (ej: 14.2)' },
            muscle_mass_kg: { type: Type.NUMBER, description: 'Masa muscular en kg opcional' },
            notes: { type: Type.STRING, description: 'Notas adicionales (ej: "En ayunas", "Báscula gimnasio")' }
          },
          required: ['weight_kg']
        }
      },
      {
        name: 'consultar_peso',
        description: 'Consulta el historial reciente de peso corporal y evolución física del usuario.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            limit: { type: Type.NUMBER, description: 'Número de registros recientes a consultar (por defecto 10)' }
          }
        }
      },

      // --- ESTADO GLOBAL ---
      {
        name: 'consultar_estado_dia',
        description: 'Lee en tiempo real los nombres de TODAS las listas de Google Tasks y sus tareas, TODOS los calendarios del usuario y sus eventos, y las comidas registradas hoy.',
        parameters: {
          type: Type.OBJECT,
          properties: {}
        }
      },

      // --- MEMORIA VIVA ESTRUCTURADA ESTILO CLAUDE ---
      {
        name: 'actualizar_bloque_memoria',
        description: 'Crea o actualiza por completo una tarjeta de memoria viva estilo Claude (kind="tema" o "area") pasando el contenido consolidado.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING, description: 'Identificador slug en minúsculas y guiones (ej: "estudios-upv")' },
            kind: { type: Type.STRING, description: '"tema" (categoría continua) o "area" (meta, evento o proyecto concreto)' },
            title: { type: Type.STRING, description: 'Título limpio para mostrar en la interfaz' },
            summary: { type: Type.STRING, description: 'Resumen breve de 1 frase' },
            details: {
              type: Type.ARRAY,
              description: 'Lista de viñetas concretas con fechas absolutas cuando aplique.',
              items: { type: Type.STRING }
            }
          },
          required: ['topic', 'kind', 'title', 'summary', 'details']
        }
      },
      {
        name: 'olvidar_bloque_memoria',
        description: 'Elimina por completo un bloque temático de la memoria.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            topic: { type: Type.STRING, description: 'Nombre del tema o palabra clave del bloque a eliminar' }
          },
          required: ['topic']
        }
      }
    ]
  }
];
