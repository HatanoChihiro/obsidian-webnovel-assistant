import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const rootDir = path.resolve(__dirname, '..');

function normalizeRelPath(filePath: string): string {
	const resolved = path.isAbsolute(filePath) ? filePath : path.resolve(rootDir, filePath);
	return path.relative(rootDir, resolved).replace(/\\/g, '/');
}

function quoteArg(value: string): string {
	return `"${value.replace(/"/g, '\\"')}"`;
}

function runStep(label: string, command: string): void {
	console.info(`\n[check:l2] ${label}`);
	const result = spawnSync(command, {
		cwd: rootDir,
		stdio: 'inherit',
		shell: true,
	});
	if (result.error) {
		console.error(`[check:l2] FAILED (${label}): ${result.error.message}`);
		process.exit(1);
	}
	if (result.status !== 0) {
		console.error(`[check:l2] FAILED (${label}) with exit code ${result.status ?? 1}`);
		process.exit(result.status ?? 1);
	}
}

function detectChangedFilesFromGit(): string[] {
	const result = spawnSync('git status --porcelain', {
		cwd: rootDir,
		encoding: 'utf8',
		shell: true,
	});
	if (result.status !== 0 || !result.stdout) {
		return [];
	}

	const files: string[] = [];
	for (const rawLine of result.stdout.split(/\r?\n/)) {
		if (rawLine.length < 4) continue;
		let entry = rawLine.slice(3).trim();
		const renameIdx = entry.indexOf(' -> ');
		if (renameIdx !== -1) {
			entry = entry.slice(renameIdx + 4).trim();
		}
		if (entry.startsWith('"') && entry.endsWith('"')) {
			entry = entry.slice(1, -1);
		}
		if (entry === 'main.ts' || entry.startsWith('src/') || entry.startsWith('tests/')) {
			files.push(entry.replace(/\\/g, '/'));
		}
	}
	return files;
}

function collectTargetFiles(argv: string[]): string[] {
	const cliFiles = argv
		.filter((arg) => arg !== '--')
		.map((arg) => normalizeRelPath(arg));

	const rawList = cliFiles.length > 0 ? cliFiles : detectChangedFilesFromGit();
	const unique = new Set<string>();
	for (const rel of rawList) {
		if (fs.existsSync(path.join(rootDir, rel))) {
			unique.add(rel);
		}
	}
	return Array.from(unique);
}

function main(): void {
	const targetFiles = collectTargetFiles(process.argv.slice(2));
	const tsSourceFiles = targetFiles.filter(
		(file) => (file === 'main.ts' || file.startsWith('src/')) && (file.endsWith('.ts') || file.endsWith('.tsx'))
	);
	const testFiles = targetFiles.filter(
		(file) => file.startsWith('tests/') && file.endsWith('.test.ts')
	);
	const cssFiles = targetFiles.filter(
		(file) => file.startsWith('src/styles/') && file.endsWith('.css')
	);
	const i18nFiles = targetFiles.filter(
		(file) => file.startsWith('src/i18n/') && file.endsWith('.json')
	);

	const scopeLabel = targetFiles.length > 0 ? `${targetFiles.length} file(s)` : 'no changed files detected';
	console.info(`[check:l2] Scope: ${scopeLabel}`);

	runStep('type-check', 'npm run type-check');

	if (testFiles.length > 0) {
		const quoted = testFiles.map(quoteArg).join(' ');
		runStep('vitest (explicit tests)', `npx vitest run --reporter=dot --bail=1 ${quoted}`);
	}

	if (tsSourceFiles.length > 0) {
		const quoted = tsSourceFiles.map(quoteArg).join(' ');
		runStep('vitest (related)', `npx vitest related --run --reporter=dot --bail=1 --passWithNoTests ${quoted}`);
		runStep('eslint', `npx eslint --cache --max-warnings=0 ${quoted}`);
	}

	if (cssFiles.length > 0) {
		runStep('check:css', 'npm run check:css');
	}

	if (i18nFiles.length > 0) {
		runStep('i18n-audit', 'npx tsx scripts/i18n-audit.ts --strict-orphans');
	}

	if (tsSourceFiles.length > 0 || i18nFiles.length > 0 || targetFiles.length === 0) {
		runStep('build:js', 'npm run build:js');
	}

	console.info('\n[check:l2] PASS');
}

main();
