export const defaultBranch = 'main';

const sharedWebFiles = new Set([
  'mobile/src/lib/telemetry-privacy.js',
  'mobile/src/lib/entry-analytics.js',
  'mobile/src/lib/federation-branding.ts',
  'mobile/src/lib/kit-kat-league-archive.ts',
  'mobile/src/lib/entry-balance-contract.ts',
  'mobile/src/lib/calendar-participation.ts',
  'mobile/src/lib/club-league-publication.ts',
  'mobile/src/lib/club-league-fee.ts',
  'mobile/src/lib/club-league-registration.ts',
  'mobile/src/lib/club-league-score-submissions.ts',
  'mobile/src/lib/club-league-time-proposals.ts',
  'mobile/src/lib/use-club-league-fee.ts',
  'mobile/src/lib/native-team-league-score-reports.ts',
  'mobile/src/lib/native-team-league-standings.ts',
  'mobile/src/lib/event-draws.ts',
  'mobile/src/lib/public-event-competition.ts',
  'mobile/src/lib/home-results.ts',
  'mobile/src/lib/native-event-winners.ts',
  'mobile/src/lib/player-completed-matches.ts',
  'mobile/src/lib/player-match-archive.ts',
  'mobile/src/lib/player-participation-archive.ts',
  'mobile/src/lib/player-ranking-results-archive.ts',
  'mobile/src/lib/native-player-ranking-results.ts',
  'mobile/src/lib/player-upcoming-fixtures.ts',
  'mobile/src/lib/published-event-winners.ts',
  'mobile/src/lib/query-result.ts',
  'mobile/src/lib/sapa-main-ranking-edition.ts',
  'mobile/src/lib/sapa-main-draw-seeds.ts',
  'mobile/src/lib/sapa-main-ranking.ts',
  'mobile/src/lib/team-league-captain-lineups.ts',
  'mobile/src/lib/tournament-handovers.ts',
]);

const archiveDatabaseInputs = new Set([
  'scripts/syncRankedinHistory.mjs',
  'tests/fixtures/build-rankedin-event-publication.mjs',
  'tests/fixtures/build-rankedin-player-participation.mjs',
  'tests/fixtures/rankedin-event-publication.mjs',
  'tests/rankedinEventPublication.sql',
  'tests/rankedinPlayerParticipationPublication.sql',
  'tests/queueReviewedPlayerParticipation.sql',
]);

export function isWorkflowPath(path) {
  return path === 'AGENTS.md' || path === 'mobile/AGENTS.md' || path === 'README.md'
    || path.startsWith('.github/') || path.startsWith('.githooks/')
    || path.startsWith('docs/development-workflow') || path.startsWith('scripts/workflow-')
    || path.startsWith('scripts/lib/workflow-') || path.startsWith('tests/workflow');
}

export function isSharedClient(path) {
  return ['mobile/src/lib/protected-data-api.ts', 'mobile/supabase/functions/_shared/protected-data-api.ts'].includes(path);
}

export function isMobileProduct(path) {
  return path.startsWith('mobile/') && !path.startsWith('mobile/tests/')
    && !path.startsWith('mobile/scripts/') && !path.startsWith('mobile/supabase/')
    && !path.startsWith('mobile/docs/') && path !== 'mobile/AGENTS.md';
}

export function isWebProduct(path) {
  return /^(src|api|public|reactmath-package)\//.test(path)
    || sharedWebFiles.has(path)
    || path.startsWith('sandbox/private-draw-rehearsal/')
    || /^(package(?:-lock)?\.json|vite\.config\.[cm]?js|index\.html|vercel\.json|\.vercelignore|postcss\.config\.[cm]?js|tailwind\.config\.[cm]?js)$/.test(path);
}

export function classifyPaths(paths) {
  const result = { web: false, mobile: false, backend: false, workflow: true };
  for (const path of paths) {
    if (path.startsWith('.github/workflows/') || path.startsWith('scripts/workflow-') || path.startsWith('scripts/lib/workflow-')) {
      result.web = result.mobile = result.backend = true;
    } else if (isSharedClient(path)) {
      result.web = result.mobile = result.backend = true;
    } else if (path.startsWith('mobile/')) {
      result.mobile = true;
      if (sharedWebFiles.has(path)) result.web = true;
      if (path.startsWith('mobile/supabase/')) result.backend = true;
    } else if (path.startsWith('supabase/') || path === 'deno.lock') {
      result.backend = result.web = true;
    } else if (isWebProduct(path) || path.startsWith('tests/') || path.startsWith('scripts/')) {
      result.web = true;
      if (/migration|data-api|refundReadAuthorization/.test(path) || archiveDatabaseInputs.has(path)
        || (path.startsWith('tests/') && path.endsWith('.sql')) || path.startsWith('scripts/lib/rankedin-history-')) result.backend = true;
    } else if (!isWorkflowPath(path) && !/^(docs\/|.*\.md$|\.gitignore$|\.editorconfig$|\.nvmrc$)/.test(path)) {
      // Unknown inputs receive all checks rather than silently bypassing validation.
      result.web = result.mobile = result.backend = true;
    }
  }
  return result;
}

export function branchScope(branch, policy) {
  return policy.activeBranches.find(item => item.branch === branch)?.scope
    || branch.match(/^brad\/(app|web|admin|backend|shared|workflow)-[a-z0-9][a-z0-9-]*$/)?.[1]
    || null;
}

export function branchProblems(branch, paths, policy) {
  if (!branch || branch === defaultBranch || branch === 'master') return ['Use a task branch in its own working folder; direct commits to main are disabled.'];
  const scope = branchScope(branch, policy);
  if (!scope) return ['Use brad/app-…, brad/web-…, brad/admin-…, brad/backend-…, brad/shared-… or brad/workflow-… from current main.'];
  if (scope === 'shared' || scope === 'workflow') return [];
  return paths.filter(path => !isWorkflowPath(path) && (
    scope === 'app' && isWebProduct(path)
    || ['web', 'admin', 'backend'].includes(scope) && isMobileProduct(path)
  )).map(path => `${path} belongs to another product. Use a separate task worktree, or a brad/shared-… branch for one coordinated change.`);
}

export function pushesToMain(input) {
  return input.split(/\r?\n/).filter(Boolean).some(line => {
    const [, , remote] = line.trim().split(/\s+/);
    return remote === `refs/heads/${defaultBranch}`;
  });
}
