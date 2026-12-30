import crypto from 'node:crypto';

/** Short name for what is in a file. The build writes it into addresses (`?v=`), the server checks it before promising that an address never changes. */
export const fileVersion = (content) => crypto.createHash('sha256').update(content).digest('hex').slice(0, 10);
