import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { verifiedSender } from "../_shared/email-jobs.ts";
import { deliverHostAgreements } from "./delivery.ts";

Deno.serve(async request => {
  const secret = Deno.env.get("PUSH_WORKER_SECRET");
  if (!secret || request.headers.get("Authorization") !== "Bearer " + secret) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const apiKey = Deno.env.get("RESEND_API_KEY") || "";
    const sender = Deno.env.get("RESEND_VERIFIED_SENDER") || "notifications.4mpadel.co.za";
    if (!apiKey) throw new Error("Missing email configuration");
    verifiedSender(sender);
    if (new URL(request.url).searchParams.get("health") === "1") return Response.json({ ready: true });
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    return Response.json(await deliverHostAgreements(db, apiKey, sender));
  } catch {
    return Response.json({ error: "Host agreement delivery pending" }, { status: 503 });
  }
});
