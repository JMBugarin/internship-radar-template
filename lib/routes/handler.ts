/** Wrap a route for Vercel: build dependencies, and answer 503 where the store is not configured (Preview). */
import { waitUntil } from '@vercel/functions';
import { ConfigError, depsFromEnv, type Deps } from '../deps.js';
import { json, storeError } from '../http.js';

/** A Vercel deployment other than Production: Preview and development never touch a store. */
export function outsideProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.VERCEL_ENV) && env.VERCEL_ENV !== 'production';
}

export function route(handler: (req: Request, deps: Deps) => Promise<Response>, env: NodeJS.ProcessEnv = process.env): (req: Request) => Promise<Response> {
  return async (req) => {
    // Preview never acts on a store, even if one is configured by mistake (SPEC 12).
    if (outsideProduction(env)) return json({ error: 'unavailable' }, 503);
    let deps: Deps;
    try {
      deps = depsFromEnv(env);
    } catch (e) {
      if (e instanceof ConfigError) return json({ error: 'unavailable' }, 503);
      throw e;
    }
    return handler(req, { ...deps, waitUntil }).catch(storeError);
  };
}
