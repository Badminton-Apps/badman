import { Logger } from "@nestjs/common";
import path from "path";
import { Page, Browser } from "puppeteer";
import { promises as fsPromises } from "fs";

const logger = new Logger("Browser");

// Single shared browser instance for all requests
let sharedBrowser: Browser | null = null;
let browserPromise: Promise<Browser> | null = null;
let browserStartTime = 0;
const BROWSER_MAX_AGE_MS = 60 * 60 * 1000; // 1 hour
const MAX_PAGES = 50;
const MAX_INACTIVE = 15 * 60 * 1000; // 15 minutes
/** Delay before newPage() so Chrome can finish tearing down the previous target (reduces "Session with given id not found"). */
const NEW_PAGE_DELAY_MS = 200;

// Track browser activity and requests
let lastActivityTime = 0;
let activeRequestCount = 0;
let isRestarting = false; // Prevent multiple simultaneous restarts
const decrementedPages = new WeakSet<Page>();

// Function to decrement active request count
export function decrementActiveRequestCount(): void {
  if (activeRequestCount > 0) {
    activeRequestCount--;
  }
}

/** Number of getBrowser calls still holding the browser (for diagnostics and tests). */
export function getActiveRequestCount(): number {
  return activeRequestCount;
}

// Function to check if browser is safe to restart
function isBrowserSafeToRestart(): boolean {
  return activeRequestCount === 0 && !isRestarting;
}

function resetBrowserState(): void {
  sharedBrowser = null;
  browserPromise = null;
  browserStartTime = 0;
}

export async function getBrowser(headless = true, args: string[] = []): Promise<Browser> {
  // Update activity tracking
  lastActivityTime = Date.now();
  activeRequestCount++;

  // Check if browser needs restart due to age
  if (sharedBrowser && browserStartTime > 0) {
    const browserAge = Date.now() - browserStartTime;
    if (browserAge > BROWSER_MAX_AGE_MS) {
      logger.log("Browser aged out, restarting...");
      await sharedBrowser.close();
      resetBrowserState();
    }
  }

  // If browser is already created, return it
  if (sharedBrowser) {
    return sharedBrowser;
  }

  // If browser is being created, wait for it
  if (browserPromise) {
    try {
      return await browserPromise;
    } catch (error) {
      // No page will be opened for this call, so release its count
      decrementActiveRequestCount();
      throw error;
    }
  }

  // Create the browser
  const launch = createSharedBrowser(headless, args);
  browserPromise = launch;
  try {
    sharedBrowser = await launch;
  } catch (error) {
    // Don't cache a failed launch, or every later call re-throws the same error until restart.
    // Only reset if no newer launch replaced this one in the meantime (e.g. a concurrent getPage recovery).
    if (browserPromise === launch) {
      resetBrowserState();
    }
    decrementActiveRequestCount();
    throw error;
  }
  browserStartTime = Date.now();
  return sharedBrowser;
}

/**
 * Best-effort close + kill of a browser that is no longer usable.
 * Swallows all errors so the caller can safely proceed to launch a fresh one.
 */
async function forceCloseBrowser(browser: Browser): Promise<void> {
  try {
    await browser.close();
  } catch {
    // close() may throw if the CDP session is broken; kill the process directly
    try {
      const proc = browser.process();
      if (proc && !proc.killed) {
        proc.kill("SIGKILL");
      }
    } catch {
      // nothing left to try
    }
  }
}

// Get a new page from the shared browser (more efficient for multiple requests)
export async function getPage(headless = true, args: string[] = []): Promise<Page> {
  const browser = await getBrowser(headless, args);

  // Check memory usage and restart if needed
  try {
    const pages = await browser.pages();
    if (pages.length > MAX_PAGES) {
      // Too many pages, restart browser
      logger.log("Too many pages, restarting browser...");
      await browser.close();
      resetBrowserState();
      return await getPage(headless, args); // Recursive call to get fresh browser
    }
  } catch {
    // Browser might be disconnected, restart
    logger.log("Browser disconnected, restarting...");
    await forceCloseBrowser(browser);
    resetBrowserState();
    return await getPage(headless, args); // Recursive call to get fresh browser
  }

  await new Promise((r) => setTimeout(r, NEW_PAGE_DELAY_MS));

  let page: Page;
  try {
    page = await browser.newPage();
  } catch (error) {
    // CDP session may be stale (e.g. "Session with given id not found") after a previous job
    const msg = error instanceof Error ? error.message : String(error);
    logger.log(`browser.newPage() failed (stale session?), restarting browser: ${msg}`);
    await forceCloseBrowser(browser);
    resetBrowserState();
    return await getPage(headless, args); // Recursive call to get fresh browser
  }

  function trackPageClosed(p: Page): void {
    if (!decrementedPages.has(p)) {
      decrementedPages.add(p);
      decrementActiveRequestCount();
    }
  }

  // Track when page is closed to update request count (guard against double-decrement)
  const originalClose = page.close.bind(page);
  page.close = async () => {
    trackPageClosed(page);
    return originalClose();
  };

  // Safety net for crashes where close() isn't called
  page.on("error", () => {
    trackPageClosed(page);
  });

  return page;
}

async function createSharedBrowser(headless = true, args: string[] = []): Promise<Browser> {
  const puppeteer = await import("puppeteer");

  // Use a unique user data directory per process to avoid SingletonLock conflicts
  // when multiple worker instances run (e.g. on Render); Chrome allows only one
  // browser per profile directory.
  //
  // Why we still use one shared browser per process: the original design used multiple
  // browser instances per process (each with chrome-profile-<timestamp>-<n>), which was
  // changed to a single shared browser + chrome-profile-shared to fix a deploy error (resource
  // use / stability). We keep that single-browser-per-process model; only the profile path
  // is now per-process so multiple processes (e.g. scaled workers) don't share one dir.
  //
  // Cleanup: BrowserCleanupService and scripts already target "chrome-profile-*", so
  // all per-process dirs are cleaned. On ephemeral systems (e.g. Render) the filesystem
  // is discarded on shutdown anyway.
  const userDataDir = path.resolve("./tmp", `chrome-profile-${process.pid}`);

  // Remove stale SingletonLock so Chrome can start (left behind after previous close/crash)
  const singletonLock = path.join(userDataDir, "SingletonLock");
  try {
    await fsPromises.access(singletonLock);
    await fsPromises.unlink(singletonLock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      logger.log(`Failed to remove SingletonLock file, ignoring: ${(err as Error).message}`);
    }
    // ENOENT: file doesn't exist, nothing to remove
  }

  // Create user data dir with leak detection disabled
  await createUserDataDirWithLeakDetectionDisabled(userDataDir);

  const browser = await puppeteer.launch({
    headless,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-password-leak-detection", // Disable leak detection via command line
      "--disable-features=VizDisplayCompositor", // Additional stability
      "--disable-dev-shm-usage", // Prevent memory issues
      "--memory-pressure-off", // Reduce memory pressure
      "--max_old_space_size=2048", // Limit V8 heap to 2GB
      "--disable-background-timer-throttling", // Prevent throttling
      "--disable-backgrounding-occluded-windows", // Prevent backgrounding
      "--disable-renderer-backgrounding", // Keep renderer active
      ...args,
    ],
    userDataDir,
    protocolTimeout: 180_000, // 3 minutes — Puppeteer's default; 30s was too tight and caused unhandled ProtocolError rejections during post-save frame initialization on slow servers
  });

  // Handle browser disconnection
  browser.on("disconnected", () => {
    resetBrowserState();
  });

  return browser;
}

// Helper to create a user data dir with leak detection disabled
export async function createUserDataDirWithLeakDetectionDisabled(dir: string) {
  const preferencesPath = path.join(dir, "Default", "Preferences");
  await fsPromises.mkdir(path.dirname(preferencesPath), { recursive: true });
  await fsPromises.writeFile(
    preferencesPath,
    JSON.stringify({
      // Additional settings to prevent alerts
      credentials_enable_service: false,
      credentials_enable_autosignin: false,
      profile: {
        password_manager_enabled: false,
        password_manager_leak_detection: false,
      },
    }),
    { encoding: "utf8" }
  );
}

// Cleanup function to manually restart browser
export async function restartBrowser(): Promise<void> {
  if (sharedBrowser) {
    await forceCloseBrowser(sharedBrowser);
    resetBrowserState();
  }
}

// Graceful restart function
async function gracefulRestart(): Promise<void> {
  if (sharedBrowser && isBrowserSafeToRestart()) {
    isRestarting = true;
    logger.log("Performing graceful browser restart...");

    try {
      await restartBrowser();
      logger.log("Browser restart completed successfully");
    } catch (error: unknown) {
      logger.log(
        `Error during browser restart: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      isRestarting = false;
    }
  } else if (isRestarting) {
    logger.log("Browser restart already in progress, skipping...");
  } else {
    logger.log("Browser has active requests, skipping restart for now...");
  }
}

// Export the monitoring function for services to use
export function startBrowserHealthMonitoring(): () => void {
  const interval = setInterval(
    async () => {
      if (!sharedBrowser) {
        return; // No browser to check
      }

      try {
        const now = Date.now();
        const browserAge = now - browserStartTime;
        const inactiveTime = now - lastActivityTime;
        const pages = await sharedBrowser.pages();
        const pageCount = pages.length;

        // Only restart when safe: never close the browser while a job might still have a page.
        // Restart when: too many pages (memory), or (idle long enough AND no open pages).
        // If there are open pages we skip restart for age/inactivity to avoid killing active jobs
        // (which would leave them stuck and cause "job stalled more than maxStalledCount").
        const tooManyPages = pageCount > MAX_PAGES;
        const idleAndNoPages =
          pageCount === 0 &&
          (browserAge > BROWSER_MAX_AGE_MS ||
            (inactiveTime > MAX_INACTIVE && isBrowserSafeToRestart()));
        const needsRestart = tooManyPages || idleAndNoPages;

        if (needsRestart) {
          logger.log(
            `Browser restart needed: age=${browserAge}ms, pages=${pageCount}, inactive=${inactiveTime}ms, activeRequests=${activeRequestCount}`
          );
          await gracefulRestart();
        }
      } catch (error: unknown) {
        logger.log(
          `Error checking browser health, restarting: ${error instanceof Error ? error.message : String(error)}`
        );
        await gracefulRestart();
      }
    },
    15 * 60 * 1000
  ); // Check every 15 minutes

  // Return cleanup function
  return () => clearInterval(interval);
}

/**
 * Creates an install/remove pair for a process-level unhandled rejection handler that
 * suppresses internal Puppeteer ProtocolError timeouts (Page.addScriptToEvaluateOnNewDocument,
 * Network.enable). These are fire-and-forget inside Puppeteer and cannot be caught via the Page API.
 * Sentry has its own handler; `sentryOptions` in backend-logging keeps the same timeouts out of it.
 * Call install() when opening a page and remove() when closing so the guard is only active during
 * page operations.
 */
export function createProtocolTimeoutGuard(logger: { warn: (...args: unknown[]) => void }): {
  install: () => void;
  remove: () => void;
} {
  let handler: ((reason: unknown) => void) | null = null;
  return {
    install() {
      if (handler) return;
      handler = (reason: unknown) => {
        const msg = reason instanceof Error ? reason.message : String(reason);
        if (
          msg.includes("protocolTimeout") ||
          msg.includes("Network.enable timed out") ||
          msg.includes("Page.addScriptToEvaluateOnNewDocument timed out")
        ) {
          logger.warn("Suppressed internal Puppeteer ProtocolError (non-fatal):", msg);
          return;
        }
      };
      process.on("unhandledRejection", handler);
    },
    remove() {
      if (handler) {
        process.removeListener("unhandledRejection", handler);
        handler = null;
      }
    },
  };
}
