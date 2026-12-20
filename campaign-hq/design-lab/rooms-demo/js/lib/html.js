// Preact + htm, bound once. Every screen imports from here.
import { h, render, Fragment, createContext, createPortal, cloneElement, toChildArray } from '../vendor/preact.js';
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useContext, useReducer, useId } from '../vendor/hooks.js';
import htm from '../vendor/htm.js';

export const html = htm.bind(h);
export {
  h, render, Fragment, createContext, createPortal, cloneElement, toChildArray,
  useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useContext, useReducer, useId,
};

// Joins class names, skipping empty ones: cx('a', on && 'b').
export const cx = (...a) => a.filter(Boolean).join(' ');
