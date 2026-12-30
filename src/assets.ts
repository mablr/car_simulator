/** What is in each file of public/, in short: set by the build (vite.config.mjs), absent while developing */
declare const __FILES__: Record<string, string> | undefined;

const versions: Record<string, string> = typeof __FILES__ === 'undefined' ? {} : __FILES__;

/**
 * Address of a file of public/, by its path in there. It changes with what is in the file, so the server can let
 * browsers keep it for ever and a new release still shows at once.
 */
export const asset = (path: string) => `${import.meta.env.BASE_URL}${path}${versions[path] ? `?v=${versions[path]}` : ''}`;
