import { requestUrl, type App } from 'obsidian';
import type {
	BasicDictInfo,
	DeDiDeLexicon,
	DictUpdateResult,
	ParsedDictData,
	WrongWordEntry
} from '../../types/proofreading';
import type { AccurateCountSettings } from '../../types/settings';
import { BASIC_DICT_CONFIG, DEDIDE_DICT_CONFIG } from '../../constants';
import { Logger } from '../../utils/Logger';
import { t } from '../../i18n';
import { ACMatcher } from './AhoCorasick';
import { DeDiDeScanner } from './DeDiDeRule';
import { validateBasicWrongWordsJson, validateDeDiDeLexiconJson } from './DictionaryValidators';

export interface RemoteDictUpdaterContext {
	app: App;
	getDictDir: () => string;
	isDisposed: boolean;
	isUpdatingDict: boolean;
	isUpdatingDeDiDe: boolean;
	dictData: ParsedDictData;
	acMatcher: ACMatcher | null;
	dedideScanner: DeDiDeScanner | null;
	basicDictInfo: BasicDictInfo;
	dedideDictInfo: BasicDictInfo;
	settings: Pick<AccurateCountSettings, 'proofreading'>;
	saveSettings: () => Promise<void>;
	updateCachedMaxPatternLength: () => void;
	notifyRefresh: () => void;
}

export async function ensureDictDirOp(ctx: RemoteDictUpdaterContext): Promise<void> {
	const adapter = ctx.app.vault.adapter;
	const dictDir = ctx.getDictDir();
	if (!(await adapter.exists(dictDir))) {
		await adapter.mkdir(dictDir);
	}
}

export async function loadBasicWrongWordsCacheOp(
	ctx: RemoteDictUpdaterContext
): Promise<{ entries: Map<string, WrongWordEntry>; info: BasicDictInfo } | null> {
	const adapter = ctx.app.vault.adapter;
	const dictDir = ctx.getDictDir();
	const cachePath = `${dictDir}/${BASIC_DICT_CONFIG.CACHE_FILENAME}`;
	const backupPath = `${dictDir}/${BASIC_DICT_CONFIG.CACHE_FILENAME}.bak`;

	try {
		if (await adapter.exists(cachePath)) {
			const content = await adapter.read(cachePath);
			const parsed: unknown = JSON.parse(content);
			const val = validateBasicWrongWordsJson(parsed, content);
			if (val.valid && val.data) {
				const map = new Map<string, WrongWordEntry>();
				for (const entry of val.data.entries) {
					map.set(entry.word, entry);
				}
				return {
					entries: map,
					info: {
						source: 'online_cache',
						version: val.data.dictionaryVersion,
						count: val.data.entries.length,
						updatedAt: val.data.updatedAt,
						isLarge: val.isLarge
					}
				};
			} else {
				Logger.warn('[ProofreadingManager] 基础错词库缓存校验失败:', val.error);
			}
		}
	} catch (err) {
		Logger.error('[ProofreadingManager] 读取基础错词库主缓存失败:', err);
	}

	try {
		if (await adapter.exists(backupPath)) {
			const bakContent = await adapter.read(backupPath);
			const bakParsed: unknown = JSON.parse(bakContent);
			const bakVal = validateBasicWrongWordsJson(bakParsed, bakContent);
			if (bakVal.valid && bakVal.data) {
				Logger.info('[ProofreadingManager] 从备份文件恢复基础错词库缓存');
				try {
					if (ctx.isDisposed) return null;
					await ensureDictDirOp(ctx);
					if (ctx.isDisposed) return null;
					await adapter.write(cachePath, bakContent);
				} catch (writeErr) {
					Logger.warn('[ProofreadingManager] 写回恢复的主缓存失败:', writeErr);
				}
				const map = new Map<string, WrongWordEntry>();
				for (const entry of bakVal.data.entries) {
					map.set(entry.word, entry);
				}
				return {
					entries: map,
					info: {
						source: 'online_cache',
						version: bakVal.data.dictionaryVersion,
						count: bakVal.data.entries.length,
						updatedAt: bakVal.data.updatedAt,
						isLarge: bakVal.isLarge
					}
				};
			}
		}
	} catch (bakErr) {
		Logger.error('[ProofreadingManager] 读取基础错词库备份失败:', bakErr);
	}

	return null;
}

export async function executeUpdateBasicDictionaryOp(ctx: RemoteDictUpdaterContext): Promise<DictUpdateResult> {
	if (ctx.isUpdatingDict) {
		return {
			status: 'failed',
			failureReason: 'concurrent_error',
			errorMessage: 'Another update is already in progress'
		};
	}

	ctx.isUpdatingDict = true;

	try {
		let response;
		try {
			response = await requestUrl({
				url: BASIC_DICT_CONFIG.REMOTE_URL,
				method: 'GET',
				headers: { Accept: 'application/json' }
			});
		} catch (netErr) {
			return {
				status: 'failed',
				failureReason: 'network_error',
				errorMessage: netErr instanceof Error ? netErr.message : String(netErr)
			};
		}

		if (ctx.isDisposed) {
			return { status: 'failed', failureReason: 'concurrent_error', errorMessage: t('common.operation-failed') };
		}

		if (response.status !== 200) {
			return {
				status: 'failed',
				failureReason: 'network_error',
				errorMessage: `HTTP ${response.status}`
			};
		}

		const jsonText = response.text;
		let parsed: unknown;
		try {
			parsed = JSON.parse(jsonText);
		} catch {
			return {
				status: 'failed',
				failureReason: 'corrupt_data',
				errorMessage: 'Failed to parse JSON response'
			};
		}

		const validation = validateBasicWrongWordsJson(parsed, jsonText);
		if (!validation.valid || !validation.data) {
			return {
				status: 'failed',
				failureReason: 'validation_error',
				errorMessage: validation.error || 'Invalid dictionary format'
			};
		}

		const data = validation.data;

		if (ctx.basicDictInfo.source === 'online_cache' && ctx.basicDictInfo.version === data.dictionaryVersion) {
			return {
				status: 'already-current',
				version: data.dictionaryVersion,
				count: data.entries.length,
				updatedAt: data.updatedAt,
				isLarge: validation.isLarge
			};
		}

		const candidateBuiltinMap = new Map<string, WrongWordEntry>();
		for (const entry of data.entries) {
			candidateBuiltinMap.set(entry.word, entry);
		}

		const candidateMatcher = new ACMatcher();
		for (const [word, entry] of ctx.dictData.userWrongWords.entries()) {
			candidateMatcher.insert(word, 'user_wrong', `user_wrong_${word}`, entry);
		}
		if (ctx.settings.proofreading?.enableBuiltin !== false) {
			for (const [word, entry] of candidateBuiltinMap.entries()) {
				if (!ctx.dictData.userWrongWords.has(word)) {
					candidateMatcher.insert(word, 'builtin', `builtin_wrong_${word}`, entry);
				}
			}
		}
		for (const [word, entry] of ctx.dictData.sensitiveWords.entries()) {
			candidateMatcher.insert(word, 'user_sensitive', `sensitive_${word}`, entry);
		}
		for (const [word, entry] of ctx.dictData.synonyms.entries()) {
			candidateMatcher.insert(word, 'user_synonym', `synonym_${word}`, entry);
		}
		candidateMatcher.build();

		const adapter = ctx.app.vault.adapter;
		const dictDir = ctx.getDictDir();
		const cachePath = `${dictDir}/${BASIC_DICT_CONFIG.CACHE_FILENAME}`;
		const backupPath = `${dictDir}/${BASIC_DICT_CONFIG.CACHE_FILENAME}.bak`;
		const tempPath = `${dictDir}/${BASIC_DICT_CONFIG.CACHE_FILENAME}.tmp`;

		let backupCreated = false;
		try {
			await ensureDictDirOp(ctx);
			if (await adapter.exists(cachePath)) {
				const existingContent = await adapter.read(cachePath);
				await adapter.write(backupPath, existingContent);
				backupCreated = true;
			}
			await adapter.write(tempPath, jsonText);
			const persistedTemp = await adapter.read(tempPath);
			const persistedValidation = validateBasicWrongWordsJson(JSON.parse(persistedTemp), persistedTemp);
			if (!persistedValidation.valid) {
				throw new Error('Temporary dictionary cache verification failed');
			}
			await adapter.write(cachePath, persistedTemp);
		} catch (diskErr) {
			if (backupCreated) {
				try {
					const bakContent = await adapter.read(backupPath);
					await adapter.write(cachePath, bakContent);
				} catch {
					// safe
				}
			}
			return {
				status: 'failed',
				failureReason: 'disk_error',
				errorMessage: diskErr instanceof Error ? diskErr.message : String(diskErr)
			};
		}

		try {
			if (await adapter.exists(tempPath)) {
				await adapter.remove(tempPath);
			}
		} catch (cleanupError) {
			Logger.warn('[ProofreadingManager] 清理基础错词库临时文件失败:', cleanupError);
		}

		if (ctx.isDisposed) {
			return {
				status: 'failed',
				failureReason: 'concurrent_error',
				errorMessage: t('common.operation-failed')
			};
		}

		if (ctx.settings.proofreading?.enableBuiltin !== false) {
			ctx.dictData.builtinWrongWords = candidateBuiltinMap;
		}
		ctx.acMatcher = candidateMatcher;
		ctx.updateCachedMaxPatternLength();
		ctx.basicDictInfo = {
			source: 'online_cache',
			version: data.dictionaryVersion,
			count: data.entries.length,
			updatedAt: data.updatedAt,
			isLarge: validation.isLarge
		};

		ctx.notifyRefresh();

		return {
			status: 'updated',
			version: data.dictionaryVersion,
			count: data.entries.length,
			updatedAt: data.updatedAt,
			isLarge: validation.isLarge
		};
	} finally {
		ctx.isUpdatingDict = false;
	}
}

export async function loadDeDiDeLexiconCacheOp(
	ctx: RemoteDictUpdaterContext
): Promise<{ lexicon: DeDiDeLexicon; info: BasicDictInfo } | null> {
	const adapter = ctx.app.vault.adapter;
	const dictDir = ctx.getDictDir();
	const cachePath = `${dictDir}/${DEDIDE_DICT_CONFIG.CACHE_FILENAME}`;
	const backupPath = `${dictDir}/${DEDIDE_DICT_CONFIG.CACHE_FILENAME}.bak`;

	try {
		if (await adapter.exists(cachePath)) {
			const content = await adapter.read(cachePath);
			const parsed: unknown = JSON.parse(content);
			const val = validateDeDiDeLexiconJson(parsed, content);
			if (val.valid && val.data) {
				return {
					lexicon: val.data,
					info: {
						source: 'online_cache',
						version: val.data.dictionaryVersion,
						count: val.count || 0,
						updatedAt: val.data.updatedAt,
						isLarge: val.isLarge
					}
				};
			} else {
				Logger.warn('[ProofreadingManager] DeDiDe词典缓存校验失败:', val.error);
			}
		}
	} catch (err) {
		Logger.error('[ProofreadingManager] 读取DeDiDe词典主缓存失败:', err);
	}

	try {
		if (await adapter.exists(backupPath)) {
			const bakContent = await adapter.read(backupPath);
			const bakParsed: unknown = JSON.parse(bakContent);
			const bakVal = validateDeDiDeLexiconJson(bakParsed, bakContent);
			if (bakVal.valid && bakVal.data) {
				Logger.info('[ProofreadingManager] 从备份文件恢复DeDiDe词典缓存');
				try {
					if (ctx.isDisposed) return null;
					await ensureDictDirOp(ctx);
					if (ctx.isDisposed) return null;
					await adapter.write(cachePath, bakContent);
				} catch (writeErr) {
					Logger.warn('[ProofreadingManager] 写回恢复的主缓存失败:', writeErr);
				}
				return {
					lexicon: bakVal.data,
					info: {
						source: 'online_cache',
						version: bakVal.data.dictionaryVersion,
						count: bakVal.count || 0,
						updatedAt: bakVal.data.updatedAt,
						isLarge: bakVal.isLarge
					}
				};
			}
		}
	} catch (bakErr) {
		Logger.error('[ProofreadingManager] 读取DeDiDe词典备份失败:', bakErr);
	}

	return null;
}

export async function executeUpdateDeDiDeLexiconOp(ctx: RemoteDictUpdaterContext): Promise<DictUpdateResult> {
	if (ctx.isUpdatingDeDiDe) {
		return {
			status: 'failed',
			failureReason: 'concurrent_error',
			errorMessage: 'Another update is already in progress'
		};
	}

	ctx.isUpdatingDeDiDe = true;

	try {
		let response;
		try {
			response = await requestUrl({
				url: DEDIDE_DICT_CONFIG.REMOTE_URL,
				method: 'GET',
				headers: { Accept: 'application/json' }
			});
		} catch (netErr) {
			return {
				status: 'failed',
				failureReason: 'network_error',
				errorMessage: netErr instanceof Error ? netErr.message : String(netErr)
			};
		}

		if (ctx.isDisposed) {
			return { status: 'failed', failureReason: 'concurrent_error', errorMessage: t('common.operation-failed') };
		}

		if (response.status !== 200) {
			return {
				status: 'failed',
				failureReason: 'network_error',
				errorMessage: `HTTP ${response.status}`
			};
		}

		const jsonText = response.text;
		let parsed: unknown;
		try {
			parsed = JSON.parse(jsonText);
		} catch {
			return {
				status: 'failed',
				failureReason: 'corrupt_data',
				errorMessage: 'Failed to parse JSON response'
			};
		}

		const validation = validateDeDiDeLexiconJson(parsed, jsonText);
		if (!validation.valid || !validation.data) {
			return {
				status: 'failed',
				failureReason: 'validation_error',
				errorMessage: validation.error || 'Invalid dictionary format'
			};
		}

		const data = validation.data;

		if (ctx.dedideDictInfo.source === 'online_cache' && ctx.dedideDictInfo.version === data.dictionaryVersion) {
			return {
				status: 'already-current',
				version: data.dictionaryVersion,
				count: validation.count || 0,
				updatedAt: data.updatedAt,
				isLarge: validation.isLarge
			};
		}

		const wasDownloaded = ctx.dedideDictInfo.source === 'online_cache';

		if (!wasDownloaded && ctx.settings.proofreading) {
			ctx.settings.proofreading.enableDeDiDe = false;
			await ctx.saveSettings();
		}

		const candidateScanner = wasDownloaded && ctx.settings.proofreading?.enableDeDiDe
			? new DeDiDeScanner(data)
			: null;

		const adapter = ctx.app.vault.adapter;
		const dictDir = ctx.getDictDir();
		const cachePath = `${dictDir}/${DEDIDE_DICT_CONFIG.CACHE_FILENAME}`;
		const backupPath = `${dictDir}/${DEDIDE_DICT_CONFIG.CACHE_FILENAME}.bak`;
		const tempPath = `${dictDir}/${DEDIDE_DICT_CONFIG.CACHE_FILENAME}.tmp`;

		let backupCreated = false;
		try {
			await ensureDictDirOp(ctx);
			if (await adapter.exists(cachePath)) {
				const existingContent = await adapter.read(cachePath);
				await adapter.write(backupPath, existingContent);
				backupCreated = true;
			}
			await adapter.write(tempPath, jsonText);
			const persistedTemp = await adapter.read(tempPath);
			const persistedValidation = validateDeDiDeLexiconJson(JSON.parse(persistedTemp), persistedTemp);
			if (!persistedValidation.valid) {
				throw new Error('Temporary dictionary cache verification failed');
			}
			await adapter.write(cachePath, persistedTemp);
		} catch (diskErr) {
			if (backupCreated) {
				try {
					const bakContent = await adapter.read(backupPath);
					await adapter.write(cachePath, bakContent);
				} catch {
					// safe
				}
			}
			return {
				status: 'failed',
				failureReason: 'disk_error',
				errorMessage: diskErr instanceof Error ? diskErr.message : String(diskErr)
			};
		}

		try {
			if (await adapter.exists(tempPath)) {
				await adapter.remove(tempPath);
			}
		} catch (cleanupError) {
			Logger.warn('[ProofreadingManager] 清理DeDiDe词典临时文件失败:', cleanupError);
		}

		if (ctx.isDisposed) {
			return {
				status: 'failed',
				failureReason: 'concurrent_error',
				errorMessage: t('common.operation-failed')
			};
		}

		ctx.dedideScanner = candidateScanner;
		ctx.dedideDictInfo = {
			source: 'online_cache',
			version: data.dictionaryVersion,
			count: validation.count || 0,
			updatedAt: data.updatedAt,
			isLarge: validation.isLarge
		};

		ctx.notifyRefresh();

		return {
			status: 'updated',
			version: data.dictionaryVersion,
			count: validation.count || 0,
			updatedAt: data.updatedAt,
			isLarge: validation.isLarge
		};
	} finally {
		ctx.isUpdatingDeDiDe = false;
	}
}
