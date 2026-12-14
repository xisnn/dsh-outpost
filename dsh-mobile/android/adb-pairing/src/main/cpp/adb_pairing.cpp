#include <jni.h>

#include <cstdint>
#include <cstring>
#include <new>

#include <openssl/aead.h>
#include <openssl/curve25519.h>
#include <openssl/evp.h>
#include <openssl/hkdf.h>
#include <openssl/mem.h>

namespace {

constexpr uint8_t kClientName[] = "adb pair client";
constexpr uint8_t kServerName[] = "adb pair server";
constexpr uint8_t kHkdfInfo[] = "adb pairing_auth aes-128-gcm key";
constexpr size_t kAes128KeySize = 16;
constexpr size_t kNonceSize = 12;

struct PairingContextNative {
    SPAKE2_CTX* spake2 = nullptr;
    uint8_t msg[SPAKE2_MAX_MSG_SIZE] = {};
    size_t msg_len = 0;
    uint8_t key[SPAKE2_MAX_KEY_SIZE] = {};
    size_t key_len = 0;
    EVP_AEAD_CTX* aead_ctx = nullptr;
    uint64_t enc_sequence = 0;
    uint64_t dec_sequence = 0;
};

void EncodeLittleEndian64(uint64_t value, uint8_t out[kNonceSize]) {
    std::memset(out, 0, kNonceSize);
    for (int i = 0; i < 8; ++i) {
        out[i] = static_cast<uint8_t>((value >> (8 * i)) & 0xFFu);
    }
}

}  // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeCreate(
    JNIEnv* env,
    jclass /* clazz */,
    jboolean is_client,
    jbyteArray pswd_array) {
    if (pswd_array == nullptr) {
        return 0;
    }
    const jsize pswd_len = env->GetArrayLength(pswd_array);
    if (pswd_len <= 0) {
        return 0;
    }
    jbyte* pswd_bytes = env->GetByteArrayElements(pswd_array, nullptr);
    if (pswd_bytes == nullptr) {
        return 0;
    }

    const spake2_role_t role =
        is_client == JNI_TRUE ? spake2_role_alice : spake2_role_bob;
    const uint8_t* my_name = is_client == JNI_TRUE ? kClientName : kServerName;
    const size_t my_len =
        is_client == JNI_TRUE ? sizeof(kClientName) : sizeof(kServerName);
    const uint8_t* their_name = is_client == JNI_TRUE ? kServerName : kClientName;
    const size_t their_len =
        is_client == JNI_TRUE ? sizeof(kServerName) : sizeof(kClientName);

    SPAKE2_CTX* spake2 = SPAKE2_CTX_new(
        role,
        my_name,
        my_len,
        their_name,
        their_len);
    if (spake2 == nullptr) {
        env->ReleaseByteArrayElements(pswd_array, pswd_bytes, JNI_ABORT);
        return 0;
    }

    auto* ctx = new (std::nothrow) PairingContextNative();
    if (ctx == nullptr) {
        env->ReleaseByteArrayElements(pswd_array, pswd_bytes, JNI_ABORT);
        SPAKE2_CTX_free(spake2);
        return 0;
    }
    ctx->spake2 = spake2;

    const int gen_ok = SPAKE2_generate_msg(
        ctx->spake2,
        ctx->msg,
        &ctx->msg_len,
        sizeof(ctx->msg),
        reinterpret_cast<const uint8_t*>(pswd_bytes),
        static_cast<size_t>(pswd_len));

    env->ReleaseByteArrayElements(pswd_array, pswd_bytes, JNI_ABORT);
    if (gen_ok != 1 || ctx->msg_len == 0) {
        SPAKE2_CTX_free(ctx->spake2);
        OPENSSL_cleanse(ctx, sizeof(*ctx));
        delete ctx;
        return 0;
    }
    return reinterpret_cast<jlong>(ctx);
}

JNIEXPORT jbyteArray JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeMsg(
    JNIEnv* env,
    jclass /* clazz */,
    jlong ptr) {
    auto* ctx = reinterpret_cast<PairingContextNative*>(ptr);
    if (ctx == nullptr || ctx->msg_len == 0) {
        return nullptr;
    }

    jbyteArray result = env->NewByteArray(static_cast<jsize>(ctx->msg_len));
    if (result == nullptr) {
        return nullptr;
    }
    env->SetByteArrayRegion(
        result,
        0,
        static_cast<jsize>(ctx->msg_len),
        reinterpret_cast<const jbyte*>(ctx->msg));
    return result;
}

JNIEXPORT jboolean JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeInitCipher(
    JNIEnv* env,
    jclass /* clazz */,
    jlong ptr,
    jbyteArray their_msg_array) {
    auto* ctx = reinterpret_cast<PairingContextNative*>(ptr);
    if (ctx == nullptr || ctx->spake2 == nullptr || their_msg_array == nullptr) {
        return JNI_FALSE;
    }

    const jsize their_len = env->GetArrayLength(their_msg_array);
    if (their_len <= 0) {
        return JNI_FALSE;
    }
    jbyte* their_bytes = env->GetByteArrayElements(their_msg_array, nullptr);
    if (their_bytes == nullptr) {
        return JNI_FALSE;
    }

    size_t key_len = 0;
    const int process_ok = SPAKE2_process_msg(
        ctx->spake2,
        ctx->key,
        &key_len,
        sizeof(ctx->key),
        reinterpret_cast<const uint8_t*>(their_bytes),
        static_cast<size_t>(their_len));
    env->ReleaseByteArrayElements(their_msg_array, their_bytes, JNI_ABORT);

    if (process_ok != 1 || key_len == 0) {
        OPENSSL_cleanse(ctx->key, sizeof(ctx->key));
        return JNI_FALSE;
    }
    ctx->key_len = key_len;

    uint8_t aes_key[kAes128KeySize] = {};
    const int hkdf_ok = HKDF(
        aes_key,
        sizeof(aes_key),
        EVP_sha256(),
        ctx->key,
        ctx->key_len,
        nullptr,
        0,
        kHkdfInfo,
        sizeof(kHkdfInfo) - 1);
    OPENSSL_cleanse(ctx->key, sizeof(ctx->key));
    ctx->key_len = 0;

    if (hkdf_ok != 1) {
        OPENSSL_cleanse(aes_key, sizeof(aes_key));
        return JNI_FALSE;
    }

    if (ctx->aead_ctx != nullptr) {
        EVP_AEAD_CTX_free(ctx->aead_ctx);
        ctx->aead_ctx = nullptr;
    }

    ctx->aead_ctx = EVP_AEAD_CTX_new(
        EVP_aead_aes_128_gcm(),
        aes_key,
        sizeof(aes_key),
        EVP_AEAD_DEFAULT_TAG_LENGTH);
    OPENSSL_cleanse(aes_key, sizeof(aes_key));
    return ctx->aead_ctx != nullptr ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeEncrypt(
    JNIEnv* env,
    jclass /* clazz */,
    jlong ptr,
    jbyteArray in_array) {
    auto* ctx = reinterpret_cast<PairingContextNative*>(ptr);
    if (ctx == nullptr || ctx->aead_ctx == nullptr || in_array == nullptr) {
        return nullptr;
    }

    const jsize in_len = env->GetArrayLength(in_array);
    if (in_len < 0) {
        return nullptr;
    }
    jbyte* in_bytes =
        in_len > 0 ? env->GetByteArrayElements(in_array, nullptr) : nullptr;
    if (in_len > 0 && in_bytes == nullptr) {
        return nullptr;
    }

    const size_t max_out_len =
        static_cast<size_t>(in_len) +
        EVP_AEAD_max_overhead(EVP_aead_aes_128_gcm());
    auto* out_buf = new (std::nothrow) uint8_t[max_out_len];
    if (out_buf == nullptr) {
        if (in_bytes != nullptr) {
            env->ReleaseByteArrayElements(in_array, in_bytes, JNI_ABORT);
        }
        return nullptr;
    }

    uint8_t nonce[kNonceSize] = {};
    EncodeLittleEndian64(ctx->enc_sequence, nonce);

    size_t out_len = 0;
    const int seal_ok = EVP_AEAD_CTX_seal(
        ctx->aead_ctx,
        out_buf,
        &out_len,
        max_out_len,
        nonce,
        sizeof(nonce),
        reinterpret_cast<const uint8_t*>(in_bytes),
        static_cast<size_t>(in_len),
        nullptr,
        0);

    if (in_bytes != nullptr) {
        env->ReleaseByteArrayElements(in_array, in_bytes, JNI_ABORT);
    }

    jbyteArray result = nullptr;
    if (seal_ok == 1) {
        ++ctx->enc_sequence;
        result = env->NewByteArray(static_cast<jsize>(out_len));
        if (result != nullptr) {
            env->SetByteArrayRegion(
                result,
                0,
                static_cast<jsize>(out_len),
                reinterpret_cast<const jbyte*>(out_buf));
        }
    }

    OPENSSL_cleanse(out_buf, max_out_len);
    delete[] out_buf;
    return result;
}

JNIEXPORT jbyteArray JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeDecrypt(
    JNIEnv* env,
    jclass /* clazz */,
    jlong ptr,
    jbyteArray in_array) {
    auto* ctx = reinterpret_cast<PairingContextNative*>(ptr);
    if (ctx == nullptr || ctx->aead_ctx == nullptr || in_array == nullptr) {
        return nullptr;
    }

    const jsize in_len = env->GetArrayLength(in_array);
    if (in_len <= 0) {
        return nullptr;
    }
    jbyte* in_bytes = env->GetByteArrayElements(in_array, nullptr);
    if (in_bytes == nullptr) {
        return nullptr;
    }

    auto* out_buf = new (std::nothrow) uint8_t[static_cast<size_t>(in_len)];
    if (out_buf == nullptr) {
        env->ReleaseByteArrayElements(in_array, in_bytes, JNI_ABORT);
        return nullptr;
    }

    uint8_t nonce[kNonceSize] = {};
    EncodeLittleEndian64(ctx->dec_sequence, nonce);

    size_t out_len = 0;
    const int open_ok = EVP_AEAD_CTX_open(
        ctx->aead_ctx,
        out_buf,
        &out_len,
        static_cast<size_t>(in_len),
        nonce,
        sizeof(nonce),
        reinterpret_cast<const uint8_t*>(in_bytes),
        static_cast<size_t>(in_len),
        nullptr,
        0);

    env->ReleaseByteArrayElements(in_array, in_bytes, JNI_ABORT);

    jbyteArray result = nullptr;
    if (open_ok == 1) {
        ++ctx->dec_sequence;
        result = env->NewByteArray(static_cast<jsize>(out_len));
        if (result != nullptr) {
            env->SetByteArrayRegion(
                result,
                0,
                static_cast<jsize>(out_len),
                reinterpret_cast<const jbyte*>(out_buf));
        }
    }

    OPENSSL_cleanse(out_buf, static_cast<size_t>(in_len));
    delete[] out_buf;
    return result;
}

JNIEXPORT void JNICALL
Java_com_dshpocket_adbpairing_AdbPairingContext_nativeDestroy(
    JNIEnv* /* env */,
    jclass /* clazz */,
    jlong ptr) {
    auto* ctx = reinterpret_cast<PairingContextNative*>(ptr);
    if (ctx == nullptr) {
        return;
    }
    if (ctx->spake2 != nullptr) {
        SPAKE2_CTX_free(ctx->spake2);
        ctx->spake2 = nullptr;
    }
    if (ctx->aead_ctx != nullptr) {
        EVP_AEAD_CTX_free(ctx->aead_ctx);
        ctx->aead_ctx = nullptr;
    }
    OPENSSL_cleanse(ctx, sizeof(*ctx));
    delete ctx;
}

}  // extern "C"
