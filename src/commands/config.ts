import { Command } from "commander";
import * as crypto from "crypto";
import * as fs from "fs";
import { OpenApiClient } from "../client/OpenApiClient.js";
import {
  DEFAULT_HOST,
  GLOBAL_CONFIG_DIR,
  GLOBAL_ENV_PATH,
  GLOBAL_KEYPAIR_PATH,
  loadEnvFiles,
  tightenPermissions,
} from "../config.js";

const GMGN_CONFIG_DIR = GLOBAL_CONFIG_DIR;
const KEYPAIR_FILE = GLOBAL_KEYPAIR_PATH;
const ENV_FILE = GLOBAL_ENV_PATH;
const GMGN_API_URL = "https://gmgn.ai/ai/generateapi";

type Lang = "zh-CN" | "zh-TW" | "en";

function detectLang(): Lang {
  const locale =
    process.env.LANG ||
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    "en";
  const l = locale.toLowerCase();
  if (l.startsWith("zh_tw") || l.startsWith("zh-tw") || l.startsWith("zh_hk") || l.startsWith("zh-hk")) return "zh-TW";
  if (l.startsWith("zh")) return "zh-CN";
  return "en";
}

const MESSAGES = {
  linkGuide: {
    "zh-CN": (link: string) =>
      `请点击下方链接创建你的 GMGN API Key：\n${link}\n\n创建完成后，请勿在聊天中发送 API Key。请直接在本机终端运行以下命令，按提示无回显粘贴你的 API Key 完成配置与验证：\ngmgn-cli config --apply`,
    "zh-TW": (link: string) =>
      `請點擊下方連結建立你的 GMGN API Key：\n${link}\n\n建立完成後，請勿在聊天中發送 API Key。請直接在本機終端執行以下命令，按提示無回顯貼上你的 API Key 完成設定與驗證：\ngmgn-cli config --apply`,
    en: (link: string) =>
      `Please click the link below to create your GMGN API Key:\n${link}\n\nOnce created, do NOT send your API Key in chat. Run the following command directly in your local terminal and paste your API Key when prompted (input is hidden):\ngmgn-cli config --apply`,
  },
  applyArgRejected: {
    "zh-CN":
      "错误：出于安全原因，`--apply` 不接受命令行参数（避免 API Key 暴露在聊天记录、命令历史或进程参数中）。请直接在本机终端运行 `gmgn-cli config --apply` 并按提示无回显输入。",
    "zh-TW":
      "錯誤：出於安全原因，`--apply` 不接受命令列參數（避免 API Key 暴露在聊天紀錄、命令歷史或行程參數中）。請直接在本機終端執行 `gmgn-cli config --apply` 並按提示無回顯輸入。",
    en: "Error: For security reasons, `--apply` does not accept a value on the command line (to avoid exposing your API Key in chat logs, shell history, or process arguments). Run `gmgn-cli config --apply` directly in your local terminal and paste it when prompted.",
  },
  applyRequiresTty: {
    "zh-CN":
      "错误：`gmgn-cli config --apply` 仅支持在本机交互式终端中运行（不支持管道、重定向或非交互调用）。请直接在本机终端运行 `gmgn-cli config --apply` 并无回显输入你的 API Key。",
    "zh-TW":
      "錯誤：`gmgn-cli config --apply` 僅支援在本機互動式終端中執行（不支援管線、重新導向或非互動呼叫）。請直接在本機終端執行 `gmgn-cli config --apply` 並無回顯輸入你的 API Key。",
    en: "Error: `gmgn-cli config --apply` requires an interactive local terminal (piped, redirected, or non-interactive execution is not allowed). Run `gmgn-cli config --apply` directly in your local terminal and paste your API Key when prompted.",
  },
  applyPrompt: {
    "zh-CN": "请粘贴你的 GMGN API Key（输入不回显），按回车确认：",
    "zh-TW": "請貼上你的 GMGN API Key（輸入不回顯），按 Enter 確認：",
    en: "Paste your GMGN API Key (input hidden) and press Enter: ",
  },
  applyEmpty: {
    "zh-CN": "错误：未输入 API Key，已取消配置。",
    "zh-TW": "錯誤：未輸入 API Key，已取消設定。",
    en: "Error: API Key cannot be empty. Configuration cancelled.",
  },
  applyCancelled: {
    "zh-CN": "已取消配置。",
    "zh-TW": "已取消設定。",
    en: "Configuration cancelled.",
  },
  applyInvalidChars: {
    "zh-CN": "错误：API Key 不能包含换行符或空白字符。",
    "zh-TW": "錯誤：API Key 不能包含換行符號或空白字元。",
    en: "Error: API Key must not contain newline or whitespace characters.",
  },
  verifySuccess: {
    "zh-CN": "配置验证成功，可以开始使用了。",
    "zh-TW": "配置驗證成功，可以開始使用了。",
    en: "Configuration verified successfully. You are ready to use GMGN.",
  },
  verifyFail: {
    "zh-CN":
      "配置验证失败：API Key 与本地密钥不匹配。\n请确认：\n1. API Key 是否填写正确；\n2. 创建 API Key 时，是否使用的是页面自动填入的公钥。",
    "zh-TW":
      "配置驗證失敗：API Key 與本地密鑰不匹配。\n請確認：\n1. API Key 是否填寫正確；\n2. 創建 API Key 時，是否使用的是頁面自動填入的公鑰。",
    en: "Configuration verification failed: API Key does not match your local key pair.\nPlease confirm:\n1. Whether the API Key was entered correctly.\n2. Whether you used the public key that was pre-filled on the page when creating the API Key.",
  },
  verifyNetworkFail: {
    "zh-CN": "配置已写入，但验证请求失败（可能是网络问题）。你可以先尝试使用，如遇接口报错再重新配置。",
    "zh-TW": "配置已寫入，但驗證請求失敗（可能是網路問題）。你可以先嘗試使用，如遇介面報錯再重新配置。",
    en: "Configuration saved, but the verification request failed (possibly a network issue). You can try using it now and reconfigure if you encounter API errors.",
  },
};

function ensureConfigDir(): void {
  fs.mkdirSync(GMGN_CONFIG_DIR, { recursive: true, mode: 0o700 });
  tightenPermissions(GMGN_CONFIG_DIR, 0o700);
}

function getOrCreateKeypair(): string {
  ensureConfigDir();

  if (fs.existsSync(KEYPAIR_FILE)) {
    tightenPermissions(KEYPAIR_FILE, 0o600);
    const content = fs.readFileSync(KEYPAIR_FILE, "utf-8");
    const match = content.match(/(-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----)/);
    if (!match) {
      console.error("Error: keypair.pem exists but public key could not be parsed. Delete ~/.config/gmgn/keypair.pem and try again.");
      process.exit(1);
    }
    return match[1] + "\n";
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const publicPem = publicKey.export({ type: "spki", format: "pem" }) as string;
  const entry = `# Private Key\n${privatePem}\n# Public Key\n${publicPem}\n`;
  fs.writeFileSync(KEYPAIR_FILE, entry, { mode: 0o600 });
  tightenPermissions(KEYPAIR_FILE, 0o600);
  return publicPem;
}

function writeEnv(apiKey: string, privatePem: string): void {
  if (/[\r\n]/.test(apiKey)) {
    console.error("Error: API Key must not contain newline characters.");
    process.exit(1);
  }
  const pkOneLine = privatePem.replace(/\r?\n/g, "\\n");
  let existing = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf-8") : "";
  existing = existing
    .split("\n")
    .filter((l) => !/^GMGN_API_KEY=|^GMGN_PRIVATE_KEY=/.test(l))
    .join("\n")
    .trim();
  const content = (existing ? existing + "\n" : "") + `GMGN_API_KEY=${apiKey}\nGMGN_PRIVATE_KEY=${pkOneLine}\n`;
  ensureConfigDir();
  fs.writeFileSync(ENV_FILE, content, { mode: 0o600 });
  tightenPermissions(ENV_FILE, 0o600);
}

async function verify(apiKey: string, privateKeyPem: string): Promise<"ok" | "auth_fail" | "network_fail"> {
  try {
    const client = new OpenApiClient({ apiKey, privateKeyPem, host: DEFAULT_HOST });
    await client.getFollowWallet("sol", { limit: 1 });
    return "ok";
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    if (/401|403|unauthorized|forbidden|invalid.*key|key.*invalid|signature/i.test(message)) {
      return "auth_fail";
    }
    return "network_fail";
  }
}

function isInteractiveTerminal(): boolean {
  return Boolean(
    process.stdin.isTTY &&
      process.stdout.isTTY &&
      typeof process.stdin.setRawMode === "function"
  );
}

function readHiddenInput(prompt: string): Promise<string | null> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    const chars: string[] = [];
    let escapeState: "normal" | "esc" | "csi" | "ss3" = "normal";
    let settled = false;

    const cleanup = (): void => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.removeListener("error", onError);
      try {
        stdin.setRawMode(Boolean(wasRaw));
      } catch {
        // Ignore if stream is already closed.
      }
      stdin.pause();
    };

    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      process.stdout.write("\n");
      resolve(value);
    };

    const onEnd = (): void => finish(null);
    const onError = (): void => finish(null);

    const onData = (chunk: string): void => {
      const sanitized = chunk.replace(/\x1b\[20[01]~/g, "");
      for (let i = 0; i < sanitized.length; i++) {
        const ch = sanitized[i];
        const code = ch.charCodeAt(0);

        if (escapeState === "esc") {
          if (ch === "[") {
            escapeState = "csi";
            continue;
          }
          if (ch === "O") {
            escapeState = "ss3";
            continue;
          }
          escapeState = "normal";
        } else if (escapeState === "csi") {
          if (code >= 0x40 && code <= 0x7e) {
            escapeState = "normal";
          }
          continue;
        } else if (escapeState === "ss3") {
          escapeState = "normal";
          continue;
        }

        if (ch === "\x1b") {
          escapeState = "esc";
          continue;
        }
        if (ch === "\u0003") {
          finish(null);
          return;
        }
        if (ch === "\u0004") {
          finish(chars.length > 0 ? chars.join("") : null);
          return;
        }
        if (ch === "\r" || ch === "\n") {
          const rest = sanitized.slice(i + 1).replace(/[\r\n]/g, "");
          if (rest.length > 0) {
            finish(chars.join("") + "\n" + rest);
          } else {
            finish(chars.join(""));
          }
          return;
        }
        if (ch === "\u007f" || ch === "\u0008") {
          chars.pop();
          continue;
        }
        if (ch === "\u0015") {
          chars.length = 0;
          continue;
        }
        if (code >= 0x20) {
          chars.push(ch);
        }
      }
    };

    process.stdout.write(prompt);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.on("error", onError);
  });
}

export function registerConfigCommands(program: Command): void {
  const cmd = program
    .command("config")
    .description("Generate an Ed25519 key pair and output a pre-filled GMGN API Key creation link, or securely apply an API Key in your local terminal");

  cmd.configureOutput({
    outputError: (str, write) => {
      if (/--apply=/.test(str)) {
        write(`${MESSAGES.applyArgRejected[detectLang()]}\n`);
        return;
      }
      write(str);
    },
  });

  cmd
    .option("--check", "Check if GMGN_API_KEY is configured (exit 0 = found, exit 1 = not found)")
    .option("--apply", "Prompt securely (no echo) in a local interactive terminal to write ~/.config/gmgn/.env and verify")
    .action(async (opts, command: Command) => {
      const lang = detectLang();

      if (opts.apply && command.args.length > 0) {
        console.error(MESSAGES.applyArgRejected[lang]);
        process.exitCode = 1;
        return;
      }

      if (command.args.length > 0) {
        console.error("error: too many arguments for 'config'. Expected 0 arguments.");
        process.exitCode = 1;
        return;
      }

      if (opts.check && opts.apply) {
        console.error("Error: --check and --apply cannot be used together.");
        process.exitCode = 1;
        return;
      }

      if (opts.check) {
        loadEnvFiles();
        process.exitCode = process.env.GMGN_API_KEY ? 0 : 1;
        return;
      }

      if (opts.apply) {
        if (!isInteractiveTerminal()) {
          console.error(MESSAGES.applyRequiresTty[lang]);
          process.exitCode = 1;
          return;
        }

        // --apply: validate local keypair first, then read API Key interactively without echo, write .env, verify
        if (!fs.existsSync(KEYPAIR_FILE)) {
          console.error("Error: ~/.config/gmgn/keypair.pem not found. Run `gmgn-cli config` first to generate a key pair.");
          process.exitCode = 1;
          return;
        }
        const content = fs.readFileSync(KEYPAIR_FILE, "utf-8");
        const match = content.match(/(-----BEGIN PRIVATE KEY-----[\s\S]+?-----END PRIVATE KEY-----)/);
        if (!match) {
          console.error("Error: keypair.pem exists but private key could not be parsed. Delete ~/.config/gmgn/keypair.pem and run `gmgn-cli config` again.");
          process.exitCode = 1;
          return;
        }

        const rawInput = await readHiddenInput(MESSAGES.applyPrompt[lang]);
        if (rawInput === null) {
          console.error(MESSAGES.applyCancelled[lang]);
          process.exitCode = 130;
          return;
        }

        const apiKey = rawInput.trim();
        if (!apiKey) {
          console.error(MESSAGES.applyEmpty[lang]);
          process.exitCode = 1;
          return;
        }
        if (/[\r\n\s]/.test(apiKey)) {
          console.error(MESSAGES.applyInvalidChars[lang]);
          process.exitCode = 1;
          return;
        }

        writeEnv(apiKey, match[1]);

        const result = await verify(apiKey, match[1]);
        if (result === "ok") {
          console.log(MESSAGES.verifySuccess[lang]);
        } else if (result === "auth_fail") {
          console.error(MESSAGES.verifyFail[lang]);
          process.exitCode = 1;
        } else {
          console.log(MESSAGES.verifyNetworkFail[lang]);
        }
        return;
      }

      // Default: generate/reuse keypair, output link with guidance
      const publicPem = getOrCreateKeypair();
      const link = `${GMGN_API_URL}?pbk=${encodeURIComponent(publicPem)}`;
      console.log(MESSAGES.linkGuide[lang](link));
    });
}
