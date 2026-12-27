package com.dhalot.localai

internal object NativeLlama {
    init {
        System.loadLibrary("davo_local_jni")
    }

    external fun loadModel(path: String): Boolean
    external fun generate(prompt: String): String
    external fun unload()
}
