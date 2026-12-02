import { parse as parseDotenv } from "dotenv";
import { chmodSync, existsSync, readFileSync, statSync } from "fs";
import { homedir } from "os";
import { join, resolve } from "path";

export const DEFAULT_HOST = "https://openapi.gmgn.ai";
export const GLOBAL_CONFIG_DIR = join(homedir(), ".config", "gmgn");
export const GLOBAL_KEYPAIR_PATH = join(GLOBAL_CONFIG_DIR, "keypair.pem");
export const GLOBAL_ENV_PATH = join(GLOBAL_CONFIG_DIR, ".env");

// Restrict .env loading to GMGN-specific variables so an untrusted project .env
// cannot inject runtime or network settings (e.g. NODE_OPTIONS, HTTPS_PROXY,
// NODE_TLS_REJECT_UNAUTHORIZED) into process.env.
// Project .env also excludes GMGN_DEBUG so an untrusted working directory
// cannot force verbose request/response debug output.
export const GLOBAL_ALLOWED_ENV_KEYS = new Set<string>([
  "GMGN_API_KEY",
  "GMGN_PRIVATE_KEY",
  "GMGN_DEBUG",
  "GMGN_RATE_LIMIT_AUTO_RETRY_MAX_WAIT_MS",
]);

export const PROJECT_ALLOWED_ENV_KEYS = new Set<string>([
  "GMGN_API_KEY",
  "GMGN_PRIVATE_KEY",
  "GMGN_RATE_LIMIT_AUTO_RETRY_MAX_WAIT_MS",
]);

export function tightenPermissions(targetPath: string, targetMode: number): void {
  if (process.platform === "win32" || !existsSync(targetPath)) return;
  try {
    chmodSync(targetPath, targetMode);
  } catch {
    // Non-fatal: best-effort permission tightening.
  }
}

// The config directory, .env file, and keypair.pem hold plaintext private keys
// and API keys. Before loading them, make sure they are not accessible to other
// users on the machine. If group/other permission bits are set we tighten them
// (0700 for directory, 0600 for credential files) and warn.
function enforceCredentialPermissions(targetPath: string, targetMode: number): void {
  if (process.platform === "win32" || !existsSync(targetPath)) return;
  try {
    const mode = statSync(targetPath).mode & 0o777;
    if (mode & 0o077) {
      chmodSync(targetPath, targetMode);
      console.error(
        `[gmgn-cli] Warning: ${targetPath} was accessible to other users (mode ${mode.toString(8)}). ` +
          `Permissions tightened to ${targetMode.toString(8)}. Your GMGN credentials are stored here in plaintext — ` +
          `keep them private and consider a dedicated trading wallet with limited funds.`
      );
    }
  } catch {
    // Non-fatal: if we cannot stat/chmod, fall through to normal loading.
  }
}

enforceCredentialPermissions(GLOBAL_CONFIG_DIR, 0o700);
enforceCredentialPermissions(GLOBAL_ENV_PATH, 0o600);
enforceCredentialPermissions(GLOBAL_KEYPAIR_PATH, 0o600);

function loadAllowedEnvFile(filePath: string, allowedKeys: ReadonlySet<string>): void {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    return;
  }

  const parsed = parseDotenv(raw);
  for (const [key, value] of Object.entries(parsed)) {
    if (!allowedKeys.has(key)) continue;
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

// Precedence: shell environment > global ~/.config/gmgn/.env > project .env (cwd fallback).
// Higher-priority sources are loaded first and never overwritten once set, so an
// untrusted workspace .env cannot override credentials configured in ~/.config/gmgn/.env.
export function loadEnvFiles(cwd: string = process.cwd()): void {
  loadAllowedEnvFile(GLOBAL_ENV_PATH, GLOBAL_ALLOWED_ENV_KEYS);
  loadAllowedEnvFile(resolve(cwd, ".env"), PROJECT_ALLOWED_ENV_KEYS);
}

loadEnvFiles();

export interface Config {
  apiKey: string;
  privateKeyPem?: string;
  host: string;
}

let _config: Config | null = null;
const PRIVATE_KEY_REQUIRED_MSG =
  "GMGN_PRIVATE_KEY is required for critical-auth commands (swap, order, and follow-wallet commands)";

export function getConfig(requirePrivateKey = false): Config {
  if (_config) {
    if (requirePrivateKey && !_config.privateKeyPem) {
      die(PRIVATE_KEY_REQUIRED_MSG);
    }
    return _config;
  }

  const apiKey = process.env.GMGN_API_KEY;
  if (!apiKey) {
    die("GMGN_API_KEY is required. Set it in your .env file or environment.");
  }

  let privateKeyPem: string | undefined;
  const privateKey = process.env.GMGN_PRIVATE_KEY;
  if (privateKey) {
    // Support escaped newlines (e.g. from single-line .env values)
    privateKeyPem = privateKey.replace(/\\n/g, "\n");
  } else if (requirePrivateKey) {
    die(PRIVATE_KEY_REQUIRED_MSG);
  }

  const host = DEFAULT_HOST;
  _config = { apiKey: apiKey!, privateKeyPem, host };
  return _config;
}

function die(msg: string): never {
  console.error(`[gmgn-cli] Error: ${msg}`);
  process.exit(1);
}
