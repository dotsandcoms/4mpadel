import type { PreparedStagingPushDevice, StagingPushEvidence } from './staging-device-push';
import type { StagingDevicePushScope } from './staging-device-push-scope';

export type { PreparedStagingPushDevice, StagingPushEvidence };
export async function readStagingPushEvidence(_scope: StagingDevicePushScope): Promise<StagingPushEvidence> { return {}; }
export function watchStagingPushEvidence(_onChange: () => void) { return () => {}; }
export async function prepareStagingPushDevice(): Promise<PreparedStagingPushDevice> {
  throw new Error('Staging push rehearsal requires the isolated iPhone build.');
}
