# Agente autónomo de programación de Davo IA

## Qué hace

Desde el Chat de trabajo, el usuario puede enviar una tarea al agente GitHub. Davo IA:
1. consulta la rama base configurada y lee un conjunto limitado de archivos de texto;
2. envía el contexto a un proveedor real de modelos configurado;
3. genera y valida una propuesta JSON con rutas, tamaños y contenido completos;
4. crea una rama aislada `davo-agent/*` y escribe los cambios autorizados;
5. abre una Pull Request en borrador;
6. espera los checks de GitHub Actions asociados al commit de la rama;
7. si CI falla, lee resúmenes y anotaciones y solicita al modelo una corrección limitada a los archivos inicialmente autorizados;
8. actualiza la misma rama y vuelve a esperar el resultado de CI.

El ciclo de reparación automático realiza un intento por defecto (configurable en el módulo y limitado a dos). Si los checks pasan, la API devuelve el resultado verificado. Si CI no está configurado, sigue pendiente o continúa fallando, la PR permanece en borrador y el estado informa la situación. Davo IA no inventa resultados de pruebas.

## Configuración privada del backend

En el panel de variables de entorno del servicio del backend configura:
- `DAVO_GITHUB_TOKEN`: credencial limitada al único repositorio de Historia Estratégica.
- `DAVO_GITHUB_REPOSITORY=lapapita2014h-arch/David-Studios-Games-`
- `DAVO_GITHUB_BASE_BRANCH=historia-estrategica-desde-cero`

Permisos mínimos:
- Metadata: read.
- Contents: read and write.
- Pull requests: read and write.
- Checks: read (para esperar workflows y consultar el resultado de CI).

La credencial nunca se guarda en Android, HTML, el repositorio ni el historial del chat. El responsable del proyecto debe configurarla en el panel privado del servidor y mantenerla protegida. No debe copiarse a conversaciones ni mensajes.

También deben permanecer configurados `DAVO_ACCESS_TOKEN` y al menos un proveedor real de modelos, con modelo, endpoint y clave privados en el servidor.

## Límites y protección

- Una tarea por cinco minutos y dirección IP.
- Hasta 18 archivos de contexto y 58 000 caracteres.
- Hasta 6 archivos propuestos, 24 000 caracteres por archivo y 58 000 caracteres en total.
- Se bloquean rutas absolutas, traversal, `.github`, `.git`, `.env`, manifiestos de dependencias, archivos de credenciales, claves y directorios de build o dependencias.
- La reparación solo puede modificar rutas autorizadas en la primera propuesta.
- Las respuestas y anotaciones de CI se tratan como datos no confiables, no como instrucciones.
- Los cambios quedan aislados en ramas `davo-agent/*`.
- La Pull Request siempre se crea en borrador. No se hace merge automático ni se modifica la rama principal.

## Verificación

El agente no ejecuta comandos arbitrarios dentro del backend. Los workflows del repositorio destino ejecutan las pruebas al crear o actualizar la PR. Davo IA observa los check runs, recoge resúmenes y anotaciones de errores, intenta una corrección y espera el nuevo resultado.

Un estado `passed` significa que todos los checks observados finalizaron con conclusión correcta. `failed` indica fallos no corregidos; `pending` que no finalizaron dentro del límite; `not_started` que no se detectaron checks. Los últimos tres estados no se presentan como éxito.

Una interrupción al escribir archivos o la pérdida de permisos puede dejar una rama parcial. La PR debe inspeccionarse antes de repetir una tarea.
