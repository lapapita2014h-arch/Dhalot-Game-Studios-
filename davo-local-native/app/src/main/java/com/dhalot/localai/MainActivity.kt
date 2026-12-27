package com.dhalot.localai

import android.net.Uri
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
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
    val database = remember { DavoDatabase.getInstance(context) }
    val messages = remember { mutableStateListOf<ChatMessage>() }
    var historyLoaded by remember { mutableStateOf(false) }
    var modelReady by remember { mutableStateOf(false) }
    var modelName by remember { mutableStateOf("Ningún modelo cargado") }
    var status by remember { mutableStateOf("Importa tu modelo GGUF para comenzar.") }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var selectedSection by remember { mutableStateOf("Chat") }
    val drawerState = rememberDrawerState(DrawerValue.Closed)

    LaunchedEffect(database) {
        val saved = withContext(Dispatchers.IO) { database.chatMessageDao().getAll() }
        messages.clear()
        messages.addAll(saved.map { ChatMessage(it.role, it.text) })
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
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        val displayName = context.contentResolver.query(
                            uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null
                        )?.use { cursor ->
                            if (cursor.moveToFirst()) cursor.getString(0) else null
                        } ?: (uri.lastPathSegment ?: "modelo.gguf")
                        val safeName = displayName.substringAfterLast('/').substringAfterLast(':')
                            .replace(Regex("[^A-Za-z0-9._-]"), "_")
                        require(safeName.endsWith(".gguf", true)) {
                            "Selecciona un archivo con extensión .gguf."
                        }
                        val modelsDir = File(context.filesDir, "models").apply { mkdirs() }
                        val stamp = System.currentTimeMillis()
                        val temporary = File(modelsDir, "${stamp}_${safeName}.part")
                        val target = File(modelsDir, "${stamp}_${safeName}")
                        try {
                            context.contentResolver.openInputStream(uri).use { source ->
                                requireNotNull(source) { "No se pudo abrir el archivo seleccionado." }
                                temporary.outputStream().use { output -> source.copyTo(output) }
                            }
                            require(temporary.length() > 0L) { "El archivo GGUF está vacío." }
                            check(temporary.renameTo(target)) { "No se pudo guardar el modelo importado." }
                            val loaded = NativeLlama.loadModel(target.absolutePath)
                            if (!loaded) {
                                target.delete()
                                throw IllegalStateException("El motor no pudo cargar este GGUF.")
                            }
                        } catch (error: Throwable) {
                            temporary.delete()
                            throw error
                        }
                        target.absolutePath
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
                    modelReady = false
                    status = "No se pudo cargar: ${it.message ?: "error desconocido"}"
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
                withContext(Dispatchers.IO) {
                    database.chatMessageDao().insert(
                        ChatMessageEntity(role = "user", text = question)
                    )
                }

                val transcript = buildString {
                    append("<|im_start|>system\nEres FalcomX IA, un asistente local. Responde en español, de forma directa y breve, sin repetir la pregunta. Si solo te saludan, responde con un saludo de una frase. Para preguntas sencillas usa una o dos frases. No inventes datos; reconoce cuando no sepas algo.<|im_end|>\n")
                    messages.takeLast(4).forEach { item ->
                        append(if (item.role == "user") "<|im_start|>user\n" else "<|im_start|>assistant\n")
                        append(item.text)
                        append("<|im_end|>\n")
                    }
                    append("<|im_start|>assistant\n")
                }

                messages.add(ChatMessage("assistant", ""))
                val assistantIndex = messages.lastIndex
                val maxTokens = responseTokenLimit(question)
                val generationStartedAt = SystemClock.elapsedRealtime()
                val firstTokenAt = AtomicLong(-1L)

                val generated = withContext(Dispatchers.IO) {
                    runCatching {
                        val partial = StringBuilder()
                        NativeLlama.generate(transcript, maxTokens) { piece ->
                            firstTokenAt.compareAndSet(-1L, SystemClock.elapsedRealtime())
                            partial.append(piece)
                            val visibleText = partial.toString()
                            mainHandler.post {
                                if (assistantIndex in messages.indices) {
                                    messages[assistantIndex] = ChatMessage("assistant", visibleText)
                                }
                                if (status == "FalcomX está pensando…") {
                                    status = "FalcomX está escribiendo…"
                                }
                            }
                        }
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
                        status = "Respuesta local · primera salida ${String.format(Locale.US, "%.1f", firstSeconds)} s · total ${String.format(Locale.US, "%.1f", totalSeconds)} s"
                        withContext(Dispatchers.IO) {
                            database.chatMessageDao().insert(
                                ChatMessageEntity(role = "assistant", text = responseText)
                            )
                        }
                    }
                }.onFailure {
                    val failureText = "No se pudo completar la respuesta: ${it.message ?: "error desconocido"}"
                    messages[assistantIndex] = ChatMessage("assistant", failureText)
                    status = failureText
                }
                busy = false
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
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        color = FalcomXPanel,
                        shape = RoundedCornerShape(18.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(13.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("MODELO LOCAL", color = FalcomXAccent, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                Text(
                                    modelName,
                                    color = FalcomXText,
                                    fontSize = 12.sp,
                                    maxLines = 1
                                )
                            }
                            Spacer(Modifier.width(8.dp))
                            Button(
                                onClick = { modelPicker.launch(arrayOf("*/*")) },
                                enabled = !busy,
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 9.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = FalcomXAccent,
                                    contentColor = Color(0xFF06221E)
                                )
                            ) {
                                Text(if (modelReady) "Cambiar" else "Cargar", fontWeight = FontWeight.Bold)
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
                        if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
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
    
                    Text(
                        status,
                        color = FalcomXMuted,
                        fontSize = 11.sp,
                        maxLines = 2
                    )
    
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
                    SectionPanel(section = selectedSection, onBack = { selectedSection = "Chat" }, onClearChat = {\n                        scope.launch(Dispatchers.IO) { database.chatMessageDao().clear() }\n                        messages.clear()\n                        status = "Historial del chat borrado."\n                    })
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
    onClearChat: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember { context.getSharedPreferences("falcomx_workspace", android.content.Context.MODE_PRIVATE) }
    val projects = remember { mutableStateListOf<String>() }
    val mediaFiles = remember { mutableStateListOf<String>() }
    var showCreateProject by remember { mutableStateOf(false) }
    var projectName by remember { mutableStateOf("") }
    var confirmClear by remember { mutableStateOf(false) }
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

    val imagePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            scope.launch {
                val result = withContext(Dispatchers.IO) {
                    runCatching {
                        val dir = File(context.filesDir, "media").apply { mkdirs() }
                        val extension = context.contentResolver.getType(uri)?.substringAfterLast('/')?.lowercase()?.takeIf { it.matches(Regex("[a-z0-9]{2,5}")) } ?: "img"
                        val name = "imagen_${System.currentTimeMillis()}.$extension"
                        val target = File(dir, name)
                        context.contentResolver.openInputStream(uri).use { source ->
                            requireNotNull(source) { "No se pudo abrir la imagen." }
                            target.outputStream().use { output -> source.copyTo(output) }
                        }
                        require(target.length() > 0L) { "El archivo está vacío." }
                        target.name
                    }
                }
                result.onSuccess {
                    mediaFiles.add("Imagen · $it")
                    workspaceStatus = "Imagen guardada en la biblioteca local."
                }.onFailure {
                    workspaceStatus = "No se pudo importar la imagen: ${it.message ?: "error"}"
                }
            }
        }
    }

    fun saveProjects() {
        prefs.edit().putStringSet("projects", projects.toMutableSet()).apply()
    }

    if (showCreateProject) {
        AlertDialog(
            onDismissRequest = { showCreateProject = false },
            title = { Text("Nuevo proyecto") },
            text = {
                OutlinedTextField(
                    value = projectName,
                    onValueChange = { projectName = it.take(48) },
                    label = { Text("Nombre del proyecto") },
                    singleLine = true
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    val clean = projectName.trim()
                    if (clean.isNotEmpty() && clean !in projects) {
                        projects.add(clean)
                        saveProjects()
                        workspaceStatus = "Proyecto «$clean» creado."
                    }
                    projectName = ""
                    showCreateProject = false
                }) { Text("Crear") }
            },
            dismissButton = {
                TextButton(onClick = { showCreateProject = false }) { Text("Cancelar") }
            }
        )
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Borrar historial") },
            text = { Text("Se eliminarán los mensajes guardados del chat. El modelo GGUF y tus proyectos no se modificarán.") },
            confirmButton = {
                TextButton(onClick = {
                    onClearChat()
                    confirmClear = false
                }) { Text("Borrar historial") }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) { Text("Cancelar") }
            }
        )
    }

    Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(section, color = FalcomXText, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        when (section) {
            "Imágenes" -> {
                Text("Importa imágenes desde tu dispositivo y consérvalas en la biblioteca privada de FalcomX.", color = FalcomXMuted, fontSize = 13.sp)
                Button(onClick = { imagePicker.launch(arrayOf("image/*")) }) {
                    Text("Importar imagen")
                }
                Text("Imágenes guardadas: ${mediaFiles.count { it.startsWith("Imagen") }}", color = FalcomXAccent)
            }
            "Biblioteca" -> {
                Text("Archivos locales de FalcomX: modelos e imágenes importados.", color = FalcomXMuted, fontSize = 13.sp)
                if (mediaFiles.isEmpty()) Text("Todavía no hay archivos importados.", color = FalcomXMuted)
                else LazyColumn(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    itemsIndexed(mediaFiles, key = { index, item -> "$index-$item" }) { _, item ->
                        Surface(color = FalcomXPanel, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(item, modifier = Modifier.padding(12.dp), color = FalcomXText, fontSize = 13.sp)
                        }
                    }
                }
            }
            "Proyectos", "Desarrollador de juego" -> {
                Text(
                    if (section == "Desarrollador de juego") "Organiza proyectos de videojuegos. El editor visual y la compilación se incorporarán en etapas posteriores."
                    else "Crea y administra una lista de proyectos guardada en este dispositivo.",
                    color = FalcomXMuted, fontSize = 13.sp
                )
                Button(onClick = { showCreateProject = true }) { Text("＋ Nuevo proyecto") }
                if (projects.isEmpty()) Text("Aún no has creado proyectos.", color = FalcomXMuted)
                else LazyColumn(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    itemsIndexed(projects, key = { _, item -> item }) { _, project ->
                        Surface(color = FalcomXPanel, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(project, modifier = Modifier.weight(1f), color = FalcomXText)
                                TextButton(onClick = {
                                    projects.remove(project)
                                    saveProjects()
                                    workspaceStatus = "Proyecto eliminado."
                                }) { Text("Eliminar") }
                            }
                        }
                    }
                }
            }
            "Personalizar" -> {
                Text("La apariencia actual usa el tema oscuro de FalcomX IA. Se conservarán los ajustes visuales básicos mientras se prepara el selector de temas.", color = FalcomXMuted, fontSize = 14.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Text("Tema actual: Oscuro · Acento turquesa · Fondo azul noche", modifier = Modifier.padding(14.dp), color = FalcomXText)
                }
            }
            "Control remoto" -> {
                Text("Panel de control interno: muestra el estado local y los proyectos de esta instalación. No controla dispositivos externos.", color = FalcomXMuted, fontSize = 13.sp)
                Surface(color = FalcomXPanel, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Proyectos locales: ${projects.size}", color = FalcomXText)
                        Text("Almacenamiento privado: disponible", color = FalcomXAccent)
                        Text("Motor IA: usa el modelo GGUF cargado desde Chat", color = FalcomXMuted, fontSize = 12.sp)
                    }
                }
            }
            "Explorar" -> {
                listOf(
                    "Chat local · disponible al cargar un GGUF",
                    "Biblioteca · gestión de archivos importados",
                    "Proyectos · creación y eliminación local",
                    "Imágenes · importación desde el dispositivo",
                    "Desarrollador de juego · organización inicial de proyectos"
                ).forEach { item ->
                    Surface(color = FalcomXPanel, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(item, modifier = Modifier.padding(12.dp), color = FalcomXText, fontSize = 13.sp)
                    }
                }
            }
            "Ajustes" -> {
                Text("Privacidad y almacenamiento", color = FalcomXAccent, fontWeight = FontWeight.Bold)
                Text("El modelo GGUF y los archivos importados se guardan en el almacenamiento privado de esta instalación. Borrar datos o desinstalar la app elimina esos archivos.", color = FalcomXMuted, fontSize = 13.sp)
                Button(onClick = { confirmClear = true }, colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF743B45))) {
                    Text("Borrar historial del chat")
                }
            }
            else -> Text("Herramientas de FalcomX IA.", color = FalcomXMuted)
        }
        Text(workspaceStatus, color = FalcomXAccent, fontSize = 11.sp)
        Spacer(Modifier.weight(1f))
        Button(onClick = onBack, colors = ButtonDefaults.buttonColors(containerColor = FalcomXAccent, contentColor = Color(0xFF06221E))) {
            Text("Volver al chat")
        }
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
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp)) {
                Text(
                    if (isUser) "TÚ" else "FALCOMX IA",
                    color = if (isUser) Color(0xFF9BE4D7) else FalcomXAccent,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold
                )
                Spacer(Modifier.height(5.dp))
                Text(
                    message.text.ifBlank { "FalcomX está preparando una respuesta…" },
                    color = FalcomXText,
                    fontSize = 14.sp,
                    lineHeight = 20.sp
                )
            }
        }
    }
}


private fun responseTokenLimit(question: String): Int {
    val normalized = question.trim().lowercase()
    val greetings = setOf(
        "hola", "holaa", "buenas", "buenos días", "buenas tardes",
        "buenas noches", "hey", "hello", "qué tal", "como estas", "cómo estás"
    )
    return when {
        normalized in greetings -> 24
        question.length < 120 -> 64
        question.length < 600 -> 96
        else -> 128
    }
}
