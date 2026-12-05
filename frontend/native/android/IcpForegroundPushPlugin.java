package com.igniteclubhq.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Bundle;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.RemoteMessage;
import java.util.LinkedHashSet;

/** ICP-only adapter into the existing system push presenter, not a new sender. */
@CapacitorPlugin(name = "IcpForegroundPush")
public class IcpForegroundPushPlugin extends Plugin {
    private final LinkedHashSet<String> presented = new LinkedHashSet<>();

    @PluginMethod
    public void registerPreviewKey(PluginCall call) {
        try {
            IcpNativePreviewKeys.Registration key = IcpNativePreviewKeys.bind(getContext(), call.getString("account"), call.getString("environment"));
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            if (manager.getNotificationChannel("default") == null) {
                NotificationChannel channel = new NotificationChannel("default", "Default", NotificationManager.IMPORTANCE_HIGH);
                channel.enableVibration(true);
                manager.createNotificationChannel(channel);
            }
            com.getcapacitor.JSObject result = new com.getcapacitor.JSObject();
            result.put("p256dh", key.publicKey());
            result.put("auth", key.auth());
            call.resolve(result);
        } catch (Exception error) { call.reject("Private preview key unavailable"); }
    }

    @PluginMethod
    public void retirePreviewKey(PluginCall call) {
        String account = call.getString("account");
        if (account == null) { call.reject("Missing account"); return; }
        try { IcpNativePreviewKeys.clear(getContext(), account); call.resolve(); }
        catch (Exception error) { call.reject("Private preview key retirement failed"); }
    }

    @PluginMethod
    public void present(PluginCall call) {
        String backend = call.getString("backend");
        String recipient = call.getString("recipient");
        String account = call.getString("account");
        String id = call.getString("id");
        String kind = call.getString("kind", "");
        if (!"icp-dev".equals(backend) || account == null || !account.equals(recipient) ||
            id == null || id.isEmpty() || id.length() > 256) {
            call.reject("Invalid ICP notification");
            return;
        }
        getActivity().runOnUiThread(() -> {
            // Background FCM already presents the original notification.
            if (!getActivity().hasWindowFocus()) { call.resolve(); return; }
            String key = account + ":" + id;
            if (presented.contains(key)) { call.resolve(); return; }
            PushNotificationsPlugin presenter = PushNotificationsPlugin.getPushNotificationsInstance();
            if (presenter == null) { call.reject("System push presenter unavailable"); return; }
            Bundle payload = new Bundle();
            payload.putString("google.message_id", id);
            payload.putString("gcm.n.e", "1");
            // System notifications use safe labels only. The signed-in WebView
            // resolves private message previews and player names on the device.
            switch (kind) {
                case "pitch_board_substitution":
                    payload.putString("gcm.n.title", "Sub due");
                    payload.putString("gcm.n.body", "A planned substitution is due.");
                    break;
                case "pitch_board_half_time":
                    payload.putString("gcm.n.title", "Half-time");
                    payload.putString("gcm.n.body", "The match has reached half-time.");
                    break;
                case "pitch_board_full_time":
                    payload.putString("gcm.n.title", "Full-time");
                    payload.putString("gcm.n.body", "The match has finished.");
                    break;
                case "message_chat":
                case "message_reply":
                case "message_mention":
                    payload.putString("gcm.n.title", "New message");
                    payload.putString("gcm.n.body", "Open Ignite to read it.");
                    break;
                default:
                    payload.putString("gcm.n.title", "Ignite Club HQ");
                    payload.putString("gcm.n.body", "You have a new update.");
            }
            payload.putString("gcm.n.android_channel_id", "default");
            payload.putString("gcm.n.tag", id);
            payload.putString("ignite_backend", backend);
            payload.putString("recipient", recipient);
            payload.putString("notification_id", id);
            payload.putString("url", call.getString("url", "/notifications"));
            presented.add(key);
            if (presented.size() > 100) presented.remove(presented.iterator().next());
            presenter.fireNotification(new RemoteMessage(payload));
            call.resolve();
        });
    }
}
