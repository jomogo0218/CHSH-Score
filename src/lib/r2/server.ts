import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export function hasR2Credentials(): boolean {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY &&
      process.env.R2_BUCKET_NAME,
  );
}

export function getR2Client(): S3Client | null {
  if (!hasR2Credentials()) return null;
  return new S3Client({
    region: "auto",
    endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
}

export async function putR2Object(params: {
  key: string;
  body: Buffer;
  contentType: string;
}): Promise<void> {
  const client = getR2Client();
  if (!client) throw new Error("R2 憑證未設定");

  await client.send(
    new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
    }),
  );
}

export async function deleteR2Object(key: string): Promise<void> {
  const client = getR2Client();
  if (!client) throw new Error("R2 憑證未設定");
  const safe = key.replace(/^\/+/, "").slice(0, 512);
  if (!safe || safe.includes("..")) {
    throw new Error("無效的物件路徑");
  }
  await client.send(
    new DeleteObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: safe,
    }),
  );
}

/** 從公開網址還原 R2 object key；非本站 URL 回傳 null */
export function r2KeyFromPublicUrl(photoUrl: string): string | null {
  const raw = photoUrl.trim();
  if (!raw || raw.startsWith("data:")) return null;

  const base = process.env.NEXT_PUBLIC_CF_R2_PUBLIC_URL?.replace(/\/$/, "");
  if (base && raw.startsWith(`${base}/`)) {
    try {
      return decodeURIComponent(raw.slice(base.length + 1).split("?")[0]);
    } catch {
      return raw.slice(base.length + 1).split("?")[0];
    }
  }

  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/^\/+/, "");
    if (
      path.startsWith("inspections/") ||
      path.startsWith("fix-reports/") ||
      path.startsWith("lunch/")
    ) {
      return decodeURIComponent(path);
    }
  } catch {
    /* ignore */
  }
  return null;
}

export type R2BucketUsage = {
  configured: boolean;
  bucket: string | null;
  objectCount: number;
  usedBytes: number;
};

/** 列出 bucket 內物件總數與總位元組（分頁加總；最長約 20 秒）。 */
export async function getR2BucketUsage(): Promise<R2BucketUsage> {
  const client = getR2Client();
  const bucket = process.env.R2_BUCKET_NAME ?? null;
  if (!client || !bucket) {
    return {
      configured: false,
      bucket,
      objectCount: 0,
      usedBytes: 0,
    };
  }

  let objectCount = 0;
  let usedBytes = 0;
  let continuationToken: string | undefined;
  const deadline = Date.now() + 20_000;
  let pages = 0;

  do {
    if (Date.now() > deadline || pages >= 40) break;
    pages += 1;
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken: continuationToken,
        MaxKeys: 1000,
      }),
    );
    for (const obj of res.Contents ?? []) {
      objectCount += 1;
      usedBytes += obj.Size ?? 0;
    }
    continuationToken = res.IsTruncated
      ? res.NextContinuationToken
      : undefined;
  } while (continuationToken);

  return {
    configured: true,
    bucket,
    objectCount,
    usedBytes,
  };
}
