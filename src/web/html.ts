// HTML helpers. Every interpolated value goes through esc(). No inline scripts or style attributes (CSP).

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const NOTICES: Record<string, string> = {
  session: 'Your session expired. Start again from the home page.',
  demo_reset: 'Sandbox reset. Fresh synthetic data is loaded.',
  demo_ready: 'Sample sandbox ready. Nothing here touches Instagram.',
  refreshed: 'Checked for new trends.',
  saved: 'Saved.',
  dismissed: 'Dismissed. You will not see this alert again.',
  snoozed: 'Snoozed for 6 hours.',
  planned: 'Plan created. Edit it, then schedule a reminder.',
  rewritten: 'Rewritten. Your previous version is replaced.',
  caption_saved: 'Caption saved.',
  scheduled: 'Reminder scheduled. Reelwave will not post for you.',
  cancelled: 'Plan cancelled and its reminder removed.',
  linked: 'Published Reel linked to the original trend.',
  reel_added: 'Reel saved.',
  imported: 'Import applied.',
  settings_saved: 'Settings saved.',
  disconnected: 'Instagram disconnected and the stored token erased.',
  deleted: 'Your Reelwave data was deleted.',
  connected: 'Instagram connected. Only the scopes you approved are used.',
  denied: 'You cancelled the Instagram request. Nothing was connected.',
  invalid_state: 'That sign-in link was already used or expired. Start again.',
  personal_account: 'This Instagram account is personal. Reelwave needs a Creator or Business account. Use the demo or CSV import instead.',
  already_connected: 'That Instagram account is already linked to another Reelwave account.',
  demo_session: 'Demo sandboxes cannot connect Instagram. Sign out of the demo first.',
  feed_unavailable: 'Rising searches could not be refreshed right now. The last good data is shown.',
  time_past: 'Pick a time at least five minutes from now.',
  time_far: 'Pick a time within 60 days.',
  bad_input: 'Some input was not valid. Check the highlighted fields.',
};

export function layout(o: {
  title: string; body: string; user: { mode: 'demo' | 'live'; display_name: string } | null; active?: string; csrf?: string; notice?: string | null; signedOut?: boolean;
}): string {
  const notice = o.notice && NOTICES[o.notice] ? `<p class="notice" role="status">${esc(NOTICES[o.notice])}</p>` : '';
  const demo = o.user?.mode === 'demo'
    ? `<div class="sample-banner" role="note"><strong>SAMPLE MODE.</strong> Synthetic data, no Instagram connection, no network writes. <form method="post" action="/demo/reset" class="inline"><input type="hidden" name="_csrf" value="${esc(o.csrf)}"><button class="linkish" type="submit">Reset sandbox</button></form></div>`
    : '';
  const tabs = [['today', 'Today', '/today'], ['trends', 'Trends', '/trends'], ['reels', 'Reels', '/reels'], ['planner', 'Planner', '/planner'], ['settings', 'Settings', '/settings']] as const;
  const nav = o.user
    ? `<nav class="tabs" aria-label="Main">${tabs.map(([k, label, href]) => `<a href="${href}"${o.active === k ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`
    : '';
  const head = `<header class="top"><a class="brand" href="${o.user ? '/today' : '/'}">Reelwave</a>${o.user ? `<span class="who">${esc(o.user.display_name)}</span>` : ''}</header>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(o.title)} · Reelwave</title>
<link rel="stylesheet" href="/static/app.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${head}
${demo}
<main id="main" tabindex="-1">
${notice}
${o.body}
</main>
${nav}
</body>
</html>`;
}

export function csrfField(csrf: string): string {
  return `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
}
