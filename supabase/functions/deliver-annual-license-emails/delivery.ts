import {
  annualLicenseEmail,
  type LicenseEmailDetails,
  type LicenseEmailPayload,
  licenseEmailSender,
} from "./template.ts";

type Config = { apiKey: string; sender: string; projectUrl: string };
type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};
type Job = {
  licenseId: string;
  leaseId: string;
  details: LicenseEmailDetails;
  logoUrl: string | null;
  payload: LicenseEmailPayload | null;
};

export async function deliverAnnualLicenseEmails(client: RpcClient, config: Config, send: typeof fetch = fetch) {
  if (!config.apiKey) throw new Error("Email delivery is not configured");
  licenseEmailSender(config.sender);

  async function call(action: string, data: Record<string, unknown> = {}) {
    const result = await client.rpc("annual_license_email_jobs", { p_action: action, p_data: data });
    if (result.error) throw new Error("Annual licence email state unavailable");
    return result.data;
  }

  const batch = await call("claim");
  if (!Array.isArray(batch)) throw new Error("Annual licence email batch unavailable");

  async function deliver(job: Job) {
    const claim = { licenseId: job.licenseId, leaseId: job.leaseId };
    let reason = "delivery";
    try {
      const draft = job.payload ?? annualLicenseEmail(job.details, config.sender, job.logoUrl, config.projectUrl);
      const payload = await call("prepare", { ...claim, details: job.details, payload: draft }) as
        | LicenseEmailPayload
        | null;
      if (!payload) return "held";
      if (
        !Array.isArray(payload.to) || payload.to.length !== 1 || payload.to[0] !== job.details.email ||
        "cc" in payload || "bcc" in payload
      ) throw new Error("Invalid licence email recipient");

      reason = "provider";
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `annual-license/${job.licenseId}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Email provider did not confirm acceptance");
      const { id } = await response.json();
      if (typeof id !== "string" || !id) throw new Error("Email provider did not confirm acceptance");

      reason = "delivery";
      if (!await call("sent", { ...claim, providerId: id })) return "pending";
      return "accepted";
    } catch {
      await call("retry", { ...claim, reason });
      return "pending";
    }
  }

  const result = { accepted: 0, pending: 0, held: 0 };
  for (let offset = 0; offset < batch.length; offset += 2) {
    const statuses = await Promise.all(batch.slice(offset, offset + 2).map(deliver));
    for (const status of statuses) result[status]++;
  }
  return result;
}
