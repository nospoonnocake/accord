// Wait for a headless Chrome started with --remote-debugging-port=0 to publish its DevTools
// port. Chrome can take well over 15 s to start on a busy CI runner, so wait up to a minute,
// and fail with a clear message (instead of carrying on with an undefined port) if Chrome
// exits or never reports one.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

/**
 * Wait for Chrome's DevToolsActivePort file in its profile directory.
 *
 * :param profile: The --user-data-dir passed to Chrome.
 * :param chrome: The spawned Chrome process (to notice an early exit).
 * :param timeoutMs: How long to wait.
 * :return: The port, as a string.
 */
export async function waitForDevToolsPort(profile, chrome, timeoutMs = 60000) {
  let exited = null;
  chrome.once("exit", (code, signal) => { exited = signal || code; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const port = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0];
      if (/^\d+$/.test(port)) return port;
    } catch { /* not written yet */ }
    if (exited !== null) throw new Error(`Chrome exited (${exited}) before opening its DevTools port. Is CHROME_PATH correct?`);
    await pause(200);
  }
  throw new Error(`Chrome did not open its DevTools port within ${timeoutMs / 1000} s`);
}
