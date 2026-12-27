package com.dhalot.localai

internal object NativeLlama {
    init {
        System.loadLibrary("davo_local_jni")
    }

    external fun loadModel(path: String): Boolean

    /**
     * Generates up to maxTokens tokens and streams short text fragments to the UI.
     * Call from a background dispatcher; llama.cpp generation is blocking.
     */
    external fun generate(
        prompt: String,
        maxTokens: Int,
        onToken: (String) -> Unit
    ): String

    external fun unload()
}
