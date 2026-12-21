// The one place pages get Preact from: h, render, the hooks, and `html` (htm bound to h) for JSX-like templates.
import {
  h, render, Fragment, Component, createContext, cloneElement, toChildArray, createRef, createPortal, isValidElement, options,
} from '../vendor/preact.mjs';
import {
  useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, useReducer, useId, useErrorBoundary,
  useImperativeHandle, useDebugValue,
} from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';

export const html = htm.bind(h);

export {
  h, render, Fragment, Component, createContext, cloneElement, toChildArray, createRef, createPortal, isValidElement, options,
  useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, useReducer, useId, useErrorBoundary,
  useImperativeHandle, useDebugValue,
};
