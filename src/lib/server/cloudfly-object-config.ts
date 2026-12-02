import 'server-only';

export function readCloudflyObjectConfig() {
  const endpoint=process.env.CLOUDFLY_S3_ENDPOINT?.trim();
  const bucket=process.env.CLOUDFLY_S3_BUCKET?.trim();
  const accessKeyId=process.env.CLOUDFLY_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey=process.env.CLOUDFLY_S3_SECRET_ACCESS_KEY?.trim();
  if (endpoint!=='https://s3.cloudfly.vn' || !bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || !accessKeyId || !secretAccessKey) return null;
  return {endpoint,bucket,region:process.env.CLOUDFLY_S3_REGION?.trim()||'hn',accessKeyId,secretAccessKey};
}
