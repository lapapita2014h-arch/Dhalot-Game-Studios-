#include <jni.h>
#include <string>
#include <vector>
#include <mutex>
#include "llama.h"

static llama_model * g_model = nullptr;
static llama_context * g_ctx = nullptr;
static std::mutex g_mutex;
static std::once_flag g_backend_once;

static std::string fromJString(JNIEnv *env, jstring value) {
    if (!value) return {};
    const char *chars = env->GetStringUTFChars(value, nullptr);
    std::string result(chars ? chars : "");
    if (chars) env->ReleaseStringUTFChars(value, chars);
    return result;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_dhalot_davoia_LocalInference_nativeIsLoaded(JNIEnv *, jclass) {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_ctx != nullptr ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_dhalot_davoia_LocalInference_nativeLoadModel(JNIEnv *env, jclass, jstring path) {
    std::lock_guard<std::mutex> lock(g_mutex);
    std::call_once(g_backend_once, [] { llama_backend_init(); });
    const std::string modelPath = fromJString(env, path);
    if (g_ctx) { llama_free(g_ctx); g_ctx = nullptr; }
    if (g_model) { llama_model_free(g_model); g_model = nullptr; }
    llama_model_params modelParams = llama_model_default_params();
    modelParams.n_gpu_layers = 0; // CPU baseline for broad Android compatibility.
    g_model = llama_model_load_from_file(modelPath.c_str(), modelParams);
    if (!g_model) return env->NewStringUTF("No se pudo abrir el modelo GGUF.");
    llama_context_params ctxParams = llama_context_default_params();
    ctxParams.n_ctx = 1024; // Conservative context for phones with 4 GB RAM.
    ctxParams.n_batch = 256;
    ctxParams.n_threads = 4;
    ctxParams.n_threads_batch = 4;
    g_ctx = llama_init_from_model(g_model, ctxParams);
    if (!g_ctx) {
        llama_model_free(g_model); g_model = nullptr;
        return env->NewStringUTF("No se pudo iniciar el motor local; memoria insuficiente o modelo incompatible.");
    }
    return env->NewStringUTF("");
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_dhalot_davoia_LocalInference_nativeGenerate(JNIEnv *env, jclass, jstring promptValue, jint maxTokens) {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (!g_ctx || !g_model) return env->NewStringUTF("El modelo local todavía no está cargado.");
    const std::string userPrompt = fromJString(env, promptValue);
    const std::string prompt = "<|im_start|>system\nEres Davo IA, un asistente útil. Responde en español, con claridad y honestidad.\n<|im_end|>\n<|im_start|>user\n" + userPrompt + "\n<|im_end|>\n<|im_start|>assistant\n";
    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    std::vector<llama_token> tokens(prompt.size() + 16);
    int32_t tokenCount = llama_tokenize(vocab, prompt.c_str(), (int32_t)prompt.size(), tokens.data(), (int32_t)tokens.size(), true, true);
    if (tokenCount < 0) {
        tokens.resize((size_t)(-tokenCount));
        tokenCount = llama_tokenize(vocab, prompt.c_str(), (int32_t)prompt.size(), tokens.data(), (int32_t)tokens.size(), true, true);
    }
    if (tokenCount <= 0) return env->NewStringUTF("No se pudo preparar el mensaje para el modelo.");
    tokens.resize((size_t)tokenCount);
    if (tokens.size() > 900) tokens.erase(tokens.begin(), tokens.end() - 900);
    llama_memory_clear(llama_get_memory(g_ctx), true);
    llama_batch batch = llama_batch_init((int32_t)tokens.size(), 0, 1);
    for (int32_t i = 0; i < tokenCount; ++i) {
        batch.token[i] = tokens[(size_t)i];
        batch.pos[i] = i;
        batch.n_seq_id[i] = 1;
        batch.seq_id[i][0] = 0;
        batch.logits[i] = (i == tokenCount - 1);
    }
    batch.n_tokens = tokenCount;
    if (llama_decode(g_ctx, batch) != 0) {
        llama_batch_free(batch);
        return env->NewStringUTF("Falló el procesamiento del contexto del modelo.");
    }
    llama_sampler * sampler = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(sampler, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(sampler, llama_sampler_init_top_p(0.9f, 1));
    llama_sampler_chain_add(sampler, llama_sampler_init_temp(0.7f));
    llama_sampler_chain_add(sampler, llama_sampler_init_dist(1234));
    std::string output;
    const int limit = maxTokens > 0 ? (maxTokens > 256 ? 256 : maxTokens) : 160;
    for (int i = 0; i < limit; ++i) {
        const llama_token token = llama_sampler_sample(sampler, g_ctx, -1);
        if (llama_vocab_is_eog(vocab, token)) break;
        char piece[256];
        int32_t n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, true);
        if (n > 0) output.append(piece, (size_t)n);
        if (output.find("<|im_end|>") != std::string::npos || output.find("<|endoftext|>") != std::string::npos) break;
        llama_batch next = llama_batch_init(1, 0, 1);
        next.token[0] = token;
        next.pos[0] = tokenCount + i;
        next.n_seq_id[0] = 1;
        next.seq_id[0][0] = 0;
        next.logits[0] = true;
        next.n_tokens = 1;
        if (llama_decode(g_ctx, next) != 0) { llama_batch_free(next); break; }
        llama_batch_free(next);
    }
    llama_sampler_free(sampler);
    llama_batch_free(batch);
    const std::string endToken = "<|im_end|>";
    const size_t end = output.find(endToken);
    if (end != std::string::npos) output.resize(end);
    return env->NewStringUTF(output.c_str());
}
