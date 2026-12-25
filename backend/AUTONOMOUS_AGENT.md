# Agente autónomo de programación de Davo IA

## Qué hace

Desde el Chat de trabajo, el usuario puede enviar una tarea al agente GitHub. Davo IA:
1. consulta la rama base configurada y lee un conjunto limitado de archivos de texto;
2. envía el contexto necesario a un proveedor real de modelos configurado;
3. recibe un plan JSON con archivos completos y valida rutas, tamaños y contenido;
4. crea una rama independiente con prefijo davo-agent/;
5. escribe los archivos autorizados en esa rama;
6. abre una Pull Request en borrador dirigida a la rama de desarrollo configurada.

El agente no modifica main, no fusiona Pull Requests y no asegura que las pruebas pasaron. GitHub Actions y una persona deben revisar los resultados.

## Configuración privada del backend

En el panel de variables de entorno del servicio del backend configura:

- DAVO_GITHUB_TOKEN: credencial de GitHub con acceso limitado al único repositorio de Historia Estratégica.
- DAVO_GITHUB_REPOSITORY=lapapita2014h-arch/David-Studios-Games-
- DAVO_GITHUB_BASE_BRANCH=historia-estrategica-desde-cero

Permisos mínimos de la credencial:
- Metadata: read.
- Contents: read and write.
- Pull requests: read and write.

La credencial nunca se guarda en Android, HTML, el repositorio ni el historial de chat. Debe configurarla el responsable del proyecto en el panel privado del servidor y mantenerla protegida. No debe copiarse a conversaciones ni mensajes.

También deben permanecer configurados DAVO_ACCESS_TOKEN y al menos un proveedor de modelos real con modelo, endpoint y clave en el servidor.

Después de guardar las variables, despliega el backend y abre Modelos y conexiones en la app. En el Chat de trabajo, el panel Agente autónomo de GitHub debe indicar la rama y el repositorio configurados.

## Límites y protección

- El backend limita las solicitudes autónomas a una por cinco minutos por IP.
- Lee como máximo 18 archivos de contexto, 58 000 caracteres en conjunto, y omite rutas y nombres sensibles.
- Cada tarea puede proponer como máximo 6 archivos; cada archivo se limita a 24 000 caracteres y el total a 58 000.
- Se bloquean rutas absolutas, traversal, .github, .git, .env, manifiestos de dependencias, archivos de credenciales, claves y directorios de build o dependencias.
- Los cambios se guardan exclusivamente en una rama davo-agent/*.
- La Pull Request se crea como borrador y la integración final requiere revisión humana.

## Ejecución de pruebas

El agente no ejecuta comandos arbitrarios en el servidor ni dentro del backend. Las pruebas automáticas se ejecutan en los workflows del repositorio objetivo cuando se crea o actualiza la Pull Request. El resultado de este flujo debe comprobarse en la pestaña Actions del repositorio de Historia Estratégica.

Un error al escribir archivos puede dejar una rama parcial. La respuesta de la API señala este caso para que se inspeccione antes de repetir la tarea.
