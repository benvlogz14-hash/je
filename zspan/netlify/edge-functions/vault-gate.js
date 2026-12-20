// The editor's door. Runs on Netlify's edge in front of the site's files, so nothing under /admin/
// (not even the editor's own files) is served until the vault at /vault/ has been opened on this computer.
//   /admin and everything under it: only with a valid vault cookie, otherwise sent to /vault/
//   /vault/?lock=1: closes the vault on this computer, then shows /vault/?locked=1
//   /vault/status: tells the vault page whether it is set up and open (the cookie is hidden from scripts)
// The checks are in lib/vault-core.mjs. If this function ever fails, the visitor gets the vault page
// instead of the editor (onError below): the door stays shut.
import { gate } from '../../lib/vault-core.mjs';

export default async (request, context) => {
  const action = await gate(request, { env: (name) => Netlify.env.get(name) });
  if (action.response) return action.response;
  if (!action.next) return; // not a vault or editor address: carry on untouched
  const res = await context.next();
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(action.next)) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

export const config = {
  pattern: [
    // The editor, however the address is written: capital letters, letters written as codes (%61 or %2561 is "a"), extra slashes.
    '^[/\\\\]+(?:[Aa]|%(?:25)*[46]1)(?:[Dd]|%(?:25)*[46]4)(?:[Mm]|%(?:25)*[46][Dd])(?:[Ii]|%(?:25)*[46]9)(?:[Nn]|%(?:25)*[46][Ee])(?:[/\\\\%].*)?$',
    // Addresses with "." or ".." parts, which browsers never send: checked in code in case one leads to the editor.
    '^.*(?:[/\\\\]|%(?:25)*2[Ff]|%(?:25)*5[Cc])(?:\\.|%(?:25)*2[Ee]){1,2}(?:[/\\\\]|%(?:25)*2[Ff]|%(?:25)*5[Cc]|$).*$',
    // The vault page, its status and its Lock link.
    '^/vault(?:/(?:index\\.html|status)?)?$',
  ],
  onError: '/vault/',
};
