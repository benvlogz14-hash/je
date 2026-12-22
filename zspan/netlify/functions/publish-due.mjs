// Scheduled stories: every five minutes this looks at the times of the stories still waiting (/data/schedule.json, written
// by build.js: times only, never titles). When one has come, it asks Netlify to build the site again, and the story is on it.
// It needs one environment variable: BUILD_HOOK, the address of a build hook (Netlify: Build & deploy > Build hooks).
export default async () => {
  const hook = process.env.BUILD_HOOK, site = process.env.URL;
  if (!/^https:\/\/api\.netlify\.com\/build_hooks\/\w+$/.test(hook || '') || !site) return;
  const r = await fetch(`${site}/data/schedule.json?${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) return;
  const { times = [] } = await r.json(), now = Date.now();
  // Only within half an hour of its time: if a build fails, this does not ask again all day.
  if (times.some((t) => { const at = new Date(t).getTime(); return at <= now && now - at < 30 * 60000; })) await fetch(hook, { method: 'POST' });
};
export const config = { schedule: '*/5 * * * *' };
