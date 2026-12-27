package com.dhalot.localai

import android.net.Uri
import android.app.Activity
import android.view.WindowManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.rememberDrawerState
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicLong
import java.util.Locale

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { FalcomXLocalApp() }
    }
}

private data class ChatMessage(val role: String, val text: String)

private const val MAX_MODEL_FILE_BYTES = 2_500_000_000L

private val FalcomXBackground = Color(0xFF08111F)
private val FalcomXPanel = Color(0xFF111E2D)
private val FalcomXUserBubble = Color(0xFF173B48)
private val FalcomXAccent = Color(0xFF62D8C4)
private val FalcomXText = Color(0xFFEAF2F8)
private val FalcomXMuted = Color(0xFF9BAFC1)

@Composable
private fun FalcomXLocalApp() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val appPrefs = remember { context.getSharedPreferences("falcomx_workspace", android.content.Context.MODE_PRIVATE) }
    var keepScreenOn by remember { mutableStateOf(appPrefs.getBoolean("keep_screen_on", false)) }
    val database = remember { DavoDatabase.getInstance(context) }
    val messages = remember { mutableStateListOf<ChatMessage>() }
    val gameMessages = remember { mutableStateListOf<ChatMessage>() }
    var gameInput by remember { mutableStateOf("") }
    var historyLoaded by remember { mutableStateOf(false) }
    var modelReady by remember { mutableStateOf(false) }
    var modelName by remember { mutableStateOf("Ningún modelo cargado") }
    var status by remember { mutableStateOf("Importa tu modelo GGUF para comenzar.") }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(keepScreenOn, busy) {
        val window = (context as? Activity)?.window
        if (keepScreenOn && busy) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
    var selectedSection by remember { mutableStateOf("Chat") }
    val drawerState = rememberDrawerState(DrawerValue.Closed)

    LaunchedEffect(database) {
        val saved = withContext(Dispatchers.IO) { database.chatMessageDao().getAll() }
        messages.clear()
        messages.addAll(saved.filter { it.role == "user" || it.role == "assistant" }.map { ChatMessage(it.role, it.text) })
        gameMessages.clear()
        gameMessages.addAll(saved.filter { it.role == "game_user" || it.role == "game_assistant" }
            .map { ChatMessage(it.role.removePrefix("game_"), it.text) })
        historyLoaded = true

        // Keep the selected GGUF in app-private storage and restore it on every launch.
        val preferences = context.getSharedPreferences("falcomx_model", android.content.Context.MODE_PRIVATE)
        val savedModelPath = preferences.getString("active_model_path", null)
        if (!savedModelPath.isNullOrBlank()) {
            val savedModel = File(savedModelPath)
            if (savedModel.isFile && savedModel.length() > 0L) {
                status = "Restaurando tu modelo guardado…"
                val restored = withContext(Dispatchers.IO) {
                    runCatching { NativeLlama.loadModel(savedModel.absolutePath) }
                }
                restored.onSuccess { loaded ->
                    if (loaded) {
                        modelName = savedModel.name
                        modelReady = true
                        status = "Modelo guardado listo. No necesitas importarlo otra vez."
                    } else {
                        status = "No se pudo restaurar el modelo guardado. Puedes volver a cargarlo."
                    }
                }.onFailure {
                    status = "Error al restaurar el modelo: ${it.message ?: "error desconocido"}"
                }
            } else {
                status = "El archivo del modelo guardado ya no está disponible. Vuelve a importarlo."
            }
        }
    }

    val modelPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            busy = true
            status = "Copiando y preparando el modelo…"
            scope.launch {
                val previousModelPath = context.getSharedPreferences("falcomx_model", android.content.Context.MODE_PRIVATE)
                    .getString("active_model_path", null)
                var previousModelRestored = modelReady
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        val metadata = context.contentResolver.query(
                            uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null
                        )?.use { cursor: android.database.Cursor ->
                            if (cursor.moveToFirst()) {
                                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                                val displayName = if (nameIndex >= 0 && !cursor.isNull(nameIndex)) cursor.getString(nameIndex) else null
                                val declaredSize = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else -1L
                                displayName to declaredSize
                            } else null
                        }
                        require(metadata == null || metadata.second <= 0L || metadata.second <= MAX_MODEL_FILE_BYTES) {
                            "El modelo supera el límite de 2,5 GB."
                        }
                        val displayName = metadata?.first?.takeIf { it.isNotBlank() }
                            ?: (uri.lastPathSegment?.substringAfterLast('/') ?: "modelo")
                        val safeName = displayName.substringAfterLast('/').substringAfterLast(':')
                            .replace(Regex("[^A-Za-z0-9._-]"), "_")
                            .ifBlank { "modelo" }
                        val modelsDir = File(context.filesDir, "models").apply { mkdirs() }
                        val stamp = System.currentTimeMillis()
                        val temporary = File(modelsDir, "${stamp}_${safeName}.part")
                        var importedPath: String? = null
                        try {
                            val source = context.contentResolver.openInputStream(uri)
                                ?: throw IllegalStateException("Android no pudo abrir el archivo seleccionado.")
                            source.use { inputStream ->
                                temporary.outputStream().buffered().use { output ->
                                    val buffer = ByteArray(64 * 1024)
                                    var total = 0L
                                    while (true) {
                                        val count = inputStream.read(buffer)
                                        if (count < 0) break
                                        total += count
                                        require(total <= MAX_MODEL_FILE_BYTES) { "El modelo supera el límite de 2,5 GB." }
                                        output.write(buffer, 0, count)
                                    }
                                }
                            }
                            require(temporary.length() >= 4L) { "El archivo seleccionado está vacío o incompleto." }
                            val isGguf = temporary.inputStream().use { inputStream ->
                                val magic = ByteArray(4)
                                inputStream.read(magic) == 4 &&
                                    magic[0] == 0x47.toByte() && magic[1] == 0x47.toByte() &&
                                    magic[2] == 0x55.toByte() && magic[3] == 0x46.toByte()
                            }
                            require(isGguf) {
                                "El archivo elegido no contiene la cabecera GGUF. En Descargas, selecciona el archivo .gguf original."
                            }
                            val finalName = if (safeName.endsWith(".gguf", true)) safeName else "$safeName.gguf"
                            val target = File(modelsDir, "${stamp}_${finalName}")
                            check(temporary.renameTo(target)) { "No se pudo guardar el modelo importado." }
                            importedPath = target.absolutePath
                            previousModelRestored = false
                            val loaded = NativeLlama.loadModel(target.absolutePath)
                            if (!loaded) {
                                target.delete()
                                importedPath = null
                                throw IllegalStateException("El motor no pudo cargar este GGUF.")
                            }
                        } catch (error: Throwable) {
                            temporary.delete()
                            importedPath?.let { File(it).delete() }
                            if (!previousModelRestored && !previousModelPath.isNullOrBlank() && File(previousModelPath).isFile) {
                                previousModelRestored = runCatching {
                                    NativeLlama.loadModel(previousModelPath)
                                }.getOrDefault(false)
                            }
                            throw error
                        }
                        importedPath ?: throw IllegalStateException("No se pudo determinar la ruta del modelo importado.")
                    }
                }
                result.onSuccess { savedPath ->
                    context.getSharedPreferences("falcomx_model", android.content.Context.MODE_PRIVATE)
                        .edit()
                        .putString("active_model_path", savedPath)
                        .putString("active_model_name", File(savedPath).name)
                        .apply()
                    modelName = File(savedPath).name
                    modelReady = true
                    status = "Modelo guardado permanentemente en esta instalación. Se cargará al abrir FalcomX."
                }.onFailure {
                    modelReady = previousModelRestored
                    status = "No se pudo activar el nuevo modelo. ${if (previousModelRestored) "Se restauró el anterior. " else ""}${it.message ?: "Error desconocido"}"
                }
                busy = false
            }
        }
    }

    val sendMessage: () -> Unit = {
        val question = input.trim()
        if (question.isNotBlank() && modelReady && historyLoaded && !busy) {
            input = ""
            messages.add(ChatMessage("user", question))
            busy = true
            status = "FalcomX está pensando…"
            scope.launch {
                try {
                    if (appPrefs.getBoolean("auto_save_history", true)) {
                        withContext(Dispatchers.IO) {
                            database.chatMessageDao().insert(ChatMessageEntity(role = "user", text = question))
                        }
                    }

                val transcript = if (isSimpleGreeting(question)) {
                    buildString {
                        append("<|im_start|>system\nEres FalcomX IA, un asistente local. Responde en español, de forma natural, breve y amable. Si el usuario saluda, devuelve un saludo corto y pregunta cómo ayudar.<|im_end|>\n")
                        append("<|im_start|>user\n")
                        append(question)
                        append("<|im_end|>\n<|im_start|>assistant\n")
                    }
                } else buildString {
                    val memoryNotes = appPrefs.getString("local_memory_notes", "").orEmpty().trim()
                    append("<|im_start|>system\nEres FalcomX IA, un asistente local. Responde en español, ")
                    append(if (appPrefs.getBoolean("detailed_answers", false)) "con explicaciones claras y completas. " else "de forma directa y breve, sin repetir la pregunta. ")
                    append("No inventes datos; reconoce cuando no sepas algo.")
                    if (appPrefs.getBoolean("include_local_memory", true) && memoryNotes.isNotBlank()) {
                        append("\nContexto recordado por el usuario: ")
                        append(memoryNotes.take(1800))
                    }
                    append("<|im_end|>\n")
                    messages.takeLast(appPrefs.getInt("chat_context_count", 4).coerceIn(2, 10)).forEach { item ->
                        append(if (item.role == "user") "<|im_start|>user\n" else "<|im_start|>assistant\n")
                        append(item.text)
                        append("<|im_end|>\n")
                    }
                    append("<|im_start|>assistant\n")
                }

                messages.add(ChatMessage("assistant", ""))
                val assistantIndex = messages.lastIndex
                val baseTokenLimit = mainChatResponseTokenLimit(question)
                val maxTokens = if (appPrefs.getBoolean("longer_responses", false)) (baseTokenLimit * 1.35).toInt().coerceAtMost(256) else baseTokenLimit
                val generationStartedAt = SystemClock.elapsedRealtime()
                val firstTokenAt = AtomicLong(-1L)
                val generationFinished = java.util.concurrent.atomic.AtomicBoolean(false)

                val generated = withContext(Dispatchers.IO) {
                    runCatching {
                        val partial = StringBuilder()
                        var lastUiFlushAt = 0L
                        var lastUiLength = 0
                        var firstChunkPosted = false
                        val nativeResult = NativeLlama.generate(transcript, maxTokens) { piece ->
                            if (piece.startsWith("__FALCOMX_STAGE__:")) {
                                val stage = piece.removePrefix("__FALCOMX_STAGE__:")
                                mainHandler.post {
                                    if (!generationFinished.get()) {
                                        status = when {
                                            stage == "tokenizing" -> "FalcomX está preparando el texto…"
                                            stage.startsWith("prefill:") -> "Procesando contexto (${stage.substringAfter(":")} tokens)…"
                                            stage == "sampling" -> "Contexto listo; calculando la primera palabra…"
                                            stage == "generating" -> "FalcomX está generando la respuesta…"
                                            else -> "FalcomX está trabajando…"
                                        }
                                    }
                                }
                            } else {
                                firstTokenAt.compareAndSet(-1L, SystemClock.elapsedRealtime())
                                partial.append(piece)
                                val now = SystemClock.elapsedRealtime()
                                if (!firstChunkPosted || !appPrefs.getBoolean("batch_stream_updates", true) || partial.length - lastUiLength >= 48 || now - lastUiFlushAt >= 180L) {
                                    val visibleText = partial.toString()
                                    lastUiLength = partial.length
                                    lastUiFlushAt = now
                                    firstChunkPosted = true
                                    mainHandler.post {
                                        if (!generationFinished.get() && assistantIndex in messages.indices) {
                                            messages[assistantIndex] = ChatMessage("assistant", visibleText)
                                        }
                                        if (!generationFinished.get() && status == "FalcomX está pensando…") {
                                            status = "FalcomX está escribiendo…"
                                        }
                                    }
                                }
                            }
                        }
                        generationFinished.set(true)
                        nativeResult
                    }
                }

                generated.onSuccess { rawText ->
                    val nativeFailed = rawText.startsWith("__DAVO_ERROR__:")
                    val responseText = rawText.removePrefix("__DAVO_ERROR__:")
                        .ifBlank { "No se recibió texto del modelo." }
                    messages[assistantIndex] = ChatMessage("assistant", responseText)
                    if (nativeFailed) {
                        status = "Error del motor local: $responseText"
                    } else {
                        val completedAt = SystemClock.elapsedRealtime()
                        val firstAt = firstTokenAt.get()
                        val firstSeconds = if (firstAt >= 0L) {
                            (firstAt - generationStartedAt) / 1000.0
                        } else {
                            (completedAt - generationStartedAt) / 1000.0
                        }
                        val totalSeconds = (completedAt - generationStartedAt) / 1000.0
                        status = if (appPrefs.getBoolean("show_performance_metrics", true)) {
                            val firstMetric = if (appPrefs.getBoolean("show_first_token_metric", true)) "primera salida ${String.format(Locale.US, "%.1f", firstSeconds)} s · " else ""
                            "Respuesta local · ${firstMetric}total ${String.format(Locale.US, "%.1f", totalSeconds)} s"
                        } else "Respuesta local completada."
                        if (appPrefs.getBoolean("auto_save_history", true)) {
                            withContext(Dispatchers.IO) {
                                database.chatMessageDao().insert(
                                    ChatMessageEntity(role = "assistant", text = responseText)
                                )
                            }
                        }
                    }
                }.onFailure {
                    val failureText = "No se pudo completar la respuesta: ${it.message ?: "error desconocido"}"
                    messages[assistantIndex] = ChatMessage("assistant", failureText)
                    status = failureText
                }
            } catch (error: Throwable) {
                val failureText = "Error inesperado en el chat: ${error.message ?: "fallo desconocido"}"
                if (messages.lastOrNull()?.let { it.role == "assistant" && it.text.isBlank() } == true) {
                    messages[messages.lastIndex] = ChatMessage("assistant", failureText)
                } else {
                    messages.add(ChatMessage("assistant", failureText))
                }
                status = failureText
            } finally {
                busy = false
            }
            }
        }
    }

    val sendGameMessage: () -> Unit = {
        val question = gameInput.trim()
        if (question.isNotBlank() && modelReady && historyLoaded && !busy) {
            gameInput = ""
            gameMessages.add(ChatMessage("user", question))
            busy = true
            status = "FalcomX está trabajando en el videojuego…"
            scope.launch {
                try {
                if (appPrefs.getBoolean("save_game_history", true)) {
                    withContext(Dispatchers.IO) {
                        database.chatMessageDao().insert(ChatMessageEntity(role = "game_user", text = question))
                    }
                }
                val transcript = buildString {
                    if (appPrefs.getBoolean("game_expert_mode", true)) {
                        append("<|im_start|>system\nEres FalcomX, un asistente experto en desarrollo de videojuegos, diseño de sistemas, programación, depuración y optimización. Responde en español. Prioriza soluciones ejecutables, explica los pasos, entrega código completo por archivo cuando se solicite y nunca inventes archivos ni APIs. Si falta información, pregunta solo lo imprescindible. Divide trabajos grandes en etapas y comprueba riesgos antes de proponer cambios.<|im_end|>\n")
                    } else {
                        append("<|im_start|>system\nEres FalcomX IA. Ayuda con el desarrollo solicitado de forma clara y práctica.<|im_end|>\n")
                    }
                    val gameMemoryNotes = appPrefs.getString("local_memory_notes", "").orEmpty().trim()
                    if (appPrefs.getBoolean("include_local_memory", true) && gameMemoryNotes.isNotBlank()) {
                        append("<|im_start|>system\nContexto recordado por el usuario: ")
                        append(gameMemoryNotes.take(1800))
                        append("<|im_end|>\n")
                    }
                    gameMessages.takeLast(appPrefs.getInt("game_context_count", 6).coerceIn(2, 12)).forEach { item ->
                        append(if (item.role == "user") "<|im_start|>user\n" else "<|im_start|>assistant\n")
                        append(item.text)
                        append("<|im_end|>\n")
                    }
                    append("<|im_start|>assistant\n")
                }
                gameMessages.add(ChatMessage("assistant", ""))
                val assistantIndex = gameMessages.lastIndex
                val generationStartedAt = SystemClock.elapsedRealtime()
                val generationFinished = java.util.concurrent.atomic.AtomicBoolean(false)
                val generated = withContext(Dispatchers.IO) {
                    runCatching {
                        val partial = StringBuilder()
                        var lastUiFlushAt = 0L
                        var lastUiLength = 0
                        var firstChunkPosted = false
                        val gameTokenLimit = if (appPrefs.getBoolean("longer_responses", false)) (responseTokenLimit(question) * 1.25).toInt().coerceAtMost(256) else responseTokenLimit(question)
                        val nativeResult = NativeLlama.generate(transcript, gameTokenLimit) { piece ->
                            if (piece.startsWith("__FALCOMX_STAGE__:")) {
                                val stage = piece.removePrefix("__FALCOMX_STAGE__:")
                                mainHandler.post {
                                    if (!generationFinished.get()) {
                                        status = when {
                                            stage == "tokenizing" -> "Preparando el contexto del proyecto…"
                                            stage.startsWith("prefill:") -> "Procesando contexto (${stage.substringAfter(":")} tokens)…"
                                            stage == "sampling" -> "Calculando la primera salida…"
                                            stage == "generating" -> "Generando contenido…"
                                            else -> "FalcomX está trabajando…"
                                        }
                                    }
                                }
                            } else {
                                partial.append(piece)
                                val now = SystemClock.elapsedRealtime()
                                if (!firstChunkPosted || !appPrefs.getBoolean("batch_stream_updates", true) || partial.length - lastUiLength >= 48 || now - lastUiFlushAt >= 180L) {
                                    val visibleText = partial.toString()
                                    lastUiLength = partial.length
                                    lastUiFlushAt = now
                                    firstChunkPosted = true
                                    mainHandler.post {
                                        if (!generationFinished.get() && assistantIndex in gameMessages.indices) {
                                            gameMessages[assistantIndex] = ChatMessage("assistant", visibleText)
                                        }
                                        if (!generationFinished.get() && status == "FalcomX está trabajando en el videojuego…") {
                                            status = "FalcomX está escribiendo código o diseñando…"
                                        }
                                    }
                                }
                            }
                        }
                        generationFinished.set(true)
                        nativeResult
                    }
                }
                generated.onSuccess { rawText ->
                    val nativeFailed = rawText.startsWith("__DAVO_ERROR__:")
                    val responseText = rawText.removePrefix("__DAVO_ERROR__:")
                        .ifBlank { "No se recibió texto del modelo." }
                    gameMessages[assistantIndex] = ChatMessage("assistant", responseText)
                    if (nativeFailed) {
                        status = "Error del motor local: $responseText"
                    } else {
                        if (appPrefs.getBoolean("save_game_history", true)) {
                            withContext(Dispatchers.IO) {
                                database.chatMessageDao().insert(ChatMessageEntity(role = "game_assistant", text = responseText))
                            }
                        }
                        val seconds = (SystemClock.elapsedRealtime() - generationStartedAt) / 1000.0
                        status = if (appPrefs.getBoolean("show_performance_metrics", true)) "Asistente de videojuegos · respuesta en ${String.format(Locale.US, "%.1f", seconds)} s" else "Respuesta del asistente de videojuegos completada."
                    }
                }.onFailure {
                    val failureText = "No se pudo completar la respuesta: ${it.message ?: "error desconocido"}"
                    gameMessages[assistantIndex] = ChatMessage("assistant", failureText)
                    status = failureText
                }
                } catch (error: Throwable) {
            val failureText = "Error inesperado en el asistente de videojuegos: ${error.message ?: "fallo desconocido"}"
            if (gameMessages.lastOrNull()?.let { it.role == "assistant" && it.text.isBlank() } == true) {
                gameMessages[gameMessages.lastIndex] = ChatMessage("assistant", failureText)
            } else {
                gameMessages.add(ChatMessage("assistant", failureText))
            }
            status = failureText
                } finally {
                    busy = false
                }
            }
        }
    }

    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = FalcomXAccent,
            onPrimary = Color(0xFF06221E),
            secondary = Color(0xFF84B7FF),
            background = FalcomXBackground,
            surface = FalcomXPanel,
            surfaceVariant = Color(0xFF1A2A3B),
            onSurface = FalcomXText,
            onSurfaceVariant = FalcomXMuted
        )
    ) {
        Surface(modifier = Modifier.fillMaxSize(), color = FalcomXBackground) {
            ModalNavigationDrawer(
                drawerState = drawerState,
                drawerContent = {
                    ModalDrawerSheet(
                        drawerContainerColor = FalcomXPanel,
                        drawerContentColor = FalcomXText
                    ) {
                        Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                            Text("FalcomX IA", color = FalcomXAccent, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                            Text("Centro de herramientas", color = FalcomXMuted, fontSize = 12.sp)
                            Spacer(Modifier.height(8.dp))
                            listOf("Chat", "Imágenes", "Biblioteca", "Personalizar", "Proyectos", "Control remoto", "Explorar", "Ajustes", "Desarrollador de juego").forEach { item ->
                                NavigationDrawerItem(
                                    label = { Text(item, fontWeight = if (selectedSection == item) FontWeight.Bold else FontWeight.Normal) },
                                    selected = selectedSection == item,
                                    onClick = { selectedSection = item; scope.launch { drawerState.close() } },
                                    modifier = Modifier.fillMaxWidth()
                                )
                            }
                        }
                    }
                }
            ) {
            Column(
                modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Button(onClick = { scope.launch { drawerState.open() } }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 8.dp), colors = ButtonDefaults.buttonColors(containerColor = FalcomXPanel, contentColor = FalcomXAccent)) { Text("☰", fontSize = 20.sp) }
                    Spacer(Modifier.width(8.dp))
                    Surface(
                        modifier = Modifier.size(46.dp),
                        shape = CircleShape,
                        color = FalcomXAccent
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Image(painter = painterResource(R.drawable.ic_falcon), contentDescription = "FalcomX IA, halcón", modifier = Modifier.size(42.dp))
                        }
                    }
                    Spacer(Modifier.width(11.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text("FalcomX IA", color = FalcomXText, fontSize = 21.sp, fontWeight = FontWeight.Bold)
                        Text("Asistente local · En tu dispositivo", color = FalcomXMuted, fontSize = 12.sp)
                    }
                    Surface(
                        shape = RoundedCornerShape(30.dp),
                        color = if (modelReady) Color(0xFF153B36) else Color(0xFF263344)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box(
                                modifier = Modifier.size(7.dp).background(
                                    if (modelReady) FalcomXAccent else FalcomXMuted,
                                    CircleShape
                                )
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                if (modelReady) "EN LÍNEA" else "SIN MODELO",
                                color = if (modelReady) FalcomXAccent else FalcomXMuted,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }

                if (selectedSection == "Chat") {
                    if (!modelReady) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            color = FalcomXPanel,
                            shape = RoundedCornerShape(15.dp)
                        ) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(7.dp)
                            ) {
                                Text("No hay ningún modelo activo", color = FalcomXText, fontWeight = FontWeight.SemiBold)
                                Text(
                                    "Selecciona el archivo GGUF que guardaste en Descargas para activar FalcomX IA.",
                                    color = FalcomXMuted,
                                    fontSize = 12.sp
                                )
                                Button(
                                    onClick = { if (!busy) modelPicker.launch(arrayOf("*/*")) },
                                    enabled = !busy,
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text("Seleccionar modelo GGUF")
                                }
                            }
                        }
                    }
                    if (busy) {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth(),
                            color = FalcomXAccent,
                            trackColor = FalcomXPanel
                        )
                    }
    
                    val listState = rememberLazyListState()
                    LaunchedEffect(messages.size, messages.lastOrNull()?.text) {
                        if (messages.isNotEmpty() && appPrefs.getBoolean("auto_scroll_chat", true)) listState.animateScrollToItem(messages.lastIndex)
                    }
    
                    Surface(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        color = FalcomXPanel.copy(alpha = 0.62f),
                        shape = RoundedCornerShape(22.dp)
                    ) {
                        if (messages.isEmpty()) {
                            Column(
                                modifier = Modifier.fillMaxSize().padding(24.dp),
                                verticalArrangement = Arrangement.Center,
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Text("✦", color = FalcomXAccent, fontSize = 42.sp)
                                Spacer(Modifier.height(12.dp))
                                Text(
                                    "¿Qué vamos a resolver hoy?",
                                    color = FalcomXText,
                                    fontSize = 20.sp,
                                    fontWeight = FontWeight.SemiBold
                                )
                                Spacer(Modifier.height(7.dp))
                                Text(
                                    if (modelReady) "Escribe un mensaje para empezar a conversar."
                                    else "Carga un modelo GGUF y empieza una conversación privada.",
                                    color = FalcomXMuted,
                                    fontSize = 13.sp
                                )
                            }
                        } else {
                            LazyColumn(
                                state = listState,
                                modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                itemsIndexed(messages, key = { index, _ -> index }) { _, message ->
                                    MessageBubble(message)
                                }
                            }
                        }
                    }
    
                    if (appPrefs.getBoolean("show_generation_status", true)) {
                        Text(status, color = FalcomXMuted, fontSize = 11.sp, maxLines = 2)
                    }
    
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.Bottom,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = input,
                            onValueChange = { input = it },
                            modifier = Modifier.weight(1f),
                            enabled = modelReady && historyLoaded && !busy,
                            placeholder = { Text("Escribe a FalcomX…", color = FalcomXMuted) },
                            maxLines = 4,
                            shape = RoundedCornerShape(20.dp),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                            keyboardActions = KeyboardActions(onSend = { sendMessage() }),
                            colors = TextFieldDefaults.colors(
                                focusedContainerColor = FalcomXPanel,
                                unfocusedContainerColor = FalcomXPanel,
                                disabledContainerColor = FalcomXPanel,
                                focusedTextColor = FalcomXText,
                                unfocusedTextColor = FalcomXText,
                                cursorColor = FalcomXAccent,
                                focusedIndicatorColor = FalcomXAccent,
                                unfocusedIndicatorColor = Color.Transparent,
                                disabledIndicatorColor = Color.Transparent
                            )
                        )
                        Button(
                            onClick = sendMessage,
                            enabled = modelReady && historyLoaded && !busy && input.isNotBlank(),
                            modifier = Modifier.size(54.dp),
                            shape = CircleShape,
                            contentPadding = PaddingValues(0.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = FalcomXAccent,
                                contentColor = Color(0xFF06221E)
                            )
                        ) {
                            if (busy) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(20.dp),
                                    color = Color(0xFF06221E),
                                    strokeWidth = 2.dp
                                )
                            } else {
                                Text("↑", fontSize = 25.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Text(
                        "La conversación se procesa localmente. No necesita internet después de cargar el modelo.",
                        color = FalcomXMuted,
                        fontSize = 10.sp
                    )
                } else {
                    SectionPanel(
                        section = selectedSection,
                        onBack = { selectedSection = "Chat" },
                        onClearChat = {
                            scope.launch(Dispatchers.IO) { database.chatMessageDao().clear() }
                            messages.clear()
                            gameMessages.clear()
                            status = "Historial del chat borrado."
                        },
                        modelName = modelName,
                        modelReady = modelReady,
                        busy = busy,
                        onImportModel = { if (!busy) modelPicker.launch(arrayOf("*/*")) },
                        onRemoveModel = {
                            scope.launch {
                                withContext(Dispatchers.IO) { NativeLlama.unload() }
                                context.getSharedPreferences("falcomx_model", android.content.Context.MODE_PRIVATE)
                                    .edit().remove("active_model_path").remove("active_model_name").apply()
                                modelReady = false
                                modelName = "Ningún modelo cargado"
                                status = "Modelo retirado. Tus archivos y proyectos siguen guardados."
                            }
                        },
                        gameMessages = gameMessages,
                        gameInput = gameInput,
                        onGameInputChange = { gameInput = it },
                        onSendGameMessage = sendGameMessage,
                        onKeepScreenOnChange = { keepScreenOn = it },
                        onOpenGameAssistant = { prompt ->
                            gameInput = prompt
                            status = "Briefing preparado. Puedes enviarlo desde este apartado."
                        }
                    )
                }
            }
            }
        }
    }
}

@Composable
private fun SectionPanel(
    section: String,
    onBack: () -> Unit,
    onClearChat: () -> Unit,
    modelName: String,
    modelReady: Boolean,
    busy: Boolean,
    onImportModel: () -> Unit,
    onRemoveModel: () -> Unit,
    gameMessages: List<ChatMessage>,
    gameInput: String,
    onGameInputChange: (String) -> Unit,
    onSendGameMessage: () -> Unit,
    onKeepScreenOnChange: (Boolean) -> Unit,
    onOpenGameAssistant: (String) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember { context.getSharedPreferences("falcomx_workspace", android.content.Context.MODE_PRIVATE) }
    val projects = remember { mutableStateListOf<String>() }
    val mediaFiles = remember { mutableStateListOf<String>() }
    var showCreateProject by remember { mutableStateOf(false) }
    var projectName by remember { mutableStateOf("") }
    var gameGenre by remember { mutableStateOf("Aventura y estrategia") }
    var gameEngine by remember { mutableStateOf("Godot") }
    var gamePlatform by remember { mutableStateOf("Android") }
    var gameConcept by remember { mutableStateOf("") }
    var confirmClear by remember { mutableStateOf(false) }
    var confirmDeleteModel by remember { mutableStateOf(false) }
    var workspaceStatus by remember { mutableStateOf("Tus datos se guardan en este dispositivo.") }

    LaunchedEffect(section) {
        if (section == "Proyectos" || section == "Desarrollador de juego" || section == "Control remoto") {
            projects.clear()
            projects.addAll(prefs.getStringSet("projects", mutableSetOf<String>()).orEmpty().sorted())
        }
        if (section == "Biblioteca" || section == "Imágenes") {
            mediaFiles.clear()
            val models = File(context.filesDir, "models").listFiles()?.filter { it.isFile }?.map { "Modelo · ${it.name}" }.orEmpty()
            val media = File(context.filesDir, "media").listFiles()?.filter { it.isFile }?.map { "Imagen · ${it.name}" }.orEmpty()
            mediaFiles.addAll(models + media)
        }
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri != null) scope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val dir = File(context.filesDir, "media").apply { mkdirs() }
                    val ext = context.contentResolver.getType(uri)?.substringAfterLast('/')?.lowercase()
                        ?.takeIf { it.matches(Regex("[a-z0-9]{2,5}")) } ?: "img"
                    val target = File(dir, "imagen_${System.currentTimeMillis()}.$ext")
                    context.contentResolver.openInputStream(uri).use { source ->
                        requireNotNull(source) { "No se pudo abrir la imagen." }
                        target.outputStream().use { output -> source.copyTo(output) }
                    }
                    require(target.length() > 0L) { "El archivo está vacío." }
                    target.name
                }
            }
            result.onSuccess { mediaFiles.add("Imagen · $it"); workspaceStatus = "Imagen guardada." }
                .onFailure { workspaceStatus = "No se pudo importar: ${it.message ?: "error"}" }
        }
    }

    fun saveProjects() = prefs.edit().putStringSet("projects", projects.toMutableSet()).apply()
    fun storedBytes(): Long = listOf(File(context.filesDir, "models"), File(context.filesDir, "media"))
        .sumOf { dir -> dir.walkTopDown().filter { it.isFile }.sumOf { it.length() } }

    if (showCreateProject) AlertDialog(
        onDismissRequest = { showCreateProject = false },
        title = { Text(if (section == "Desarrollador de juego") "Crear videojuego" else "Nuevo proyecto") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                OutlinedTextField(projectName, { projectName = it.take(48) }, label = { Text("Nombre del proyecto") }, singleLine = true)
                if (section == "Desarrollador de juego") {
                    OutlinedTextField(gameGenre, { gameGenre = it.take(48) }, label = { Text("Género") }, singleLine = true)
                    OutlinedTextField(gameEngine, { gameEngine = it.take(32) }, label = { Text("Motor (Godot, Unity, etc.)") }, singleLine = true)
                    OutlinedTextField(gamePlatform, { gamePlatform = it.take(32) }, label = { Text("Plataforma objetivo") }, singleLine = true)
                    OutlinedTextField(gameConcept, { gameConcept = it.take(500) }, label = { Text("Idea del videojuego") }, minLines = 2, maxLines = 4)
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                val clean = projectName.trim()
                if (clean.isNotEmpty() && clean !in projects) {
                    projects.add(clean); saveProjects()
                    if (section == "Desarrollador de juego") {
                        val details = "Género: ${gameGenre.trim()}\nMotor: ${gameEngine.trim()}\nPlataforma: ${gamePlatform.trim()}\nIdea: ${gameConcept.trim().ifBlank { "Pendiente de definir" }}"
                        prefs.edit().putString("project_details:$clean", details).apply()
                        workspaceStatus = "Ficha «$clean» creada y guardada."
                    } else workspaceStatus = "Proyecto «$clean» creado."
                } else if (clean in projects) workspaceStatus = "Ya existe un proyecto con ese nombre."
                projectName = ""; gameConcept = ""; showCreateProject = false
            }) { Text("Crear") }
        },
        dismissButton = { TextButton(onClick = { showCreateProject = false }) { Text("Cancelar") } }
    )

    if (confirmClear) AlertDialog(
        onDismissRequest = { confirmClear = false },
        title = { Text("Borrar historial") },
        text = { Text("Se eliminarán los mensajes guardados. El modelo GGUF y tus proyectos no se modificarán.") },
        confirmButton = { TextButton(onClick = { onClearChat(); confirmClear = false }) { Text("Borrar historial") } },
        dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancelar") } }
    )

    if (confirmDeleteModel) AlertDialog(
        onDismissRequest = { confirmDeleteModel = false },
        title = { Text("Retirar modelo activo") },
        text = { Text("Se descargará el modelo de la memoria y se quitará su selección activa. El archivo GGUF permanecerá guardado en la biblioteca.") },
        confirmButton = { TextButton(onClick = { onRemoveModel(); confirmDeleteModel = false }) { Text("Retirar modelo") } },
        dismissButton = { TextButton(onClick = { confirmDeleteModel = false }) { Text("Cancelar") } }
    )

    Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(11.dp)) {
        Text(section, color = FalcomXText, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        when (section) {
            "Desarrollador de juego" -> {
                Text("Taller de videojuegos: crea proyectos y trabaja con el modelo local sin salir de este apartado.", color = FalcomXMuted, fontSize = 13.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Row(Modifier.fillMaxWidth().padding(11.dp), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text("ASISTENTE IA LOCAL", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 10.sp)
                            Text(if (modelReady) modelName else "No hay modelo cargado", color = FalcomXText, fontSize = 12.sp, maxLines = 1)
                        }
                        Button(onClick = onImportModel, enabled = !busy) { Text(if (modelReady) "Cambiar modelo" else "Cargar modelo") }
                    }
                }
                Button(onClick = { showCreateProject = true }, enabled = !busy) { Text("＋ Crear videojuego") }
                if (projects.isEmpty()) {
                    Text("Aún no tienes videojuegos guardados.", color = FalcomXMuted, fontSize = 12.sp)
                } else {
                    LazyColumn(Modifier.height(150.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        itemsIndexed(projects, key = { _, item -> item }) { _, project ->
                            val details = prefs.getString("project_details:$project", "Ficha antigua: crea otro proyecto para guardar sus detalles.") ?: ""
                            Surface(color = FalcomXPanel, shape = RoundedCornerShape(11.dp), modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                    Text(project, color = FalcomXText, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    Text(details, color = FalcomXMuted, fontSize = 11.sp, maxLines = 3)
                                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                        TextButton(onClick = {
                                            onOpenGameAssistant("Ayúdame a desarrollar este videojuego por etapas. Nombre: $project. $details. Primero revisa el concepto, identifica decisiones pendientes y propón el siguiente paso concreto.")
                                        }, enabled = !busy) { Text("Continuar con IA") }
                                        TextButton(onClick = {
                                            projects.remove(project); prefs.edit().remove("project_details:$project").apply(); saveProjects()
                                            workspaceStatus = "Videojuego eliminado."
                                        }) { Text("Eliminar") }
                                    }
                                }
                            }
                        }
                    }
                }
                Text("CONVERSACIÓN DE DESARROLLO", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 10.sp)
                Surface(Modifier.weight(1f).fillMaxWidth(), color = FalcomXPanel.copy(alpha = 0.75f), shape = RoundedCornerShape(15.dp)) {
                    if (gameMessages.isEmpty()) {
                        Column(Modifier.fillMaxSize().padding(12.dp), verticalArrangement = Arrangement.Center) {
                            Text("Aquí puedes pedir ideas, código, depuración, sistemas de juego y ayuda con Godot o Unity.", color = FalcomXMuted, fontSize = 12.sp)
                        }
                    } else {
                        val gameListState = rememberLazyListState()
                        LaunchedEffect(gameMessages.size, gameMessages.lastOrNull()?.text) {
                            if (gameMessages.isNotEmpty() && prefs.getBoolean("auto_scroll_game", true)) gameListState.animateScrollToItem(gameMessages.lastIndex)
                        }
                        LazyColumn(state = gameListState, modifier = Modifier.fillMaxSize().padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            itemsIndexed(gameMessages, key = { index, _ -> index }) { _, message -> MessageBubble(message) }
                        }
                    }
                }
                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                    OutlinedTextField(
                        value = gameInput,
                        onValueChange = onGameInputChange,
                        modifier = Modifier.weight(1f),
                        enabled = modelReady && !busy,
                        placeholder = { Text("Pregunta sobre tu videojuego…", color = FalcomXMuted) },
                        maxLines = 3,
                        shape = RoundedCornerShape(16.dp)
                    )
                    Button(onClick = onSendGameMessage, enabled = modelReady && !busy && gameInput.isNotBlank(), modifier = Modifier.size(50.dp), contentPadding = PaddingValues(0.dp)) {
                        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                        else Text("↑", fontSize = 22.sp)
                    }
                }
                Text(if (modelReady) "El asistente trabaja localmente con el modelo cargado." else "Carga un GGUF desde aquí o desde Ajustes para activar el asistente.", color = FalcomXMuted, fontSize = 10.sp)
            }
            "Ajustes" -> {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("MODELO E INFERENCIA", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(13.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text("Modelo activo", color = FalcomXMuted, fontSize = 11.sp)
                        Text(if (modelReady) modelName else "Ningún modelo cargado", color = FalcomXText, fontWeight = FontWeight.SemiBold)
                        Text("Recomendado para probar: Qwen3 1.7B Instruct · GGUF Q4_K_M · alrededor de 1,28 GB.", color = FalcomXMuted, fontSize = 12.sp)
                        Text("Máximo permitido por archivo: 2,5 GB. La velocidad real se debe medir en el teléfono; el modelo más grande no garantiza más velocidad.", color = FalcomXMuted, fontSize = 11.sp)
                        Button(onClick = onImportModel, enabled = !busy) { Text("Importar o cambiar modelo") }
                        TextButton(onClick = { confirmDeleteModel = true }, enabled = modelReady && !busy) { Text("Retirar modelo activo") }
                    }
                }
                Text("MEMORIA Y PERSONALIZACIÓN", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                var memoryNotes by remember { mutableStateOf(prefs.getString("local_memory_notes", "").orEmpty()) }
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(13.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        Text("Memoria local de FalcomX", color = FalcomXText, fontWeight = FontWeight.SemiBold)
                        OutlinedTextField(
                            value = memoryNotes,
                            onValueChange = { memoryNotes = it.take(1800); prefs.edit().putString("local_memory_notes", memoryNotes).apply() },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Notas para recordar") },
                            supportingText = { Text("Hasta 1.800 caracteres. Se guarda en este dispositivo.") },
                            minLines = 2,
                            maxLines = 4
                        )
                        PreferenceSwitch("Incluir memoria en el chat", "Añade estas notas al contexto del modelo.", "include_local_memory", prefs, true)
                    }
                }
                Text("RESPUESTAS Y RENDIMIENTO", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                PreferenceSwitch("Respuestas detalladas", "Usa instrucciones para explicar con más claridad.", "detailed_answers", prefs, false)
                PreferenceSwitch("Respuestas más largas", "Aumenta el límite de tokens dentro del máximo del motor.", "longer_responses", prefs, false)
                PreferenceSwitch("Mostrar métricas", "Muestra el tiempo de generación.", "show_performance_metrics", prefs, true)
                PreferenceSwitch("Mostrar tiempo de primera respuesta", "Incluye la latencia inicial en el estado.", "show_first_token_metric", prefs, true)
                PreferenceSwitch("Agrupar actualizaciones progresivas", "Reduce recomposiciones durante la generación.", "batch_stream_updates", prefs, true)
                PreferenceSwitch("Mantener pantalla encendida", "Evita suspensión mientras FalcomX genera.", "keep_screen_on", prefs, false, onChanged = onKeepScreenOnChange)
                Text("CONTEXTO E HISTORIAL", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                Text("Mensajes de contexto del chat: ${prefs.getInt("chat_context_count", 4)}", color = FalcomXText, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    listOf(2, 4, 6, 8, 10).forEach { n ->
                        TextButton(onClick = { prefs.edit().putInt("chat_context_count", n).apply(); workspaceStatus = "Contexto del chat actualizado a $n mensajes." }) { Text("$n") }
                    }
                }
                Text("Mensajes de contexto de videojuegos: ${prefs.getInt("game_context_count", 6)}", color = FalcomXText, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    listOf(2, 4, 6, 8, 12).forEach { n ->
                        TextButton(onClick = { prefs.edit().putInt("game_context_count", n).apply(); workspaceStatus = "Contexto de videojuegos actualizado a $n mensajes." }) { Text("$n") }
                    }
                }
                PreferenceSwitch("Guardar historial automáticamente", "Conserva chats en la base de datos local.", "auto_save_history", prefs, true)
                PreferenceSwitch("Guardar historial de videojuegos", "Conserva el asistente de desarrollo en el historial.", "save_game_history", prefs, true)
                PreferenceSwitch("Modo experto de videojuegos", "Activa instrucciones especializadas para desarrollo.", "game_expert_mode", prefs, true)
                PreferenceSwitch("Desplazamiento automático del chat", "Baja al mensaje más reciente.", "auto_scroll_chat", prefs, true)
                PreferenceSwitch("Desplazamiento automático de videojuegos", "Baja al último mensaje del asistente de juegos.", "auto_scroll_game", prefs, true)
                PreferenceSwitch("Mensajes compactos", "Reduce el espacio interno de las burbujas.", "compact_messages", prefs, false)
                PreferenceSwitch("Mostrar estado de generación", "Muestra el estado textual bajo el chat.", "show_generation_status", prefs, true)
                PreferenceSwitch("Confirmar antes de borrar historial", "Evita borrar conversaciones por un toque accidental.", "confirm_before_clear", prefs, true)
                Text("MEMORIA EN LA NUBE", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                Text("La memoria local ya funciona. La sincronización entre dispositivos requiere configurar un servidor seguro, autenticación y credenciales privadas. No está activada ni enviará tus notas a internet en esta versión.", color = FalcomXMuted, fontSize = 12.sp)
                Text("ALMACENAMIENTO Y PRIVACIDAD", color = FalcomXAccent, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(13.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Modelos e imágenes: ${formatBytes(storedBytes())}", color = FalcomXText)
                        Text("Los archivos se guardan en el espacio privado. Desinstalar FalcomX o borrar sus datos elimina esos archivos.", color = FalcomXMuted, fontSize = 12.sp)
                        Text("El historial del chat se guarda localmente en esta instalación.", color = FalcomXMuted, fontSize = 12.sp)
                    }
                }
                Button(onClick = {
                    if (prefs.getBoolean("confirm_before_clear", true)) confirmClear = true
                    else onClearChat()
                }, enabled = !busy, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF743B45))) { Text("Borrar historial del chat") }
                }
            }
            "Proyectos" -> {
                Text("Proyectos guardados en este dispositivo.", color = FalcomXMuted, fontSize = 13.sp)
                Button(onClick = { showCreateProject = true }) { Text("＋ Nuevo proyecto") }
                if (projects.isEmpty()) Text("Aún no has creado proyectos.", color = FalcomXMuted)
                else LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    itemsIndexed(projects, key = { _, item -> item }) { _, project ->
                        Surface(color = FalcomXPanel, shape = RoundedCornerShape(11.dp), modifier = Modifier.fillMaxWidth()) {
                            Row(Modifier.fillMaxWidth().padding(11.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(project, Modifier.weight(1f), color = FalcomXText)
                                TextButton(onClick = { projects.remove(project); prefs.edit().remove("project_details:$project").apply(); saveProjects() }) { Text("Eliminar") }
                            }
                        }
                    }
                }
            }
            "Imágenes" -> {
                Text("Importa imágenes a la biblioteca privada.", color = FalcomXMuted, fontSize = 13.sp)
                Button(onClick = { imagePicker.launch(arrayOf("image/*")) }) { Text("Importar imagen") }
                Text("Imágenes guardadas: ${mediaFiles.count { it.startsWith("Imagen") }}", color = FalcomXAccent)
                Spacer(Modifier.weight(1f))
            }
            "Biblioteca" -> {
                Text("Modelos e imágenes importados.", color = FalcomXMuted, fontSize = 13.sp)
                if (mediaFiles.isEmpty()) Text("Todavía no hay archivos importados.", color = FalcomXMuted)
                else LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    itemsIndexed(mediaFiles, key = { index, item -> "$index-$item" }) { _, item ->
                        Surface(color = FalcomXPanel, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(item, Modifier.padding(12.dp), color = FalcomXText, fontSize = 13.sp)
                        }
                    }
                }
            }
            "Personalizar" -> {
                Text("Apariencia actual: tema oscuro, acento turquesa y fondo azul noche.", color = FalcomXMuted, fontSize = 13.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Text("Tema actual: Oscuro", Modifier.padding(13.dp), color = FalcomXText)
                }
                Spacer(Modifier.weight(1f))
            }
            "Control remoto" -> {
                Text("Estado de esta instalación. No controla dispositivos externos.", color = FalcomXMuted, fontSize = 13.sp)
                Text("Proyectos: ${projects.size} · Modelo: ${if (modelReady) "activo" else "sin cargar"}", color = FalcomXText)
                Spacer(Modifier.weight(1f))
            }
            "Explorar" -> {
                listOf("Chat local", "Biblioteca de modelos e imágenes", "Proyectos", "Desarrollador de juego", "Privacidad y ajustes").forEach {
                    Surface(color = FalcomXPanel, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(it, Modifier.padding(12.dp), color = FalcomXText, fontSize = 13.sp)
                    }
                }
                Spacer(Modifier.weight(1f))
            }
            else -> Spacer(Modifier.weight(1f))
        }
        Text(workspaceStatus, color = FalcomXAccent, fontSize = 11.sp)
        Button(onClick = onBack, enabled = !busy, colors = ButtonDefaults.buttonColors(containerColor = FalcomXAccent, contentColor = Color(0xFF06221E))) { Text("Volver al chat") }
    }
}

private fun formatBytes(bytes: Long): String {
    if (bytes < 1024L) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024.0) return String.format(Locale.US, "%.1f MB", mb)
    return String.format(Locale.US, "%.2f GB", mb / 1024.0)
}

@Composable
private fun PreferenceSwitch(
    title: String,
    description: String,
    key: String,
    prefs: android.content.SharedPreferences,
    defaultValue: Boolean,
    onChanged: ((Boolean) -> Unit)? = null
) {
    var checked by remember(key) { mutableStateOf(prefs.getBoolean(key, defaultValue)) }
    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(title, color = FalcomXText, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Text(description, color = FalcomXMuted, fontSize = 10.sp)
        }
        androidx.compose.material3.Switch(
            checked = checked,
            onCheckedChange = {
                checked = it
                prefs.edit().putBoolean(key, it).apply()
                onChanged?.invoke(it)
            }
        )
    }
}

@Composable
private fun MessageBubble(message: ChatMessage) {
    val isUser = message.role == "user"
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.88f),
            shape = RoundedCornerShape(
                topStart = 18.dp,
                topEnd = 18.dp,
                bottomStart = if (isUser) 18.dp else 5.dp,
                bottomEnd = if (isUser) 5.dp else 18.dp
            ),
            color = if (isUser) FalcomXUserBubble else Color(0xFF1B2939)
        ) {
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = if (LocalContext.current.getSharedPreferences("falcomx_workspace", android.content.Context.MODE_PRIVATE).getBoolean("compact_messages", false)) 7.dp else 11.dp)) {
                Text(
                    if (isUser) "TÚ" else "FALCOMX IA",
                    color = if (isUser) Color(0xFF9BE4D7) else FalcomXAccent,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold
                )
                Spacer(Modifier.height(5.dp))
                val compact = LocalContext.current.getSharedPreferences("falcomx_workspace", android.content.Context.MODE_PRIVATE).getBoolean("compact_messages", false)
                Text(
                    message.text.ifBlank { "FalcomX está preparando una respuesta…" },
                    color = FalcomXText,
                    fontSize = if (compact) 13.sp else 14.sp,
                    lineHeight = if (compact) 18.sp else 20.sp
                )
            }
        }
    }
}


// Use a minimal prompt for greetings: saved memory and long chat history add latency without helping.
private fun isSimpleGreeting(question: String): Boolean {
    val normalized = question.trim().lowercase()
    return normalized in setOf(
        "hola", "holaa", "buenas", "buenos días", "buenas tardes",
        "buenas noches", "hey", "hello", "qué tal", "como estas", "cómo estás"
    )
}

// FalcomX IA 0.3.11: compact generation budgets reduce unnecessary decode work.
// These are token limits, not promised response times; actual latency depends on the GGUF and device.
private fun mainChatResponseTokenLimit(question: String): Int {
    val normalized = question.trim().lowercase()
    return when {
        isSimpleGreeting(question) -> 16
        question.length < 120 -> 48
        question.length < 600 -> 80
        else -> 112
    }
}

private fun responseTokenLimit(question: String): Int {
    val normalized = question.trim().lowercase()
    val greetings = setOf(
        "hola", "holaa", "buenas", "buenos días", "buenas tardes",
        "buenas noches", "hey", "hello", "qué tal", "como estas", "cómo estás"
    )
    return when {
        normalized in greetings -> 16
        question.length < 120 -> 64
        question.length < 600 -> 112
        else -> 160
    }
}
