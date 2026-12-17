import { type ResultDetails, resultSender, tournamentResultEmail } from "./template.ts";

type Client = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type Job = { id: string; lease: string; details: ResultDetails };

export async function deliverResults(client: Client, apiKey: string, sender: string, send: typeof fetch = fetch) {
  if (!apiKey) throw new Error("Email delivery unavailable");
  resultSender(sender);
  async function call(action: string, data: Record<string, unknown> = {}) {
    const result = await client.rpc("tournament_result_email_jobs", { p_action: action, p_data: data });
    if (result.error) throw new Error("Results delivery unavailable");
    return result.data;
  }
  const jobs = await call("claim");
  if (!Array.isArray(jobs)) throw new Error("Results batch unavailable");
  const totals = { accepted: 0, held: 0, pending: 0 };
  for (const job of jobs as Job[]) {
    const claim = { id: job.id, lease: job.lease };
    try {
      const payload = JSON.stringify(tournamentResultEmail(job.details, sender));
      if (await call("prepare", { ...claim, email: job.details.email, summary: job.details.summary, payload }) !== true) {
        totals.held++;
        continue;
      }
      const response = await send("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
          "Idempotency-Key": "tournament-finish/" + job.id,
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
