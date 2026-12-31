import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Stored files may hold personal details: their names must not be guessable. */

const s3 = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>> }));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class {
    send = async (cmd: { input: Record<string, unknown> }) => {
      s3.sent.push(cmd.input);
      return {};
    };
  },
  PutObjectCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
  GetObjectCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
  DeleteObjectCommand: class {
    constructor(public input: Record<string, unknown>) {}
  },
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: vi.fn(async () => 'https://signed.example/put') }));

const cld = vi.hoisted(() => ({ publicIds: [] as string[], destroyed: [] as Array<[string, Record<string, unknown>]> }));
vi.mock('cloudinary', () => ({
  v2: {
    config: () => undefined,
    uploader: {
      upload_stream: (opts: { folder: string; public_id: string }, cb: (e: unknown, r: unknown) => void) => ({
        end: () => {
          cld.publicIds.push(opts.public_id);
          cb(null, { secure_url: `https://res.cloudinary.com/demo/raw/upload/v1/${opts.folder}/${opts.public_id}` });
        },
      }),
      destroy: async (id: string, opts: Record<string, unknown>) => {
        cld.destroyed.push([id, opts]);
        return { result: 'ok' };
      },
    },
  },
}));

const oci = vi.hoisted(() => ({ objectNames: [] as string[] }));
vi.mock('oci-common', () => ({ SimpleAuthenticationDetailsProvider: class {}, Region: { fromRegionId: () => ({}) } }));
vi.mock('oci-objectstorage', () => ({
  ObjectStorageClient: class {
    getBucket = async () => ({});
    putObject = async (req: { objectName: string }) => {
      oci.objectNames.push(req.objectName);
      return { opcRequestId: 'req1' };
    };
    createPreauthenticatedRequest = async () => ({ preauthenticatedRequest: { accessUri: '/p/TOKEN/n/ns/b/bk/o/x' } });
  },
  models: { CreatePreauthenticatedRequestDetails: { AccessType: { ObjectRead: 'ObjectRead' } }, CreateBucketDetails: { PublicAccessType: {} } },
}));

import { R2Provider } from '@/lib/storage/r2';
import { CloudinaryProvider, cloudinaryIdFromUrl } from '@/lib/storage/cloudinary';
import { OracleProvider } from '@/lib/storage/oracle';

const RANDOM = /document_[0-9a-f]{32}/;

beforeEach(() => {
  s3.sent.length = 0;
  cld.publicIds.length = 0;
  cld.destroyed.length = 0;
  oci.objectNames.length = 0;
  vi.stubEnv('R2_ACCOUNT_ID', 'acc');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'k');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 's');
  vi.stubEnv('R2_BUCKET_NAME', 'bucket');
  vi.stubEnv('R2_PUBLIC_URL', 'https://pub.r2.dev');
  vi.stubEnv('CLOUDINARY_CLOUD_NAME', 'demo');
  vi.stubEnv('CLOUDINARY_API_KEY', 'k');
  vi.stubEnv('CLOUDINARY_API_SECRET', 's');
  for (const k of ['OCI_TENANCY_OCID', 'OCI_USER_OCID', 'OCI_FINGERPRINT', 'OCI_REGION', 'OCI_NAMESPACE', 'OCI_BUCKET_NAME', 'OCI_PRIVATE_KEY']) vi.stubEnv(k, 'x');
});

describe('object names', () => {
  it('R2 uploads and presigned uploads use 128-bit random names', async () => {
    const r2 = new R2Provider();
    const a = await r2.uploadFile(Buffer.from('a'), 'filled-documents/job', 'application/pdf');
    const b = await r2.uploadFile(Buffer.from('b'), 'filled-documents/job', 'application/pdf');
    expect(a).toMatch(new RegExp(`^https://pub\\.r2\\.dev/filled-documents/job/${RANDOM.source}\\.pdf$`));
    expect(a).not.toBe(b);
    expect((await r2.createPresignedUpload({ fileName: 'x.pdf' })).key).toMatch(RANDOM);
  });
  it('Cloudinary uploads use 128-bit random public ids', async () => {
    const c = new CloudinaryProvider();
    await c.uploadFile(Buffer.from('a'), 'filled-documents');
    await c.uploadFile(Buffer.from('b'), 'filled-documents');
    expect(cld.publicIds[0]).toMatch(new RegExp(`^${RANDOM.source}$`));
    expect(cld.publicIds[0]).not.toBe(cld.publicIds[1]);
  });
  it('Oracle uploads use 128-bit random object names', async () => {
    const o = new OracleProvider();
    await o.uploadFile(Buffer.from('a'), 'filled-documents');
    expect(oci.objectNames[0]).toMatch(new RegExp(`^filled-documents/${RANDOM.source}$`));
  });
});

describe('Cloudinary delete by URL', () => {
  it('derives the public id and resource type from the URL uploadFile returned', async () => {
    expect(cloudinaryIdFromUrl('https://res.cloudinary.com/demo/raw/upload/v17/filled-documents/j1/document_ab.docx')).toEqual({ publicId: 'filled-documents/j1/document_ab.docx', resourceType: 'raw' });
    expect(cloudinaryIdFromUrl('https://res.cloudinary.com/demo/image/upload/v1/photos/p1.jpg')).toEqual({ publicId: 'photos/p1', resourceType: 'image' });
    expect(cloudinaryIdFromUrl('legacy/public_id')).toEqual({ publicId: 'legacy/public_id', resourceType: 'image' });
    await new CloudinaryProvider().deleteFile('https://res.cloudinary.com/demo/raw/upload/v1/filled-documents/document_cd');
    expect(cld.destroyed[0]).toEqual(['filled-documents/document_cd', expect.objectContaining({ resource_type: 'raw' })]);
  });
});
