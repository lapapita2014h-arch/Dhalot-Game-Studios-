# Davo IA 4.6 Local Alpha

## Estado de la inferencia local

Esta rama incorpora una primera integración nativa Android basada en llama.cpp (tag b6000) para cargar el modelo GGUF Qwen2.5-0.5B-Instruct Q4_K_M.

- Arquitectura Android compilada: `arm64-v8a`.
- API mínima: Android 9 (API 28).
- El modelo se descarga bajo demanda al almacenamiento privado de la app (aprox. 491 MB según el repositorio oficial del modelo).
- La primera descarga necesita Internet; después, la inferencia se ejecuta en el dispositivo y no usa claves API de proveedores.
- El contexto se limita inicialmente a 1024 tokens y la salida a 160 tokens para reducir presión de memoria.
- El chat usa el modelo local cuando el motor y el archivo del modelo están disponibles.
- El modo de equipo local realiza tres pasadas secuenciales con roles analista, integrador y revisor sobre el mismo modelo. No son tres modelos independientes ni agentes autónomos con herramientas.
- La aceleración GPU no está activada; la configuración inicial usa CPU para priorizar compatibilidad.

## Validación pendiente

La integración de código no equivale a una APK verificada. Antes de declarar esta Alpha funcional hay que:

1. Compilar el proyecto Android con NDK 27.2.12479018 y CMake 3.22.1.
2. Instalar la APK en un dispositivo ARM64.
3. Descargar el GGUF completo y comprobar su cabecera.
4. Generar una respuesta real y revisar estabilidad, memoria, temperatura y velocidad en el Infinix Hot 40 (4 GB RAM).

Si el modelo no cabe en memoria o la compilación nativa falla, la app debe mostrar el error y no fingir una respuesta.

## Fuente del modelo

Qwen2.5-0.5B-Instruct-GGUF, variante Q4_K_M, publicada por Qwen bajo licencia Apache-2.0:
https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF
