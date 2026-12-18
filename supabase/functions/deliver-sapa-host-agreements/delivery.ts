import { deliverEmailJobs, type EmailJobClient } from "../_shared/email-jobs.ts";
import { hostAgreementEmail } from "./template.ts";

export function deliverHostAgreements(client: EmailJobClient, apiKey: string, sender: string, send: typeof fetch = fetch) {
  return deliverEmailJobs(client, apiKey, sender, "sapa_host_email_jobs", "sapa-host", hostAgreementEmail, send);
}
