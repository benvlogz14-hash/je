// Preact + htm, bound once. Every screen imports from here.
import { h, render, Fragment, createContext, createPortal, toChildArray, cloneElement } from '/js/vendor/preact.mjs';
import htm from '/js/vendor/htm.mjs';
export {
  useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useContext, useReducer, useId,
} from '/js/vendor/hooks.mjs';

export const html = htm.bind(h);
export { h, render, Fragment, createContext, createPortal, toChildArray, cloneElement };
