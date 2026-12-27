import { parentPort, workerData } from 'node:worker_threads';
import { prepare } from './prepare.js';

parentPort!.postMessage(prepare(workerData));
