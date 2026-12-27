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
    contextParams.n_batch = 512;
    contextParams.n_ubatch = 512;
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

extern "C" JNIEXPORT jstring JNICALL
Java_com_dhalot_localai_NativeLlama_generate(JNIEnv *env, jobject, jstring promptValue) {
    if (!g_model || !g_context || !g_sampler) {
        return env->NewStringUTF("Primero carga un modelo GGUF.");
    }
    const std::string prompt = from_jstring(env, promptValue);
    const llama_vocab *vocab = llama_model_get_vocab(g_model);
    const int32_t required = -llama_tokenize(vocab, prompt.c_str(),
        static_cast<int32_t>(prompt.size()), nullptr, 0, true, true);
    if (required <= 0 || required > 1800) {
        return env->NewStringUTF("El mensaje es demasiado largo para el contexto local.");
    }

    std::vector<llama_token> tokens(static_cast<size_t>(required));
    const int32_t tokenCount = llama_tokenize(vocab, prompt.c_str(),
        static_cast<int32_t>(prompt.size()), tokens.data(), required, true, true);
    if (tokenCount < 0) return env->NewStringUTF("No se pudo procesar el texto.");
    tokens.resize(static_cast<size_t>(tokenCount));

    llama_memory_clear(llama_get_memory(g_context), true);
    llama_batch batch = llama_batch_init(1, 0, 1);
    if (!batch.token || !batch.pos || !batch.n_seq_id || !batch.seq_id || !batch.logits) {
        llama_batch_free(batch);
        return env->NewStringUTF("No hay memoria suficiente para preparar la conversación.");
    }

    int32_t position = 0;
    int offset = 0;
    while (offset < tokenCount) {
        const int count = std::min(512, tokenCount - offset);
        llama_batch_free(batch);
        batch = llama_batch_init(count, 0, 1);
        batch.n_tokens = count;
        for (int i = 0; i < count; ++i) {
            const int idx = offset + i;
            batch.token[i] = tokens[idx];
            batch.pos[i] = position++;
            batch.n_seq_id[i] = 1;
            batch.seq_id[i][0] = 0;
            batch.logits[i] = (idx == tokenCount - 1) ? 1 : 0;
        }
        const int decodeResult = llama_decode(g_context, batch);
        if (decodeResult != 0) {
            LOGE("llama_decode fallo al procesar prompt: codigo=%d, tokens=%d, posicion=%d, n_ctx=%u",
                 decodeResult, count, position, llama_n_ctx(g_context));
            llama_batch_free(batch);
            const std::string error = "Error de inferencia (decode " + std::to_string(decodeResult) +
                "). Revisa memoria y contexto; consulta el diagnóstico.";
            return env->NewStringUTF(error.c_str());
        }
        offset += count;
    }

    std::string answer;
    for (int step = 0; step < 160; ++step) {
        const llama_token next = llama_sampler_sample(g_sampler, g_context, -1);
        if (llama_vocab_is_eog(vocab, next)) break;
        char piece[256];
        const int n = llama_token_to_piece(vocab, next, piece, sizeof(piece), 0, true);
        if (n > 0) answer.append(piece, static_cast<size_t>(n));

        batch.n_tokens = 1;
        batch.token[0] = next;
        batch.pos[0] = position++;
        batch.n_seq_id[0] = 1;
        batch.seq_id[0][0] = 0;
        batch.logits[0] = 1;
        const int decodeResult = llama_decode(g_context, batch);
        if (decodeResult != 0) {
            LOGE("llama_decode fallo durante generacion: codigo=%d, posicion=%d, n_ctx=%u",
                 decodeResult, position, llama_n_ctx(g_context));
            break;
        }
    }
    llama_batch_free(batch);
    return env->NewStringUTF(answer.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_com_dhalot_localai_NativeLlama_unload(JNIEnv *, jobject) {
    release_all();
}
