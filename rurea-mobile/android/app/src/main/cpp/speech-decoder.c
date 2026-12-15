#include <jni.h>
#include <dlfcn.h>
#include <string.h>
#include <stdlib.h>

/* Kotlin serializes model replacement and decoding. The library is verified before opening it. */
static void *library, *model;
static void *(*model_new)(const char *);
static void (*model_free)(void *);
static void *(*recognizer_new)(void *, float);
static void (*recognizer_free)(void *);
static int (*accept_audio)(void *, const char *, int);
static const char *(*final_result)(void *);

JNIEXPORT void JNICALL Java_com_dshpocket_agent_SpeechDecoder_release(JNIEnv *env, jobject self) {
    (void)env; (void)self;
    if (model) model_free(model);
    model = NULL;
    if (library) dlclose(library);
    library = NULL;
}
JNIEXPORT jboolean JNICALL Java_com_dshpocket_agent_SpeechDecoder_open(JNIEnv *env, jobject self, jstring binary, jstring data) {
    Java_com_dshpocket_agent_SpeechDecoder_release(env, self);
    const char *path = (*env)->GetStringUTFChars(env, binary, NULL);
    if (!path) return JNI_FALSE;
    library = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    (*env)->ReleaseStringUTFChars(env, binary, path);
    if (!library) return JNI_FALSE;
    model_new = dlsym(library, "vosk_model_new");
    model_free = dlsym(library, "vosk_model_free");
    recognizer_new = dlsym(library, "vosk_recognizer_new");
    recognizer_free = dlsym(library, "vosk_recognizer_free");
    accept_audio = dlsym(library, "vosk_recognizer_accept_waveform");
    final_result = dlsym(library, "vosk_recognizer_final_result");
    void (*log_level)(int) = dlsym(library, "vosk_set_log_level");
    if (!model_new || !model_free || !recognizer_new || !recognizer_free || !accept_audio || !final_result) return JNI_FALSE;
    if (log_level) log_level(-1);
    const char *dir = (*env)->GetStringUTFChars(env, data, NULL);
    if (!dir) return JNI_FALSE;
    model = model_new(dir);
    (*env)->ReleaseStringUTFChars(env, data, dir);
    return model != NULL;
}
JNIEXPORT jbyteArray JNICALL Java_com_dshpocket_agent_SpeechDecoder_recognize(JNIEnv *env, jobject self, jbyteArray pcm) {
    (void)self;
    if (!model) return NULL;
    void *recognizer = recognizer_new(model, 16000.0f);
    if (!recognizer) return NULL;
    jbyte *bytes = (*env)->GetByteArrayElements(env, pcm, NULL);
    jbyteArray result = NULL;
    if (bytes) {
        accept_audio(recognizer, (char *)bytes, (*env)->GetArrayLength(env, pcm));
        (*env)->ReleaseByteArrayElements(env, pcm, bytes, JNI_ABORT);
        const char *json = final_result(recognizer);
        if (json) {
            jsize len = (jsize)strlen(json);
            result = (*env)->NewByteArray(env, len);
            if (result) (*env)->SetByteArrayRegion(env, result, 0, len, (const jbyte *)json);
        }
    }
    recognizer_free(recognizer);
    return result;
}
