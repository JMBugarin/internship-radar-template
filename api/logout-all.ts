import { logoutAll } from '../lib/routes/account.js';
import { route } from '../lib/routes/handler.js';

export const POST = route(logoutAll);
