package com.igniteclubhq.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.app.NotificationManager;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONArray;

/** Installation-bound RFC 8291 recipient key. It never opens chat history. */
final class IcpNativePreviewKeys {
    private static final String EC = "ignite.icp.push.preview.ec";
    private static final String STORAGE = "ignite.icp.push.preview.storage";
    private static final int FLAGS = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;

    record Registration(String publicKey, String auth) {}

    private static SharedPreferences saved(Context context) {
        return context.getSharedPreferences(STORAGE, Context.MODE_PRIVATE);
    }

    private static KeyStore store() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    static synchronized Registration bind(Context context, String account, String environment) throws Exception {
        if (Build.VERSION.SDK_INT < 31 || account == null || !account.matches("[a-z0-9-]{1,80}") ||
            !("dev".equals(environment) || "prod".equals(environment))) {
            throw new IllegalArgumentException("Private previews unavailable");
        }
        KeyStore keys = store();
        SharedPreferences saved = saved(context);
        if (!isCurrent(context, account, environment) || !keys.containsAlias(EC) || !keys.containsAlias(STORAGE)) {
            clear(context, null);
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(EC, KeyProperties.PURPOSE_AGREE_KEY)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).build());
            generator.generateKeyPair();
            KeyGenerator storage = KeyGenerator.getInstance("AES", "AndroidKeyStore");
            storage.init(new KeyGenParameterSpec.Builder(STORAGE, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            byte[] auth = new byte[16];
            new SecureRandom().nextBytes(auth);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, storage.generateKey());
            byte[] sealed = cipher.doFinal(auth);
            Arrays.fill(auth, (byte) 0);
            if (!saved.edit().putString("account", account).putString("environment", environment).putString("auth", b64(sealed))
                .putString("nonce", b64(cipher.getIV())).commit()) throw new IllegalStateException("Key storage unavailable");
            keys = store();
        }
        byte[] auth = secret(saved, keys);
        try {
            return new Registration(b64(point((ECPublicKey) keys.getCertificate(EC).getPublicKey())), "native-preview-v2:" + b64(auth));
        } finally { Arrays.fill(auth, (byte) 0); }
    }

    static synchronized void clear(Context context, String account) throws Exception {
        SharedPreferences saved = saved(context);
        if (account != null && !account.equals(saved.getString("account", ""))) return;
        saved.edit().clear().commit();
        KeyStore keys = store();
        keys.deleteEntry(EC);
        keys.deleteEntry(STORAGE);
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (var alert : manager.getActiveNotifications()) {
            String owner = alert.getNotification().extras.getString(IcpNativePreviewService.PREVIEW_ACCOUNT);
            if (owner != null && (account == null || account.equals(owner))) manager.cancel(alert.getTag(), alert.getId());
        }
    }

    static synchronized boolean isCurrent(Context context, String account, String environment) {
        SharedPreferences saved = saved(context);
        return account != null && environment != null && account.equals(saved.getString("account", "")) &&
            environment.equals(saved.getString("environment", ""));
    }

    static synchronized String open(Context context, String account, String environment, String scope, String binding, String payload) throws Exception {
        if (!isCurrent(context, account, environment) || !payload.matches("[A-Za-z0-9_-]{136,1600}")) return null;
        ByteBuffer envelope = ByteBuffer.wrap(Base64.decode(payload, FLAGS));
        byte[] salt = new byte[16];
        envelope.get(salt);
        if (envelope.getInt() != 4096 || envelope.get() != 65 || envelope.remaining() <= 81) return null;
        byte[] sender = new byte[65];
        envelope.get(sender);
        if (sender[0] != 4) return null;
        byte[] ciphertext = new byte[envelope.remaining()];
        envelope.get(ciphertext);
        KeyStore keys = store();
        ECPublicKey receiver = (ECPublicKey) keys.getCertificate(EC).getPublicKey();
        ECPoint point = new ECPoint(new BigInteger(1, Arrays.copyOfRange(sender, 1, 33)),
            new BigInteger(1, Arrays.copyOfRange(sender, 33, 65)));
        KeyAgreement ecdh = KeyAgreement.getInstance("ECDH", "AndroidKeyStore");
        ecdh.init(keys.getKey(EC, null));
        ecdh.doPhase(KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(point, receiver.getParams())), true);
        byte[] auth = secret(saved(context), keys);
        byte[] shared = ecdh.generateSecret();
        byte[] ikm = hkdf(shared, auth, join(bytes("WebPush: info\0"), point(receiver), sender), 32);
        Arrays.fill(auth, (byte) 0);
        Arrays.fill(shared, (byte) 0);
        byte[] key = hkdf(ikm, salt, bytes("Content-Encoding: aes128gcm\0"), 16);
        byte[] nonce = hkdf(ikm, salt, bytes("Content-Encoding: nonce\0"), 12);
        Arrays.fill(ikm, (byte) 0);
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        Arrays.fill(key, (byte) 0);
        byte[] clear = aes.doFinal(ciphertext);
        try {
            if (clear.length < 2 || clear[clear.length - 1] != 2) return null;
            JSONArray claims = new JSONArray(new String(clear, 0, clear.length - 1, StandardCharsets.UTF_8));
            long now = System.currentTimeMillis();
            if (claims.length() != 5 || !account.equals(claims.getString(0)) || !scope.equals(claims.getString(1)) ||
                !binding.equals(claims.getString(2)) || claims.getLong(4) < now || claims.getLong(4) > now + 360_000) return null;
            String preview = claims.getString(3);
            return preview.length() > 0 && preview.length() <= 280 ? preview : null;
        } finally { Arrays.fill(clear, (byte) 0); }
    }

    private static byte[] secret(SharedPreferences saved, KeyStore keys) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, keys.getKey(STORAGE, null),
            new GCMParameterSpec(128, Base64.decode(saved.getString("nonce", ""), FLAGS)));
        return cipher.doFinal(Base64.decode(saved.getString("auth", ""), FLAGS));
    }

    private static byte[] point(ECPublicKey key) {
        byte[] result = new byte[65];
        result[0] = 4;
        coordinate(result, 1, key.getW().getAffineX());
        coordinate(result, 33, key.getW().getAffineY());
        return result;
    }

    private static void coordinate(byte[] result, int offset, BigInteger value) {
        byte[] bytes = value.toByteArray();
        int length = Math.min(bytes.length, 32);
        System.arraycopy(bytes, bytes.length - length, result, offset + 32 - length, length);
    }

    private static byte[] hkdf(byte[] source, byte[] salt, byte[] info, int size) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] key = mac.doFinal(source);
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        Arrays.fill(key, (byte) 0);
        return Arrays.copyOf(mac.doFinal(join(info, new byte[]{1})), size);
    }

    private static byte[] bytes(String value) { return value.getBytes(StandardCharsets.UTF_8); }
    private static String b64(byte[] value) { return Base64.encodeToString(value, FLAGS); }
    private static byte[] join(byte[]... parts) {
        ByteBuffer target = ByteBuffer.allocate(Arrays.stream(parts).mapToInt(value -> value.length).sum());
        for (byte[] part : parts) target.put(part);
        return target.array();
    }
}
