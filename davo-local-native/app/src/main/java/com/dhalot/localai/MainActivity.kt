package com.dhalot.localai

import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { DavoLocalApp() }
    }
}

private data class ChatMessage(val role: String, val text: String)

@Composable
private fun DavoLocalApp() {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val database = remember { DavoDatabase.getInstance(context) }
    val messages = remember { mutableStateListOf<ChatMessage>() }
    var historyLoaded by remember { mutableStateOf(false) }

    LaunchedEffect(database) {
        val saved = withContext(Dispatchers.IO) { database.chatMessageDao().getAll() }
        messages.clear()
        messages.addAll(saved.map { ChatMessage(it.role, it.text) })
        historyLoaded = true
    }
    var modelReady by remember { mutableStateOf(false) }
    var modelName by remember { mutableStateOf("Ningún modelo cargado") }
    var status by remember { mutableStateOf("Importa un archivo GGUF para comenzar.") }
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }

    val modelPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri != null) {
            busy = true
            status = "Copiando y cargando modelo…"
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
                        target.name
                    }
                }
                result.onSuccess {
                    modelName = it
                    modelReady = true
                    status = "Modelo listo. El chat funciona localmente."
                }.onFailure {
                    modelReady = false
                    status = "No se pudo cargar: ${it.message ?: "error desconocido"}"
                }
                busy = false
            }
        }
    }

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(
                modifier = Modifier.fillMaxSize().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Davo IA Local", style = MaterialTheme.typography.headlineMedium)
                Text("Motor local GGUF · ARM64")
                Text(modelName, style = MaterialTheme.typography.bodyMedium)
                Text(status, style = MaterialTheme.typography.bodySmall)
                Button(
                    onClick = { modelPicker.launch(arrayOf("*/*")) },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth()
                ) { Text(if (modelReady) "Cambiar modelo GGUF" else "Importar modelo GGUF") }

                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(messages) { message ->
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                if (message.role == "user") "Tú" else "Davo IA",
                                style = MaterialTheme.typography.labelLarge
                            )
                            Text(message.text, style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                }

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = input,
                        onValueChange = { input = it },
                        modifier = Modifier.weight(1f),
                        enabled = modelReady && !busy,
                        placeholder = { Text("Escribe un mensaje…") },
                        maxLines = 4
                    )
                    Button(
                        enabled = modelReady && historyLoaded && !busy && input.isNotBlank(),
                        onClick = {
                            val question = input.trim()
                            input = ""
                            messages.add(ChatMessage("user", question))
                            busy = true
                            status = "Generando respuesta en el dispositivo…"
                            scope.launch {
                                withContext(Dispatchers.IO) {
                                    database.chatMessageDao().insert(ChatMessageEntity(role = "user", text = question))
                                }
                                val transcript = buildString {
                                    append("<|im_start|>system\nEres Davo IA, un asistente útil. Responde en español de forma clara y breve.<|im_end|>\n")
                                    messages.takeLast(12).forEach { item ->
                                        append(if (item.role == "user") "<|im_start|>user\n" else "<|im_start|>assistant\n")
                                        append(item.text)
                                        append("<|im_end|>\n")
                                    }
                                    append("<|im_start|>assistant\n")
                                }
                                val answer = withContext(Dispatchers.IO) {
                                    runCatching { NativeLlama.generate(transcript) }
                                }
                                answer.onSuccess {
                                    val rawText = it
                                    val nativeFailed = rawText.startsWith("__DAVO_ERROR__:")
                                    val responseText = rawText.removePrefix("__DAVO_ERROR__:")
                                        .ifBlank { "No se recibió texto del modelo." }
                                    messages.add(ChatMessage("assistant", responseText))
                                    withContext(Dispatchers.IO) {
                                        database.chatMessageDao().insert(
                                            ChatMessageEntity(role = "assistant", text = responseText)
                                        )
                                    }
                                    status = if (nativeFailed) {
                                        "Error del motor local: $responseText"
                                    } else {
                                        "Respuesta generada localmente."
                                    }
                                }.onFailure {
                                    status = "Error de generación: ${it.message ?: "desconocido"}"
                                }
                                busy = false
                            }
                        }
                    ) { Text("Enviar") }
                }
                if (busy) Text("Procesando…", style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}
