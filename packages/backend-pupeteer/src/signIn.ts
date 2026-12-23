import { Page } from "puppeteer";
import { waitForSelectors } from "./selectors";
import { acceptCookies } from "./accept-cookies";
import { errorMessage } from "./errors";
import { Logger } from "@nestjs/common";

const HOME_URL = "https://www.toernooi.nl/";

async function hasProfileMenu(page: Page): Promise<boolean> {
  try {
    return !!(await page.waitForSelector("#profileMenu", { timeout: 2000 }));
  } catch {
    return false;
  }
}

export async function signIn(
  pupeteer: {
    page: Page | null;
    timeout?: number;
  } = {
    page: null,
    timeout: 5000,
  },
  args: {
    username: string;
    password: string;
    logger?: Logger;
  }
) {
  const { page, timeout } = pupeteer;
  const { username, password, logger } = args || {};
  logger?.verbose("signIn");

  if (!page) {
    throw new Error("No page provided");
  }

  // Check if user is already signed in by looking for profileMenu button
  try {
    const profileMenuButton = await page.waitForSelector("#profileMenu", { timeout: 2000 });
    if (profileMenuButton) {
      logger?.log("User is already signed in (profileMenu found), exiting signIn function");
      return;
    }
  } catch (error) {
    // profileMenu not found, continue with sign in process
    logger?.log("User not signed in (profileMenu not found), proceeding with sign in");
  }

  // LOGIN
  {
    const targetPage = page;

    // Validate page state before navigation
    if (targetPage.isClosed()) {
      throw new Error("Page is closed, cannot proceed with sign in");
    }

    const loginButtonSelectors = [
      ["aria/Log in"],
      ["body > div.content > div.masthead.masthead--fixed > div.masthead__user > a"],
    ];

    let element: Awaited<ReturnType<typeof waitForSelectors>>;
    try {
      element = await waitForSelectors(loginButtonSelectors, targetPage, timeout);
    } catch (loginButtonError: unknown) {
      const msg =
        loginButtonError instanceof Error ? loginButtonError.message : String(loginButtonError);
      logger?.warn("Log in button not found, re-checking if already signed in:", msg);
      if (await hasProfileMenu(targetPage)) {
        logger?.log("User is already signed in (profileMenu found after retry), skipping login");
        return;
      }

      // We may be stranded on a page without the masthead (e.g. the cookie wall), so
      // go to the homepage and look once more before giving up.
      const stuckUrl = targetPage.url();
      logger?.warn(`No login button on ${stuckUrl}, retrying from ${HOME_URL}`);
      try {
        await targetPage.goto(HOME_URL, {
          waitUntil: "domcontentloaded",
          timeout: (timeout || 5000) * 3,
        });
        // Without stored consent the homepage redirects straight back to the cookie wall
        if (targetPage.url().includes("/cookiewall")) {
          logger?.warn("Homepage redirected to the cookie wall, accepting cookies before retrying");
          await acceptCookies({ page: targetPage, timeout }, { logger });
          // acceptCookies loads /cookiewall/ without a return url, so it may not land on the homepage
          await targetPage.goto(HOME_URL, {
            waitUntil: "domcontentloaded",
            timeout: (timeout || 5000) * 3,
          });
        }
        if (await hasProfileMenu(targetPage)) {
          logger?.log("User is already signed in (profileMenu found on homepage), skipping login");
          return;
        }
        element = await waitForSelectors(loginButtonSelectors, targetPage, timeout);
      } catch (retryError: unknown) {
        const retryMsg = retryError instanceof Error ? retryError.message : String(retryError);
        throw new Error(
          `Login button not found on ${stuckUrl} or after retry on ${HOME_URL}. Site layout may have changed. ${msg} | ${retryMsg}`
        );
      }
    }
    if (!element) throw new Error("Login button not found");

    const promises = [];
    const navigationPromise = targetPage
      .waitForNavigation({
        timeout: timeout || 5000,
        waitUntil: "networkidle0",
      })
      .catch((error: unknown) => {
        // Handle detached frame errors gracefully
        if (errorMessage(error)?.includes("detached") || errorMessage(error)?.includes("Frame")) {
          logger?.warn(
            "Navigation frame detached, page may have already navigated:",
            errorMessage(error)
          );
          return null;
        }
        throw error;
      });
    promises.push(navigationPromise);

    await element.click({ offset: { x: 32.265625, y: 14.078125 } });

    try {
      await Promise.all(promises);
    } catch (error: unknown) {
      // If navigation failed but page is still usable, continue
      if (errorMessage(error)?.includes("detached") || errorMessage(error)?.includes("Frame")) {
        logger?.warn(
          "Navigation promise failed due to detached frame, continuing:",
          errorMessage(error)
        );
        // Wait a bit for page to stabilize
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } else {
        throw error;
      }
    }
  }

  {
    const targetPage = page;
    const element = await waitForSelectors([["aria/Loginnaam"], ["#Login"]], targetPage, timeout);
    if (!element) throw new Error("Login name input not found");
    await element.type(username);
  }
  {
    const targetPage = page;
    const element = await waitForSelectors(
      [["aria/Wachtwoord"], ["#Password"]],
      targetPage,
      timeout
    );
    if (!element) throw new Error("Password input not found");
    await element.type(password);
  }
  {
    const targetPage = page;

    // Validate page state before navigation
    if (targetPage.isClosed()) {
      throw new Error("Page is closed, cannot proceed with login submission");
    }

    const promises = [];
    const navigationPromise = targetPage
      .waitForNavigation({
        timeout: timeout || 5000,
        waitUntil: "networkidle0",
      })
      .catch((error: unknown) => {
        // Handle detached frame errors gracefully
        if (errorMessage(error)?.includes("detached") || errorMessage(error)?.includes("Frame")) {
          logger?.warn(
            "Navigation frame detached during login, page may have already navigated:",
            errorMessage(error)
          );
          return null;
        }
        throw error;
      });
    promises.push(navigationPromise);

    const element = await waitForSelectors([["aria/INLOGGEN"], ["#btnLogin"]], targetPage, timeout);
    if (!element) throw new Error("Login button not found");
    await element.click({ offset: { x: 50.046875, y: 6.359375 } });

    try {
      await Promise.all(promises);
    } catch (error: unknown) {
      // If navigation failed but page is still usable, continue
      if (errorMessage(error)?.includes("detached") || errorMessage(error)?.includes("Frame")) {
        logger?.warn(
          "Login navigation promise failed due to detached frame, continuing:",
          errorMessage(error)
        );
        // Wait a bit for page to stabilize
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } else {
        throw error;
      }
    }
  }
}
