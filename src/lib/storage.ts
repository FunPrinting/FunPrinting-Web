/**
 * Storage Abstraction Layer
 *
 * Provides a unified interface for file storage operations across multiple providers.
 * Supports Cloudflare R2, Oracle Cloud Object Storage, and Cloudinary.
 */

export interface StorageProvider {
  uploadFile(buffer: Buffer, folder: string, mimetype?: string): Promise<string>;
  getFileUrl(fileUrl: string, filename?: string): string;
  getDownloadableFileUrl(fileUrl: string, filename?: string): string;
  deleteFile(identifier: string): Promise<void>;
}

import { CloudinaryProvider } from './storage/cloudinary';
import { OracleProvider } from './storage/oracle';
import { R2Provider, isR2Configured, type PresignedUploadResult } from './storage/r2';

export { getFileExtension, getMimeType } from './storage/utils';
export { isR2Configured, type PresignedUploadResult };

let storageProvider: StorageProvider | null = null;
let cachedProviderName: string | null = null;

export function resolveStorageProviderName(): 'r2' | 'oracle' | 'cloudinary' {
  const explicit = process.env.STORAGE_PROVIDER?.trim().toLowerCase();
  if (explicit === 'r2') return 'r2';
  if (explicit === 'oracle') return 'oracle';
  if (explicit === 'cloudinary') return 'cloudinary';
  // If STORAGE_PROVIDER is omitted but Cloudflare R2 env vars are configured, prefer R2
  if (isR2Configured()) return 'r2';
  return 'cloudinary';
}

export type StorageProviderName = ReturnType<typeof resolveStorageProviderName>;

function createProvider(name: StorageProviderName): StorageProvider {
  switch (name) {
    case 'r2':
      return new R2Provider();
    case 'oracle':
      return new OracleProvider();
    case 'cloudinary':
    default:
      return new CloudinaryProvider();
  }
}

function getStorageProvider(name: StorageProviderName = resolveStorageProviderName()): StorageProvider {
  if (storageProvider && cachedProviderName === name) {
    return storageProvider;
  }
  // A file recorded under another provider than the active one gets its own instance
  if (name !== resolveStorageProviderName()) return createProvider(name);
  storageProvider = createProvider(name);
  cachedProviderName = name;
  return storageProvider;
}

/**
 * Create a short-lived presigned PUT URL for direct browser-to-storage uploads (R2).
 * Returns null if the active storage provider does not support presigned browser uploads.
 */
export async function createPresignedUpload(opts: {
  folder?: string;
  fileName?: string;
  contentType?: string;
  expiresInSeconds?: number;
}): Promise<PresignedUploadResult | null> {
  if (resolveStorageProviderName() !== 'r2' || !isR2Configured()) {
    return null;
  }
  const r2 = new R2Provider();
  return r2.createPresignedUpload(opts);
}

/** Upload a file to the configured storage provider. */
export const uploadFile = async (
  buffer: Buffer,
  folder: string = 'print-service',
  mimetype?: string
): Promise<string> => {
  const provider = getStorageProvider();
  return provider.uploadFile(buffer, folder, mimetype);
};

/** Get a file URL (for display/embedding). */
export const getFileUrl = (fileUrl: string, filename: string = 'document'): string => {
  const provider = getStorageProvider();
  return provider.getFileUrl(fileUrl, filename);
};

/** Get a downloadable file URL. */
export const getDownloadableFileUrl = (
  fileUrl: string,
  filename: string = 'document'
): string => {
  const provider = getStorageProvider();
  return provider.getDownloadableFileUrl(fileUrl, filename);
};

/**
 * Delete a file from storage. `identifier` is the URL uploadFile returned (every
 * provider accepts it). `providerName`: the provider the file was uploaded to, when
 * it may differ from the active one.
 */
export const deleteFile = async (identifier: string, providerName?: StorageProviderName): Promise<void> => {
  const provider = getStorageProvider(providerName);
  return provider.deleteFile(identifier);
};

// Export for backward compatibility (legacy function name)
export const uploadToCloudinary = uploadFile;
export const deleteFromCloudinary = deleteFile;
