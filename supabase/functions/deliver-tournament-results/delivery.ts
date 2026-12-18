import { deliverEmailJobs, type EmailJobClient } from "../_shared/email-jobs.ts";
import { tournamentResultEmail } from "./template.ts";

export function deliverResults(client: EmailJobClient, apiKey: string, sender: string, send: typeof fetch = fetch) {
  return deliverEmailJobs(client, apiKey, sender, "tournament_result_email_jobs", "tournament-finish", tournamentResultEmail, send);
}
