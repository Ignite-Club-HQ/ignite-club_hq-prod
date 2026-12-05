package com.igniteclubhq.app;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.regex.Pattern;

/** ICP-only adapter into the existing system push presenter, not a new sender. */
@CapacitorPlugin(name = "IcpForegroundPush")
public class IcpForegroundPushPlugin extends Plugin {
    private static final String SUB_TITLE = "Sub due";
    private static final String PRIVATE_PREVIEW = "ignite.icp.substitutionPreview";
    private static final long PREVIEW_WINDOW_MS = 5 * 60_000;
    private static final Pattern SUB_WINDOW = Pattern.compile("(?:^|-)pitch-sub-[a-f0-9-]{36}-[12]-\\d{1,5}$");
    private final LinkedHashSet<String> presented = new LinkedHashSet<>();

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
                    payload.putString("gcm.n.title", SUB_TITLE);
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

    private boolean isSubstitution(StatusBarNotification alert, String account) {
        String tag = alert.getTag();
        String recipient = "-" + account;
        return account != null && !account.isEmpty() && tag != null && tag.length() <= 256 &&
            tag.endsWith(recipient) &&
            SUB_WINDOW.matcher(tag.substring(0, tag.length() - recipient.length())).find() &&
            SUB_TITLE.equals(String.valueOf(alert.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE)));
    }

    private boolean canPreview(StatusBarNotification alert, String account) {
        return isSubstitution(alert, account) &&
            System.currentTimeMillis() - alert.getPostTime() <= PREVIEW_WINDOW_MS &&
            !alert.getNotification().extras.getBoolean(PRIVATE_PREVIEW);
    }

    @PluginMethod
    public void listPendingSubstitutions(PluginCall call) {
        String account = call.getString("account");
        NotificationManager manager = getContext().getSystemService(NotificationManager.class);
        StatusBarNotification[] alerts = manager.getActiveNotifications();
        Arrays.sort(alerts, Comparator.comparingLong(StatusBarNotification::getPostTime).reversed());
        JSArray ids = new JSArray();
        for (StatusBarNotification alert : alerts) {
            if (canPreview(alert, account)) ids.put(alert.getTag());
            if (ids.length() == 4) break;
        }
        call.resolve(new JSObject().put("ids", ids));
    }

    @PluginMethod
    public void updateSubstitutionPreview(PluginCall call) {
        String account = call.getString("account");
        String id = call.getString("id");
        String description = call.getString("description");
        if (id == null || description == null || description.isEmpty() || description.length() > 800) {
            call.reject("Invalid substitution preview");
            return;
        }
        getActivity().runOnUiThread(() -> {
            KeyguardManager lock = getContext().getSystemService(KeyguardManager.class);
            if (lock.isKeyguardLocked()) { call.resolve(); return; }
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            for (StatusBarNotification alert : manager.getActiveNotifications()) {
                if (!id.equals(alert.getTag()) || !canPreview(alert, account)) continue;
                Notification original = alert.getNotification();
                Notification redacted = original.clone();
                Bundle extras = new Bundle();
                extras.putBoolean(PRIVATE_PREVIEW, true);
                // Retain the original tag, ID and tap action. Android can use
                // the original alert when the device hides sensitive content.
                Notification preview = Notification.Builder.recoverBuilder(getContext(), original)
                    .setOnlyAlertOnce(true)
                    .setVisibility(Notification.VISIBILITY_PRIVATE)
                    .setPublicVersion(redacted)
                    .addExtras(extras)
                    .setContentText(description)
                    .setStyle(new Notification.BigTextStyle().bigText(description))
                    .build();
                manager.notify(alert.getTag(), alert.getId(), preview);
                break;
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void clearSubstitutionPreviews(PluginCall call) {
        String account = call.getString("account");
        getActivity().runOnUiThread(() -> {
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            for (StatusBarNotification alert : manager.getActiveNotifications()) {
                Notification preview = alert.getNotification();
                if (isSubstitution(alert, account) && preview.extras.getBoolean(PRIVATE_PREVIEW) && preview.publicVersion != null) {
                    Notification redacted = Notification.Builder.recoverBuilder(getContext(), preview.publicVersion)
                        .setOnlyAlertOnce(true)
                        .build();
                    manager.notify(alert.getTag(), alert.getId(), redacted);
                }
            }
            call.resolve();
        });
    }
}
