// Preact + htm, bound once. Every screen imports from here.
import { h, render, Fragment, createPortal, createContext, cloneElement, toChildArray } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';

export * from '../vendor/hooks.mjs';
export { h, render, Fragment, createPortal, createContext, cloneElement, toChildArray };
export const html = htm.bind(h);
