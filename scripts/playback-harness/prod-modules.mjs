/**
 * On-the-fly TypeScript loader & browser bundler for real production playback
 * modules in `src/lib/`.
 *
 * Ensures both Node microbenchmarks (Suite 4) and real Headless Chrome browser
 * suites (Suites 1–3) execute the exact production TypeScript source files
 * without modifying any `src/` files or requiring external build tools.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

let cachedNodeModulesDir = null;
let cachedTs = null;
let cachedBrowserBundle = null;
let cachedNodeModules = null;

function hasInstalledPackages(dir) {
  return (
    fs.existsSync(path.join(dir, 'typescript')) ||
    fs.existsSync(path.join(dir, 'hls.js'))
  );
}

/**
 * Resolves `node_modules`, supporting both normal checkouts and git worktrees
 * whose dependencies live in the main repository root (even if a tool creates
 * an empty `node_modules/.cache` inside the worktree).
 */
export function resolveNodeModulesDir() {
  if (cachedNodeModulesDir) {
    return cachedNodeModulesDir;
  }

  const localDir = path.join(REPO_ROOT, 'node_modules');
  if (hasInstalledPackages(localDir)) {
    cachedNodeModulesDir = localDir;
    return cachedNodeModulesDir;
  }

  try {
    const gitCommonDir = execFileSync(
      'git',
      ['rev-parse', '--git-common-dir'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    ).trim();
    const resolvedCommon = path.resolve(REPO_ROOT, gitCommonDir);
    const mainRoot = path.dirname(resolvedCommon);
    const mainNodeModules = path.join(mainRoot, 'node_modules');
    if (hasInstalledPackages(mainNodeModules)) {
      cachedNodeModulesDir = mainNodeModules;
      return cachedNodeModulesDir;
    }
  } catch {
    // ignore git lookup failure
  }

  throw new Error(
    `Unable to locate installed node_modules (checked ${localDir} and git common dir)`
  );
}

export function resolvePackageFile(relPath) {
  const fullPath = path.join(resolveNodeModulesDir(), relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Required package file not found: ${fullPath}`);
  }
  return fullPath;
}

function loadTypeScript() {
  if (cachedTs) {
    return cachedTs;
  }
  const tsPath = resolvePackageFile('typescript/lib/typescript.js');
  const req = createRequire(import.meta.url);
  cachedTs = req(tsPath);
  return cachedTs;
}

function transpileTsToCjs(absFilePath) {
  const ts = loadTypeScript();
  const source = fs.readFileSync(absFilePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: absFilePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      strict: false,
      removeComments: false,
    },
  });
  return transpiled.outputText;
}

/**
 * Loads the real production TypeScript modules into Node using V8-compiled
 * CommonJS wrappers (full TurboFan JIT speed, zero temp files).
 */
export function loadProdModulesNode() {
  if (cachedNodeModules) {
    return cachedNodeModules;
  }

  const libDir = path.join(REPO_ROOT, 'src', 'lib');
  const moduleCache = new Map();

  function loadTsModule(absPath) {
    const normalized = path.normalize(absPath);
    if (moduleCache.has(normalized)) {
      return moduleCache.get(normalized).exports;
    }

    const mod = { exports: {} };
    moduleCache.set(normalized, mod);

    const jsCode = transpileTsToCjs(normalized);
    const localRequire = (specifier) => {
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const base = path.resolve(path.dirname(normalized), specifier);
        const candidates = [
          `${base}.ts`,
          `${base}.js`,
          path.join(base, 'index.ts'),
        ];
        for (const candidate of candidates) {
          if (fs.existsSync(candidate)) {
            return loadTsModule(candidate);
          }
        }
      }
      throw new Error(
        `Unexpected import "${specifier}" while loading ${normalized}`
      );
    };

    const fn = new Function('exports', 'require', 'module', jsCode);
    fn(mod.exports, localRequire, mod);
    return mod.exports;
  }

  const hlsPlaybackPolicy = loadTsModule(
    path.join(libDir, 'hls-playback-policy.ts')
  );
  const playbackStarvation = loadTsModule(
    path.join(libDir, 'playback-starvation.ts')
  );
  const playbackProbeCoordinator = loadTsModule(
    path.join(libDir, 'playback-probe-coordinator.ts')
  );
  const hlsAdRules = loadTsModule(path.join(libDir, 'hls-ad-rules.ts'));
  const hlsAdFilter = loadTsModule(path.join(libDir, 'hls-ad-filter.ts'));

  cachedNodeModules = {
    hlsPlaybackPolicy,
    playbackStarvation,
    playbackProbeCoordinator,
    hlsAdRules,
    hlsAdFilter,
  };
  return cachedNodeModules;
}

/**
 * Builds a browser-executable IIFE bundle from the real production TypeScript
 * files so headless Chrome directly calls:
 *   - `buildHlsPlaybackConfig`
 *   - `samplePlaybackStarvation` / `createPlaybackStarvationState` / `resetPlaybackStarvationForR2Seek` / `getForwardBufferSeconds`
 *   - `PlaybackProbeCoordinator` / `createPlaybackProbeCoordinator`
 */
export function buildProdModulesBrowserBundle() {
  if (cachedBrowserBundle) {
    return cachedBrowserBundle;
  }

  const libDir = path.join(REPO_ROOT, 'src', 'lib');
  const policyJs = transpileTsToCjs(
    path.join(libDir, 'hls-playback-policy.ts')
  );
  const starvationJs = transpileTsToCjs(
    path.join(libDir, 'playback-starvation.ts')
  );
  const coordinatorJs = transpileTsToCjs(
    path.join(libDir, 'playback-probe-coordinator.ts')
  );

  cachedBrowserBundle = `(function(globalScope) {
  function execModule(fn) {
    var mod = { exports: {} };
    fn(mod.exports, function(spec) {
      throw new Error('Unsupported browser require: ' + spec);
    }, mod);
    return mod.exports;
  }

  var hlsPlaybackPolicy = execModule(function(exports, require, module) {
${policyJs}
  });

  var playbackStarvation = execModule(function(exports, require, module) {
${starvationJs}
  });

  var playbackProbeCoordinator = execModule(function(exports, require, module) {
${coordinatorJs}
  });

  globalScope.__PROD_MODULES__ = Object.assign(
    {},
    hlsPlaybackPolicy,
    playbackStarvation,
    playbackProbeCoordinator,
    {
      hlsPlaybackPolicy: hlsPlaybackPolicy,
      playbackStarvation: playbackStarvation,
      playbackProbeCoordinator: playbackProbeCoordinator,
    }
  );
})(window);
`;
  return cachedBrowserBundle;
}
