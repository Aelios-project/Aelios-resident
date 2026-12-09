// The box's version, read from its running folder:
//   1. <dir>/version.json  ({ "version": "..." }, written by install.sh)
//   2. git -C <dir> describe --tags --always --dirty  (run as the current user, no safe.directory override)
//   3. <dir>/package.json  (valid "version", with "0.0.0" mapped to "dev")
//   4. "dev"
// Every candidate is validated in full against VERSION_PATTERN.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const MODULE_DIR = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
export const VERSION_PATTERN = /^(?:[0-9A-Za-z._+-]{1,32})(?![\s\S])/;

/** Returns `value` when it matches VERSION_PATTERN in full, otherwise null. */
export function validVersion(value) {
  return typeof value === "string" && VERSION_PATTERN.test(value) ? value : null;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function gitVersion(dir) {
  try {
    const out = execFileSync("git", ["-C", dir, "describe", "--tags", "--always", "--dirty"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"]
    });
    return validVersion(out.replace(/[\r\n]+$/, ""));
  } catch {
    return null;
  }
}

/** Resolves the version string for `directory` (defaults to this module's directory). */
export function boxVersion(directory = MODULE_DIR) {
  const installed = readJson(join(directory, "version.json"));
  const fromFile = validVersion(installed?.version);
  if (fromFile) return fromFile;

  const fromGit = gitVersion(directory);
  if (fromGit) return fromGit;

  const pkg = readJson(join(directory, "package.json"));
  const pkgVer = validVersion(pkg?.version);
  if (pkgVer) return pkgVer === "0.0.0" ? "dev" : pkgVer;

  return "dev";
}

/** Atomically writes `<destination>/version.json` via an exclusive adjacent temp file (mode 0644). */
export function writeBoxVersion(destination, version = boxVersion()) {
  const resolved = validVersion(version);
  if (!resolved) throw new Error("invalid box version");
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  const file = join(destination, "version.json");
  const temp = join(destination, `.version-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
  let fd = null;
  let created = false;
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
    created = true;
    writeFileSync(fd, `${JSON.stringify({ version: resolved })}\n`, "utf8");
    fchmodSync(fd, 0o644);
    closeSync(fd);
    fd = null;
    renameSync(temp, file);
    return resolved;
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    if (created) {
      try { unlinkSync(temp); } catch {}
    }
    throw error;
  }
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dir: { type: "string" },
      write: { type: "string" },
      version: { type: "string" }
    }
  });
  const sourceDir = values.dir || positionals[0] || MODULE_DIR;
  if (values.write) {
    const resolved = (values.version !== undefined ? validVersion(values.version) : null) ?? boxVersion(sourceDir);
    writeBoxVersion(values.write, resolved);
    process.stdout.write(`${resolved}\n`);
  } else {
    process.stdout.write(`${boxVersion(sourceDir)}\n`);
  }
}
