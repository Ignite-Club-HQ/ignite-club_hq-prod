package com.igniteclubhq.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import androidx.annotation.NonNull;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import io.capawesome.capacitorjs.plugins.firebase.messaging.FirebaseMessagingPlugin;
import java.util.Map;

/** Native FCM callback for private ICP previews, including a stopped WebView. */
public final class IcpNativePreviewService extends MessagingService {
    static final String PREVIEW_ACCOUNT = "ignite.icp.preview.account";

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"icp-dev".equals(data.get("ignite_backend")) || !data.containsKey("preview_cipher") ||
            message.getNotification() != null) {
            super.onMessageReceived(message);
            return;
        }
        if (Build.VERSION.SDK_INT < 31) return;
        String account = data.get("recipient");
        String id = data.get("notification_id");
        String scope = data.get("preview_scope");
        String environment = data.get("preview_environment");
        String binding = data.get("preview_binding");
        String kind = data.get("kind");
        String route = data.get("url");
        boolean pitchSub = "pitch_board_substitution".equals(kind);
        String title = switch (kind == null ? "" : kind) {
            case "pitch_board_substitution" -> "Sub due";
            case "message_chat" -> "New message";
            case "message_reply" -> "New reply";
            case "message_mention" -> "You were mentioned";
            default -> null;
        };
        if (title == null || id == null || id.length() > 256 || scope == null || scope.length() > 200 ||
            binding == null || binding.length() > 128 || route == null || route.length() > 512) return;
        if (pitchSub ? !(route.startsWith("/teams/") || route.startsWith("/events/") ||
            "/notifications".equals(route)) : !route.startsWith("/messages")) return;
        if (pitchSub && !id.equals(binding + "-" + account)) return;

        Bundle routing = new Bundle();
        routing.putString("ignite_backend", "icp-dev");
        routing.putString("recipient", account);
        routing.putString("notification_id", id);
        routing.putString("google.message_id", id);
        routing.putString("kind", kind);
        routing.putString("url", route);

        synchronized (IcpNativePreviewKeys.class) {
            if (!IcpNativePreviewKeys.isCurrent(this, account, environment) || !id.endsWith("-" + account)) return;
            String preview = null;
            try { preview = IcpNativePreviewKeys.open(this, account, environment, scope, binding, data.get("preview_cipher")); }
            catch (Exception error) { /* The generic alert still arrives. */ }
            Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
            if (launch == null) return;
            launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            launch.setIdentifier(id);
            launch.putExtras(routing);
            PendingIntent tap = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            String summary = pitchSub ? "A planned substitution is due" : "Open Ignite to read it.";
            Notification.Builder builder = new Notification.Builder(this, "default")
                .setSmallIcon(getApplicationInfo().icon).setContentTitle(title).setContentIntent(tap)
                .setContentText(summary).setAutoCancel(true).setOnlyAlertOnce(true);
            Notification redacted = builder.build().clone();
            if (preview != null) builder.setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(redacted)
                .setContentText(preview).setStyle(new Notification.BigTextStyle().bigText(preview));
            Bundle marker = new Bundle();
            marker.putString(PREVIEW_ACCOUNT, account);
            builder.addExtras(marker);
            try { getSystemService(NotificationManager.class).notify(id, 0, builder.build()); }
            catch (SecurityException denied) { return; }
        }
        // A foreground WebView also receives the normal, content-free routing event.
        routing.putString("native_preview_presented", "1");
        super.onMessageReceived(new RemoteMessage(routing));
    }

    @Override
    public void onNewToken(@NonNull String token) {
        super.onNewToken(token);
        FirebaseMessagingPlugin.onNewToken(token);
    }
}
