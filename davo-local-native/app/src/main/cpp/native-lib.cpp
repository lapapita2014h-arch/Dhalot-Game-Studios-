#include <jni.h>
#include <android/log.h>
#include <algorithm>
#include <string>
#include <vector>
#include "llama.h"

#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "DavoLocal", __VA_ARGS__)

static llama_model *g_model = nullptr;
static llama_context *g_context = nullptr;
static llama_sampler *g_sampler = nullptr;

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

extern "C" JNIEXPORT jboolean JNICALL
Java_com_dhalot_localai_NativeLlama_loadModel(JNIEnv *env, jobject, jstring pathValue) {
    release_all();
    const std::string path = from_jstring(env, pathValue);
    llama_backend_init();
    llama_model_params modelParams = llama_model_default_params();
    modelParams.n_gpu_layers = 0;
    g_model = llama_model_load_from_file(path.c_str(), modelParams);
    if (!g_model) {
        LOGE("No se pudo cargar el modelo GGUF");
        return JNI_FALSE;
    }

    llama_context_params contextParams = llama_context_default_params();
    contextParams.n_ctx = 2048;
    contextParams.n_batch = 256;
    contextParams.n_ubatch = 128;
    contextParams.n_threads = 4;
    contextParams.n_threads_batch = 4;
    g_context = llama_init_from_model(g_model, contextParams);
    if (!g_context) {
        LOGE("No se pudo crear el contexto");
        release_all();
        return JNI_FALSE;
    }

    auto samplerParams = llama_sampler_chain_default_params();
    g_sampler = llama_sampler_chain_init(samplerParams);
    llama_sampler_chain_add(g_sampler, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_top_p(0.9f, 1));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(g_sampler, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    return JNI_TRUE;
}

static jstring make_error(JNIEnv *env, const std::string &message) {
    const std::string tagged = "__DAVO_ERROR__:" + message;
    return env->NewStringUTF(tagged.c_str());
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_dhalot_localai_NativeLlama_generate(JNIEnv *env, jobject, jstring promptValue) {
    if (!g_model || !g_context || !g_sampler) {
        return make_error(env, "Primero carga un modelo GGUF.");
    }

    const std::string prompt = from_jstring(env, promptValue);
    const llama_vocab *vocab = llama_model_get_vocab(g_model);
    const int32_t required = -llama_tokenize(
        vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
        nullptr, 0, true, true
    );

    if (required <= 0 || required > 1800) {
        return make_error(env, "El mensaje es demasiado largo para el contexto local.");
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

    // Reset the KV cache before each independent chat turn.
    llama_memory_clear(llama_get_memory(g_context), true);

    // Use llama.cpp's current extended batch API. Its capacity is derived
    // from the context's n_batch setting; feed long prompts in safe chunks.
    llama_batch_ext *batch = llama_batch_ext_init(g_context);
    if (!batch) {
        return make_error(env, "No hay memoria suficiente para preparar el modelo.");
    }

    int32_t position = 0;
    int32_t offset = 0;
    const int32_t chunkSize = 128;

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
    }

    std::string answer;
    for (int32_t step = 0; step < 160; ++step) {
        const llama_token next = llama_sampler_sample(g_sampler, g_context, -1);
        if (llama_vocab_is_eog(vocab, next)) break;

        char piece[256];
        const int n = llama_token_to_piece(vocab, next, piece, sizeof(piece), 0, true);
        if (n < 0) {
            LOGE("No se pudo convertir el token generado a texto: %d", n);
            break;
        }
        if (n > 0) answer.append(piece, static_cast<size_t>(n));

        llama_batch_ext_clear(batch);
        const int32_t batchIndex = llama_batch_ext_add_token(batch, 0, next);
        if (batchIndex < 0) {
            LOGE("No se pudo agregar token de respuesta al lote: codigo=%d", batchIndex);
            break;
        }

        const llama_pos tokenPosition = position++;
        if (!llama_batch_ext_set_pos(batch, batchIndex, &tokenPosition) ||
            !llama_batch_ext_set_output_logits(batch, batchIndex, true)) {
            LOGE("No se pudo preparar el token generado en posicion %d", tokenPosition);
            break;
        }

        const int32_t decodeResult = llama_process(g_context, LLAMA_PROCESS_TYPE_DECODE, batch);
        if (decodeResult != 0) {
            LOGE("llama_process fallo durante generacion: codigo=%d, posicion=%d, n_ctx=%u",
                 decodeResult, position, llama_n_ctx(g_context));
            break;
        }
    }

    llama_batch_ext_free(batch);
    return env->NewStringUTF(answer.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_com_dhalot_localai_NativeLlama_unload(JNIEnv *, jobject) {
    release_all();
}
