import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

const ROOT_ENV_PATH = fileURLToPath(new URL('../../../.env', import.meta.url));

export function loadEnvFile(path = ROOT_ENV_PATH) {
  return dotenv.config({ path, quiet: true });
}

loadEnvFile();
