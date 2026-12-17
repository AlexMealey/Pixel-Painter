import { EventEmitter } from 'node:events';

/** In-process notifications between modules (e.g. auth tells sync to drop a signed-out session's sockets). */
export const events = new EventEmitter();
events.setMaxListeners(50);
