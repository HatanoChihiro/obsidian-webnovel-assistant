import type {
	DeDiDeLexicon,
	DictValidationResult,
	WrongWordEntry
} from '../../types/proofreading';
import { BASIC_DICT_CONFIG, DEDIDE_DICT_CONFIG } from '../../constants';
import { getLocale } from '../../i18n';

/**
 * 严格校验基础错词库 JSON 格式与词条内容
 */
export function validateBasicWrongWordsJson(parsed: unknown, rawText?: string): DictValidationResult {
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { valid: false, error: 'Dictionary data must be a JSON object' };
	}

	const obj = parsed as Record<string, unknown>;

	if (typeof obj.schemaVersion !== 'number' || obj.schemaVersion !== BASIC_DICT_CONFIG.SUPPORTED_SCHEMA_VERSION) {
		return { valid: false, error: `Unsupported schemaVersion: ${String(obj.schemaVersion)}` };
	}

	if (typeof obj.dictionaryVersion !== 'string' || obj.dictionaryVersion.trim() === '') {
		return { valid: false, error: 'dictionaryVersion must be a non-empty string' };
	}

	if (typeof obj.updatedAt !== 'string' || obj.updatedAt.trim() === '') {
		return { valid: false, error: 'updatedAt must be a non-empty string' };
	}

	if (obj.license !== undefined && typeof obj.license !== 'string') {
		return { valid: false, error: 'license must be a string' };
	}
	if (obj.source !== undefined && typeof obj.source !== 'string') {
		return { valid: false, error: 'source must be a string' };
	}

	if (!Array.isArray(obj.entries) || obj.entries.length === 0) {
		return { valid: false, error: 'entries must be a non-empty array' };
	}

	const seenWords = new Set<string>();
	const entries: WrongWordEntry[] = [];

	const rawEntries: unknown[] = obj.entries;
	for (let i = 0; i < rawEntries.length; i++) {
		const item: unknown = rawEntries[i];
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			return { valid: false, error: `Entry at index ${i} must be an object` };
		}

		const e = item as Record<string, unknown>;

		if (typeof e.word !== 'string' || e.word.trim() === '') {
			return { valid: false, error: `Entry at index ${i} has empty or non-string word` };
		}

		if (e.word.length > BASIC_DICT_CONFIG.MAX_WORD_LENGTH) {
			return { valid: false, error: `Entry "${e.word}" exceeds max word length of ${BASIC_DICT_CONFIG.MAX_WORD_LENGTH}` };
		}

		if (typeof e.suggestion !== 'string' || e.suggestion.trim() === '') {
			return { valid: false, error: `Entry "${e.word}" has empty or non-string suggestion` };
		}

		if (e.suggestion.length > BASIC_DICT_CONFIG.MAX_WORD_LENGTH) {
			return { valid: false, error: `Entry "${e.word}" suggestion exceeds max length of ${BASIC_DICT_CONFIG.MAX_WORD_LENGTH}` };
		}

		if (e.word === e.suggestion) {
			return { valid: false, error: `Self-mapping entry detected for "${e.word}"` };
		}

		if (typeof e.description !== 'string') {
			return { valid: false, error: `Entry "${e.word}" description must be a string` };
		}

		if (e.description.length > BASIC_DICT_CONFIG.MAX_DESCRIPTION_LENGTH) {
			return { valid: false, error: `Entry "${e.word}" description exceeds max length of ${BASIC_DICT_CONFIG.MAX_DESCRIPTION_LENGTH}` };
		}

		if (seenWords.has(e.word)) {
			return { valid: false, error: `Duplicate word detected: "${e.word}"` };
		}

		seenWords.add(e.word);
		entries.push({
			word: e.word,
			suggestion: e.suggestion,
			description: e.description
		});
	}

	let byteSize = 0;
	try {
		const textToMeasure = rawText ?? JSON.stringify(parsed);
		byteSize = new TextEncoder().encode(textToMeasure).length;
	} catch {
		byteSize = 0;
	}

	const isLarge = byteSize > BASIC_DICT_CONFIG.ADVISORY_BYTE_THRESHOLD || entries.length > BASIC_DICT_CONFIG.ADVISORY_COUNT_THRESHOLD;

	return {
		valid: true,
		data: {
			schemaVersion: obj.schemaVersion,
			dictionaryVersion: obj.dictionaryVersion,
			updatedAt: obj.updatedAt,
			license: typeof obj.license === 'string' ? obj.license : undefined,
			source: typeof obj.source === 'string' ? obj.source : undefined,
			entries
		},
		isLarge,
		byteSize,
		count: entries.length
	};
}

function validateStringArrayField(
	rawVal: unknown,
	key: string,
	optional: boolean = false
): { valid: true; list?: string[] } | { valid: false; error: string } {
	if (rawVal === undefined && optional) {
		return { valid: true, list: undefined };
	}
	if (!Array.isArray(rawVal)) {
		return { valid: false, error: `Missing or invalid array: ${key}` };
	}
	const rawArray = rawVal as readonly unknown[];
	const cleanList: string[] = [];
	const seen = new Set<string>();
	for (let i = 0; i < rawArray.length; i++) {
		const item: unknown = rawArray[i];
		if (typeof item !== 'string' || item.trim() === '') {
			return { valid: false, error: `Array ${key} contains invalid empty or non-string element at index ${i}` };
		}
		const term = item.trim();
		if (term.length > DEDIDE_DICT_CONFIG.MAX_TERM_LENGTH) {
			return { valid: false, error: `Array ${key} contains an overlong term at index ${i}` };
		}
		if (seen.has(term)) {
			return { valid: false, error: `Array ${key} contains duplicate term: ${term}` };
		}
		seen.add(term);
		cleanList.push(term);
	}
	return { valid: true, list: cleanList };
}

/**
 * 严格校验的/地/得词典 JSON 格式与词条内容
 */
export function validateDeDiDeLexiconJson(parsed: unknown, rawText?: string): DictValidationResult<DeDiDeLexicon> {
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { valid: false, error: 'Lexicon data must be a JSON object' };
	}

	const obj = parsed as Record<string, unknown>;

	if (typeof obj.schemaVersion !== 'number' || obj.schemaVersion !== DEDIDE_DICT_CONFIG.SUPPORTED_SCHEMA_VERSION) {
		return { valid: false, error: `Unsupported schemaVersion: ${String(obj.schemaVersion)}` };
	}

	if (typeof obj.dictionaryVersion !== 'string' || obj.dictionaryVersion.trim() === '') {
		return { valid: false, error: 'dictionaryVersion must be a non-empty string' };
	}

	if (typeof obj.updatedAt !== 'string' || obj.updatedAt.trim() === '') {
		return { valid: false, error: 'updatedAt must be a non-empty string' };
	}

	if (obj.license !== undefined && typeof obj.license !== 'string') {
		return { valid: false, error: 'license must be a string' };
	}
	if (obj.source !== undefined && typeof obj.source !== 'string') {
		return { valid: false, error: 'source must be a string' };
	}

	const requiredArrays = [
		'adverbialModifiers',
		'actionVerbs',
		'degreePredicates',
		'degreeComplementPrefixes',
		'degreeComplementAdjectives',
		'degreeComplementPhrases',
		'comparativeAdjectives',
		'comparativeWords',
		'nounLookaheadExclusions',
		'attributiveAdjectives',
		'attributiveNouns'
	] as const;
	const optionalArrays = [
		'actionNominalFollowers'
	] as const;
	const allowedKeys = new Set<string>([
		'schemaVersion',
		'dictionaryVersion',
		'updatedAt',
		'license',
		'source',
		...requiredArrays,
		...optionalArrays
	]);
	for (const key of Object.keys(obj)) {
		if (!allowedKeys.has(key)) {
			return { valid: false, error: `Unexpected field: ${key}` };
		}
	}

	const sanitizedArrays: Record<string, string[]> = {};

	for (const key of requiredArrays) {
		const res = validateStringArrayField(obj[key], key, false);
		if (!res.valid) {
			return res;
		}
		if (res.list) {
			sanitizedArrays[key] = res.list;
		}
	}

	for (const key of optionalArrays) {
		const res = validateStringArrayField(obj[key], key, true);
		if (!res.valid) {
			return res;
		}
		if (res.list) {
			sanitizedArrays[key] = res.list;
		}
	}

	let byteSize = 0;
	try {
		const textToMeasure = rawText ?? JSON.stringify(parsed);
		byteSize = new TextEncoder().encode(textToMeasure).length;
	} catch {
		byteSize = 0;
	}

	const totalCount = requiredArrays.reduce((sum, k) => sum + (sanitizedArrays[k]?.length ?? 0), 0)
		+ (sanitizedArrays.actionNominalFollowers?.length ?? 0);
	if (totalCount === 0) {
		return { valid: false, error: 'Lexicon must contain at least one term' };
	}
	const allArrayLengths = [
		...requiredArrays.map(k => sanitizedArrays[k]?.length ?? 0),
		sanitizedArrays.actionNominalFollowers?.length ?? 0
	];
	const maxArrayLength = Math.max(...allArrayLengths);
	const isLarge = byteSize > DEDIDE_DICT_CONFIG.ADVISORY_BYTE_THRESHOLD || maxArrayLength > DEDIDE_DICT_CONFIG.ADVISORY_COUNT_THRESHOLD;

	const data: DeDiDeLexicon = {
		schemaVersion: obj.schemaVersion,
		dictionaryVersion: obj.dictionaryVersion,
		updatedAt: obj.updatedAt,
		license: typeof obj.license === 'string' ? obj.license : 'MIT',
		source: typeof obj.source === 'string' ? obj.source : undefined,
		adverbialModifiers: sanitizedArrays.adverbialModifiers || [],
		actionVerbs: sanitizedArrays.actionVerbs || [],
		actionNominalFollowers: sanitizedArrays.actionNominalFollowers,
		degreePredicates: sanitizedArrays.degreePredicates || [],
		degreeComplementPrefixes: sanitizedArrays.degreeComplementPrefixes || [],
		degreeComplementAdjectives: sanitizedArrays.degreeComplementAdjectives || [],
		degreeComplementPhrases: sanitizedArrays.degreeComplementPhrases || [],
		comparativeAdjectives: sanitizedArrays.comparativeAdjectives || [],
		comparativeWords: sanitizedArrays.comparativeWords || [],
		nounLookaheadExclusions: sanitizedArrays.nounLookaheadExclusions || [],
		attributiveAdjectives: sanitizedArrays.attributiveAdjectives || [],
		attributiveNouns: sanitizedArrays.attributiveNouns || []
	};

	return {
		valid: true,
		data,
		isLarge,
		byteSize,
		count: totalCount
	};
}

export function resolveCategoryFileName(
	hasZh: boolean,
	hasEn: boolean,
	zhFile: string,
	enFile: string,
	establishedScheme: 'zh' | 'en'
): string {
	if (hasZh && !hasEn) return zhFile;
	if (hasEn && !hasZh) return enFile;
	if (hasZh && hasEn) return getLocale() === 'en' ? enFile : zhFile;
	return establishedScheme === 'en' ? enFile : zhFile;
}
