// Graphite theme, one lime accent, 390px-first layout, 44px touch targets, visible focus, reduced motion.
export const CSS = `
:root{--bg:#16181b;--panel:#1f2226;--panel2:#262a2f;--line:#333940;--text:#eceef0;--muted:#a3abb4;--lime:#c6f135;--warn:#f0b44c;--bad:#ef8a7a;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
body{padding:0 0 96px}
a{color:var(--text)}
:focus-visible{outline:3px solid var(--lime);outline-offset:2px}
.skip{position:absolute;left:-999px}.skip:focus{left:12px;top:12px;background:var(--lime);color:#111;padding:8px 12px;border-radius:8px;z-index:9}
.top{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--line)}
.brand{font-weight:800;letter-spacing:.02em;text-decoration:none;font-size:18px}
.who{color:var(--muted);font-size:14px}
main{max-width:920px;margin:0 auto;padding:16px 16px 24px}
h1{font-size:24px;line-height:1.2;margin:8px 0 12px;letter-spacing:-.01em}
h2{font-size:18px;margin:24px 0 10px}
h3{font-size:16px;margin:0 0 6px}
p{margin:8px 0}
.muted{color:var(--muted)}
.small{font-size:13px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
.card.hero{border-color:var(--lime)}
.ev{border-left:3px solid var(--line);padding:4px 0 4px 12px;margin:12px 0}
.ev.on_page{border-color:#7fb3ff}.ev.rising_searches{border-color:var(--warn)}.ev.reels_trends{border-color:var(--lime)}
.ev h3 .tag{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-right:6px}
.sample-banner{background:#2b2a17;color:#f5efc2;padding:10px 16px;font-size:14px;border-bottom:1px solid #5b5520}
.sample-banner form{display:inline}
.notice{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0}
.error{background:#3a1f1c;border:1px solid #7a3b32;border-radius:10px;padding:10px 12px;color:#ffd7d0}
.tabs{position:fixed;left:0;right:0;bottom:0;display:grid;grid-template-columns:repeat(5,1fr);background:#121416;border-top:1px solid var(--line);padding:env(safe-area-inset-bottom) 0 0;z-index:5}
.tabs a{min-height:56px;display:flex;align-items:center;justify-content:center;text-decoration:none;color:var(--muted);font-size:14px}
.tabs a[aria-current="page"]{color:var(--lime);box-shadow:inset 0 3px 0 var(--lime)}
@media(min-width:760px){.tabs{position:sticky;top:0;bottom:auto;order:-1;grid-template-columns:repeat(5,auto);justify-content:center;gap:8px;border-top:0;border-bottom:1px solid var(--line)}.tabs a{min-height:48px;padding:0 16px}body{padding-bottom:24px}}
button,.btn,input[type=submit]{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px;padding:10px 16px;border-radius:12px;border:1px solid var(--line);background:var(--panel2);color:var(--text);font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.primary,.btn.primary{background:var(--lime);color:#111;border-color:var(--lime)}
button.danger{border-color:#7a3b32;color:#ffd7d0}
.linkish{background:none;border:0;color:#f5efc2;text-decoration:underline;min-height:auto;padding:0;font-weight:600}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.stack>*+*{margin-top:10px}
form.inline{display:inline}
label{display:block;font-size:14px;color:var(--muted);margin:10px 0 4px}
input[type=text],input[type=number],input[type=url],input[type=datetime-local],select,textarea{width:100%;min-height:44px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:#121417;color:var(--text);font:inherit}
textarea{min-height:120px;resize:vertical}
input[aria-invalid=true],textarea[aria-invalid=true]{border-color:var(--bad)}
.field-error{color:#ffd7d0;font-size:13px;margin-top:4px}
ul.clean{list-style:none;padding:0;margin:0}
ul.clean li{padding:10px 0;border-bottom:1px solid var(--line)}
ul.clean li:last-child{border-bottom:0}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}
.num{font-variant-numeric:tabular-nums}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}
@media(min-width:700px){.stats{grid-template-columns:repeat(4,1fr)}}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px}
.stat b{display:block;font-size:22px;font-variant-numeric:tabular-nums}
.grid-2{display:grid;gap:12px}
@media(min-width:760px){.grid-2{grid-template-columns:1fr 1fr}}
.week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}
.day{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:8px 6px;min-height:90px;font-size:12px}
.day b{display:block;color:var(--muted);font-weight:600;margin-bottom:4px}
.chip{display:inline-block;font-size:12px;border:1px solid var(--line);border-radius:999px;padding:2px 8px;color:var(--muted)}
.chip.lime{border-color:var(--lime);color:var(--lime)}
.cover{width:120px;flex:0 0 auto}
.plan-head{display:flex;gap:14px;align-items:flex-start}
.empty{text-align:center;padding:28px 16px;color:var(--muted)}
.shots li{display:grid;grid-template-columns:70px 1fr;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)}
.shots .t{color:var(--lime);font-variant-numeric:tabular-nums;font-weight:600}
.chart{width:100%;height:auto;display:block;margin:8px 0}
.chart text{fill:var(--muted);font-size:11px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.hero-cta{display:grid;gap:10px;margin:24px 0}
@media(min-width:700px){.hero-cta{grid-template-columns:1fr 1fr}}
.landing h1{font-size:30px}
.state{border-left:3px solid var(--warn);padding-left:12px}

.table-wrap{overflow-x:auto}
@media (prefers-reduced-motion: reduce){*{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
`;

