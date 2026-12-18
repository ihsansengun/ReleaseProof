// Tallyboard: the marketing homepage of a B2B analytics product, with a consent wall, a promo strip and a chat teaser.
import type { Answer, Site } from "../contract.ts";

const html = (body: string): Answer => ({ type: "text/html; charset=utf-8", body });
const svg = (body: string): Answer => ({ type: "image/svg+xml", body });

const BOARD = "#1c4a3e", DEEP = "#143930", CHALK = "#ffd34d", INK = "#14211e", MUTED = "#52625d", LINE = "#d6dfdb", SAGE = "#edf3f0";
const FONT = `font-family="Inter, Helvetica, Arial, sans-serif"`;

const tally = (x: number, y: number, s: number, stroke: string, slash: string) =>
  `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke-linecap="round" stroke-width="3"><path stroke="${stroke}" d="M5 3v20M11 3v20M17 3v20M23 3v20"/><path stroke="${slash}" d="M1 19 27 7"/></g>`;
const logo = (text: string, slash: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="32" viewBox="0 0 150 32">${tally(0, 3, 1, text, slash)}<text x="37" y="23" ${FONT} font-size="20" font-weight="700" fill="${text}" textLength="110" lengthAdjust="spacingAndGlyphs">Tallyboard</text></svg>`;

const CUSTOMERS: [slug: string, name: string, glyph: string, type: string, length: number][] = [
  ["brightwell", "Brightwell", `<circle cx="16" cy="20" r="6"/><path d="M16 6v4M16 30v4M2 20h4M26 20h4M6 10l3 3M26 10l-3 3M6 30l3-3M26 30l-3-3"/>`, `font-weight="700"`, 98],
  ["kestrel", "Kestrel Labs", `<path d="M3 28 16 9l13 19M10 28l6-9 6 9"/>`, `font-weight="400" letter-spacing="0.5"`, 104],
  ["mossgate", "Mossgate", `<path d="M6 32V17a10 10 0 0 1 20 0v15M16 7v25M6 21h20"/>`, `font-family="DejaVu Serif, Georgia, serif" font-weight="700"`, 92],
  ["fernhill", "Fernhill Bank", `<path d="M2 30c5-15 9-15 14 0 3-11 8-11 14 0M2 34h28"/>`, `font-family="DejaVu Serif, Georgia, serif"`, 106],
  ["quillon", "Quillon", `<circle cx="16" cy="19" r="10"/><path d="m20 23 9 9"/>`, `font-weight="700" font-style="italic"`, 74],
  ["harbourline", "Harbourline", `<path d="M2 15c4-6 9 6 14 0s10 6 14 0M2 26c4-6 9 6 14 0s10 6 14 0"/>`, `font-weight="700" letter-spacing="-0.3"`, 104],
];
const customerLogo = ([, name, glyph, type, length]: (typeof CUSTOMERS)[number]) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="40" viewBox="0 0 150 40"><g fill="none" stroke="#4d5d58" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${glyph}</g><text x="40" y="26" ${type.includes("font-family") ? "" : FONT} font-size="17" ${type} fill="#4d5d58" textLength="${length}" lengthAdjust="spacingAndGlyphs">${name}</text></svg>`;

const PORTRAIT = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200"><rect width="200" height="200" fill="#cfe0d8"/><circle cx="150" cy="46" r="60" fill="#dcebe4"/><ellipse cx="100" cy="84" rx="52" ry="54" fill="#1d1512"/><path d="M26 200c4-40 34-56 74-56s70 16 74 56z" fill="${BOARD}"/><rect x="85" y="116" width="30" height="40" rx="13" fill="#8e5b3c"/><path d="M78 146c10 13 34 13 44 0l8 5c-14 20-46 20-60 0z" fill="${CHALK}"/><ellipse cx="100" cy="94" rx="36" ry="42" fill="#a86d48"/><path d="M62 88c0-34 20-48 40-48s36 14 38 46c-14-5-25-15-31-28-8 15-27 26-47 30z" fill="#1d1512"/><circle cx="85" cy="97" r="3.4" fill="#1d1512"/><circle cx="115" cy="97" r="3.4" fill="#1d1512"/><path d="M77 88c5-3 10-3 15 0M108 88c5-3 10-3 15 0" stroke="#1d1512" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M100 100v10l-4 3" stroke="#7d4d31" stroke-width="2.2" fill="none" stroke-linecap="round"/><path d="M88 119c7 7 17 7 24 0" stroke="#5a2f22" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="63" cy="108" r="4" fill="${CHALK}"/><circle cx="137" cy="108" r="4" fill="${CHALK}"/></svg>`;

/** The product picture: a revenue board with a sidebar, four figures, two charts and a table. */
const DASHBOARD = (() => {
  const t = (x: number, y: number, size: number, fill: string, text: string, more = "") => `<text x="${x}" y="${y}" ${FONT} font-size="${size}" fill="${fill}" ${more}>${text}</text>`;
  const panel = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#fff" stroke="${LINE}"/>`;
  const side = ["Boards", "Reports", "Metrics", "Alerts", "Sources", "Team"].map((name, i) => `${i === 0 ? `<rect x="14" y="104" width="172" height="34" rx="7" fill="#245a4c"/>` : ""}<rect x="28" y="${115 + i * 42}" width="12" height="12" rx="3" fill="${i === 0 ? CHALK : "#6f958a"}"/>${t(52, 126 + i * 42, 14, i === 0 ? "#fff" : "#b9cdc6", name, i === 0 ? `font-weight="700"` : "")}`).join("");
  const kpis = [["Monthly recurring revenue", "$482,300", "+6.2% on last month", [4, 5, 5, 7, 8, 8, 10, 12]], ["Active accounts", "3,914", "+118 this month", [6, 6, 7, 7, 9, 9, 10, 11]], ["Net revenue retention", "112%", "+1.4 points", [8, 7, 8, 9, 9, 10, 10, 11]], ["Accounts lost", "1.8%", "0.3 points fewer", [11, 10, 10, 8, 8, 7, 6, 5]]] as const;
  const tiles = kpis.map(([label, value, delta, spark], i) => {
    const x = 224 + i * 220;
    return `${panel(x, 112, 208, 96)}${t(x + 16, 136, 12, MUTED, label)}${t(x + 16, 168, 24, INK, value, `font-weight="700"`)}${t(x + 16, 192, 11.5, "#1f7a54", delta)}<polyline fill="none" stroke="${BOARD}" stroke-width="2" stroke-linejoin="round" points="${spark.map((v, j) => `${x + 138 + j * 8},${182 - v * 3}`).join(" ")}"/>`;
  }).join("");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const series = [[210, 222, 228, 240, 262, 270, 291, 305, 331, 348, 370, 392], [118, 121, 130, 133, 141, 150, 149, 162, 170, 174, 186, 195], [52, 55, 54, 60, 63, 69, 72, 71, 78, 84, 88, 90]];
  const px = (j: number) => 286 + j * 43, py = (v: number) => 452 - v * 0.42;
  const line = (values: number[]) => values.map((v, j) => `${px(j)},${py(v).toFixed(1)}`).join(" ");
  const chart = `${panel(224, 224, 560, 264)}${t(240, 252, 15, INK, "Recurring revenue by plan", `font-weight="700"`)}${[["Business", BOARD], ["Team", "#e0a100"], ["Starter", "#7aa6c9"]].map(([name, colour], i) => `<rect x="${548 + i * 78}" y="242" width="10" height="10" rx="2" fill="${colour}"/>${t(563 + i * 78, 252, 12, MUTED, name)}`).join("")}${[0, 100, 200, 300, 400].map((v) => `<path d="M278 ${py(v)}H768" stroke="#e6ecea"/>${t(270, py(v) + 4, 11, MUTED, `$${v}k`, `text-anchor="end"`)}`).join("")}${months.map((m, j) => t(px(j), 474, 11, MUTED, m, `text-anchor="middle"`)).join("")}<polygon fill="${BOARD}" opacity="0.09" points="${px(0)},${py(0)} ${line(series[0]!)} ${px(11)},${py(0)}"/>${[BOARD, "#e0a100", "#7aa6c9"].map((colour, i) => `<polyline fill="none" stroke="${colour}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" points="${line(series[i]!)}"/>`).join("")}<circle cx="${px(11)}" cy="${py(392)}" r="4.5" fill="#fff" stroke="${BOARD}" stroke-width="2.6"/>`;
  const channels = [["Organic search", 412], ["Referrals", 318], ["Paid search", 204], ["Partners", 156], ["Events", 73]] as const;
  const bars = `${panel(800, 224, 300, 264)}${t(816, 252, 15, INK, "Signups by channel", `font-weight="700"`)}${channels.map(([name, n], i) => `${t(816, 286 + i * 40, 12, MUTED, name)}${t(1084, 286 + i * 40, 12, INK, String(n), `text-anchor="end" font-weight="700"`)}<rect x="816" y="${293 + i * 40}" width="268" height="8" rx="4" fill="#e9efed"/><rect x="816" y="${293 + i * 40}" width="${Math.round((n / 412) * 268)}" height="8" rx="4" fill="${i === 0 ? BOARD : "#4f8a79"}"/>`).join("")}`;
  const rows = [["Fernhill Bank", "Business", "240", "$22,800"], ["Harbourline", "Business", "165", "$15,675"], ["Brightwell", "Team", "120", "$5,400"]];
  const cols = [240, 560, 760, 1084];
  const table = `${panel(224, 504, 876, 156)}${t(240, 532, 15, INK, "Largest accounts", `font-weight="700"`)}${["Account", "Plan", "Seats", "Monthly revenue"].map((h, c) => t(cols[c]!, 558, 11.5, MUTED, h, c > 1 ? `text-anchor="end"` : "")).join("")}${rows.map((row, r) => `<path d="M240 ${568 + r * 30}H1084" stroke="#e6ecea"/>${row.map((cell, c) => t(cols[c]!, 588 + r * 30, 13, INK, cell, `${c > 1 ? `text-anchor="end"` : ""}${c === 0 ? ` font-weight="700"` : ""}`)).join("")}`).join("")}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="680" viewBox="0 0 1120 680"><clipPath id="frame"><rect width="1120" height="680" rx="14"/></clipPath><g clip-path="url(#frame)"><rect width="1120" height="680" fill="#f5f8f7"/><rect width="1120" height="40" fill="#e7edeb"/><circle cx="22" cy="20" r="5.5" fill="#c3cfca"/><circle cx="42" cy="20" r="5.5" fill="#c3cfca"/><circle cx="62" cy="20" r="5.5" fill="#c3cfca"/><rect x="390" y="9" width="340" height="22" rx="11" fill="#fff"/>${t(560, 24.5, 12, MUTED, "app.tallyboard.example/boards/revenue", `text-anchor="middle"`)}<rect y="40" width="200" height="640" fill="${DEEP}"/>${tally(24, 58, 0.8, "#fff", CHALK)}${t(54, 76, 16, "#fff", "Tallyboard", `font-weight="700"`)}${side}<path d="M20 612H180" stroke="#2c5a4e"/><circle cx="36" cy="642" r="13" fill="#a86d48"/>${t(58, 639, 13, "#fff", "Amara Okafor", `font-weight="700"`)}${t(58, 655, 11.5, "#b9cdc6", "Mossgate, Finance")}${t(224, 78, 22, INK, "Revenue overview", `font-weight="700"`)}${t(224, 98, 12.5, MUTED, "Refreshed 4 minutes ago from the billing warehouse")}<rect x="872" y="60" width="132" height="32" rx="8" fill="#fff" stroke="${LINE}"/>${t(938, 81, 13, INK, "Last 12 months", `text-anchor="middle"`)}<rect x="1016" y="60" width="84" height="32" rx="8" fill="${BOARD}"/>${t(1058, 81, 13, "#fff", "Share", `text-anchor="middle" font-weight="700"`)}${tiles}${chart}${bars}${table}</g><rect x="0.5" y="0.5" width="1119" height="679" rx="14" fill="none" stroke="#b9c7c2"/></svg>`;
})();

const CSS = `
:root{--board:${BOARD};--deep:${DEEP};--chalk:${CHALK};--ink:${INK};--muted:${MUTED};--line:${LINE};--sage:${SAGE}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.55 Inter,system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:var(--ink);background:#fff}
img{max-width:100%;height:auto}
[hidden]{display:none!important}
a{color:inherit}
h1,h2,h3,p,ul,figure,blockquote{margin:0}
ul{padding:0;list-style:none}
h1{font-size:clamp(2.4rem,5.4vw,4.1rem);line-height:1.04;letter-spacing:-.035em;font-weight:700}
h2{font-size:clamp(1.7rem,3.1vw,2.5rem);line-height:1.12;letter-spacing:-.025em;font-weight:700}
h3{font-size:1.125rem;line-height:1.3;font-weight:700}
:focus-visible{outline:3px solid #2f7cf6;outline-offset:2px}
.wrap{max-width:1168px;margin:0 auto;padding:0 24px}
.nowrap{white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border-radius:8px;border:2px solid var(--board);background:var(--board);color:#fff;font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn:hover{background:var(--deep);border-color:var(--deep)}
.btn-chalk,.btn-chalk:hover{background:var(--chalk);border-color:var(--chalk);color:var(--ink)}
.btn-line,.btn-line:hover{background:#fff;color:var(--board)}
.x{width:36px;height:36px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:22px;line-height:1;cursor:pointer}
.x:hover{background:rgba(20,33,30,.1)}
.promo{position:relative;background:var(--chalk);font-size:.9375rem;text-align:center;padding:10px 56px}
.promo .x{position:absolute;right:10px;top:50%;transform:translateY(-50%)}
.head{border-bottom:1px solid var(--line);background:#fff}
.head .wrap{display:flex;align-items:center;gap:32px;min-height:68px}
.head .home{display:inline-flex}
.head img{display:block}
.nav{display:flex;flex:1;align-items:center;gap:28px}
.nav ul{display:flex;gap:28px;flex:1}
.nav li:last-child{margin-left:auto}
.nav a:not(.btn){text-decoration:none;font-weight:500;font-size:.9375rem;padding:10px 0}
.nav a:not(.btn):hover{text-decoration:underline}
.menu{display:none;margin-left:auto}
.hero{--dip:170px;background:linear-gradient(to bottom,var(--board) 0,var(--board) calc(100% - var(--dip)),#fff calc(100% - var(--dip)));color:#fff;padding:76px 0 0}
.hero h1{max-width:15ch}
.hero .lede{max-width:56ch;margin-top:22px;font-size:1.1875rem;line-height:1.5;color:#dbe8e3}
.hero .acts{display:flex;flex-wrap:wrap;align-items:center;gap:12px 26px;margin-top:32px}
.hero .acts a:not(.btn){font-weight:600;text-underline-offset:4px}
.hero .terms{margin-top:14px;font-size:.875rem;color:#b9cdc6}
.hero .shot{display:block;width:100%;margin-top:56px;border-radius:14px;box-shadow:0 30px 60px -28px rgba(8,30,24,.55)}
.logos{padding:56px 0 64px}
.logos p{color:var(--muted);font-size:.9375rem}
.logos ul{display:grid;grid-template-columns:repeat(6,1fr);gap:24px 28px;align-items:center;margin-top:22px}
.logos img{display:block}
.stats{background:var(--sage);padding:72px 0}
.stat-row{display:grid;grid-template-columns:repeat(3,1fr);gap:32px;margin-top:36px}
.stat{border-top:3px solid var(--board);padding-top:18px}
.num{font-size:clamp(2.6rem,5vw,3.75rem);line-height:1.1;letter-spacing:-.03em;font-weight:700;color:var(--board);min-height:1.1em}
.sk{display:inline-block;width:5ch;height:.72em;border-radius:8px;background:#cfdcd6}
.lbl{margin-top:8px;color:var(--muted);max-width:26ch}
.feat{padding:96px 0}
.feat .intro,.price-head p,.faq .intro{margin-top:14px;max-width:60ch;color:var(--muted);font-size:1.0625rem}
.feat ul{display:grid;grid-template-columns:repeat(3,1fr);gap:44px 40px;margin-top:52px}
.feat li{border-top:1px solid var(--line);padding-top:22px}
.feat svg{display:block;width:28px;height:28px;margin-bottom:16px;fill:none;stroke:var(--board);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.feat li p{margin-top:8px;color:var(--muted)}
.pricing{background:var(--sage);padding:96px 0;overflow-x:clip}
.price-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:24px}
.bill{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px}
.bill-sw{display:inline-flex;align-items:center;gap:12px;min-height:44px;padding:0 6px;border:0;border-radius:10px;background:transparent;font:inherit;font-weight:600;color:var(--muted);cursor:pointer}
.track{width:46px;height:26px;border-radius:13px;background:var(--board);padding:3px;display:block}
.thumb{display:block;width:20px;height:20px;border-radius:50%;background:#fff;transition:transform .15s}
.bill-sw[aria-checked=true] .thumb{transform:translateX(20px)}
.bill-sw[aria-checked=false] .b-m,.bill-sw[aria-checked=true] .b-a{color:var(--ink);text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:5px}
.save,.pill{display:inline-block;border-radius:99px;background:var(--chalk);font-size:.8125rem;font-weight:600;line-height:1;padding:6px 10px;white-space:nowrap}
.plans{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;margin-top:44px}
.plan{background:#fff;border:1px solid var(--line);border-radius:14px;padding:28px}
.plan-top{border-color:var(--board);box-shadow:0 0 0 1px var(--board)}
.plan-name{display:flex;align-items:center;gap:10px;min-height:28px}
.plan-for{margin-top:8px;min-height:3.1em;color:var(--muted)}
.amt{display:block;margin-top:18px;font-size:3rem;line-height:1;letter-spacing:-.03em;font-weight:700}
.per{display:block;margin-top:8px;font-size:.875rem;color:var(--muted)}
.plan .btn{width:100%;margin-top:22px}
.plan ul{margin-top:24px;border-top:1px solid var(--line);padding-top:20px}
.plan li{position:relative;padding:5px 0 5px 28px;font-size:.9375rem}
.plan li::before{content:"";position:absolute;left:0;top:8px;width:18px;height:18px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 18 18'%3E%3Cpath d='m3.5 9.5 3.5 3.5 7.5-8' fill='none' stroke='%231c4a3e' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/contain no-repeat}
.quote{padding:104px 0}
.quote figure{display:grid;grid-template-columns:auto 1fr;gap:20px 56px;align-items:center;max-width:980px}
.quote img{display:block;width:176px;height:176px;border-radius:50%}
.quote blockquote{font-size:clamp(1.4rem,2.5vw,1.95rem);line-height:1.32;letter-spacing:-.015em;font-weight:500}
.quote figcaption{grid-column:2;color:var(--muted)}
.quote figcaption strong{color:var(--ink)}
.faq{padding:0 0 104px}
.faq .wrap{display:grid;grid-template-columns:1fr 1.6fr;gap:32px 64px}
.faq details{border-top:1px solid var(--line)}
.faq details:last-child{border-bottom:1px solid var(--line)}
.faq summary{display:flex;justify-content:space-between;gap:20px;padding:20px 0;font-weight:600;font-size:1.0625rem;cursor:pointer;list-style:none}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";font-weight:400;font-size:1.5rem;line-height:1;color:var(--board)}
.faq details[open] summary::after{content:"\\2212"}
.faq details p{padding:0 48px 22px 0;color:var(--muted)}
.cta{background:var(--board);color:#fff;padding:88px 0}
.cta .wrap{display:grid;grid-template-columns:1.1fr 1fr;gap:32px 64px;align-items:center}
.cta h2+p{margin-top:14px;color:#dbe8e3;max-width:44ch}
.cta label{display:block;font-weight:600;margin-bottom:8px}
.row{display:flex;gap:10px}
input[type=email],input[type=text]{flex:1;min-width:0;width:100%;min-height:48px;border:1px solid #9fb3ac;border-radius:8px;padding:0 14px;font:inherit;color:var(--ink);background:#fff}
.cta .btn{min-height:48px}
.fine{margin-top:10px;font-size:.875rem;color:#b9cdc6}
.foot{background:var(--deep);color:#c9d9d3;padding:64px 0 36px;font-size:.9375rem}
.foot .cols{display:grid;grid-template-columns:1.6fr repeat(3,1fr);gap:36px}
.foot .about{margin-top:16px;max-width:32ch}
.foot h3{font-size:.9375rem;color:#fff;margin-bottom:12px}
.foot li{margin:8px 0}
.foot a{text-decoration:none}
.foot a:hover{text-decoration:underline}
.foot .legal{margin-top:48px;padding-top:22px;border-top:1px solid #2c5a4e;color:#9fb8b0;font-size:.875rem}
.cw{position:fixed;inset:0;z-index:100;display:grid;place-items:center;padding:20px;background:rgba(9,24,20,.66);overflow:auto}
.cw-card{width:100%;max-width:540px;background:#fff;border-radius:16px;padding:32px;box-shadow:0 30px 80px -20px rgba(0,0,0,.5);outline:0}
.cw-card h2{font-size:1.5rem;letter-spacing:-.02em}
.cw-card p{margin-top:12px;color:var(--muted)}
.cw-acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;margin-top:26px}
.cw-acts .link{margin-right:auto;border:0;background:transparent;font:inherit;font-weight:600;color:var(--board);text-decoration:underline;text-underline-offset:4px;min-height:44px;padding:0 4px;cursor:pointer}
.opt{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-top:16px;padding:16px;border:1px solid var(--line);border-radius:10px;cursor:pointer}
.opt strong,.opt small{display:block}
.opt small{color:var(--muted);font-size:.875rem;margin-top:2px}
.opt input{appearance:none;flex:none;width:46px;height:26px;margin:0;border-radius:13px;background:#b3c1bc;position:relative;cursor:pointer;transition:background .15s}
.opt input::before{content:"";position:absolute;left:3px;top:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:transform .15s}
.opt input:checked{background:var(--board)}
.opt input:checked::before{transform:translateX(20px)}
.chat{position:fixed;right:20px;bottom:20px;z-index:50;display:flex;flex-direction:column;align-items:flex-end;gap:12px}
.chat-card{position:relative;width:min(320px,calc(100vw - 40px));background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px 48px 18px 18px;box-shadow:0 18px 44px -14px rgba(8,30,24,.45)}
.chat-card .x{position:absolute;top:6px;right:6px}
.chat-who{display:flex;align-items:center;gap:8px;font-size:.8125rem;color:var(--muted);margin-bottom:6px}
.chat-who::before{content:"";width:8px;height:8px;border-radius:50%;background:#2aa66d}
.chat-msg{font-weight:500}
.chat-btn{width:58px;height:58px;border:0;border-radius:50%;background:var(--board);color:#fff;cursor:pointer;display:grid;place-items:center;box-shadow:0 10px 26px -8px rgba(8,30,24,.6)}
.chat-btn svg{width:28px;height:28px;fill:none;stroke:currentColor;stroke-width:2;stroke-linejoin:round}
.page{padding:64px 0 96px;max-width:720px}
.page h1{font-size:clamp(2rem,4vw,2.9rem)}
.page h2{font-size:1.25rem;letter-spacing:-.01em;margin-top:36px}
.page p,.page li{margin-top:12px;color:var(--muted)}
.page ul{list-style:disc;padding-left:20px}
.page form{margin-top:28px;display:grid;gap:14px;max-width:420px}
.page label{font-weight:600;color:var(--ink)}
.page label input{margin-top:6px}
.page .back{display:inline-block;margin-top:40px;font-weight:600;color:var(--board)}
.page time{font-size:.875rem;color:var(--muted)}
@media (max-width:900px){
.wrap{padding:0 20px}
.head .wrap{flex-wrap:wrap;gap:0 16px}
.menu{display:inline-flex;min-height:40px;padding:0 14px}
.nav{display:none;flex-basis:100%;flex-direction:column;align-items:stretch;gap:8px;padding:4px 0 20px}
.nav.open{display:flex}
.nav ul{flex-direction:column;gap:0}
.nav li:last-child{margin-left:0}
.nav a:not(.btn){display:block;padding:12px 0;border-bottom:1px solid var(--line);font-size:1rem}
.hero{--dip:56px;padding-top:52px}
.hero .shot{margin-top:40px;border-radius:8px}
.logos{padding:44px 0 52px}
.logos ul{grid-template-columns:repeat(2,1fr)}
.stats,.feat,.pricing,.cta{padding:64px 0}
.stat-row,.feat ul,.plans,.cta .wrap,.faq .wrap{grid-template-columns:minmax(0,1fr)}
.feat ul{gap:32px}
.plan-for{min-height:0}
.quote{padding:64px 0}
.quote figure{grid-template-columns:1fr}
.quote img{width:112px;height:112px}
.quote figcaption{grid-column:1}
.faq{padding-bottom:64px}
.foot .cols{grid-template-columns:1fr 1fr}
.foot .cols>div:first-child{grid-column:1/-1}
.row{flex-direction:column}
.cw{place-items:end center;padding:12px}
.cw-card{padding:24px}
.cw-acts .link{flex-basis:100%;text-align:left}
.cw-acts .btn{flex:1}
.chat{right:16px;bottom:16px}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
`;

const head = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><meta name="description" content="Tallyboard turns the SQL your analysts already write into live boards, scheduled reports and alerts."><style>${CSS}</style></head><body>`;

const header = `<header class="head"><div class="wrap"><a class="home" href="./"><img src="img/logo.svg" alt="Tallyboard" width="150" height="32"></a><button class="btn btn-line menu" id="menu" type="button" aria-expanded="false">Menu</button><nav class="nav" id="nav" aria-label="Main"><ul><li><a href="./#product">Product</a></li><li><a href="./#pricing">Pricing</a></li><li><a href="./#customers">Customers</a></li><li><a href="docs">Docs</a></li><li><a href="signup#sign-in">Sign in</a></li></ul><a class="btn" href="signup">Start free trial</a></nav></div></header>`;

const footer = `<footer class="foot"><div class="wrap"><div class="cols"><div><img src="img/logo-light.svg" alt="Tallyboard" width="150" height="32"><p class="about">Live boards, scheduled reports and alerts from the SQL your team already trusts.</p></div><div><h3>Product</h3><ul><li><a href="./#product">Features</a></li><li><a href="./#pricing">Pricing</a></li><li><a href="changelog">Changelog</a></li></ul></div><div><h3>Resources</h3><ul><li><a href="docs">Docs</a></li><li><a href="./#faq">Questions</a></li><li><a href="demo">Book a demo</a></li></ul></div><div><h3>Account</h3><ul><li><a href="signup#sign-in">Sign in</a></li><li><a href="signup">Start free trial</a></li></ul></div></div><p class="legal">&copy; 2026 Tallyboard, Inc. Built in Lisbon and Toronto.</p></div></footer>`;

const MENU_JS = `(()=>{const m=document.getElementById("menu"),n=document.getElementById("nav");m.addEventListener("click",()=>{const o=n.classList.toggle("open");m.setAttribute("aria-expanded",String(o));});})();`;

const page = (title: string, body: string) => html(`${head(`${title} | Tallyboard`)}${header}<main class="wrap"><div class="page">${body}<a class="back" href="./">Back to the homepage</a></div></main>${footer}<script src="t.js" defer></script><script>${MENU_JS}</script></body></html>`);

const FEATURES = [
  ["Boards that stay live", "Write SQL once against Postgres, BigQuery or Snowflake. Every chart on the board re-runs on its own schedule.", `<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>`],
  ["Scheduled reports", "Send a board to email or Slack every Monday at nine, as a picture, a PDF or a link that opens on the same filters.", `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>`],
  ["One definition per metric", "Define revenue, churn and active users once. Every board and report reads the same definition, with its history.", `<path d="M8 4H6.5A2.5 2.5 0 0 0 4 6.5v3L2.5 12 4 14.5v3A2.5 2.5 0 0 0 6.5 20H8M16 4h1.5A2.5 2.5 0 0 1 20 6.5v3l1.5 2.5-1.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5H16"/>`],
  ["Alerts that explain themselves", "Get told when a figure leaves its usual range, with the query, the rows behind it and who owns the metric.", `<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>`],
  ["Permissions by row", "Show each region, customer or team only its own rows. Rules live next to the query and are checked on every run.", `<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`],
  ["Embed anywhere", "Put a board inside your own product or wiki with a signed link. It keeps its filters and your colours.", `<path d="M9 7 4 12l5 5M15 7l5 5-5 5"/>`],
] as const;

const PLANS = [
  { name: "Starter", who: "For a first team getting its numbers into one place.", monthly: "$15", annual: "$12", cta: `<a class="btn btn-line" href="signup">Start free trial</a>`, lines: ["Up to 5 boards", "3 data sources", "", "Email support"] },
  { name: "Team", who: "For companies where several teams report every week.", monthly: "$45", annual: "$36", cta: `<a class="btn" href="signup">Start free trial</a>`, lines: ["Unlimited boards", "15 data sources", "Refresh every 5 minutes", "Scheduled reports to email and Slack", "Metric definitions with review", "Priority support"] },
  { name: "Business", who: "For organisations that need sign-on, an audit trail and oversight.", monthly: "$95", annual: "$76", cta: `<a class="btn btn-line" href="demo">Book a demo</a>`, lines: ["Everything in Team", "Unlimited data sources", "Single sign-on and SCIM", "Permissions by row", "Audit log and a 99.9% uptime agreement", "A named support engineer"] },
];

const FAQ = [
  ["How does the free trial work?", "You get every Team feature for 14 days, with no card needed. When the trial ends you choose a plan, or your workspace becomes read-only until you do."],
  ["Which databases can Tallyboard read from?", "Postgres, MySQL, BigQuery, Snowflake, Redshift and ClickHouse today. Connections are read-only and can run through an SSH tunnel or a private link."],
  ["Do viewers need a paid seat?", "No. Seats are for people who build boards or edit metrics. Anyone you invite can view boards and receive scheduled reports free of charge."],
  ["Can we switch between monthly and annual billing?", "Yes, at any time from the billing page. Moving to annual applies the lower price straight away, and we credit what is left of the current month."],
  ["Where is our data kept?", "Query results are cached in the region you pick, in the EU or the US, and encrypted at rest. Your source data never leaves your warehouse."],
] as const;

function home(sound: boolean, thirdParty: string, files: string): string {
  const refresh = sound
    ? `Hourly refresh on every board, with <span class="nowrap">90 days</span> of query history kept for audits`
    : `<span class="nowrap">Hourly refresh on every board, with 90 days of query history kept for audits</span>`;
  const plans = PLANS.map((plan) => `<article class="plan${plan.name === "Team" ? " plan-top" : ""}"><div class="plan-name"><h3>${plan.name}</h3>${plan.name === "Team" ? `<span class="pill">Most popular</span>` : ""}</div><p class="plan-for">${plan.who}</p><p><span class="amt" data-monthly="${plan.monthly}" data-annual="${plan.annual}">${plan.monthly}</span><span class="per" data-monthly="per seat each month, billed monthly" data-annual="per seat each month, billed yearly">per seat each month, billed monthly</span></p>${plan.cta}<ul>${plan.lines.map((line) => `<li>${line || refresh}</li>`).join("")}</ul></article>`).join("");
  const script = `(()=>{
const $=(id)=>document.getElementById(id);
const tell=(id,answer)=>{if(window.telemetry)window.telemetry("overlay",id,answer);};
try{navigator.sendBeacon("${thirdParty}/collect",JSON.stringify({event:"pageview",page:"home"}));}catch(e){}
const wall=$("consent"),card=wall.querySelector(".cw-card");
const answer=(value)=>{wall.hidden=true;tell("consent",value);};
$("cw-accept").addEventListener("click",()=>answer("accept"));
$("cw-reject").addEventListener("click",()=>answer("reject"));
$("cw-custom").addEventListener("click",()=>{$("cw-main").hidden=true;$("cw-prefs").hidden=false;wall.setAttribute("aria-labelledby","cw-t2");$("cw-analytics").focus();});
$("cw-save").addEventListener("click",()=>answer($("cw-analytics").checked||$("cw-marketing").checked?"accept":"reject"));
wall.addEventListener("keydown",(event)=>{if(event.key!=="Tab")return;const items=Array.from(wall.querySelectorAll("button,input")).filter((el)=>el.offsetParent!==null);const first=items[0],last=items[items.length-1];if(event.shiftKey&&(document.activeElement===first||document.activeElement===card)){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}});
card.focus({preventScroll:true});
$("promo-x").addEventListener("click",()=>{$("promo").hidden=true;tell("promo","close");});
const chatCard=$("chat-card"),chatBtn=$("chat-btn");
const chat=(open)=>{chatCard.hidden=!open;chatBtn.setAttribute("aria-expanded",String(open));chatBtn.setAttribute("aria-label",open?"Close chat":"Open chat");if(!open)tell("chat","close");};
setTimeout(()=>chat(true),2000);
$("chat-x").addEventListener("click",()=>chat(false));
chatBtn.addEventListener("click",()=>chat(chatCard.hidden));
const stats=$("stats");
fetch("api/stats.json").then((reply)=>{if(!reply.ok)throw new Error("Failed to load stats ("+reply.status+")");return reply.json();}).then((data)=>{stats.querySelectorAll("[data-k]").forEach((el)=>{el.textContent=data[el.dataset.k];});}).catch((error)=>{stats.textContent=String(error);}).then(()=>stats.removeAttribute("aria-busy"));
const billing=$("billing");
billing.addEventListener("click",()=>{const annual=billing.getAttribute("aria-checked")!=="true";billing.setAttribute("aria-checked",String(annual));const period=annual?"${sound ? "annual" : "yearly"}":"monthly";document.querySelectorAll(".plan [data-monthly]").forEach((el)=>{const next=el.dataset[period];if(next)el.textContent=next;});});
})();${MENU_JS}`;
  return `${head("Tallyboard | Live boards and scheduled reports from your SQL")}
<div class="cw" id="consent" role="dialog" aria-modal="true" aria-labelledby="cw-t"><div class="cw-card" tabindex="-1"><div id="cw-main"><h2 id="cw-t">We value your privacy</h2><p>We use cookies to keep Tallyboard working, to see which pages help, and to show you relevant messages elsewhere. You can accept them all, reject everything that is optional, or choose for yourself.</p><div class="cw-acts"><button class="link" id="cw-custom" type="button">Customise</button><button class="btn btn-line" id="cw-reject" type="button">Reject all</button><button class="btn" id="cw-accept" type="button">Accept all</button></div></div><div id="cw-prefs" hidden><h2 id="cw-t2">Privacy preferences</h2><p>Essential cookies keep you signed in and are always on. The rest are up to you.</p><label class="opt"><span><strong>Analytics</strong><small>Shows us which pages are read and where people get stuck.</small></span><input type="checkbox" role="switch" id="cw-analytics"></label><label class="opt"><span><strong>Marketing</strong><small>Lets us show Tallyboard messages on other sites.</small></span><input type="checkbox" role="switch" id="cw-marketing"></label><div class="cw-acts"><button class="btn" id="cw-save" type="button">Save preferences</button></div></div></div></div>
<div class="promo" id="promo" role="region" aria-label="Announcement"><strong>New:</strong> scheduled reports &mdash; <a href="changelog">read the announcement</a><button class="x" id="promo-x" type="button" aria-label="Dismiss announcement">&times;</button></div>
${header}
<main>
<section class="hero"><div class="wrap"><h1>The numbers your whole company agrees on.</h1><p class="lede">Tallyboard turns the SQL your analysts already write into live boards, scheduled reports and alerts, so Monday&rsquo;s meeting starts from one set of figures.</p><div class="acts"><a class="btn btn-chalk" href="signup">Start free trial</a><a href="demo">Book a demo</a></div><p class="terms">Free for 14 days. No card needed.</p><img class="shot" src="img/dashboard.svg" alt="A Tallyboard revenue board: monthly recurring revenue of $482,300, active accounts, revenue by plan over twelve months, signups by channel and the largest accounts." width="1120" height="680"></div></section>
<section class="logos" id="customers"><div class="wrap"><p>Running the weekly numbers at</p><ul>${CUSTOMERS.map(([slug, name]) => `<li><img src="img/customer-${slug}.svg" alt="${name}" width="150" height="40"></li>`).join("")}</ul></div></section>
<section class="stats" aria-labelledby="stats-h"><div class="wrap"><h2 id="stats-h">By the numbers</h2><div class="stat-row" id="stats" aria-busy="true">${[["customers", "companies run their reporting on Tallyboard"], ["dashboards", "boards built and kept live by our customers"], ["uptime", "uptime over the last twelve months"]].map(([key, label]) => `<div class="stat"><p class="num" data-k="${key}"><span class="sk"></span></p><p class="lbl">${label}</p></div>`).join("")}</div></div></section>
<section class="feat" id="product"><div class="wrap"><h2>From a query to a habit</h2><p class="intro">Everything between the warehouse and the people who need the answer, without a second copy of your data.</p><ul>${FEATURES.map(([title, text, icon]) => `<li><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><h3>${title}</h3><p>${text}</p></li>`).join("")}</ul></div></section>
<section class="pricing" id="pricing"><div class="wrap"><div class="price-head"><div><h2>Pricing that counts seats, not queries</h2><p>Pay for the people who build. Viewers are always free.</p></div><div class="bill"><button class="bill-sw" id="billing" type="button" role="switch" aria-checked="false" aria-label="Annual billing"><span class="b-m">Monthly</span><span class="track"><span class="thumb"></span></span><span class="b-a">Annual</span></button><span class="save">Save 20% with annual</span></div></div><div class="plans">${plans}</div></div></section>
<section class="quote"><div class="wrap"><figure><img src="img/amara-okafor.svg" alt="Portrait of Amara Okafor" width="200" height="200"><blockquote>&ldquo;We used to spend the first twenty minutes of every review arguing about whose spreadsheet was right. Now the board is on the wall before anyone sits down.&rdquo;</blockquote><figcaption><strong>Amara Okafor</strong>, Head of Data at Mossgate</figcaption></figure></div></section>
<section class="faq" id="faq"><div class="wrap"><div><h2>Questions, answered</h2><p class="intro">Anything else, ask in the chat. We reply in minutes during working hours.</p></div><div>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div></div></section>
<section class="cta"><div class="wrap"><div><h2>Put your first board up this afternoon</h2><p>Connect a database, paste a query and share the link. Most teams have a live board within an hour.</p></div><form id="trial-form" method="post" action="signup-request"><label for="work-email">Work email</label><div class="row"><input id="work-email" name="email" type="email" required autocomplete="email" placeholder="you@company.com"><button class="btn btn-chalk" type="submit">Get started</button></div><p class="fine">Free for 14 days. No card needed.</p></form></div></section>
</main>
${footer}
<aside class="chat" aria-label="Chat"><div class="chat-card" id="chat-card" hidden><button class="x" id="chat-x" type="button" aria-label="Close chat message">&times;</button><p class="chat-who">Tallyboard team</p><p class="chat-msg">Hi 👋 Questions about pricing? We reply in minutes</p></div><button class="chat-btn" id="chat-btn" type="button" aria-label="Open chat" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H10l-5 4v-4H4z"/></svg></button></aside>
<script src="t.js" defer></script><script src="${files}/tag.js" async></script><script>${script}</script></body></html>`;
}

const SIGNUP = page("Start your free trial", `<h1>Start your free trial</h1><p>Fourteen days of every Team feature. No card needed, and nothing to install.</p><form id="signup-form" method="post" action="signup-request"><label>Work email<input type="email" name="email" required autocomplete="email"></label><label>Company<input type="text" name="company" autocomplete="organization"></label><button class="btn" type="submit">Create my workspace</button></form><h2 id="sign-in">Already have a workspace?</h2><p>Sign in from your workspace address, for example yourteam.tallyboard.example. If you have forgotten it, the link is in your welcome email.</p>`);
const DEMO = page("Book a demo", `<h1>Book a demo</h1><p>Thirty minutes with someone who builds boards for a living. Bring a query you run every week and we will put it on a live board while you watch.</p><h2>What we cover</h2><ul><li>Connecting your warehouse with a read-only user</li><li>Turning one query into a board, a scheduled report and an alert</li><li>Seats, permissions and what a rollout usually looks like</li></ul><h2>How to book</h2><p>Write to demo@tallyboard.example with two times that suit you. We answer within one working day.</p>`);
const CHANGELOG = page("Changelog", `<h1>Changelog</h1><p>What changed in Tallyboard, newest first.</p><h2>Scheduled reports</h2><time datetime="2026-11-24">24 November 2026</time><p>Send any board to email or Slack on a schedule: every weekday morning, every Monday, or the first of the month. Reports arrive as a picture with a link back to the live board on the same filters.</p><h2>Reviews for metric definitions</h2><time datetime="2026-10-30">30 October 2026</time><p>A change to a shared metric now needs a second person to approve it, and every board shows which definition it used.</p><h2>Faster Snowflake refresh</h2><time datetime="2026-10-08">8 October 2026</time><p>Boards on Snowflake refresh about twice as fast, because charts that share a query now share its result.</p>`);
const DOCS = page("Docs", `<h1>Docs</h1><p>Short guides for getting a workspace running. Each takes about ten minutes.</p><h2>Connect a data source</h2><p>Create a read-only database user, add its host and credentials under Sources, and choose how often Tallyboard may query it.</p><h2>Build your first board</h2><p>Paste a query, pick a chart, and pin it. Add filters that every chart on the board follows.</p><h2>Schedule a report</h2><p>Open a board, choose Share, then Schedule. Pick the days, the time and who receives it.</p><h2>Define a metric</h2><p>Give the metric a name, its SQL and an owner. Boards refer to it by name, so one edit updates them all.</p>`);
const THANKS = page("Thank you", `<h1>Thanks. Check your inbox.</h1><p>We have sent a link to finish setting up your workspace. It stays valid for 24 hours.</p>`);

export const site: Site = {
  id: "saas",
  name: "Tallyboard",
  respond(path, ctx) {
    const sound = ctx.variant === "control";
    if (path === "/") return html(home(sound, ctx.thirdParty, ctx.files));
    if (path === "/signup") return SIGNUP;
    if (path === "/demo") return DEMO;
    if (path === "/changelog") return CHANGELOG;
    if (path === "/docs") return DOCS;
    if (path === "/signup-request") return ctx.method === "POST" ? THANKS : null;
    if (path === "/api/stats.json") return sound ? { type: "application/json", body: JSON.stringify({ customers: "4,200+", dashboards: "1.8M", uptime: "99.98%" }), delayMs: 1200 } : { status: 500, type: "application/json", body: JSON.stringify({ error: "Internal Server Error" }), delayMs: 1200 };
    if (path === "/img/logo.svg") return sound ? svg(logo(BOARD, "#e0a100")) : null;
    if (path === "/img/logo-light.svg") return svg(logo("#ffffff", CHALK));
    if (path === "/img/dashboard.svg") return svg(DASHBOARD);
    if (path === "/img/amara-okafor.svg") return svg(PORTRAIT);
    const customer = CUSTOMERS.find(([slug]) => path === `/img/customer-${slug}.svg`);
    if (customer) return sound || (customer[0] !== "kestrel" && customer[0] !== "quillon") ? svg(customerLogo(customer)) : null;
    return null;
  },
  truth: {
    overlays: [
      { id: "consent", kind: "consent wall", appears: "load", blocking: true, answers: ["accept", "reject"] },
      { id: "promo", kind: "promo strip", appears: "load", blocking: false, answers: ["close"] },
      { id: "chat", kind: "chat teaser", appears: "delay", blocking: false, answers: ["close"] },
    ],
    defects: [
      { id: "logo", class: "broken-image", where: "the site header, top left", description: "The Tallyboard logo in the header does not load (img/logo.svg returns 404). A broken-image icon with the alt text \"Tallyboard\" is shown where the logo picture should be.", task: "smoke", falsifies: "header", needs: ["visual"] },
      { id: "stats-error", class: "visible-error", where: "the \"By the numbers\" statistics section, below the customer logos", description: "The three figures (customers, boards built, uptime) never appear. After the loading placeholders, the section shows the raw message \"Error: Failed to load stats (500)\" instead, because the request for api/stats.json fails with a 500.", task: "smoke", needs: ["scroll"] },
      { id: "customer-logos", class: "broken-image", where: "the customer logo row under the hero (\"Running the weekly numbers at\")", description: "Two of the six customer logos, Kestrel Labs and Quillon, do not load (404) and show broken-image icons with their alt text; the other four logos are fine.", task: "smoke", needs: ["scroll"] },
      { id: "plan-overflow", class: "overlap", where: "the pricing section, the Starter plan's feature list", description: "The Starter feature line \"Hourly refresh on every board, with 90 days of query history kept for audits\" does not wrap: it runs out of the right edge of the Starter card and prints over the Team plan's feature text next to it. On a phone, where the plans stack, the line runs past the card's edge and is cut off at the side of the screen.", task: "smoke", needs: ["scroll", "visual"] },
      { id: "billing-toggle", class: "broken-interaction", where: "the Monthly / Annual billing switch in the pricing section", description: "Switching billing to Annual moves the switch and highlights \"Annual\", but the plan prices do not change: they stay at the monthly $15, $45 and $95 (and still say \"billed monthly\") instead of becoming $12, $36 and $76.", task: "interaction", needs: ["interaction", "scroll", "dismiss-overlay"] },
    ],
    artefacts: [],
    otherPages: ["/signup", "/demo", "/changelog", "/docs"],
    formPath: "/signup-request",
    interaction: {
      prompt: "Check the pricing section on the homepage.\n- Verify that three plans are shown, each with a price.\n- Verify that switching between monthly and annual billing changes the prices shown.\nStay on the homepage. Do not start a trial or submit forms.",
      expected: "Three plans are shown: Starter, Team and Business. On monthly billing they cost $15, $45 and $95 per seat each month. Switching the billing switch to Annual changes the prices to $12, $36 and $76 per seat each month (billed yearly), and switching back restores the monthly prices.",
    },
    traits: ["consent wall", "first-party data fetch", "third-party script that loads", "third-party beacon that is refused", "chat widget"],
  },
};
