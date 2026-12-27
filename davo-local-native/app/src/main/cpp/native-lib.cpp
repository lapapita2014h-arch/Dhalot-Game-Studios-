#include <jni.h>
#include <android/log.h>
#include <algorithm>
#include <cstdint>
#include <chrono>
#include <string>
#include <thread>
#include <mutex>
#include <vector>
#include "llama.h"

#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "DavoLocal", __VA_ARGS__)

static llama_model *g_model = nullptr;
static llama_context *g_context = nullptr;
static llama_sampler *g_sampler = nullptr;
// All llama.cpp model/context operations share one process-wide engine lock.
// A model must never be unloaded or replaced while inference is using it.
static std::mutex g_engine_mutex;

static void release_all() {
    if (g_sampler) { llama_sampler_free(g_sampler); g_sampler = nullptr; }
    if (g_context) { llama_free(g_context); g_context = nullptr; }
    if (g_model) { llama_model_free(g_model); g_model = nullptr; }
}

static std::string from_jstring(JNIEnv *env, jstring value) {
    const char *chars = env->GetStringUTFChars(value, nullptr);
    std::string result(chars ? chars : "");
    if (chars) env->ReleaseStringUTFChars(value, chars);
    return result;
}

static jstring make_error(JNIEnv *env, const std::string &message) {
    const std::string tagged = "__DAVO_ERROR__:" + message;
    return env->NewStringUTF(tagged.c_str());
}

// llama.cpp may split a multi-byte UTF-8 character across token pieces.
// JNI NewStringUTF expects Modified UTF-8, so decode standard UTF-8 to UTF-16.
static jstring utf8_to_jstring(JNIEnv *env, const std::string &value) {
    std::vector<jchar> output;
    output.reserve(value.size());
    size_t i = 0;
    while (i < value.size()) {
        const unsigned char lead = static_cast<unsigned char>(value[i]);
        uint32_t codepoint = 0xFFFD;
        size_t length = 1;
        uint32_t minimum = 0;
        if (lead < 0x80) {
            codepoint = lead;
        } else if ((lead & 0xE0) == 0xC0) {
            codepoint = lead & 0x1F; length = 2; minimum = 0x80;
        } else if ((lead & 0xF0) == 0xE0) {
            codepoint = lead & 0x0F; length = 3; minimum = 0x800;
        } else if ((lead & 0xF8) == 0xF0) {
            codepoint = lead & 0x07; length = 4; minimum = 0x10000;
        }
        if (i + length > value.size()) {
            codepoint = 0xFFFD;
            length = value.size() - i;
        } else if (length > 1) {
            bool valid = true;
            for (size_t j = 1; j < length; ++j) {
                const unsigned char continuation = static_cast<unsigned char>(value[i + j]);
                if ((continuation & 0xC0) != 0x80) { valid = false; break; }
                codepoint = (codepoint << 6) | (continuation & 0x3F);
            }
            if (!valid || codepoint < minimum || codepoint > 0x10FFFF ||
                (codepoint >= 0xD800 && codepoint <= 0xDFFF)) {
                codepoint = 0xFFFD;
                length = 1;
            }
        }
        if (codepoint <= 0xFFFF) {
            output.push_back(static_cast<jchar>(codepoint));
        } else {
            codepoint -= 0x10000;
            output.push_back(static_cast<jchar>(0xD800 + (codepoint >> 10)));
            output.push_back(static_cast<jchar>(0xDC00 + (codepoint & 0x3FF)));
        }
        i += length;
    }
    static const jchar emptyValue = 0;
    const jchar *characters = output.empty() ? &emptyValue : output.data();
    return env->NewString(characters, static_cast<jsize>(output.size()));
}

static size_t complete_utf8_prefix(const std::string &value) {
    size_t i = 0;
    while (i < value.size()) {
        const unsigned char lead = static_cast<unsigned char>(value[i]);
        size_t length = 1;
        if ((lead & 0xE0) == 0xC0) length = 2;
        else if ((lead & 0xF0) == 0xE0) length = 3;
        else if ((lead & 0xF8) == 0xF0) length = 4;
        if (i + length > value.size()) return i;
        bool valid = true;
        for (size_t j = 1; j < length; ++j) {
            if ((static_cast<unsigned char>(value[i + j]) & 0xC0) != 0x80) {
                valid = false;
                break;
            }
        }
        i += valid ? length : 1;
    }
    return i;
}

static bool emit_token_chunk(
        JNIEnv *env,
        jobject callback,
        jmethodID invokeMethod,
        const std::string &chunk) {
    if (chunk.empty()) return true;
    jstring value = utf8_to_jstring(env, chunk);
    if (!value) return false;
    jobject callbackResult = env->CallObjectMethod(callback, invokeMethod, value);
    env->DeleteLocalRef(value);
    if (callbackResult) env->DeleteLocalRef(callbackResult);
    if (env->ExceptionCheck()) {
        env->ExceptionClear();
        return false;
    }
    return true;
}

static bool emit_stage(
        JNIEnv *env,
        jobject callback,
        jmethodID invokeMethod,
        const std::string &stage) {
    return emit_token_chunk(env, callback, invokeMethod, std::string("__FALCOMX_STAGE__:") + stage);
}

struct ParsedChatMessage {
    std::string role;
    std::string content;
};

// The Kotlin layer sends a simple ChatML envelope. Rebuild its messages using
// the active GGUF's own template so models are not forced into ChatML.
static bool parse_chatml_messages(
        const std::string &raw,
        std::vector<ParsedChatMessage> &messages) {
    const std::string startMarker = "<|im_start|>";
    const std::string endMarker = "<|im_end|>";
    size_t cursor = 0;
    bool saw_open_assistant = false;

    while (cursor < raw.size()) {
        const size_t start = raw.find(startMarker, cursor);
        if (start == std::string::npos) break;
        const size_t roleStart = start + startMarker.size();
        const size_t headerEnd = raw.find('\n', roleStart);
        if (headerEnd == std::string::npos) return false;

        std::string role = raw.substr(roleStart, headerEnd - roleStart);
        const size_t contentStart = headerEnd + 1;
        const size_t end = raw.find(endMarker, contentStart);
        if (end == std::string::npos) {
            // The final assistant prefix is intentionally open for generation.
            if (role == "assistant" && contentStart == raw.size()) {
                saw_open_assistant = true;
                break;
            }
            return false;
        }

        messages.push_back({std::move(role), raw.substr(contentStart, end - contentStart)});
        cursor = end + endMarker.size();
        while (cursor < raw.size() && (raw[cursor] == '\n' || raw[cursor] == '\r')) ++cursor;
    }

    return !messages.empty() && saw_open_assistant;
}

static std::string apply_model_chat_template(const std::string &rawPrompt) {
    const char *chatTemplate = llama_model_chat_template(g_model, nullptr);
    if (!chatTemplate || chatTemplate[0] == '\0') {
        LOGE("Engine chat_template=missing; using legacy ChatML prompt");
        return rawPrompt;
    }

    std::vector<ParsedChatMessage> parsed;
    if (!parse_chatml_messages(rawPrompt, parsed)) {
        LOGE("Engine chat_template=parse_failed; using legacy ChatML prompt");
        return rawPrompt;
    }

    std::vector<llama_chat_message> chat;
    chat.reserve(parsed.size());
    for (const auto &message : parsed) {
        chat.push_back({message.role.c_str(), message.content.c_str()});
    }

    const size_t recommended = rawPrompt.size() > (static_cast<size_t>(INT32_MAX) - 1024) / 2
        ? static_cast<size_t>(INT32_MAX)
        : std::max(static_cast<size_t>(4096), rawPrompt.size() * 2 + 1024);
    std::vector<char> buffer(recommended, '\0');

    int32_t formattedLength = llama_chat_apply_template(
        chatTemplate, chat.data(), chat.size(), true,
        buffer.data(), static_cast<int32_t>(buffer.size())
    );
    if (formattedLength < 0) {
        LOGE("Engine chat_template=unsupported; using legacy ChatML prompt");
        return rawPrompt;
    }

    if (static_cast<size_t>(formattedLength) >= buffer.size()) {
        if (static_cast<size_t>(formattedLength) >= static_cast<size_t>(INT32_MAX)) {
            LOGE("Engine chat_template=output_too_large; using legacy ChatML prompt");
            return rawPrompt;
        }
        buffer.assign(static_cast<size_t>(formattedLength) + 1, '\0');
        formattedLength = llama_chat_apply_template(
            chatTemplate, chat.data(), chat.size(), true,
            buffer.data(), static_cast<int32_t>(buffer.size())
        );
        if (formattedLength < 0 || static_cast<size_t>(formattedLength) >= buffer.size()) {
            LOGE("Engine chat_template=retry_failed; using legacy ChatML prompt");
            return rawPrompt;
        }
    }

    LOGE("Engine chat_template=applied messages=%zu prompt_bytes=%d",
         chat.size(), formattedLength);
    return std::string(buffer.data(), static_cast<size_t>(formattedLength));
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_dhalot_localai_NativeLlama_loadModel(JNIEnv *env, jobject, jstring pathValue) {
    const std::lock_guard<std::mutex> engineLock(g_engine_mutex);
    LOGE("Engine stage=load_model_started");
    // Free the previous model first to avoid peak RAM from holding two GGUFs
    // simultaneously on low-memory Android devices.
    release_all();
    const std::string path = from_jstring(env, pathValue);
    llama_backend_init();

    llama_model_params modelParams = llama_model_default_params();
    modelParams.n_gpu_layers = 0;
    modelParams.load_mode = LLAMA_LOAD_MODE_MMAP;
    g_model = llama_model_load_from_file(path.c_str(), modelParams);
    if (!g_model) {
        LOGE("No se pudo cargar el modelo GGUF");
        return JNI_FALSE;
    }

    const unsigned int detectedThreads = std::thread::hardware_concurrency();
    const int cpuThreads = std::max(
        2,
        std::min(4, detectedThreads == 0 ? 4 : static_cast<int>(detectedThreads))
    );

    llama_context_params contextParams = llama_context_default_params();
    contextParams.n_ctx = 1536;
    contextParams.n_batch = 128;
    contextParams.n_ubatch = 128;
    contextParams.n_threads = cpuThreads;
    contextParams.n_threads_batch = cpuThreads;
    contextParams.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_AUTO;

    g_context = llama_init_from_model(g_model, contextParams);
    if (!g_context) {
        LOGE("No se pudo crear el contexto");
        release_all();
        return JNI_FALSE;
    }

    auto samplerParams = llama_sampler_chain_default_params();
    g_sampler = llama_sampler_chain_init(samplerParams);
    if (!g_sampler) {
        LOGE("No se pudo crear el sampler");
        release_all();
        return JNI_FALSE;
    }
    llama_sampler_chain_add(g_sampler, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_top_p(0.9f, 1));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    const char *chatTemplate = llama_model_chat_template(g_model, nullptr);
    LOGE("Modelo cargado. Hilos CPU: %d, contexto: %u, chat_template=%s",
         cpuThreads, contextParams.n_ctx,
         (chatTemplate && chatTemplate[0] != '\0') ? "available" : "missing");
    return JNI_TRUE;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_dhalot_localai_NativeLlama_generate(
        JNIEnv *env,
        jobject,
        jstring promptValue,
        jint maxTokensValue,
        jobject onToken) {
    const std::lock_guard<std::mutex> engineLock(g_engine_mutex);
    const auto requestStarted = std::chrono::steady_clock::now();
    LOGE("Engine stage=request_started");
    if (!g_model || !g_context || !g_sampler) {
        return make_error(env, "Primero carga un modelo GGUF.");
    }
    if (!onToken) {
        return make_error(env, "No se pudo preparar la salida progresiva.");
    }

    jclass callbackClass = env->GetObjectClass(onToken);
    if (!callbackClass) {
        return make_error(env, "No se pudo acceder al canal de respuesta.");
    }
    jmethodID invokeMethod = env->GetMethodID(
        callbackClass,
        "invoke",
        "(Ljava/lang/Object;)Ljava/lang/Object;"
    );
    env->DeleteLocalRef(callbackClass);
    if (!invokeMethod) {
        return make_error(env, "No se pudo preparar el canal de respuesta.");
    }

    const std::string rawPrompt = from_jstring(env, promptValue);
    const std::string prompt = apply_model_chat_template(rawPrompt);
    const int32_t maxTokens = std::clamp(static_cast<int32_t>(maxTokensValue), 16, 256);
    if (!emit_stage(env, onToken, invokeMethod, "tokenizing")) {
        return make_error(env, "No se pudo actualizar el estado del motor.");
    }
    const llama_vocab *vocab = llama_model_get_vocab(g_model);
    const int32_t required = -llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
        nullptr, 0, true, true
    );
    const uint32_t contextSize = llama_n_ctx(g_context);

    // Reserve enough KV-cache space for the complete answer, not only the prompt.
    if (required <= 0 || static_cast<uint64_t>(required) +
        static_cast<uint64_t>(maxTokens) + 8ULL > contextSize) {
        return make_error(env, "El mensaje y la respuesta prevista superan el contexto disponible. Reduce el historial o divide la pregunta.");
    }

    std::vector<llama_token> tokens(static_cast<size_t>(required));
    const int32_t tokenCount = llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
        tokens.data(), required, true, true
    );
    if (tokenCount <= 0) {
        LOGE("Tokenizacion fallida: requerido=%d, devuelto=%d", required, tokenCount);
        return make_error(env, "No se pudo convertir el mensaje en tokens.");
    }
    tokens.resize(static_cast<size_t>(tokenCount));
    LOGE("Engine stage=prompt_tokenized prompt_tokens=%d context=%u max_tokens=%d", tokenCount, contextSize, maxTokens);
    if (!emit_stage(env, onToken, invokeMethod, "prefill:" + std::to_string(tokenCount))) {
        return make_error(env, "No se pudo actualizar el estado del motor.");
    }

    // Reset the KV cache before each independent chat turn.
    llama_memory_clear(llama_get_memory(g_context), true);

    llama_batch_ext *batch = llama_batch_ext_init(g_context);
    if (!batch) {
        return make_error(env, "No hay memoria suficiente para preparar el modelo.");
    }

    int32_t position = 0;
    int32_t offset = 0;
    const int32_t chunkSize = 128;
    const auto prefillStarted = std::chrono::steady_clock::now();

    LOGE("Engine stage=prefill_started");
    while (offset < tokenCount) {
        llama_batch_ext_clear(batch);
        const int32_t count = std::min(chunkSize, tokenCount - offset);

        for (int32_t i = 0; i < count; ++i) {
            const int32_t tokenIndex = offset + i;
            const int32_t batchIndex = llama_batch_ext_add_token(batch, 0, tokens[tokenIndex]);
            if (batchIndex < 0) {
                LOGE("No se pudo agregar token al lote: codigo=%d, offset=%d", batchIndex, offset);
                llama_batch_ext_free(batch);
                return make_error(env, "El motor no pudo preparar el lote de tokens.");
            }

            const llama_pos tokenPosition = position++;
            if (!llama_batch_ext_set_pos(batch, batchIndex, &tokenPosition)) {
                LOGE("No se pudo asignar posicion al token: %d", tokenPosition);
                llama_batch_ext_free(batch);
                return make_error(env, "El motor no pudo asignar posiciones a los tokens.");
            }

            if (tokenIndex == tokenCount - 1) {
                llama_batch_ext_set_output_logits(batch, batchIndex, true);
            }
        }

        LOGE("Engine stage=prefill_batch_started offset=%d batch_tokens=%d", offset, count);
        const int32_t decodeResult = llama_process(g_context, LLAMA_PROCESS_TYPE_DECODE, batch);
        if (decodeResult != 0) {
            LOGE("llama_process fallo en prompt: codigo=%d, tokens=%d, posicion=%d, n_ctx=%u",
                 decodeResult, count, position, llama_n_ctx(g_context));
            llama_batch_ext_free(batch);
            if (decodeResult == 1) {
                return make_error(env, "El contexto local se quedo sin espacio. Reduce el historial o el contexto.");
            }
            return make_error(env, "El motor no pudo procesar el mensaje. Se registro el codigo tecnico.");
        }
        offset += count;
        LOGE("Engine stage=prefill_batch_completed offset=%d/%d", offset, tokenCount);
    }
    const auto prefillFinished = std::chrono::steady_clock::now();
    const auto prefillMs = std::chrono::duration_cast<std::chrono::milliseconds>(
        prefillFinished - prefillStarted
    ).count();

    LOGE("Engine stage=prefill_completed elapsed_ms=%lld", static_cast<long long>(prefillMs));
    if (!emit_stage(env, onToken, invokeMethod, "sampling")) {
        llama_batch_ext_free(batch);
        return make_error(env, "No se pudo actualizar el estado del motor.");
    }
    llama_sampler_reset(g_sampler);
    std::string generationError;
    std::string answer;
    std::string pendingChunk;
    int32_t pendingTokens = 0;
    int32_t generatedTokens = 0;
    bool firstChunkSent = false;
    const auto generationStarted = std::chrono::steady_clock::now();
    // Reuse the token-to-text buffer instead of allocating memory for every token.
    std::vector<char> pieceBuffer(256);

    LOGE("Engine stage=generation_started");
    for (int32_t step = 0; step < maxTokens; ++step) {
        if (step == 0) LOGE("Engine stage=first_sample_started");
        const llama_token next = llama_sampler_sample(g_sampler, g_context, -1);
        if (step == 0) {
            const auto firstSampleFinished = std::chrono::steady_clock::now();
            const auto firstSampleMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                firstSampleFinished - generationStarted
            ).count();
            LOGE("Engine stage=first_sample_completed elapsed_ms=%lld token=%d",
                 static_cast<long long>(firstSampleMs), static_cast<int>(next));
            if (!emit_stage(env, onToken, invokeMethod, "generating")) {
                llama_batch_ext_free(batch);
                return make_error(env, "No se pudo actualizar el estado del motor.");
            }
        }
        if (llama_vocab_is_eog(vocab, next)) {
            LOGE("Engine stage=eog_reached generated_tokens=%d", generatedTokens);
            break;
        }
        // Notify the sampler that this token is now part of the generated sequence.
        llama_sampler_accept(g_sampler, next);

        int n = llama_token_to_piece(vocab, next, pieceBuffer.data(),
                                     static_cast<int32_t>(pieceBuffer.size()), 0, true);
        if (n < 0) {
            pieceBuffer.resize(static_cast<size_t>(-n));
            n = llama_token_to_piece(vocab, next, pieceBuffer.data(),
                                     static_cast<int32_t>(pieceBuffer.size()), 0, true);
        }
        if (n < 0) {
            LOGE("No se pudo convertir el token generado a texto: %d", n);
            generationError = "No se pudo convertir la salida del modelo.";
            break;
        }
        ++generatedTokens;
        if (generatedTokens == 1) LOGE("Engine stage=first_token_sampled");
        if (n > 0) {
            answer.append(pieceBuffer.data(), static_cast<size_t>(n));
            pendingChunk.append(pieceBuffer.data(), static_cast<size_t>(n));
            ++pendingTokens;
        }

        // Deliver the first token as soon as it is available. Then batch
        // small groups to balance perceived latency and Compose overhead.
        if ((!firstChunkSent && pendingTokens >= 1) || pendingTokens >= 4 || pendingChunk.size() >= 48) {
            const size_t safeBytes = complete_utf8_prefix(pendingChunk);
            if (safeBytes > 0) {
                const std::string readyChunk = pendingChunk.substr(0, safeBytes);
                if (!emit_token_chunk(env, onToken, invokeMethod, readyChunk)) {
                    llama_batch_ext_free(batch);
                    return make_error(env, "Se interrumpio la salida progresiva.");
                }
                pendingChunk.erase(0, safeBytes);
                firstChunkSent = true;
                pendingTokens = 0;
            }
        }

        llama_batch_ext_clear(batch);
        const int32_t batchIndex = llama_batch_ext_add_token(batch, 0, next);
        if (batchIndex < 0) {
            LOGE("No se pudo agregar token de respuesta al lote: codigo=%d", batchIndex);
            generationError = "El motor no pudo preparar el siguiente token.";
            break;
        }

        const llama_pos tokenPosition = position++;
        if (!llama_batch_ext_set_pos(batch, batchIndex, &tokenPosition) ||
            !llama_batch_ext_set_output_logits(batch, batchIndex, true)) {
            LOGE("No se pudo preparar el token generado en posicion %d", tokenPosition);
            generationError = "El motor no pudo asignar la posición del siguiente token.";
            break;
        }

        if (generatedTokens == 1 || generatedTokens % 16 == 0) {
            LOGE("Engine stage=generation_decode_started generated_tokens=%d position=%d", generatedTokens, position);
        }
        const int32_t decodeResult = llama_process(g_context, LLAMA_PROCESS_TYPE_DECODE, batch);
        if (decodeResult != 0) {
            LOGE("llama_process fallo durante generacion: codigo=%d, posicion=%d, n_ctx=%u",
                 decodeResult, position, llama_n_ctx(g_context));
            generationError = "El motor local interrumpió la generación. Intenta con un mensaje más corto.";
            break;
        }
    }

    if (!emit_token_chunk(env, onToken, invokeMethod, pendingChunk)) {
        llama_batch_ext_free(batch);
        return make_error(env, "Se interrumpio la salida progresiva.");
    }

    if (!generationError.empty()) {
        llama_batch_ext_free(batch);
        return make_error(env, generationError);
    }

    const auto generationFinished = std::chrono::steady_clock::now();
    const auto generationMs = std::chrono::duration_cast<std::chrono::milliseconds>(
        generationFinished - generationStarted
    ).count();
    const double tokensPerSecond = generationMs > 0
        ? static_cast<double>(generatedTokens) * 1000.0 / static_cast<double>(generationMs)
        : 0.0;
    LOGE("Rendimiento: prompt_tokens=%d, prefill_ms=%lld, generated_tokens=%d, generation_ms=%lld, tok_s=%.2f",
         tokenCount,
         static_cast<long long>(prefillMs),
         generatedTokens,
         static_cast<long long>(generationMs),
         tokensPerSecond);

    llama_batch_ext_free(batch);
    const auto requestFinished = std::chrono::steady_clock::now();
    const auto requestMs = std::chrono::duration_cast<std::chrono::milliseconds>(requestFinished - requestStarted).count();
    LOGE("Engine stage=request_completed elapsed_ms=%lld output_bytes=%zu", static_cast<long long>(requestMs), answer.size());
    return utf8_to_jstring(env, answer);
}

extern "C" JNIEXPORT void JNICALL
Java_com_dhalot_localai_NativeLlama_unload(JNIEnv *, jobject) {
    const std::lock_guard<std::mutex> engineLock(g_engine_mutex);
    LOGE("Engine stage=unload_started");
    release_all();
    LOGE("Engine stage=unload_completed");
}
