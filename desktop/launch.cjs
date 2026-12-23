// `npm run overlay` entry point.
//
// On macOS, capturing system audio (what you hear from the call) needs two things
// that a plain `electron .` launched from a terminal doesn't have:
//   1. NSAudioCaptureUsageDescription in the app's Info.plist, and
//   2. the app being its own "responsible process" for the privacy permission,
//      which means launching Electron.app through LaunchServices (`open`), not as
//      a child of Terminal or VS Code.
// This script patches the local Electron.app once (re-signing it ad hoc) and
// launches it with `open`. On other platforms it just runs Electron directly.

const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const overlay = path.join(__dirname, "overlay.cjs");
const electronBin = require("electron"); // path to the Electron executable
const nodeArg = `--node-binary=${process.execPath}`;

if (process.platform !== "darwin") {
  spawn(electronBin, [overlay, nodeArg], { stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 0));
} else {
  const appBundle = path.resolve(path.dirname(electronBin), "../..");
  const plist = path.join(appBundle, "Contents/Info.plist");
  const KEY = "NSAudioCaptureUsageDescription";
  const buddy = (cmd) => execFileSync("/usr/libexec/PlistBuddy", ["-c", cmd, plist], { stdio: ["ignore", "pipe", "ignore"] }).toString();

  let hasKey = true;
  try {
    buddy(`Print :${KEY}`);
  } catch {
    hasKey = false;
  }
  if (!hasKey) {
    console.log("One-time setup: allowing the overlay to request system-audio access…");
    buddy(`Add :${KEY} string "Interview Copilot listens to your call audio to transcribe it locally."`);
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundle], { stdio: "ignore" });
  }

  const logFile = path.join(root, "data", "overlay.log");
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  console.log(`Starting the overlay (log: ${path.relative(root, logFile)}).`);
  console.log("First time only: macOS asks to allow System Audio Recording. Click Allow.");
  const child = spawn("open", ["-n", "-W", "--stdout", logFile, "--stderr", logFile, appBundle, "--args", overlay, nodeArg], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
  // `open` doesn't forward Ctrl+C to the app it launched, so close the overlay ourselves.
  const exe = path.join(appBundle, "Contents/MacOS/Electron");
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      try {
        execFileSync("pkill", ["-f", exe]);
      } catch {}
      process.exit(0);
    });
  }
}
