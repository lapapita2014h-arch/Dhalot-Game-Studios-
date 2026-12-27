# Davo IA — backend seguro (base inicial)

Este servicio Node.js 20+ es una API mínima para conectar el panel de Davo IA con proveedores de modelos. No contiene claves reales y no queda desplegado por subirlo a GitHub.

## Rutas
- `GET /health`: estado básico del proceso.
- `GET /api/models`: estado de configuración de los proveedores disponibles; `configured` solo indica que existen variables de entorno.
- `POST /api/chat`: envía `{ "provider": "openai", "message": "..." }` y devuelve `{ "reply": "..." }`.

Las rutas `/api/*` requieren `Authorization: Bearer DAVO_ACCESS_TOKEN`.

## Puesta en marcha
1. Instala Node.js 20 o superior en un servidor privado con HTTPS.
2. Copia `.env.example` como `.env` fuera del repositorio.
3. Define un token largo en `DAVO_ACCESS_TOKEN`.
4. Configura modelo, endpoint y credencial de cada proveedor en el entorno del servidor.
5. Ejecuta `npm install` y luego `npm start`.
6. En Davo IA, guarda la URL HTTPS y el token de acceso del backend en el panel de conexiones.

**Nunca** guardes claves de proveedores en la APK, en el navegador o en GitHub. Las claves reales solo van como variables de entorno del servidor.

## Modos de trabajo de Davo IA 4.1

El chat incluye modos especializados que se envían al backend: `coding` para crear y explicar código; `code_review` para auditar errores, seguridad y mantenibilidad; `history` para Historia Estratégica y simulación histórica; `research` para separar hechos, hipótesis y evidencias; además de `task`, `quality` y `fast`. El modo elegido ajusta las instrucciones y el presupuesto de respuesta del modelo. La app conserva el historial local y solo marca un proveedor como verificado después de recibir una respuesta real.

## Adaptadores disponibles
- Qwen, Mistral, Microsoft Phi y GLM usan la interfaz compatible con OpenAI y requieren endpoint (cuando corresponde), nombre de modelo y clave válidos.
- Amazon Nova usa el SDK oficial de AWS para JavaScript v3 (`@aws-sdk/client-bedrock-runtime`) y la operación Bedrock Converse (`ConverseCommand`). Requiere región, ID de modelo o inference profile, `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY`; `AWS_SESSION_TOKEN` es opcional para credenciales temporales. La identidad AWS debe tener permiso `bedrock:InvokeModel` y acceso al modelo solicitado en esa región.
- También se conservan adaptadores heredados para OpenAI, Gemini, Anthropic, xAI y Meta/Llama por compatibilidad interna. La plantilla de configuración de este proyecto prioriza los cinco modelos acordados: Qwen, Mistral, Microsoft Phi, Amazon Nova y GLM.

El backend informa `configured` como configuración presente, no como prueba de que la cuenta tenga saldo, permisos, acceso al modelo o cuota. La integración de Nova ya supera las pruebas automáticas de CI, pero todavía requiere una llamada real a Bedrock con credenciales y acceso válidos. Las pruebas automáticas no sustituyen esa comprobación.

## Seguridad y límites
- Token de acceso obligatorio.
- CORS por lista de orígenes permitidos.
- Límite básico por dirección IP y tamaño de solicitud.
- Tiempo máximo de 45 segundos por proveedor (configurable hasta 60 segundos).
- Para producción se recomienda además HTTPS, límites de gasto/cuota en cada proveedor, monitoreo, rotación de tokens y un proxy/gateway con controles adicionales.
- El limitador incluido es en memoria y se reinicia al reiniciar el proceso; para despliegues con varias instancias usa un limitador compartido.

## Aviso antes de distribuir la APK
El token temporal que el panel guarda en el almacenamiento local de la app puede extraerse del dispositivo. Sirve solo para pruebas privadas y no debe usarse como autenticación definitiva de una APK pública. Antes de distribuirla, reemplázalo por cuentas de usuario y tokens individuales de corta duración emitidos por el servidor. No compartas el token temporal.


## Chat local y agentes de equipo (estado real de la implementación)

- El chat conserva conversaciones y borradores en el almacenamiento local del WebView. El botón **Guardar sin enviar** solo guarda un mensaje en el dispositivo; no ejecuta inferencia ni genera una respuesta.
- La APK actual no incluye un runtime local de modelos ni un puente nativo hacia uno. Por tanto, Qwen local todavía no responde sin conexión. La inferencia local requiere una integración Android específica y pruebas en el dispositivo objetivo.
- El endpoint `POST /api/team` coordina entre dos o tres proveedores configurados en una secuencia analista → integrador → revisor. Registra proveedores no configurados o fallidos y continúa con los disponibles.
- Esta coordinación es una cadena de llamadas a modelos, no autonomía completa: todavía no hay ciclo persistente de planificación/ejecución, herramientas invocables por agentes, memoria de tarea independiente ni reanudación de trabajos.
- Los mensajes marcados como `localOnly` no se incluyen en el historial enviado a proveedores remotos.
