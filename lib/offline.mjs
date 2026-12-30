// Offline copies: the list of non-optical sky maps that can be saved in the browser, with their tile servers.
// Endpoints defined here are picked up by lib/api.mjs. See the note above `raw` there for the three kinds.

/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. Throw BadRequest (lib/util.mjs) for bad input. */
export const routes = {};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = {};
