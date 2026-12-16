import { meteredFetch } from './usage.ts';

globalThis.fetch = meteredFetch(globalThis.fetch, process.env);
