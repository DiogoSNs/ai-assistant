/**
 * Inicia o Electron garantindo que `ELECTRON_RUN_AS_NODE` não esteja herdada
 * do ambiente (comum quando rodado a partir de terminais integrados VS Code/Electron).
 */
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const electronExe = path.join(desktopDir, "node_modules", "electron", "dist", "electron.exe");

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronExe, [desktopDir], {
  cwd: desktopDir,
  env,
  stdio: "inherit",
});

child.on("exit", (code) => process.exit(code ?? 0));
