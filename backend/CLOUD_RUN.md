# Davo IA — despliegue en Google Cloud Run

Este despliegue mantiene el backend Node.js existente y lo ejecuta como contenedor. El workflow es manual: no se publica nada hasta que una persona responsable configure la cuenta y las credenciales.

## Configuración de cuenta y permisos

La configuración de una cuenta de nube, facturación y credenciales debe realizarla el responsable adulto del proyecto. No se deben pegar claves privadas en GitHub, en el chat ni en archivos del repositorio.

1. Crear o seleccionar un proyecto de Google Cloud y habilitar Cloud Run, Cloud Build y Artifact Registry.
2. Configurar Workload Identity Federation para GitHub Actions, sin guardar una clave JSON de cuenta de servicio.
3. Crear una cuenta de servicio de ejecución para Cloud Run.
4. Dar a esa cuenta de ejecución el rol Secret Manager Secret Accessor sobre los tres secretos usados abajo.
5. Crear en Secret Manager estos secretos:
   - `davo-access-token` → valor privado de `DAVO_ACCESS_TOKEN`.
   - `davo-github-token` → token de GitHub con los permisos mínimos documentados en `AUTONOMOUS_AGENT.md`.
   - `qwen-api-key` → clave privada del proveedor Qwen.
6. En GitHub, configurar los secretos del repositorio:
   - `GCP_WORKLOAD_IDENTITY_PROVIDER`
   - `GCP_SERVICE_ACCOUNT`
7. Configurar las variables del repositorio:
   - `GCP_PROJECT_ID`
   - `GCP_REGION`
   - `GCP_RUNTIME_SERVICE_ACCOUNT`
   - `DAVO_GITHUB_REPOSITORY` = `lapapita2014h-arch/David-Studios-Games-`
   - `DAVO_GITHUB_BASE_BRANCH` = `historia-estrategica-desde-cero`
   - `QWEN_MODEL` = el identificador de modelo vigente en la cuenta del proveedor.

## Despliegue

Ejecutar manualmente el workflow **Deploy Davo IA backend to Cloud Run** desde GitHub Actions. El servicio se configura con máximo una instancia, cero instancias mínimas y un timeout de 300 segundos para limitar consumo y permitir la tarea del agente.

La URL pública del servicio no elimina la autenticación de la aplicación: las rutas de API siguen exigiendo `Authorization: Bearer DAVO_ACCESS_TOKEN`. La ruta `/health` es pública para las comprobaciones de disponibilidad.

## Comprobación obligatoria antes de migrar

1. Consultar `/health` y comprobar que responde `status: ok`.
2. Desde la app Android, consultar los modelos y verificar que Qwen figura conectado.
3. Ejecutar una conversación real y comprobar una respuesta del proveedor.
4. Consultar `/api/agent/status` y comprobar que el agente indica `enabled: true`.
5. Ejecutar una tarea pequeña y confirmar que Davo IA crea una rama y una PR en borrador en el repositorio destino.
6. Revisar los checks de GitHub Actions de esa PR.

No cambiar la URL de producción de la APK ni apagar Render hasta completar todas estas comprobaciones. Una compilación correcta o un despliegue exitoso, por sí solos, no demuestran que el proveedor de IA ni el agente funcionen de extremo a extremo.

## Costes y límites

Cloud Run tiene cuotas mensuales sin coste, pero el consumo que supere las cuotas puede facturarse. La elegibilidad para el Starter Tier sin método de pago depende de la cuenta y del territorio; no se debe asumir que estará disponible. Mantener `--min 0` y `--max 1`, vigilar el uso y no activar instancias mínimas ni recursos adicionales sin autorización del responsable.
