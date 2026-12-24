# Davo IA — backend seguro (base inicial)

Este servicio Node.js 20+ es una API mínima para conectar el panel de Davo IA con proveedores de modelos. No contiene claves reales y no queda desplegado por subirlo a GitHub.

## Rutas
- `GET /health`: estado básico del proceso.
- `GET /api/models`: estado de configuración de los diez especialistas.
- `POST /api/chat`: envía `{ "provider": "openai", "message": "..." }` y devuelve `{ "reply": "..." }`.

Las rutas `/api/*` requieren `Authorization: Bearer DAVO_ACCESS_TOKEN`.

## Puesta en marcha
1. Instala Node.js 20 o superior en un servidor privado con HTTPS.
2. Copia `.env.example` como `.env` fuera del repositorio.
3. Define un token largo en `DAVO_ACCESS_TOKEN`.
4. Configura modelo, endpoint y credencial de cada proveedor en el entorno del servidor.
5. Ejecuta `npm start`.
6. En Davo IA, guarda la URL HTTPS y el token de acceso del backend en el panel de conexiones.

**Nunca** guardes claves de proveedores en la APK, en el navegador o en GitHub. Las claves reales solo van como variables de entorno del servidor.

## Adaptadores disponibles
- OpenAI, Gemini y Anthropic tienen adaptadores directos.
- xAI, Meta/Llama, Qwen, Mistral, Phi y GLM usan la interfaz compatible con OpenAI; requieren un endpoint y modelo compatibles configurados por el administrador.
- Amazon Nova aparece desactivado: su acceso por Bedrock requiere autenticación AWS SigV4, no una clave API simple.

El backend informa `configured` como configuración presente, no como prueba de que la cuenta tenga saldo, permisos o cuota. La primera llamada real es la prueba final.

## Seguridad y límites
- Token de acceso obligatorio.
- CORS por lista de orígenes permitidos.
- Límite básico por dirección IP y tamaño de solicitud.
- Tiempo máximo de 45 segundos por proveedor.
- Para producción se recomienda además HTTPS, límites de gasto/cuota en cada proveedor, monitoreo, rotación de tokens y un proxy/gateway con controles adicionales.
- El limitador incluido es en memoria y se reinicia al reiniciar el proceso; para despliegues con varias instancias usa un limitador compartido.

## Aviso antes de distribuir la APK
El token temporal que el panel guarda en el almacenamiento local de la app puede extraerse del dispositivo. Sirve solo para pruebas privadas y no debe usarse como autenticación definitiva de una APK pública. Antes de distribuirla, reemplázalo por cuentas de usuario y tokens individuales de corta duración emitidos por el servidor. No compartas el token temporal.
