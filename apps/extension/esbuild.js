const esbuild = require("esbuild");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/** @type {import('esbuild').Plugin} */
const esbuildProblemMatcherPlugin = {
	name: 'esbuild-problem-matcher',
	setup(build) {
		build.onStart(() => {
			console.log('[watch] build started');
		});
		build.onEnd((result) => {
			result.errors.forEach(({ text, location }) => {
				console.error(`✘ [ERROR] ${text}`);
				console.error(`    ${location.file}:${location.line}:${location.column}:`);
			});
			console.log('[watch] build finished');
		});
	},
};

const sharedOptions = {
	bundle: true,
	minify: production,
	sourcemap: !production,
	sourcesContent: false,
	logLevel: 'silent',
	plugins: [esbuildProblemMatcherPlugin],
};

// The skills Lavagna ships live at the repo root (/skills) so that
// `npx skills add` and the Claude Code marketplace find them. The extension
// installs them from its own bundle, so they are copied in at build time
// (apps/extension/skills/, gitignored, included in the .vsix).
//
// Only files git tracks are copied: the marketplace and `npx skills add` serve
// /skills from git, so the .vsix carries exactly that — never a draft or a
// notes file that happens to sit in the working tree. A .vsix is public and,
// once published, permanent. scripts/check-vsix.mjs verifies the same set
// from the package side.
//
// The skills ship only while package.json contributes the Skills view
// (`lavagna.skills`): the feature is built but not released yet, and a bundle
// with no UI to install from would be dead weight. scripts/check-vsix.mjs reads
// the same switch.
function shipsSkills() {
	const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'));
	const views = Object.values(manifest.contributes?.views ?? {}).flat();
	return views.some((view) => view && view.id === 'lavagna.skills');
}

function copySkills() {
	const repoRoot = path.resolve(__dirname, '..', '..');
	const from = path.join(repoRoot, 'skills');
	const to = path.resolve(__dirname, 'skills');
	if (!shipsSkills()) {
		// Not released: make sure no copy left by an earlier build reaches the .vsix.
		fs.rmSync(to, { recursive: true, force: true });
		return;
	}
	// Check before deleting. If `from` is missing — a source tarball of
	// apps/extension alone, a bad checkout, someone moving /skills — the delete
	// would already have happened and the copy would throw an opaque ENOENT,
	// leaving the previously-good copy gone.
	if (!fs.existsSync(from)) {
		throw new Error(
			`copySkills: ${from} not found — run the build from the monorepo root; ` +
			`the skills are the single source of truth at /skills and are copied in at build time.`
		);
	}
	const tracked = trackedSkillFiles(repoRoot);
	for (const file of tracked) {
		const stat = fs.lstatSync(path.join(repoRoot, ...file.split('/')), { throwIfNoEntry: false });
		if (!stat || !stat.isFile()) {
			throw new Error(
				`copySkills: ${file} is tracked by git but is ${stat ? 'not a regular file' : 'missing from the working tree'} — ` +
				`restore it (git checkout -- ${file}) or remove it from git before building.`
			);
		}
	}
	fs.rmSync(to, { recursive: true, force: true });
	for (const file of tracked) {
		const segments = file.split('/');
		const dst = path.join(to, ...segments.slice(1));
		// Plain mkdir + copyFile rather than fs.cpSync: cpSync preserves
		// directory modes, which some mounted filesystems refuse.
		fs.mkdirSync(path.dirname(dst), { recursive: true });
		fs.copyFileSync(path.join(repoRoot, ...segments), dst);
	}
}

/** `git ls-files -z -- skills`: '/'-separated paths, each starting with `skills/`. Throws when git can't answer. */
function trackedSkillFiles(repoRoot) {
	let out;
	try {
		// argv array, no shell: nothing is interpolated into a command line.
		out = execFileSync('git', ['ls-files', '-z', '--', 'skills'], {
			cwd: repoRoot,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
	} catch (error) {
		throw new Error(
			`copySkills: \`git ls-files -- skills\` failed in ${repoRoot} (${String(error.message).trim()}). ` +
			`The build copies only git-tracked skill files, so it needs git and a git checkout of the monorepo.`
		);
	}
	const files = out.split('\0').filter(Boolean);
	if (!files.includes('skills/manifest.json')) {
		throw new Error(
			`copySkills: git tracks ${files.length === 0 ? 'nothing' : 'no skills/manifest.json'} under ${path.join(repoRoot, 'skills')} — ` +
			`refusing to build an extension without its skills.`
		);
	}
	return files;
}

// Same rule for the brand assets: packages/brand/exports/ is the single source
// of truth, and the two files the .vsix needs are copied in at build time
// (gitignored destinations). @lavagna/brand is a workspace devDependency purely
// so Turbo runs its build first — nothing is imported from it.
function copyBrand() {
	const from = path.resolve(__dirname, '..', '..', 'packages', 'brand', 'exports');
	const pairs = [
		['icon-256.png', 'icon.png'],
		['activity-bar.svg', 'spiral.svg'],
	];
	for (const [src, dst] of pairs) {
		const source = path.join(from, src);
		if (!fs.existsSync(source)) {
			throw new Error(`packages/brand/exports/${src} is missing — run \`pnpm --filter @lavagna/brand run build\` (Turbo does this for you).`);
		}
		fs.copyFileSync(source, path.resolve(__dirname, 'media', dst));
	}
}

// Excalidraw loads its fonts at runtime from `window.EXCALIDRAW_ASSET_PATH`
// (falling back to a CDN, which the panel's CSP blocks). The .vsix carries a copy
// so nothing is fetched from the network: media/excalidraw-assets/ is
// gitignored and rebuilt from the installed package on every build.
//
// Two families are left out. Xiaolai, the CJK fallback, is 12.7 MB of the 13.1;
// Chinese and Japanese text falls back to a system font. Liberation Sans 1.05
// (only for scenes using the legacy "Helvetica") is GPLv2 with the font
// exception, not OFL like the rest; it falls back to a system sans-serif.
// THIRD_PARTY_NOTICES.md lists the families that ship.
const SKIPPED_FONT_FAMILIES = new Set(['Xiaolai', 'Liberation']);

function copyExcalidrawFonts() {
	// Resolves to dist/prod/index.js (package.json itself is not exported).
	const from = path.join(path.dirname(require.resolve('@excalidraw/excalidraw')), 'fonts');
	const to = path.resolve(__dirname, 'media', 'excalidraw-assets', 'fonts');
	if (!fs.existsSync(from)) {
		throw new Error(`copyExcalidrawFonts: ${from} not found — is @excalidraw/excalidraw installed?`);
	}
	fs.rmSync(to, { recursive: true, force: true });
	for (const family of fs.readdirSync(from, { withFileTypes: true })) {
		if (!family.isDirectory() || SKIPPED_FONT_FAMILIES.has(family.name)) {
			continue;
		}
		for (const file of fs.readdirSync(path.join(from, family.name), { withFileTypes: true })) {
			if (file.isFile() && file.name.endsWith('.woff2')) {
				fs.mkdirSync(path.join(to, family.name), { recursive: true });
				fs.copyFileSync(path.join(from, family.name, file.name), path.join(to, family.name, file.name));
			}
		}
	}
}

/**
 * Leaves two lazy parts of Excalidraw out of the bundle (about 5 MB of 8.5):
 * - `@excalidraw/mermaid-to-excalidraw` (Mermaid, KaTeX, Cytoscape), which
 *   pnpm-workspace.yaml removes from the install: the "Mermaid to Excalidraw"
 *   menu entry is hidden in the panel, and the stub fails closed if reached.
 * - the translations: the panel runs in English, which Excalidraw has built in.
 * @type {import('esbuild').Plugin}
 */
const excalidrawTrimPlugin = {
	name: 'excalidraw-trim',
	setup(build) {
		build.onResolve({ filter: /^@excalidraw\/mermaid-to-excalidraw$/ }, () => ({ path: 'mermaid', namespace: 'excalidraw-stub' }));
		build.onResolve({ filter: /^\.\/locales\// }, (args) =>
			/[\\/]@excalidraw[\\/]excalidraw[\\/]/.test(args.importer) ? { path: 'locale', namespace: 'excalidraw-stub' } : undefined,
		);
		build.onLoad({ filter: /.*/, namespace: 'excalidraw-stub' }, (args) => ({
			loader: 'js',
			contents: args.path === 'locale'
				? 'export default {};'
				: 'export const parseMermaidToExcalidraw = () => { throw new Error("Mermaid import is not available in Lavagna."); };',
		}));
	},
};

async function main() {
	copySkills();
	copyBrand();
	copyExcalidrawFonts();
	const extensionCtx = await esbuild.context({
		...sharedOptions,
		entryPoints: ['src/extension.ts'],
		format: 'cjs',
		platform: 'node',
		outfile: 'dist/extension.js',
		external: ['vscode'],
	});

	const webviewCtx = await esbuild.context({
		...sharedOptions,
		entryPoints: ['src/webview/index.tsx'],
		format: 'iife',
		platform: 'browser',
		outfile: 'media/webview.js',
		jsx: 'automatic',
		loader: { '.css': 'text' },
	});

	// Excalidraw gets its own bundle: it is several MB and only its panel needs it.
	// IIFE like the block editor, so no code splitting: Excalidraw's lazy chunks
	// (locales, font subsetting) are inlined, and with no `import.meta.url` its
	// font-subsetting worker is never created — it falls back to the main thread.
	const excalidrawCtx = await esbuild.context({
		...sharedOptions,
		plugins: [...sharedOptions.plugins, excalidrawTrimPlugin],
		entryPoints: ['src/webview/excalidraw/index.tsx'],
		format: 'iife',
		platform: 'browser',
		outfile: 'media/excalidraw.js',
		jsx: 'automatic',
		// The package's CSS is exported under `production` / `development` only.
		conditions: ['production'],
		loader: { '.css': 'text' },
	});

	const contexts = [extensionCtx, webviewCtx, excalidrawCtx];
	if (watch) {
		await Promise.all(contexts.map((ctx) => ctx.watch()));
	} else {
		await Promise.all(contexts.map((ctx) => ctx.rebuild()));
		await Promise.all(contexts.map((ctx) => ctx.dispose()));
	}
}

main().catch(e => {
	console.error(e);
	process.exit(1);
});
