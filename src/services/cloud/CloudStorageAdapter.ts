import type { RequestUrlParam, RequestUrlResponse } from 'obsidian';
import type {
	CloudConnectionResult,
	CloudListResult,
	CloudObjectMeta,
} from '../../types/cloudSnapshot';

export type CloudHttpRequester = (
	params: RequestUrlParam
) => Promise<Pick<RequestUrlResponse, 'status' | 'headers' | 'text' | 'arrayBuffer'>>;

/**
 * 云端对象存储统一适配器接口
 * 同时由自建 S3/R2/OSS（S3StorageAdapter）与小狗工作室官方云（OfficialCloudStorageAdapter）实现。
 */
export interface CloudStorageAdapter {
	putObject(
		relativeKey: string,
		body: Uint8Array | string,
		contentType?: string
	): Promise<{ etag?: string }>;
	getObject(relativeKey: string): Promise<{ data: Uint8Array; etag?: string } | null>;
	headObject(
		relativeKey: string
	): Promise<{ exists: boolean; size?: number; etag?: string; lastModified?: number }>;
	listObjects(
		relativePrefix?: string,
		options?: { maxKeys?: number; continuationToken?: string }
	): Promise<CloudListResult>;
	listAllObjects(relativePrefix?: string, maxPages?: number): Promise<CloudObjectMeta[]>;
	deleteObject(relativeKey: string): Promise<void>;
	deleteObjects(relativeKeys: readonly string[], concurrency?: number): Promise<void>;
	testConnection(): Promise<CloudConnectionResult>;
}
