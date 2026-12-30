/**
 * 更新公告配置与判定服务
 *
 * 下次需要重新弹出新公告时：
 * 1. 修改 CURRENT_RELEASE_ANNOUNCEMENT 的 id（例如改为 '4.4.0'）和 versionLabel；
 * 2. 更新 src/i18n/{zh-CN,zh-TW,en,ja}.json 中的 release-note.* 文案。
 * 若后续小版本只想修复 Bug、不打扰用户，保持 id 不变或将 CURRENT_RELEASE_ANNOUNCEMENT 设为 null 即可。
 */
export interface ReleaseAnnouncementConfig {
	id: string;
	versionLabel: string;
	titleKey: string;
	bodyKey: string;
	confirmKey: string;
	websiteUrl?: string;
	changelogKey?: string;
	changelogUrl?: string;
}

export interface ReleaseNoteSegment {
	type: 'text' | 'link';
	value: string;
}

export const CURRENT_RELEASE_ANNOUNCEMENT: ReleaseAnnouncementConfig | null = {
	id: '4.3.6',
	versionLabel: 'v4.3.6',
	titleKey: 'release-note.title',
	bodyKey: 'release-note.body',
	confirmKey: 'release-note.confirm',
	websiteUrl: 'https://studio.chihirokk.online',
	changelogKey: 'release-note.view-changelog',
	changelogUrl: 'https://github.com/HatanoChihiro/obsidian-webnovel-assistant/releases/tag/4.3.6',
};

export function shouldShowReleaseAnnouncement(
	lastSeenId: string | undefined,
	announcement: ReleaseAnnouncementConfig | null,
	options?: { loadFailed?: boolean }
): boolean {
	if (options?.loadFailed) return false;
	if (!announcement || !announcement.id.trim()) return false;
	return (lastSeenId ?? '').trim() !== announcement.id.trim();
}

export function splitReleaseNoteBlocks(body: string): string[][] {
	const normalized = body.replace(/\r\n/g, '\n');
	return normalized
		.split(/\n{2,}/)
		.map(block => block.split('\n').map(line => line.trim()).filter(line => line.length > 0))
		.filter(lines => lines.length > 0);
}

export function parseTextWithUrl(text: string, url?: string): ReleaseNoteSegment[] {
	if (!url || !text.includes(url)) {
		return [{ type: 'text', value: text }];
	}
	const parts = text.split(url);
	const segments: ReleaseNoteSegment[] = [];
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (part.length > 0) {
			segments.push({ type: 'text', value: part });
		}
		if (i < parts.length - 1) {
			segments.push({ type: 'link', value: url });
		}
	}
	return segments;
}
