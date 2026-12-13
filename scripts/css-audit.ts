import * as fs from 'fs';
import * as path from 'path';
import { build } from 'esbuild';
import postcss, { AtRule, Declaration, Rule } from 'postcss';
import selectorParser from 'postcss-selector-parser';
import { Node, Project, SyntaxKind } from 'ts-morph';

interface RuleLocation {
	context: string;
	file: string;
	line: number;
	property: string;
	selector: string;
	value: string;
}

interface ClassOwner {
	owner: string;
	prefix: string;
	allowed?: readonly string[];
}

const projectRoot = path.resolve(__dirname, '..');
const stylesRoot = path.join(projectRoot, 'src', 'styles');
const indexPath = path.join(stylesRoot, 'index.css');
const artifactPath = path.join(projectRoot, 'styles.css');
const commonPath = 'src/styles/base/common.css';
const immersivePath = 'src/styles/features/immersive.css';
const immersiveThemeBoundaryPaths = new Set([
	immersivePath,
	'src/styles/features/immersive-layout.css',
]);
const maxCommonLines = 120;
const classOwners: readonly ClassOwner[] = [
	{ owner: 'src/styles/modals/advanced-search.css', prefix: 'wn-advanced-search-' },
	{ owner: 'src/styles/modals/chapter-merge-mobile.css', prefix: 'wn-mobile-merge-' },
	{ owner: 'src/styles/modals/task-modal.css', prefix: 'wn-task-modal-' },
	{ owner: 'src/styles/features/word-count.css', prefix: 'webnovel-word-count-' },
	{ owner: 'src/styles/features/word-count.css', prefix: 'wn-folder-word-count' },
	{ owner: 'src/styles/features/character-match.css', prefix: 'wn-character-match' },
	{ owner: 'src/styles/components/drag-drop.css', prefix: 'webnovel-drag-' },
	{ owner: 'src/styles/components/animations.css', prefix: 'wn-flash-' },
	{ owner: 'src/styles/components/badges.css', prefix: 'wn-badge-recovered' },
	{ owner: 'src/styles/components/badges.css', prefix: 'wn-badge-lore' },
	{ owner: 'src/styles/components/badges.css', prefix: 'wn-badge-more' },
	{
		owner: 'src/styles/views/lore-board.css',
		prefix: 'wn-lore-board-',
		allowed: [
			'src/styles/base/typography-scopes.css',
			'src/styles/responsive/phone-portrait.css',
			'src/styles/views/lore-board-corkboard-compat.css',
			'src/styles/views/lore-board-layout-compat.css',
		],
	},
	{ owner: 'src/styles/modals/foreshadowing-modal-quote.css', prefix: 'wn-associated-quote-input' },
	{
		owner: 'src/styles/views/homepage.css',
		prefix: 'wn-homepage-',
		allowed: ['src/styles/base/typography-scopes.css', 'src/styles/responsive/phone-status.css', 'src/styles/responsive/phone-homepage.css', 'src/styles/views/stats.css'],
	},
	{
		owner: 'src/styles/views/settings.css',
		prefix: 'webnovel-rule-',
		allowed: ['src/styles/responsive/phone-settings.css'],
	},
	{
		owner: 'src/styles/views/settings.css',
		prefix: 'wn-layout-',
	},
] as const;
const legacyClassPrefixes = [
	'webnovel-search-',
	'webnovel-tl-custom-hidden',
	'task-add-modal',
	'wn-task-input',
	'wn-task-label',
	'wn-task-hint',
	'wn-task-btn-container',
	'wn-task-type-group',
	'wn-task-type-badge',
] as const;
const migratedBareCssClassPrefixes = [
	'advanced-search-',
	'bar-',
	'cm-tooltip-selection-count',
	'desktop-add-btn',
	'phone-add-btn',
	'event-task-',
	'floating-sticky-note',
	'foreshadowing-',
	'goal-',
	'heat-',
	'history-chart',
	'history-stats-modal',
	'homepage-',
	'immersive-',
	'is-only-word-count-gutter',
	'mini-chart',
	'mini-efficiency-summary',
	'mobile-floating-',
	'my-floating-sticky-note',
	'my-sticky-',
	'progress-bar-',
	'stat-item',
	'stats-',
	'status-deprecated',
	'status-partially',
	'status-pending',
	'status-recovered',
	'status-goal-',
	'status-task-',
	'task-card',
	'task-days-left',
	'task-progress-',
	'task-reached',
	'task-remaining',
	'task-status-',
	'task-time-desc',
	'time-box',
	'time-grid',
	'typewriter-toggle-',
] as const;
const genericModalClasses = new Set(['modal', 'modal-content', 'modal-container', 'modal-title']);
const genericDragClasses = new Set([
	'is-dragging',
	'drag-over',
	'drag-over-chapter',
	'drag-over-event',
	'drag-over-event-top',
	'drag-over-event-bottom',
	'drag-over-left',
	'drag-over-right',
]);
const ownedViewDataTypes = new Set([
	'webnovel-workbench',
	'webnovel-corkboard',
	'webnovel-lore-overview',
	'wn-timeline-view',
	'writing-status-view',
	'foreshadowing-view',
	'sticky-note-list-view',
	'immersive-sticky-notes-view',
	'immersive-chapter-list-view',
	'immersive-chapter-status-view',
]);

const requiredDeclarations = [
	{
		file: 'src/styles/views/homepage.css',
		property: 'grid-template-columns',
		selector: '.wn-homepage-grid-container',
		value: 'repeat(2, minmax(0, 1fr))',
	},
	{
		file: 'src/styles/modals/task-modal.css',
		property: 'font-family',
		selector: '.wn-task-modal-content',
		value: 'var(--font-interface)',
	},
	{
		file: 'src/styles/modals/task-modal.css',
		property: 'font-size',
		selector: '.wn-task-modal-content',
		value: 'var(--font-ui-medium)',
	},
	{
		file: 'src/styles/base/modals.css',
		property: 'margin-top',
		selector: 'body .modal.wn-plugin-modal .setting-item.setting-item-heading:not(:first-of-type) .setting-item-name',
		value: '0',
	},
] as const;

const errors: string[] = [];

function relativePath(filePath: string): string {
	return path.relative(projectRoot, filePath).replaceAll('\\', '/');
}

function getCssFiles(directory: string): string[] {
	return fs.readdirSync(directory, { withFileTypes: true })
		.flatMap((entry) => {
			const entryPath = path.join(directory, entry.name);
			if (entry.isDirectory()) return getCssFiles(entryPath);
			return entry.isFile() && entry.name.endsWith('.css') ? [entryPath] : [];
		})
		.sort();
}

function getAtRuleContext(rule: Rule): string {
	const context: string[] = [];
	let current: unknown = rule.parent;
	while (current && typeof current === 'object' && 'type' in current) {
		const node = current as { name?: string; params?: string; parent?: unknown; type: string };
		if (node.type === 'atrule') {
			const atRule = node as AtRule;
			context.unshift(`@${atRule.name} ${atRule.params}`.trim());
		}
		current = node.parent;
	}
	return context.join(' > ');
}

function getSelectors(rule: Rule, file: string): string[] {
	try {
		const parsed = selectorParser().astSync(rule.selector);
		const selectorTexts = parsed.nodes.map((selector) => selector.toString().trim().replace(/\s+/g, ' '));
		if (new Set(selectorTexts).size !== selectorTexts.length) {
			errors.push(`${file}:${rule.source?.start?.line ?? 1} 同一规则中包含重复选择器。`);
		}
		const selectors = parsed.nodes.map((selector) => {
			const selectorText = selector.toString().trim().replace(/\s+/g, ' ');
			const classCounts = new Map<string, number>();
			selector.walkClasses((className) => {
				classCounts.set(className.value, (classCounts.get(className.value) ?? 0) + 1);
			});
			const repeatedClasses = [...classCounts.keys()].filter((className) => {
				const repeated = `.${className}.${className}`;
				const index = selectorText.indexOf(repeated);
				if (index < 0) return false;
				const nextCharacter = selectorText[index + repeated.length];
				return nextCharacter === undefined || /[.:#[\]\s>+~]/.test(nextCharacter);
			});
			// Immersive mode deliberately chains existing Obsidian classes to win over theme resets.
			// Keep this exception narrow to that feature module and active-mode selectors.
			const isImmersiveThemeBoundary = immersiveThemeBoundaryPaths.has(file)
				&& selectorText.includes('body.wn-immersive-mode-active');
			if (repeatedClasses.length > 0 && !isImmersiveThemeBoundary) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止通过重复类名提升特异性：'${selectorText}'。`);
			}
			if (classCounts.has('is-mobile') && !classCounts.has('is-phone') && !classCounts.has('is-tablet')) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} .is-mobile 必须显式限定 .is-phone 或 .is-tablet。`);
			}
			for (const { owner, prefix, allowed } of classOwners) {
				const isAllowedOwner = file === owner;
				const isAllowedOverride = allowed?.includes(file) ?? false;
				if ([...classCounts.keys()].some((className) => className.startsWith(prefix)) && !isAllowedOwner && !isAllowedOverride) {
					errors.push(file + ':' + (rule.source?.start?.line ?? 1) + " '" + prefix + "*' 选择器只能由 " + owner + " 定义。");
				}
			}
			for (const legacyClass of legacyClassPrefixes) {
				if ([...classCounts.keys()].some((className) => className.startsWith(legacyClass))) {
					errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止恢复已迁移的旧类名 '${legacyClass}*'。`);
				}
			}
			for (const bareClass of migratedBareCssClassPrefixes) {
				if ([...classCounts.keys()].some((className) => className.startsWith(bareClass))) {
					errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止恢复未加 wn- 前缀的已迁移类名 '${bareClass}*'。`);
				}
			}

			let hasDraggable = false;
			let hasOwnedViewDataType = false;
			// Only a direct positive scope establishes ownership; :not(.wn-*) does not.
			const scopeClasses = selector.nodes
				.filter((node) => node.type === 'class')
				.map((node) => node.value);
			for (const attribute of selector.nodes.filter((node) => node.type === 'attribute')) {
				if (attribute.attribute === 'draggable') {
					hasDraggable = true;
				}
				if (attribute.attribute === 'data-type' && attribute.operator === '=' && attribute.value) {
					if (ownedViewDataTypes.has(attribute.value)) {
						hasOwnedViewDataType = true;
					}
				}
			}

			const hasPositiveOwnedScope = hasOwnedViewDataType || scopeClasses.some((className) =>
				className.startsWith('wn-')
				|| className.startsWith('webnovel-')
				|| className.startsWith('is-webnovel-')
				|| className.startsWith('wna-')
			);
			const isAllowedPhoneTokenRoot = file === 'src/styles/responsive/phone-base.css'
				&& selectorText === 'body.is-phone'
				&& rule.nodes.every((node) => node.type !== 'decl' || node.prop.startsWith('--wn-'));
			if (classCounts.size > 0 && !hasPositiveOwnedScope && !isAllowedPhoneTokenRoot) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 选择器 '${selectorText}' 缺少显式插件归属正作用域（wn-*/webnovel-*/data-type）。`);
			}

			const isOwnedModal = hasPositiveOwnedScope;
			const isOwnedDrag = hasPositiveOwnedScope;
			const isOwnedDraggable = hasPositiveOwnedScope;

			if (!isOwnedModal && [...classCounts.keys()].some((className) => genericModalClasses.has(className))) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止使用未限定归属的通用弹窗选择器 '${selectorText}'。`);
			}

			if (!isOwnedDrag && [...classCounts.keys()].some((className) => genericDragClasses.has(className))) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止使用未限定归属的通用拖拽状态选择器 '${selectorText}'。`);
			}

			if (!isOwnedDraggable && hasDraggable) {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止使用未限定归属的 draggable 属性选择器 '${selectorText}'。`);
			}

			return selectorText;
		});
		parsed.walkPseudos((pseudo) => {
			if (pseudo.value === ':has') {
				errors.push(`${file}:${rule.source?.start?.line ?? 1} 禁止使用 :has()。`);
			}
		});
		return selectors;
	} catch (error) {
		errors.push(`${file}:${rule.source?.start?.line ?? 1} 无法解析选择器 '${rule.selector}': ${String(error)}`);
		return [];
	}
}

function auditImports(allCssFiles: string[]): void {
	const indexRoot = postcss.parse(fs.readFileSync(indexPath, 'utf8'), { from: indexPath });
	const importedFiles: string[] = [];
	indexRoot.walkAtRules('import', (atRule) => {
		const match = atRule.params.match(/^["'](.+)["']$/);
		if (!match) {
			errors.push(`${relativePath(indexPath)}:${atRule.source?.start?.line ?? 1} @import 必须使用静态相对路径。`);
			return;
		}
		importedFiles.push(path.resolve(path.dirname(indexPath), match[1]));
	});

	const expected = allCssFiles.filter((file) => file !== indexPath);
	for (const file of expected) {
		const count = importedFiles.filter((imported) => imported === file).length;
		if (count !== 1) {
			errors.push(`${relativePath(file)} 必须在 src/styles/index.css 中且只能导入一次，当前为 ${count} 次。`);
		}
	}
	for (const imported of importedFiles) {
		if (!expected.includes(imported)) {
			errors.push(`${relativePath(indexPath)} 导入了不存在或不受管的文件：${relativePath(imported)}。`);
		}
	}
}

function auditSourceFiles(allCssFiles: string[]): number {
	const selectorRules = new Map<string, RuleLocation[]>();
	let auditedRules = 0;

	for (const filePath of allCssFiles) {
		if (filePath === indexPath) continue;
		const file = relativePath(filePath);
		const css = fs.readFileSync(filePath, 'utf8');
		const root = postcss.parse(css, { from: filePath });

		const lineCount = css.split(/\r?\n/).length;
		if (file === commonPath) {
			if (lineCount > maxCommonLines) {
				errors.push(`${file} 不得继续增长：当前 ${lineCount} 行，上限 ${maxCommonLines} 行。`);
			}
		}

		root.walkRules((rule) => {
			auditedRules += 1;
			const line = rule.source?.start?.line ?? 1;
			const declarations = rule.nodes.filter((node): node is Declaration => node.type === 'decl');
			if (declarations.length === 0) {
				errors.push(`${file}:${line} 空规则 '${rule.selector}'。`);
			}

			const properties = new Map<string, number>();
			for (const declaration of declarations) {
				const declarationLine = declaration.source?.start?.line ?? line;
				const declarationValue = declaration.value.trim();
				if (rule.selector.includes('.setting-item-name')
					&& (declaration.prop === 'margin-top' || declaration.prop === 'margin-bottom')
					&& !/^0(?:px|em|rem|%)?$/i.test(declarationValue)) {
					errors.push(`${file}:${declarationLine} 禁止对 .setting-item-name 设置非零 ${declaration.prop}（会破坏标题行与右侧控件的垂直居中对齐），请改为在 .setting-item-heading 容器上设置间距。`);
				}
				if (rule.selector.includes('.wn-card-importance-btn')
					&& declaration.prop === 'top'
					&& declarationValue !== 'auto'
					&& declarationValue !== '50%'
					&& declarationValue !== '0') {
					errors.push(`${file}:${declarationLine} 禁止对 .wn-card-importance-btn 设置像素偏移 'top: ${declarationValue}'，请放入 flex 居中行或使用 'top: 50%; transform: translateY(-50%)'。`);
				}
				if (declaration.important) {
					errors.push(`${file}:${declarationLine} 禁止使用 !important。`);
				}
				if (declaration.prop === 'display' && declaration.value.trim() === 'contents') {
					errors.push(`${file}:${declarationLine} 禁止使用 display: contents。`);
				}
				if (declaration.prop === 'text-indent') {
					errors.push(`${file}:${declarationLine} 禁止使用 text-indent。`);
				}
				if ((rule.selector === ':root' || rule.selector.includes(':root'))
					&& (declaration.prop === '--font-interface' || declaration.prop === '--font-text')) {
					errors.push(`${file}:${declarationLine} 禁止在 :root 重新定义原生字体变量 '${declaration.prop}'。`);
				}
				const allowedHexFallback = declarationValue.includes('var(--text-on-accent, #ffffff)')
					|| declarationValue.includes('var(--webnovel-eye-care-color, #E8F5E9)')
					|| declarationValue.includes('var(--webnovel-eye-care-dark-color, #202B24)');
				if (/#[0-9a-f]{3,8}\b/i.test(declarationValue) && !allowedHexFallback) {
					errors.push(`${file}:${declarationLine} 禁止硬编码颜色 '${declarationValue}'，请使用主题或 wn 语义变量。`);
				}
				const count = (properties.get(declaration.prop) ?? 0) + 1;
				properties.set(declaration.prop, count);
				if (count > 1) {
					errors.push(`${file}:${declarationLine} 规则 '${rule.selector}' 重复声明 '${declaration.prop}'。`);
				}
			}

			if (file.endsWith('/base/typography-scopes.css')) {
				for (const declaration of declarations) {
					if (declaration.prop !== 'font-family') {
						errors.push(`${file}:${declaration.source?.start?.line ?? line} 排版作用域文件只能声明 font-family。`);
					}
				}
			}

			const context = getAtRuleContext(rule);
			for (const selector of getSelectors(rule, file)) {
				for (const declaration of declarations) {
					const key = `${context}\u0000${selector}\u0000${declaration.prop}`;
					const location: RuleLocation = {
						context,
						file,
						line,
						property: declaration.prop,
						selector,
						value: declaration.value.trim().replace(/\s+/g, ' '),
					};
					const locations = selectorRules.get(key) ?? [];
					locations.push(location);
					selectorRules.set(key, locations);
				}
			}
		});
	}

	for (const locations of selectorRules.values()) {
		const values = new Set(locations.map((location) => location.value));
		if (locations.length > 1 && values.size > 1) {
			const first = locations[0];
			const details = locations.map((location) => `${location.value} @ ${location.file}:${location.line}`).join('; ');
			errors.push(`层叠属性冲突 '${first.selector} { ${first.property} }'${first.context ? ` (${first.context})` : ''}: ${details}`);
		}
	}
	for (const required of requiredDeclarations) {
		const key = `\u0000${required.selector}\u0000${required.property}`;
		const matches = selectorRules.get(key) ?? [];
		if (!matches.some((location) => location.file === required.file && location.value === required.value)) {
			errors.push(`${required.file} 必须保留 '${required.selector} { ${required.property}: ${required.value}; }' 回归约束。`);
		}
	}

	return auditedRules;
}

function collectDefinedWnClasses(files: string[]): Map<string, string[]> {
	const classLocations = new Map<string, string[]>();
	for (const file of files) {
		const relative = relativePath(file);
		if (relative === 'src/styles/index.css') continue;
		const root = postcss.parse(fs.readFileSync(file, 'utf8'), { from: file });
		root.walkRules((rule: Rule) => {
			if (rule.parent?.type === 'atrule' && (rule.parent as AtRule).name.endsWith('keyframes')) {
				return;
			}
			const line = rule.source?.start?.line ?? 0;
			selectorParser((selectors) => {
				selectors.walkClasses((node) => {
					const name = node.value;
					if (!name.startsWith('wn-')) return;
					const loc = `${relative}:${line}`;
					const list = classLocations.get(name) ?? [];
					if (!list.includes(loc)) list.push(loc);
					classLocations.set(name, list);
				});
			}).processSync(rule.selector);
		});
	}
	return classLocations;
}

function findOrphanWnClasses(
	classLocations: ReadonlyMap<string, string[]>,
	project: Project
): Array<{ name: string; locations: string[] }> {
	const referencedClasses = new Set<string>();
	const dynamicPrefixes = new Set<string>();
	const tokenRe = /\bwn-[a-z0-9-]+/g;

	const scanText = (text: string) => {
		for (const match of text.matchAll(tokenRe)) {
			referencedClasses.add(match[0]);
		}
	};

	for (const sourceFile of project.getSourceFiles()) {
		const relative = relativePath(sourceFile.getFilePath());
		if (relative !== 'main.ts' && !relative.startsWith('src/')) continue;
		const fullText = sourceFile.getFullText();
		scanText(fullText);

		for (const lit of sourceFile.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
			const val = lit.getLiteralText();
			const concatMatch = val.match(/(?:^|\s)(wn-[a-z0-9-]*-)$/);
			if (concatMatch) {
				dynamicPrefixes.add(concatMatch[1]);
			}
		}

		for (const tpl of sourceFile.getDescendantsOfKind(SyntaxKind.TemplateExpression)) {
			const headText = tpl.getHead().getLiteralText();
			const headMatches = headText.match(/wn-[a-z0-9-]*-$/);
			if (headMatches) {
				dynamicPrefixes.add(headMatches[0]);
			}
			for (const span of tpl.getTemplateSpans()) {
				const litText = span.getLiteral().getLiteralText();
				const midMatches = litText.match(/wn-[a-z0-9-]*-$/);
				if (midMatches) {
					dynamicPrefixes.add(midMatches[0]);
				}
			}
		}
	}

	const orphans: Array<{ name: string; locations: string[] }> = [];
	for (const [name, locations] of classLocations.entries()) {
		if (referencedClasses.has(name)) continue;
		let matchedDynamic = false;
		for (const prefix of dynamicPrefixes) {
			if (name.startsWith(prefix)) {
				matchedDynamic = true;
				break;
			}
		}
		if (!matchedDynamic) {
			orphans.push({ name, locations });
		}
	}
	return orphans.sort((a, b) => a.name.localeCompare(b.name));
}

function auditTypeScriptInlineStyles(project: Project): void {
	for (const sourceFile of project.getSourceFiles()) {
		const filePath = sourceFile.getFilePath();
		const relative = relativePath(filePath);
		if (relative !== 'main.ts' && !relative.startsWith('src/')) continue;
		const sourceText = sourceFile.getFullText();
		for (const legacyClass of legacyClassPrefixes) {
			if (sourceText.includes(legacyClass)) {
				errors.push(`${relative} 禁止恢复已迁移的旧类名 '${legacyClass}*'。`);
			}
		}
		for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
			const expression = call.getExpression();
			if (!Node.isPropertyAccessExpression(expression)) continue;
			const method = expression.getName();
			if (method !== 'setCssProps' && method !== 'setCssStyles') continue;
			const argument = call.getArguments()[0];
			if (!argument || !Node.isObjectLiteralExpression(argument)) continue;
			for (const property of argument.getProperties()) {
				if (Node.isPropertyAssignment(property) && property.getName() === 'display') {
					errors.push(`${relative}:${property.getStartLineNumber()} 禁止通过 ${method} 写入 display；请使用组件状态类或 hidden 属性。`);
				}
			}
		}
	}
}

async function auditArtifact(): Promise<void> {
	if (!fs.existsSync(artifactPath)) {
		errors.push('styles.css 不存在，请先运行 npm run build:css。');
		return;
	}
	const result = await build({
		absWorkingDir: projectRoot,
		bundle: true,
		entryPoints: [indexPath],
		minifyWhitespace: true,
		logLevel: 'silent',
		outfile: artifactPath,
		write: false,
	});
	const output = result.outputFiles.find((file) => file.path === artifactPath) ?? result.outputFiles[0];
	const artifact = fs.readFileSync(artifactPath);
	if (!output || !artifact.equals(Buffer.from(output.contents))) {
		errors.push('styles.css 与 src/styles 源模块不一致，请运行 npm run build:css。');
	}
}

async function main(): Promise<void> {
	const args = new Set(process.argv.slice(2));
	const strictOrphans = args.has('--strict-orphans');
	const listOrphans = args.has('--list-orphans') || strictOrphans;

	console.log('🔍 Running source CSS architecture audit...');
	const allCssFiles = getCssFiles(stylesRoot);
	auditImports(allCssFiles);
	const auditedRules = auditSourceFiles(allCssFiles);
	const project = new Project({ tsConfigFilePath: path.join(projectRoot, 'tsconfig.json') });
	auditTypeScriptInlineStyles(project);
	await auditArtifact();

	const definedWnClasses = collectDefinedWnClasses(allCssFiles);
	const orphanClasses = findOrphanWnClasses(definedWnClasses, project);
	if (orphanClasses.length > 0 && (listOrphans || strictOrphans)) {
		const logFn = strictOrphans ? console.error : console.warn;
		logFn(`${strictOrphans ? '❌' : '⚠️'} [Orphan CSS Classes] ${orphanClasses.length} .wn-* classes have no reference in src/ or main.ts:`);
		const preview = listOrphans ? orphanClasses : orphanClasses.slice(0, 30);
		for (const item of preview) {
			logFn(`  - .${item.name} (${item.locations[0]})`);
		}
		if (strictOrphans) {
			errors.push(`发现 ${orphanClasses.length} 个未在源码中引用的 .wn-* CSS 类名。`);
		}
	}

	if (errors.length > 0) {
		console.error(`❌ [CSS Errors] (${errors.length}):`);
		for (const error of errors) console.error(`   - ${error}`);
		process.exit(1);
	}
	console.log(`✅ Source CSS architecture audit passed (${allCssFiles.length - 1} modules, ${auditedRules} rules; ${orphanClasses.length} orphan .wn-* classes).`);
}

void main();
