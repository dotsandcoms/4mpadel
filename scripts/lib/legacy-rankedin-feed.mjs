import { fileURLToPath } from 'node:url';

function stopInFourmOnlyMode() {
    if (process.env.FOURM_ONLY_RANKEDIN_FEEDS?.toLowerCase() === 'true') {
        console.log('Legacy RankedIn ranking and player feeds are disabled in 4M-only mode.');
        process.exit(0);
    }
}

export async function prepareLegacyRankedinFeed() {
    // A runner with the switch enabled needs no dependencies or credentials.
    stopInFourmOnlyMode();
    const { config } = await import('dotenv');
    config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
    stopInFourmOnlyMode();
}
