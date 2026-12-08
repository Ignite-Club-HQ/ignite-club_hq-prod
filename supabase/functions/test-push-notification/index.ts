import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { outboundBlockedResponse } from "../_shared/outboundGuard.ts";
import { mockSubstitutionTestBody, mockSubstitutionTestKind, mockSubstitutionTestTitle } from "../_shared/mockSubstitutionTest.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Declare EdgeRuntime for background tasks
declare const EdgeRuntime: {
  waitUntil: (promise: Promise<unknown>) => void;
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const __outboundBlocked = outboundBlockedResponse("test-push-notification");
  if (__outboundBlocked) return __outboundBlocked;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    const { delay, userId: targetUserId, email, mockSubstitution } = await req.json().catch(() => ({}));

    if (mockSubstitution !== undefined) {
      const reply = (data: object, status = 200) => new Response(JSON.stringify(data), {
        status, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
      const body = mockSubstitutionTestBody(mockSubstitution);
      if (!body || targetUserId !== undefined || email !== undefined) return reply({ error: "Choose two different mock players for your own test." }, 400);
      const authorization = req.headers.get("Authorization");
      if (!authorization) return reply({ error: "Sign in to send a test." }, 401);
      const caller = createClient(supabaseUrl, supabaseAnonKey, { global: { headers: { Authorization: authorization } } });
      const { data: { user }, error: authError } = await caller.auth.getUser();
      if (authError || !user) return reply({ error: "Sign in to send a test." }, 401);

      const service = createClient(supabaseUrl, supabaseServiceKey);
      const dedupeKey = `${mockSubstitutionTestKind}:${user.id}:${Math.floor(Date.now() / 60_000)}`;
      const { data: row, error: writeError } = await service.from("notifications").insert({
        user_id: user.id, type: mockSubstitutionTestKind, message: `${mockSubstitutionTestTitle}: ${body}`,
        is_read: false, skip_push: true, dedupe_key: dedupeKey,
      }).select("id").single();
      if (writeError?.code === "23505") return reply({ error: "A mock test was just sent. Try again in a minute." }, 429);
      if (writeError || !row) return reply({ error: "The mock test couldn't be added to your inbox." }, 500);

      const { data: push, error: pushError } = await service.functions.invoke("send-push-notification", {
        body: {
          userId: user.id, title: mockSubstitutionTestTitle, body, url: "/notifications",
          notificationType: mockSubstitutionTestKind, notificationId: row.id,
        },
      });
      return reply({ notificationId: row.id, pushSent: !pushError && Number(push?.sent) > 0 });
    }

    let userId: string | null = null;

    // If targetUserId or email provided (admin test mode), use that directly
    if (targetUserId || email) {
      const adminClient = createClient(supabaseUrl, supabaseServiceKey);
      
      if (email) {
        // Look up user by email
        const { data: profile } = await adminClient
          .from("profiles")
          .select("id")
          .eq("email", email)
          .maybeSingle();
        
        if (!profile) {
          return new Response(
            JSON.stringify({ error: `No user found with email: ${email}` }),
            { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        userId = profile.id;
      } else {
        userId = targetUserId;
      }
      
      console.log(`[test-push] Admin test mode - sending to user: ${userId}`);
    } else {
      // Normal authenticated mode
      const authHeader = req.headers.get("Authorization");
      if (!authHeader) {
        return new Response(
          JSON.stringify({ error: "Authentication required. Pass userId or email for admin test." }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const supabase = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
      });

      const { data: { user }, error: userError } = await supabase.auth.getUser();
      if (userError || !user) {
        return new Response(
          JSON.stringify({ error: "Authentication required" }),
          { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      userId = user.id;
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceKey);

    // Check if user has push subscriptions
    const { data: subs, error: subsError } = await adminClient
      .from("push_subscriptions")
      .select("id, endpoint")
      .eq("user_id", userId);

    if (subsError) {
      console.error("Failed to check subscriptions:", subsError);
    }

    console.log(`[test-push] User ${userId} has ${subs?.length || 0} push subscriptions`);

    // If delay requested, run in background and return immediately
    if (delay && delay > 0) {
      const delayMs = Math.min(delay * 1000, 60000); // Max 60 seconds
      console.log(`[test-push] Scheduling notification in ${delay} seconds (background task)`);
      
      // Background task that runs after response is sent
      const backgroundTask = async () => {
        try {
          console.log(`[test-push] Background: waiting ${delay} seconds...`);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          console.log(`[test-push] Background: delay complete, sending now`);
          
          // Create notification with unique timestamp message
          const testId = Date.now();
          const { data: notification, error: notificationError } = await adminClient
            .from("notifications")
            .insert({
              user_id: userId,
              type: "test",
              message: `🔔 Test notification (delayed ${delay}s) - ID: ${testId}`,
              is_read: false,
            })
            .select()
            .single();

          if (notificationError) {
            console.error("[test-push] Background: Failed to create notification:", notificationError);
            return;
          }

          // Send push with unique tag to prevent OS collapsing
          const { error: invokeError } = await adminClient.functions.invoke(
            "send-push-notification",
            {
              body: {
                userId: userId,
                title: `Test (${delay}s delay)`,
                body: `🔔 Push arrived! Delayed by ${delay} seconds. ID: ${testId}`,
                url: "/notifications",
                notificationId: notification.id,
                tag: `test-${testId}-${delay}s`,
              },
            }
          );

          if (invokeError) {
            console.error("[test-push] Background: Failed to send push:", invokeError);
          } else {
            console.log("[test-push] Background: Push sent successfully!");
          }
        } catch (err) {
          console.error("[test-push] Background task error:", err);
        }
      };

      // Schedule background task and return immediately
      EdgeRuntime.waitUntil(backgroundTask());
      
      return new Response(
        JSON.stringify({
          success: true,
          message: `Test notification scheduled in ${delay} seconds`,
          subscriptionsFound: subs?.length || 0,
          delayed: true,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // No delay - send immediately
    const { data: notification, error: notificationError } = await adminClient
      .from("notifications")
      .insert({
        user_id: userId,
        type: "test",
        message: "🔔 This is a test push notification from Ignite Club HQ!",
        is_read: false,
      })
      .select()
      .single();

    if (notificationError) {
      console.error("Failed to create notification:", notificationError);
      return new Response(
        JSON.stringify({ error: "An error occurred. Please try again." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { error: invokeError } = await adminClient.functions.invoke(
      "send-push-notification",
      {
        body: {
          userId: userId,
          title: "Test Notification",
          body: "🔔 This is a test push notification from Ignite Club HQ!",
          url: "/notifications",
          notificationId: notification.id,
          tag: `test-${notification.id}`,
        },
      }
    );

    if (invokeError) {
      console.error("Failed to send push notification:", invokeError);
      return new Response(
        JSON.stringify({ error: "An error occurred. Please try again." }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: "Test notification sent",
        notificationId: notification.id,
        subscriptionsFound: subs?.length || 0,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );

  } catch (error) {
    console.error("Error in test-push-notification:", error);
    return new Response(
      JSON.stringify({ error: "An error occurred. Please try again." }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
