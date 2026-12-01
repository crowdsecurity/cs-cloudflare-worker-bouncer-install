/**
 * Worker script loader
 * Bundles are inlined at build time via Vite's ?raw imports
 */

import mainWorkerBundle from './main-worker-bundle.js?raw';
import kvSyncWorkerScript from './kv-sync-worker.js?raw';
import ipListsSyncWorkerScript from './ip-lists-sync-worker.js?raw';

/**
 * Get the main bouncer worker script
 * This worker handles incoming requests and applies remediations (ban, captcha)
 *
 * Source: https://github.com/crowdsecurity/cs-cloudflare-worker-bouncer
 * The bundle is copied from: pkg/cloudflare/worker/dist/main.js
 * To update: rebuild the Go repo and copy the new bundle here
 */
export function getMainWorkerScript(): string {
  return mainWorkerBundle;
}

/**
 * Get the Layer 7 decisions sync worker script (KV-backed).
 * Syncs decisions from CrowdSec LAPI to Cloudflare KV on a cron schedule.
 *
 * Source: https://github.com/crowdsecurity/cs-cloudflare-worker-bouncer
 * To update: rebuild the Go repo and copy the new bundle here
 */
export function getKvSyncWorkerScript(): string {
  return kvSyncWorkerScript;
}

/**
 * Get the Layer 3/4 decisions sync worker script (Cloudflare IP Lists-backed).
 * Syncs decisions from CrowdSec LAPI into a single, exactly-named Cloudflare
 * IP List on a cron schedule. No D1 dependency — state is KV-only (sync
 * lock, warmed-up flag, backoff timers).
 *
 * Source: https://github.com/crowdsecurity/cs-cloudflare-worker-bouncer
 * To update: rebuild the Go repo and copy the new bundle here
 */
export function getIpListsSyncWorkerScript(): string {
  return ipListsSyncWorkerScript;
}
