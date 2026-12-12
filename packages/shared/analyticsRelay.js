/**
 * Where the Zoom app sends its analytics: a path on its own origin, which the
 * Worker passes on to PostHog (worker/analytics-relay.js, #195). Zoom for
 * Windows blocks a page request to any host that is not on the app's Domain
 * Allow List, and the app's own host is the one host that is always on it.
 * Named for what it does, not for the vendor: blocklists match "analytics",
 * "tracking" and "posthog" in a path.
 */
export const ANALYTICS_RELAY_PATH = '/api/relay';
