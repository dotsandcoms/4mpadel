export const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
export function verifiedSender(value: string) {
  const sender = value.trim();
  const address = sender.includes("@") ? sender : "noreply@" + sender;
  if (!emailPattern.test(address) || /@(?:[^@]+\.)?resend\.dev$/i.test(address)) {
    throw new Error("A verified sender is required");
  }
  return `"4M Padel" <${address}>`;
}

export type EmailJobClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type Job<T> = { id: string; lease: string; details: T };

export async function deliverEmailJobs<T extends { email: string; summary: unknown }>(
  client: EmailJobClient, apiKey: string, sender: string,
  queue: string, keyPrefix: string, render: (details: T, sender: string) => unknown, send: typeof fetch = fetch,
) {
  if (!apiKey) throw new Error("Email delivery unavailable");
  verifiedSender(sender);
  async function call(action: string, data: Record<string, unknown> = {}) {
    const result = await client.rpc(queue, { p_action: action, p_data: data });
    if (result.error) throw new Error("Email delivery unavailable");
    return result.data;
  }
  const jobs = await call("claim");
  if (!Array.isArray(jobs)) throw new Error("Email batch unavailable");
  const totals = { accepted: 0, held: 0, pending: 0 };
  for (const job of jobs as Job<T>[]) {
    const claim = { id: job.id, lease: job.lease };
    try {
      const payload = JSON.stringify(render(job.details, sender));
      if (await call("prepare", { ...claim, email: job.details.email, summary: job.details.summary, payload }) !== true) {
        totals.held++;
        continue;
      }
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": keyPrefix + "/" + job.id,
        },
        body: payload,
        signal: AbortSignal.timeout(9000),
      });
      const id = response.ok && (await response.json()).id;
      if (typeof id !== "string" || !id) throw new Error("Delivery pending");
      if (await call("sent", { ...claim, providerId: id })) totals.accepted++;
      else totals.pending++;
    } catch {
      await call("retry", claim);
      totals.pending++;
    }
    // Leave room for other transactional emails on the same sender account.
    if (job !== jobs.at(-1)) await new Promise(resolve => setTimeout(resolve, 550));
  }
  return totals;
}
