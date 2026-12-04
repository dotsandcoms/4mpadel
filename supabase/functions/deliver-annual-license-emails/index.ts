import { createClient } from "npm:@supabase/supabase-js@2.95.3";
import { deliverAnnualLicenseEmails } from "./delivery.ts";
import { licenseEmailSender } from "./template.ts";

Deno.serve(async (request) => {
  const secret = Deno.env.get("PUSH_WORKER_SECRET");
  if (!secret || request.headers.get("Authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  try {
    const projectUrl = Deno.env.get("SUPABASE_URL")!;
    const config = {
      apiKey: Deno.env.get("RESEND_API_KEY") || "",
      sender: Deno.env.get("RESEND_VERIFIED_SENDER") || "notifications.4mpadel.co.za",
      projectUrl,
    };
    if (new URL(request.url).searchParams.get("health") === "1") {
      if (!config.apiKey) throw new Error("Email delivery is not configured");
      licenseEmailSender(config.sender);
      return Response.json({ ready: true });
    }

    const client = createClient(projectUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    return Response.json(await deliverAnnualLicenseEmails(client, config));
  } catch {
    console.warn("Annual licence email delivery is pending; inspect the private delivery queue");
    return Response.json({ error: "Annual licence email delivery is pending" }, { status: 503 });
  }
});
