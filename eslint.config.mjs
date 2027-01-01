import path from 'node:path';
import { fileURLToPath } from 'node:url';
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import obsidianmd from 'eslint-plugin-obsidianmd';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default tseslint.config(
	eslint.configs.recommended,
	...tseslint.configs.recommended,
	obsidianmd.configs.recommended,
	{
		ignores: [
			'main.js',
			'node_modules/',
			'tests/mocks/',
			'coverage/'
		]
	},
	{
		files: ['**/*.ts', '**/*.tsx'],
		languageOptions: {
			parserOptions: {
				project: './tsconfig.json',
				tsconfigRootDir: __dirname,
			},
		},
		rules: {
			'no-console': ['error', { allow: ['warn', 'error', 'info', 'debug'] }],
			'@typescript-eslint/no-explicit-any': 'warn',
			'@typescript-eslint/no-unsafe-argument': 'warn',
			'@typescript-eslint/no-unsafe-return': 'warn',
			'@typescript-eslint/no-unsafe-assignment': 'warn',
			'@typescript-eslint/no-unsafe-member-access': 'warn',
			'@typescript-eslint/no-unsafe-call': 'warn',
			'@typescript-eslint/no-unnecessary-type-assertion': 'error',
			'no-restricted-syntax': [
				'error',
				{
					selector: 'CallExpression[callee.property.name="addEventListener"][arguments.0.value="input"] TSAsExpression[typeAnnotation.typeName.name="InputEvent"]',
					message: 'Do not assert input listener events as InputEvent; use inferred types or runtime narrowing.',
				},
			],
			'@typescript-eslint/no-floating-promises': 'warn',
			'@typescript-eslint/await-thenable': 'warn',
			'@typescript-eslint/no-misused-promises': 'warn',
			'@typescript-eslint/no-unused-vars': [
				'warn',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
				},
			],
			'@typescript-eslint/consistent-type-imports': [
				'warn',
				{
					prefer: 'type-imports',
					fixStyle: 'separate-type-imports',
				},
			],
			'no-irregular-whitespace': 'error',
			'obsidianmd/prefer-create-el': 'error',
			'obsidianmd/ui/sentence-case': 'off',
		},
	},
	{
		files: ['src/ui/components/StickyNoteParagraphEditor.ts'],
		rules: {
			// No standard editing API preserves native undo for paragraph splits and multiline plain-text paste.
			'@typescript-eslint/no-deprecated': ['warn', { allow: [{ from: 'lib', name: 'execCommand' }] }],
		},
	}
);
