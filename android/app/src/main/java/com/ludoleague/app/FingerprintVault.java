package com.ludoleague.app;

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Fingerprint login. The server gives this phone a random device token; here it is encrypted with an
 * Android Keystore key that can only be used right after a successful fingerprint. Nothing readable is stored.
 */
final class FingerprintVault {
    interface Result { void done(boolean ok, String payload); }

    private static final String ALIAS = "ll_bio_key";
    private static final String P_CT = "bio_ct";
    private static final String P_IV = "bio_iv";
    private static final String P_NAME = "bio_name";
    private static final String P_LOCK = "app_lock";
    private static final int STRONG = BiometricManager.Authenticators.BIOMETRIC_STRONG;

    private final FragmentActivity act;
    private final SharedPreferences prefs;

    FingerprintVault(FragmentActivity act, SharedPreferences prefs) {
        this.act = act;
        this.prefs = prefs;
    }

    boolean available() {
        return BiometricManager.from(act).canAuthenticate(STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    boolean enabled() { return prefs.contains(P_CT) && prefs.contains(P_IV); }

    String name() { return prefs.getString(P_NAME, ""); }

    boolean lockEnabled() { return prefs.getBoolean(P_LOCK, false) && available(); }

    /** Plain fingerprint check (no secret involved) — used to unlock the app and to change the lock setting. */
    void authenticate(String subtitle, Result cb) {
        if (!available()) { cb.done(false, "Set up a fingerprint in your phone's settings first"); return; }
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Ludo League")
                .setSubtitle(subtitle)
                .setNegativeButtonText("Cancel")
                .setAllowedAuthenticators(STRONG)
                .build();
        new BiometricPrompt(act, ContextCompat.getMainExecutor(act), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult r) { cb.done(true, "ok"); }

            @Override
            public void onAuthenticationError(int code, @NonNull CharSequence msg) { cb.done(false, "Cancelled"); }
        }).authenticate(info);
    }

    /** Turn the app lock on/off; both directions need a fingerprint so nobody else can change it. */
    void setLock(boolean on, Result cb) {
        authenticate(on ? "Touch the sensor to lock the app with your fingerprint" : "Touch the sensor to turn off the app lock", (ok, payload) -> {
            if (ok) prefs.edit().putBoolean(P_LOCK, on).apply();
            cb.done(ok, payload);
        });
    }

    void disable() {
        prefs.edit().remove(P_CT).remove(P_IV).remove(P_NAME).apply(); // (the app lock setting is separate)
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            ks.deleteEntry(ALIAS);
        } catch (Exception ignored) { /* nothing to delete */ }
    }

    private SecretKey newKey() throws Exception {
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true)
                .build());
        return kg.generateKey();
    }

    private SecretKey existingKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        return (SecretKey) ks.getKey(ALIAS, null);
    }

    private void prompt(Cipher cipher, String title, Result cb, CipherDone onOk) {
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Ludo League")
                .setSubtitle(title)
                .setNegativeButtonText("Use password")
                .setAllowedAuthenticators(STRONG)
                .build();
        BiometricPrompt bp = new BiometricPrompt(act, ContextCompat.getMainExecutor(act), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult r) {
                try {
                    Cipher c = r.getCryptoObject() != null ? r.getCryptoObject().getCipher() : null;
                    if (c == null) { cb.done(false, "Fingerprint check failed"); return; }
                    onOk.run(c);
                } catch (Exception e) {
                    cb.done(false, "Fingerprint check failed");
                }
            }

            @Override
            public void onAuthenticationError(int code, @NonNull CharSequence msg) {
                cb.done(false, "Cancelled");
            }
        });
        bp.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
    }

    private interface CipherDone { void run(Cipher c) throws Exception; }

    /** Lock `token` behind the fingerprint (called right after the server issued it). */
    void enroll(String token, String name, Result cb) {
        try {
            if (!available()) { cb.done(false, "Set up a fingerprint in your phone's settings first"); return; }
            disable(); // fresh key each time
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, newKey());
            prompt(cipher, "Touch the sensor to turn on fingerprint login", cb, c -> {
                byte[] ct = c.doFinal(token.getBytes(StandardCharsets.UTF_8));
                prefs.edit()
                        .putString(P_CT, Base64.encodeToString(ct, Base64.NO_WRAP))
                        .putString(P_IV, Base64.encodeToString(c.getIV(), Base64.NO_WRAP))
                        .putString(P_NAME, name == null ? "" : name)
                        .apply();
                cb.done(true, "ok");
            });
        } catch (Exception e) {
            disable();
            cb.done(false, "Fingerprint login is not available on this phone");
        }
    }

    /** Ask for the fingerprint and hand back the device token. */
    void login(Result cb) {
        if (!enabled()) { cb.done(false, "Fingerprint login is not turned on"); return; }
        try {
            byte[] iv = Base64.decode(prefs.getString(P_IV, ""), Base64.NO_WRAP);
            byte[] ct = Base64.decode(prefs.getString(P_CT, ""), Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, existingKey(), new GCMParameterSpec(128, iv));
            prompt(cipher, "Touch the sensor to log in", cb, c ->
                    cb.done(true, new String(c.doFinal(ct), StandardCharsets.UTF_8)));
        } catch (KeyPermanentlyInvalidatedException e) {
            disable(); // fingerprints on the phone changed: must log in with the password and enable again
            cb.done(false, "Your phone's fingerprints changed. Log in with your password and turn fingerprint login on again.");
        } catch (Exception e) {
            disable();
            cb.done(false, "Fingerprint login needs to be turned on again");
        }
    }
}
