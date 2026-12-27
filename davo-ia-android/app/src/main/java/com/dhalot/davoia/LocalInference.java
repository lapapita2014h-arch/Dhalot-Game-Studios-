package com.dhalot.davoia;

import android.content.Context;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class LocalInference {
    private static final String MODEL_NAME = "qwen2.5-0.5b-instruct-q4_k_m.gguf";
    private static final String MODEL_URL = "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf";
    private final Context context;
    private final WebView webView;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile boolean loading = false;
    private volatile String lastError = "";
    private static boolean nativeAvailable;
    static {
        try { System.loadLibrary("davo_local_ai"); nativeAvailable = true; }
        catch (Throwable error) { nativeAvailable = false; }
    }

    private static native boolean nativeIsLoaded();
    private static native String nativeLoadModel(String path);
    private static native String nativeGenerate(String prompt, int maxTokens);

    LocalInference(Context context, WebView webView) {
        this.context = context.getApplicationContext();
        this.webView = webView;
    }

    @JavascriptInterface public String getStatus() {
        try {
            File model = modelFile();
            JSONObject result = new JSONObject();
            result.put("nativeAvailable", nativeAvailable);
            result.put("downloading", loading);
            result.put("modelPresent", model.isFile() && model.length() > 400L * 1024L * 1024L);
            result.put("modelBytes", model.isFile() ? model.length() : 0);
            result.put("loaded", nativeAvailable && nativeIsLoaded());
            result.put("error", lastError);
            return result.toString();
        } catch (Exception e) { return "{\"nativeAvailable\":false,\"loaded\":false}"; }
    }

    @JavascriptInterface public void downloadModel(String callbackId) {
        if (!nativeAvailable) { notifyJs(callbackId, false, "El motor nativo no está disponible en esta compilación.", -1); return; }
        if (loading) { notifyJs(callbackId, false, "La descarga o carga ya está en curso.", -1); return; }
        loading = true;
        executor.execute(() -> {
            File target = modelFile();
            File temp = new File(target.getParentFile(), MODEL_NAME + ".part");
            try {
                if (!target.isFile() || target.length() < 400L * 1024L * 1024L) {
                    HttpURLConnection connection = (HttpURLConnection) new URL(MODEL_URL).openConnection();
                    connection.setConnectTimeout(20000);
                    connection.setReadTimeout(60000);
                    connection.setInstanceFollowRedirects(true);
                    connection.setRequestProperty("User-Agent", "DavoIA-Android");
                    int code = connection.getResponseCode();
                    if (code != 200) throw new IllegalStateException("Descarga HTTP " + code);
                    long total = connection.getContentLengthLong();
                    if (total > 650L * 1024L * 1024L) throw new IllegalStateException("El archivo supera el tamaño esperado.");
                    try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(temp)) {
                        byte[] buffer = new byte[1024 * 1024]; long count = 0; int read; int last = -1;
                        while ((read = in.read(buffer)) != -1) {
                            count += read;
                            if (count > 650L * 1024L * 1024L) throw new IllegalStateException("Descarga demasiado grande.");
                            out.write(buffer, 0, read);
                            if (total > 0) {
                                int percent = (int) Math.min(99, count * 100 / total);
                                if (percent != last) { notifyJs(callbackId, true, "Descargando modelo: " + percent + "%", percent); last = percent; }
                            }
                        }
                        out.getFD().sync();
                        if (count < 400L * 1024L * 1024L) throw new IllegalStateException("El archivo descargado está incompleto.");
                    } finally { connection.disconnect(); }
                    try (RandomAccessFile check = new RandomAccessFile(temp, "r")) {
                        byte[] magic = new byte[4];
                        check.readFully(magic);
                        if (magic[0] != 'G' || magic[1] != 'G' || magic[2] != 'U' || magic[3] != 'F') throw new IllegalStateException("El archivo descargado no es un modelo GGUF válido.");
                    }
                    if (target.exists()) target.delete();
                    if (!temp.renameTo(target)) throw new IllegalStateException("No se pudo guardar el modelo descargado.");
                }
                notifyJs(callbackId, true, "Modelo descargado. Cargando motor local…", 99);
                String error = nativeLoadModel(target.getAbsolutePath());
                if (error != null && !error.isEmpty()) throw new IllegalStateException(error);
                lastError = "";
                notifyJs(callbackId, true, "Modelo local cargado y listo.", 100);
            } catch (Exception e) {
                lastError = e.getMessage() == null ? "Error al preparar el modelo." : e.getMessage();
                temp.delete();
                notifyJs(callbackId, false, lastError, -1);
            } finally { loading = false; }
        });
    }

    @JavascriptInterface public void generate(String prompt, String callbackId) {
        if (!nativeAvailable) { notifyJs(callbackId, false, "El motor local no está incluido en esta compilación.", -1); return; }
        if (loading) { notifyJs(callbackId, false, "El modelo todavía se está preparando.", -1); return; }
        executor.execute(() -> {
            try {
                File model = modelFile();
                if (!nativeIsLoaded()) {
                    if (!model.isFile()) throw new IllegalStateException("Primero descarga el modelo local desde el chat.");
                    String error = nativeLoadModel(model.getAbsolutePath());
                    if (error != null && !error.isEmpty()) throw new IllegalStateException(error);
                }
                String answer = nativeGenerate(prompt == null ? "" : prompt, 160);
                if (answer == null || answer.trim().isEmpty()) throw new IllegalStateException("El modelo no generó texto. Prueba con un mensaje más corto.");
                notifyJs(callbackId, true, answer.trim(), 100);
            } catch (Exception e) {
                lastError = e.getMessage() == null ? "Error de inferencia local." : e.getMessage();
                notifyJs(callbackId, false, lastError, -1);
            }
        });
    }

    private File modelFile() {
        File dir = new File(context.getFilesDir(), "models");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, MODEL_NAME);
    }

    private void notifyJs(String id, boolean ok, String message, int progress) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("ok", ok); payload.put("message", message); payload.put("progress", progress);
            final String script = "window.onDavoLocalResult && window.onDavoLocalResult(" + JSONObject.quote(id) + "," + payload.toString() + ")";
            webView.post(() -> webView.evaluateJavascript(script, null));
        } catch (Exception ignored) { }
    }
}
