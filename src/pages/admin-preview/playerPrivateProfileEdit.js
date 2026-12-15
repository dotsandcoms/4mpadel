import { privateProfileChanged, privateProfileForm } from '../../utils/adminPlayerProfile.admin.js';
import {
  birthDateError, getProfileDetails, playtomicDetailsError, playtomicDetailsPayload, PROOF_BUCKET, saveProfileDetails,
} from '../../utils/profileDetails.js';
import { verifyPlayerEditAccess } from './playerProfileAccess.js';

function requireSelectedPlayer(playerId, context) {
  if (!context?.isCurrent?.() || context.scopeId !== 'all' || !/^[1-9]\d*$/.test(String(playerId))
    || String(playerId) !== String(context.playerId)) {
    throw new Error('Open the selected player again from All 4M Padel.');
  }
}

function belongsToPlayer(details, playerId) {
  return details && typeof details === 'object' && String(details.player_id) === String(playerId);
}

export async function loadEditablePrivateDetails(client, playerId, context) {
  requireSelectedPlayer(playerId, context);
  await verifyPlayerEditAccess(client, context);
  const details = await getProfileDetails(client, playerId);
  requireSelectedPlayer(playerId, context);
  if (details !== null && !belongsToPlayer(details, playerId)) {
    throw new Error('The private details could not be verified for this player.');
  }
  await verifyPlayerEditAccess(client, context);
  requireSelectedPlayer(playerId, context);
  return details;
}

export async function saveReviewedPrivateDetails(client, playerId, original, draft, context) {
  requireSelectedPlayer(playerId, context);
  if (original !== null && !belongsToPlayer(original, playerId)) {
    throw new Error('Open the selected player’s private details before saving.');
  }

  const issue = birthDateError(draft.date_of_birth) || playtomicDetailsError(draft);
  if (issue) throw new Error(issue);
  if (!privateProfileChanged(draft, original)) throw new Error('Change a private detail before saving.');

  const fresh = await loadEditablePrivateDetails(client, playerId, context);
  if ((fresh === null) !== (original === null) || fresh?.updated_at !== original?.updated_at
    || privateProfileChanged(privateProfileForm(fresh), original)) {
    throw new Error('Private details changed while you were editing. Reopen them and review your changes again.');
  }

  const expected = playtomicDetailsPayload(draft);
  const unconfirmed = 'The private save could not be confirmed. Reopen the private details before trying again.';
  let details;
  try {
    details = await saveProfileDetails(client, playerId, draft);
  } catch {
    throw new Error(unconfirmed);
  }
  requireSelectedPlayer(playerId, context);
  if (!belongsToPlayer(details, playerId) || details.date_of_birth !== expected.date_of_birth
    || (details.playtomic_level == null ? null : Number(details.playtomic_level)) !== expected.playtomic_level
    || (details.playtomic_proof_path ?? null) !== expected.playtomic_proof_path
    || (details.playtomic_no_profile === true) !== expected.playtomic_no_profile) {
    throw new Error(unconfirmed);
  }
  await verifyPlayerEditAccess(client, context);
  requireSelectedPlayer(playerId, context);

  const previousProof = fresh?.playtomic_proof_path;
  let proofCleanupFailed = false;
  if (previousProof && previousProof !== expected.playtomic_proof_path) {
    try {
      const { data, error } = await client.storage.from(PROOF_BUCKET).remove([previousProof]);
      proofCleanupFailed = Boolean(error || !Array.isArray(data) || !data.some(item => item?.name === previousProof));
    } catch {
      proofCleanupFailed = true;
    }
  }
  requireSelectedPlayer(playerId, context);
  return { details, proofCleanupFailed };
}
