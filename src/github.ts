import { createHash } from 'node:crypto';
import type { ArtifactSource } from './config.js';

export type ReleaseInfo = {
  tag_name: string;
  html_url: string;
  assets: Array<{
    name: string;
    size: number;
    digest?: string | null;
    browser_download_url: string;
    url: string;
  }>;
};

const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;
const USER_AGENT = 'web-deployments/1.0 (GitHub release downloader)';

function headers(): HeadersInit {
  const result: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
  };
  if (process.env.GITHUB_TOKEN) result.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return result;
}

export function selectAsset(release: ReleaseInfo, pattern: string): ReleaseInfo['assets'][number] {
  const regex = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')).join('.*') + '$');
  const matching = release.assets.filter((asset) => regex.test(asset.name));
  if (matching.length !== 1) {
    throw new Error(`Expected exactly one asset matching ${pattern} in ${release.tag_name}; got ${matching.length}: ${matching.map((a) => a.name).join(', ')}`);
  }
  const asset = matching[0]!;
  if (asset.size > MAX_ARTIFACT_BYTES) throw new Error(`Artifact too large: ${asset.name} (${asset.size} bytes)`);
  return asset;
}

export async function resolveRelease(source: ArtifactSource, fetcher: typeof fetch = fetch): Promise<ReleaseInfo> {
  const endpoint = source.release === 'latest'
    ? 'latest'
    : `tags/${encodeURIComponent(source.release)}`;
  const url = `https://api.github.com/repos/${source.repository}/releases/${endpoint}`;
  const response = await fetcher(url, { headers: headers(), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new Error(`GitHub release lookup failed (HTTP ${response.status}): ${url}`);
  }
  return await response.json() as ReleaseInfo;
}

/** Download with an explicit bound, rather than buffering an unbounded response. */
export async function downloadAsset(
  asset: ReleaseInfo['assets'][number],
  fetcher: typeof fetch = fetch
): Promise<Buffer> {
  // The browser URL is public and redirects to GitHub's CDN. For private repos,
  // request the API asset endpoint with octet-stream content negotiation instead.
  const privateAsset = Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_PRIVATE_ASSETS === 'true');
  const url = privateAsset ? asset.url : asset.browser_download_url;
  const requestHeaders: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (privateAsset) {
    const endpoint = new URL(url);
    if (endpoint.origin !== 'https://api.github.com' || endpoint.username || endpoint.password) {
      throw new Error('Private asset URL must use https://api.github.com');
    }
    requestHeaders.Accept = 'application/octet-stream';
    requestHeaders.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    requestHeaders['X-GitHub-Api-Version'] = '2022-11-28';
  }
  const response = await fetcher(url, { headers: requestHeaders, redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`Cannot download ${asset.name}: HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_ARTIFACT_BYTES) throw new Error(`Artifact exceeds ${MAX_ARTIFACT_BYTES} bytes`);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_ARTIFACT_BYTES) {
      throw new Error(`Artifact exceeds ${MAX_ARTIFACT_BYTES} bytes`);
    }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks, length);
  if (asset.size && buffer.length !== asset.size) {
    throw new Error(`Incomplete download for ${asset.name}: expected ${asset.size}, got ${buffer.length}`);
  }
  if (asset.digest?.startsWith('sha256:')) {
    const actual = createHash('sha256').update(buffer).digest('hex');
    if (actual !== asset.digest.slice(7).toLowerCase()) throw new Error(`SHA-256 mismatch for ${asset.name}`);
  }
  return buffer;
}
