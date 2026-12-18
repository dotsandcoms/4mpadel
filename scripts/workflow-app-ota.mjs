import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function cleanHead(cwd) {
  if (git(cwd, 'status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('Use a clean checkout. Commit, review and merge the OTA changes first.');
  }
  return git(cwd, 'rev-parse', 'HEAD');
}

function main() {
  const { values: { publish, message, platform } } = parseArgs({
    options: {
      publish: { type: 'boolean' },
      message: { type: 'string' },
      platform: { type: 'string', default: 'all' },
    },
  });
  if (!['all', 'ios', 'android'].includes(platform)) throw new Error('Choose --platform all, ios or android.');
  if (publish && !message?.trim()) throw new Error('An approved OTA requires --publish --message "Release summary".');
  if (publish && (process.env.CI || process.env.VERCEL || process.env.EAS_BUILD)) {
    throw new Error('Production OTA publishing is manual. Do not run it in CI.');
  }
  const tested = cleanHead(root);
  const origin = git(root, 'config', '--get', 'remote.origin.url');
  if (!/^(?:git@github\.com(?:-work)?:|https:\/\/github\.com\/|ssh:\/\/git@github\.com(?:-work)?\/)dotsandcoms\/4mpadel(?:\.git)?$/i.test(origin)) {
    throw new Error('Use the dotsandcoms/4mpadel GitHub repository as origin.');
  }
  // A squash merge changes the commit ID. Compare the complete tested tree,
  // then bundle from GitHub's commit, never from the local task directory.
  const snapshot = mkdtempSync(path.join(os.tmpdir(), 'fourm-ota-'));
  try {
    git(root, 'clone', '--quiet', '--depth=1', '--no-tags', '--branch', 'main', '--single-branch', origin, snapshot);
    const commit = cleanHead(snapshot);
    if (git(root, 'rev-parse', tested + '^{tree}') !== git(snapshot, 'rev-parse', commit + '^{tree}')) {
      throw new Error('The tested source differs from origin/main. Merge the checked PR and verify current main before publishing.');
    }
    console.log(`Verified tested source ${tested} against origin/main ${commit}.`);
    if (!publish) {
      console.log('Source check only. No OTA published.');
      return;
    }

    const { expoCliVersion } = JSON.parse(readFileSync(path.join(snapshot, '.github/workstreams.json'), 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(expoCliVersion)) throw new Error('Pin an exact tested EAS CLI version.');
    const cwd = path.join(snapshot, 'mobile');
    execFileSync('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd, stdio: 'inherit' });
    if (cleanHead(root) !== tested || cleanHead(snapshot) !== commit ||
        git(snapshot, 'ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s+/)[0] !== commit) {
      throw new Error('Source or origin/main changed during preparation. Review and test again.');
    }

    const releases = path.join(root, 'mobile/release');
    mkdirSync(releases, { recursive: true });
    const folder = mkdtempSync(path.join(releases, `ota-${commit.slice(0, 8)}-`));
    const record = { tested, commit, platform, message, expoCliVersion, startedAt: new Date().toISOString() };
    writeFileSync(path.join(folder, 'source.json'), JSON.stringify(record, null, 2) + '\n');
    console.log(`OTA receipt directory: ${folder}`);
    const env = { ...process.env, EXPO_NO_DOTENV: '1' };
    delete env.EAS_NO_VCS;
    delete env.EAS_PROJECT_ROOT;
    delete env.EAS_BUILD_WORKINGDIR;
    const output = execFileSync('npx', ['--yes', `eas-cli@${expoCliVersion}`, 'update',
      '--channel', 'production', '--environment', 'production', '--platform', platform,
      '--message', message.trim(), '--non-interactive', '--json'], {
      cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    });
    writeFileSync(path.join(folder, 'publish.json'), output, { mode: 0o600 });
    const updates = JSON.parse(output);
    const expected = platform === 'all' ? ['ios', 'android'] : [platform];
    if (!Array.isArray(updates) || updates.length !== expected.length ||
        !expected.every(os => updates.some(u => u.platform === os && u.gitCommitHash === commit &&
          u.branch === 'production' && u.id && u.group && u.runtimeVersion))) {
      throw new Error('Unexpected EAS receipt. Check the live updates before retrying.');
    }
    for (const update of updates) console.log(`${update.platform} update ${update.id} from main ${commit}`);
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
