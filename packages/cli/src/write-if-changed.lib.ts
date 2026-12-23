import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const writeIfChanged = async (path: string, content: string): Promise<boolean> => {
  if (existsSync(path) && (await fs.readFile(path, 'utf8')) === content) return false;

  const dir = dirname(path);
  await fs.mkdir(dir, { recursive: true });
  // Keep the temporary file on the same filesystem so readers only see complete output.
  const temporary = join(dir, `.${globalThis.crypto.randomUUID()}.tmp`);
  const file = await fs.open(temporary, 'wx');
  let published = false;
  try {
    try {
      await file.writeFile(content, 'utf8');
    } finally {
      await file.close();
    }
    await fs.rename(temporary, path);
    published = true;
    return true;
  } finally {
    if (!published) await fs.rm(temporary, { force: true });
  }
};
