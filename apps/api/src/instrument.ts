// Only light imports here: Sentry has to start before the modules it instruments are loaded.
import { initSentry } from "@badman/backend-logging/sentry-scrub";

initSentry(process.env, {
  tracesSampleRate: Number(process.env["SENTRY_TRACES_SAMPLE_RATE"] ?? "0.1"),
});
