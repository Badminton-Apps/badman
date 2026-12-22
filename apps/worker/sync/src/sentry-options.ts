// Only light imports here: instrument.ts loads this before Sentry can instrument other modules.
import { scrubSentryBreadcrumb, scrubSentryEvent } from "@badman/backend-logging/sentry-scrub";
import type { NodeOptions } from "@sentry/nestjs";

/** Sentry for the sync worker: ids only, never personal data (spec 041, FR-037). */
export function sentryOptions(env: NodeJS.ProcessEnv): NodeOptions {
  return {
    dsn: env["SENTRY_DSN"],
    environment: env["NODE_ENV"] ?? "development",
    sendDefaultPii: false,
    enabled: env["NODE_ENV"] === "production",
    beforeSend: (event) => scrubSentryEvent(event),
    beforeSendTransaction: (event) => scrubSentryEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
  };
}
