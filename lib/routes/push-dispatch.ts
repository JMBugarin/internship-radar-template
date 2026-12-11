/**
 * The three push routes share one function file, `api/push/[action].ts`, because a Hobby
 * deployment allows at most 12 functions. Unknown actions answer 404 before any session
 * check; known actions on the wrong method answer 405.
 */
import { errors } from '../http.js';
import { pushKey, pushSubscribe, pushUnsubscribe } from './account.js';
import { route } from './handler.js';

type Handler = (req: Request) => Promise<Response>;

export function pushDispatch(env: NodeJS.ProcessEnv = process.env): { GET: Handler; POST: Handler } {
  const table: Record<string, { method: 'GET' | 'POST'; run: Handler }> = {
    key: { method: 'GET', run: route(pushKey, env) },
    subscribe: { method: 'POST', run: route(pushSubscribe, env) },
    unsubscribe: { method: 'POST', run: route(pushUnsubscribe, env) },
  };
  const dispatch = (method: 'GET' | 'POST'): Handler => async (req) => {
    const action = new URL(req.url).pathname.split('/').filter(Boolean);
    const name = action.length === 3 && action[0] === 'api' && action[1] === 'push' ? action[2]! : '';
    const entry = Object.hasOwn(table, name) ? table[name] : undefined;
    if (!entry) return errors.notFound();
    if (entry.method !== method) return errors.method();
    return entry.run(req);
  };
  return { GET: dispatch('GET'), POST: dispatch('POST') };
}
