import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

const MAX_FILES = 12_000;
const MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 200 * 1024 * 1024;

export async function extractZip(data: Buffer, destination: string): Promise<number> {
  const zip = new AdmZip(data);
  const entries = zip.getEntries();
  if (entries.length > MAX_FILES) throw new Error('ZIP contains too many entries');
  let total = 0;
  let files = 0;
  const paths = new Set<string>();

  // Check the entire central directory before writing any files.
  for (const entry of entries) {
    const name = entry.entryName;
    const parts = name.split('/').filter(Boolean);
    const normalized = parts.join('/');
    if (!name || name.includes('\\') || name.startsWith('/') || name.includes('\0') ||
        parts.some((part) => part === '.' || part === '..' || part.includes(':')) ||
        !normalized || /[\x00-\x1f]/.test(name)) {
      throw new Error(`Unsafe ZIP entry path: ${JSON.stringify(name)}`);
    }
    // Detect Unix symlinks; no linked files are allowed within the deployment.
    const unixMode = (entry.header.attr >>> 16) & 0xffff;
    if ((unixMode & 0xf000) === 0xa000) throw new Error(`ZIP symlink not allowed: ${name}`);
    const key = normalized.toLowerCase();
    if (paths.has(key)) throw new Error(`Duplicate or case-ambiguous ZIP entry: ${name}`);
    paths.add(key);
    if (!entry.isDirectory) {
      if (!Number.isSafeInteger(entry.header.size) || entry.header.size < 0) {
        throw new Error(`Invalid uncompressed entry size: ${name}`);
      }
      total += entry.header.size;
      files += 1;
      if (entry.header.size > MAX_SINGLE_FILE_BYTES || total > MAX_UNCOMPRESSED_BYTES) {
        throw new Error('ZIP exceeds uncompressed file size limits');
      }
    }
  }

  for (const entry of entries) {
    const fullPath = path.resolve(destination, ...entry.entryName.split('/'));
    if (!fullPath.startsWith(path.resolve(destination) + path.sep)) {
      throw new Error(`ZIP entry escapes destination: ${entry.entryName}`);
    }
    if (entry.isDirectory) {
      await mkdir(fullPath, { recursive: true });
    } else {
      const content = entry.getData();
      if (content.length !== entry.header.size) throw new Error(`Invalid entry size: ${entry.entryName}`);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content, { flag: 'wx' });
    }
  }
  return files;
}
