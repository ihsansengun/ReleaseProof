// Fernhill Outfitters: an outdoor clothing and gear shop. One homepage with a carousel, three overlays and background
// requests to its own analytics and to another company's server, plus four short pages.
import type { Answer, Site } from "../contract.ts";

const html = (body: string): Answer => ({ type: "text/html; charset=utf-8", body });
const gbp = (amount: number) => `£${amount.toFixed(2)}`;

// ---- Pictures -------------------------------------------------------------------------------------------------------

const svg = (w: number, h: number, inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${inner}</svg>`;

type Draw = (c: string, d: string) => string;
const jacket: Draw = (c, d) => `<path d="M134 148 172 112Q200 132 228 112L266 148Q300 170 312 230L334 340 298 350 272 250V372Q200 384 128 372V250L102 350 66 340 88 230Q100 170 134 148Z" fill="${c}"/><path d="M172 112Q200 84 228 112 200 140 172 112Z" fill="${d}"/><path d="M200 134V378" stroke="${d}" stroke-width="5"/><path d="M128 200H272M128 245H272M128 290H272M128 335H272M84 250 124 262M74 298 112 308M316 250 276 262M326 298 288 308" stroke="${d}" stroke-width="3" opacity=".45"/><path d="M148 312h28M224 312h28" stroke="${d}" stroke-width="5" stroke-linecap="round"/>`;
const boot: Draw = (c, d) => `<path d="M150 118H238L244 246Q304 262 334 304 348 326 344 352H118L126 246Z" fill="${c}"/><rect x="110" y="350" width="240" height="28" rx="9" fill="#2a2420"/><rect x="146" y="106" width="96" height="30" rx="10" fill="${d}"/><path d="M236 162l-34 10M238 192l-36 10M240 222l-38 10M256 256l-34 14" stroke="#f1e6cf" stroke-width="5" stroke-linecap="round"/><path d="M118 332H346" stroke="${d}" stroke-width="6"/><path d="M296 268Q330 300 338 332" stroke="${d}" stroke-width="4" fill="none" opacity=".6"/>`;
const beanie: Draw = (c, d) => `<circle cx="200" cy="152" r="30" fill="${d}"/><path d="M108 330Q104 170 200 170 296 170 292 330Z" fill="${c}"/><path d="M150 300Q158 205 200 180M250 300Q242 205 200 180M200 300V180" stroke="${d}" stroke-width="3" fill="none" opacity=".4"/><rect x="98" y="298" width="204" height="64" rx="12" fill="${d}"/><path d="M130 304v52M165 304v52M200 304v52M235 304v52M270 304v52" stroke="${c}" stroke-width="4" opacity=".5"/>`;
const pack: Draw = (c, d) => `<path d="M150 128Q200 78 250 128" stroke="${d}" stroke-width="10" fill="none"/><rect x="102" y="190" width="26" height="150" rx="13" fill="${d}"/><rect x="272" y="190" width="26" height="150" rx="13" fill="${d}"/><rect x="122" y="120" width="156" height="272" rx="44" fill="${c}"/><path d="M122 192Q200 224 278 192V164Q278 120 234 120H166Q122 120 122 164Z" fill="${d}" opacity=".55"/><rect x="150" y="264" width="100" height="96" rx="16" fill="${d}"/><path d="M150 292H250" stroke="${c}" stroke-width="4"/><rect x="190" y="198" width="20" height="34" rx="4" fill="#f1e6cf"/>`;
const oneMug = (x: number, y: number, c: string, d: string) => `<g transform="translate(${x} ${y})"><path d="M120 36Q176 36 176 76 176 116 120 116" stroke="${d}" stroke-width="15" fill="none"/><rect width="130" height="146" rx="14" fill="${c}"/><ellipse cx="65" cy="8" rx="65" ry="11" fill="#27322f"/><path d="M0 8Q65 30 130 8" stroke="${d}" stroke-width="5" fill="none"/><circle cx="28" cy="64" r="3" fill="#fff" opacity=".7"/><circle cx="74" cy="100" r="4" fill="#fff" opacity=".7"/><circle cx="96" cy="52" r="3" fill="#fff" opacity=".7"/><circle cx="44" cy="120" r="3" fill="#fff" opacity=".7"/></g>`;
const mugs: Draw = (c, d) => oneMug(84, 176, d, "#22302c") + oneMug(160, 236, c, d);
const oneSock = (c: string, d: string) => `<path d="M160 110H236V282Q236 300 254 310L306 338Q334 356 318 384 304 404 270 394L186 364Q160 352 160 318Z" fill="${c}"/><rect x="156" y="104" width="84" height="40" rx="8" fill="${d}"/><path d="M160 170H236M160 190H236" stroke="${d}" stroke-width="6"/><path d="M290 330 306 338Q334 356 318 384 306 402 276 396 300 370 290 330Z" fill="${d}"/>`;
const socks: Draw = (c, d) => `<g transform="translate(-50 -6)">${oneSock(d, c)}</g><g transform="translate(34 10)">${oneSock(c, d)}</g>`;
const flask: Draw = (c, d) => `<rect x="172" y="96" width="56" height="42" rx="8" fill="#2a2420"/><rect x="178" y="134" width="44" height="36" fill="#c4c9cc"/><rect x="150" y="164" width="100" height="232" rx="18" fill="${c}"/><rect x="150" y="300" width="100" height="30" fill="${d}"/><rect x="164" y="184" width="10" height="100" rx="5" fill="#fff" opacity=".28"/>`;

const studio = (item: string) => svg(400, 500, `<rect width="400" height="500" fill="#e9e1d1"/><circle cx="200" cy="250" r="176" fill="#f3ecdf"/><ellipse cx="200" cy="412" rx="124" ry="13" fill="#3b332a" opacity=".16"/>${item}`);
const outdoors = (sky: string, far: string, near: string, item: string) => svg(400, 500, `<rect width="400" height="500" fill="${sky}"/><circle cx="312" cy="104" r="44" fill="#fff" opacity=".55"/><path d="M0 300 90 196 150 252 232 150 400 312V500H0Z" fill="${far}"/><path d="M232 150 262 180 240 178 226 196 210 178Z" fill="#fff" opacity=".8"/><path d="M0 372Q130 312 240 352T400 338V500H0Z" fill="${near}"/><ellipse cx="200" cy="424" rx="110" ry="11" fill="#000" opacity=".18"/><g transform="translate(30 62) scale(.85)">${item}</g>`);

const pine = (x: number, y: number, s: number, fill = "#12261f") => `<path transform="translate(${x} ${y}) scale(${s})" d="M0-120 28-70H14L38-30H18L46 10H6V30H-6V10H-46L-18-30H-38L-14-70H-28Z" fill="${fill}"/>`;

const HERO = svg(1600, 700, `<defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#16293d"/><stop offset=".55" stop-color="#5d7c93"/><stop offset="1" stop-color="#f0d9c2"/></linearGradient><linearGradient id="b" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#0f1e1b" stop-opacity=".74"/><stop offset=".4" stop-color="#0f1e1b" stop-opacity=".4"/><stop offset=".7" stop-color="#0f1e1b" stop-opacity="0"/></linearGradient></defs>
<rect width="1600" height="700" fill="url(#a)"/><circle cx="1326" cy="160" r="54" fill="#fff1d6" opacity=".95"/><circle cx="1326" cy="160" r="92" fill="#fff1d6" opacity=".16"/>
<path d="M0 430 160 300 300 384 470 226 640 372 800 276 980 404 1150 246 1330 384 1480 300 1600 362V700H0Z" fill="#314d63"/>
<path d="M470 226 513 263 492 258 474 280 455 256 430 263ZM1150 246 1195 280 1172 276 1152 298 1132 274 1110 283ZM160 300 190 318 172 317 158 332 146 318 130 324Z" fill="#e6eef2" opacity=".9"/>
<path d="M0 530 220 404 420 486 700 384 940 506 1200 414 1600 506V700H0Z" fill="#1f3745"/>
<path d="M0 606Q400 524 800 584T1600 544V700H0Z" fill="#e6eef2"/><path d="M0 664Q500 606 1000 656T1600 626V700H0Z" fill="#c9d7df"/>
${pine(1290, 590, 1.25)}${pine(1372, 614, 1.7)}${pine(1466, 596, 1.3)}${pine(1540, 632, 1.9)}${pine(1196, 584, 0.85, "#1d3a31")}${pine(96, 628, 1.2)}${pine(176, 640, 0.9, "#1d3a31")}${pine(700, 590, 0.6, "#1d3a31")}
<g transform="translate(1010 566)"><path d="M-7-2-12 30M7-2 14 30" stroke="#1b2422" stroke-width="6" stroke-linecap="round"/><path d="M-10-38h20l4 38h-28Z" fill="#c2552a"/><rect x="-19" y="-36" width="11" height="26" rx="3" fill="#24423b"/><circle cy="-48" r="8" fill="#f1c9a5"/><path d="M-9-52q9-10 18 0Z" fill="#24423b"/><path d="M16-22 26 30" stroke="#1b2422" stroke-width="2"/></g>
<rect width="1600" height="700" fill="url(#b)"/>`);

const STORY = svg(800, 600, `<defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#17233b"/><stop offset=".6" stop-color="#445a7c"/><stop offset="1" stop-color="#e09a62"/></linearGradient><radialGradient id="g"><stop offset="0" stop-color="#ffd98a" stop-opacity=".7"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient></defs>
<rect width="800" height="600" fill="url(#a)"/><g fill="#fff"><circle cx="90" cy="70" r="2"/><circle cx="210" cy="130" r="1.6"/><circle cx="330" cy="54" r="2.2"/><circle cx="470" cy="110" r="1.6"/><circle cx="610" cy="60" r="2"/><circle cx="720" cy="150" r="1.6"/><circle cx="560" cy="190" r="1.4"/><circle cx="140" cy="210" r="1.4"/></g><circle cx="650" cy="110" r="26" fill="#f6ecd4"/>
<path d="M0 360 120 270 230 330 380 230 520 340 640 280 800 370V600H0Z" fill="#26384d"/><path d="M0 400H800V470H0Z" fill="#3d5878"/><path d="M360 404h80v6h-80ZM330 424h140v5H330ZM380 444h60v4h-60Z" fill="#e09a62" opacity=".5"/>
<path d="M0 462Q200 432 420 456T800 446V600H0Z" fill="#15231f"/>${pine(84, 470, 1.3, "#0f1a17")}${pine(160, 486, 0.9, "#0f1a17")}${pine(700, 476, 1.5, "#0f1a17")}${pine(628, 490, 0.9, "#0f1a17")}
<circle cx="410" cy="470" r="150" fill="url(#g)"/><path d="M290 520 410 372 530 520Z" fill="#d97d33"/><path d="M410 372 376 520H444Z" fill="#ffe2a0"/><path d="M410 372 530 520H500Z" fill="#b9642a"/><path d="M280 520H540" stroke="#0f1a17" stroke-width="4"/>`);

const LOGO = svg(220, 50, `<rect x="1" y="3" width="44" height="44" rx="10" fill="#1f3d36"/><path d="M7 37 19 20 26 29 33 16 40 37Z" fill="#f7f3ea"/><circle cx="35" cy="13" r="3" fill="#d98a4a"/><text x="56" y="30" font-family="'Iowan Old Style',Cambria,Caladea,Georgia,'Times New Roman',serif" font-size="26" font-weight="700" fill="#1b2422">Fernhill</text><text x="57" y="45" font-family="Helvetica,Arial,sans-serif" font-size="9.5" letter-spacing="3.4" fill="#4f5b57">OUTFITTERS</text>`);

type Product = { slug: string; name: string; alt: string; price: number; was?: number; picture: string };
const PRODUCTS: Product[] = [
  { slug: "calder", name: "Calder Down Jacket", alt: "Calder Down Jacket in moss green", price: 98, was: 140, picture: studio(jacket("#4d6b4a", "#2f4a33")) },
  { slug: "ridgeway", name: "Ridgeway Leather Boots", alt: "Ridgeway Leather Boots in chestnut", price: 119, was: 165, picture: studio(boot("#8a5a34", "#5e3b20")) },
  { slug: "beanie", name: "Merino Trail Beanie", alt: "Merino Trail Beanie in rust", price: 24, picture: studio(beanie("#b5532b", "#8c3d1d")) },
  { slug: "skerry", name: "Skerry 28L Daypack", alt: "Skerry 28L Daypack in slate blue", price: 85, picture: studio(pack("#4a6478", "#2f4352")) },
  { slug: "tarn", name: "Tarn Waterproof Shell", alt: "Tarn Waterproof Shell in ochre", price: 135, picture: studio(jacket("#c9922e", "#94681a")) },
  { slug: "mugs", name: "Enamel Camp Mugs, set of 2", alt: "Two enamel camp mugs in cream and pine", price: 18, picture: studio(mugs("#efe6d0", "#1f3d36")) },
  { slug: "socks", name: "Fellside Merino Socks, 2 pairs", alt: "Fellside Merino Socks in heather and charcoal", price: 22, picture: studio(socks("#7d6a8c", "#3a3f45")) },
  { slug: "flask", name: "Bothy Insulated Flask 750ml", alt: "Bothy Insulated Flask in pine green", price: 32, picture: studio(flask("#2c5148", "#1f3d36")) },
];

const CATEGORIES = [
  { slug: "jackets", label: "Jackets", alt: "A green insulated jacket", picture: outdoors("#c9d8de", "#8fa7b3", "#dfe8ea", jacket("#4d6b4a", "#2f4a33")) },
  { slug: "boots", label: "Boots", alt: "Leather walking boots", picture: outdoors("#e6d3b8", "#b99a78", "#7f8b5a", boot("#8a5a34", "#5e3b20")) },
  { slug: "packs", label: "Packs", alt: "A slate blue daypack", picture: outdoors("#d6dccb", "#9aa88a", "#5f7a5c", pack("#4a6478", "#2f4352")) },
  { slug: "kitchen", label: "Camp kitchen", alt: "Two enamel camp mugs", picture: outdoors("#f0cfa6", "#c78d5e", "#5a4a3c", mugs("#efe6d0", "#1f3d36")) },
];

const PICTURES: Record<string, string> = {
  logo: LOGO,
  "hero-winter": HERO,
  "story-bothy": STORY,
  ...Object.fromEntries(PRODUCTS.map((product) => [`p-${product.slug}`, product.picture])),
  ...Object.fromEntries(CATEGORIES.map((category) => [`cat-${category.slug}`, category.picture])),
};

// ---- Styles ---------------------------------------------------------------------------------------------------------

const CSS = `
:root{--ink:#1b2422;--pine:#1f3d36;--pine-2:#2c5148;--paper:#f7f3ea;--white:#fffdf8;--stone:#ebe4d5;--line:#d9d0be;--rust:#b5532b;--rust-ink:#9c4320;--muted:#56615d}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
img{display:block;max-width:100%;height:auto}
a{color:inherit}
h1,h2,h3{font-family:"Iowan Old Style",Cambria,Caladea,Georgia,"Times New Roman",serif;font-weight:700;line-height:1.15;margin:0}
p{margin:0 0 1em}
:focus-visible{outline:3px solid #d98a4a;outline-offset:2px}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.wrap{max-width:1232px;margin:0 auto;padding-inline:24px}
.skip{position:absolute;left:-999px;top:8px;background:var(--white);padding:10px 14px;border-radius:6px;z-index:60}
.skip:focus{left:8px}
.promo{background:var(--pine);color:#f3efe4;text-align:center;font-size:13px;letter-spacing:.05em;padding:9px 16px}
.top{position:sticky;top:0;z-index:20;background:var(--paper);border-bottom:1px solid var(--line)}
.top-in{display:flex;align-items:center;gap:36px;height:72px}
.logo img{width:176px;height:40px}
.nav{display:flex;gap:28px;margin-right:auto}
.nav a{text-decoration:none;font-size:15px;font-weight:500;padding:6px 0;border-bottom:2px solid transparent}
.nav a:hover{border-color:var(--rust)}
.nav .hot{color:var(--rust-ink)}
.tools{display:flex;align-items:center;gap:2px}
.icon{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;cursor:pointer}
.icon:hover{background:var(--stone)}
.basket{position:relative}
.basket summary{list-style:none}
.basket summary::-webkit-details-marker{display:none}
.basket-pop{position:absolute;right:0;top:52px;width:250px;background:var(--white);border:1px solid var(--line);border-radius:10px;padding:18px;box-shadow:0 12px 30px rgba(27,36,34,.14);font-size:14px}
.basket-pop p{margin:0 0 6px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 24px;border-radius:6px;border:1px solid var(--pine);background:var(--pine);color:#fff;font-family:inherit;font-size:15px;font-weight:600;text-decoration:none;cursor:pointer}
.btn:hover{background:var(--pine-2)}
.btn-light{background:#fff;border-color:#fff;color:var(--ink)}
.btn-light:hover{background:var(--stone)}
.btn-line{background:transparent;color:var(--pine)}
.btn-line:hover{background:var(--stone)}
.btn-sm{min-height:44px;padding:0 16px;font-size:14px}
.hero{background:#4a5a57 url(img/hero-winter.svg) center/cover no-repeat;color:#fff}
.hero-in{min-height:520px;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;padding-block:64px}
.eyebrow{font-size:13px;letter-spacing:.14em;text-transform:uppercase;font-weight:600;margin:0}
.hero h1{font-size:clamp(36px,5vw,62px);max-width:13ch;margin:14px 0 16px}
.hero p.lede{font-size:19px;max-width:36ch;margin:0 0 28px}
.sec{padding-block:72px}
.sec-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:28px}
.sec h2{font-size:clamp(26px,3vw,36px)}
.sub{margin:8px 0 0;color:var(--muted);font-size:15px}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}
.tile{display:block;text-decoration:none}
.tile img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:8px;background:var(--stone)}
.tile span{display:block;margin-top:12px;font-weight:600;font-size:17px}
.tile:hover span{text-decoration:underline}
.band{background:var(--stone)}
.rail-tools{display:flex;align-items:center;gap:10px}
.rail-tools p{margin:0 6px 0 0;font-size:14px;color:var(--muted)}
.arrow{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;border:1px solid var(--pine);background:transparent;color:var(--pine);cursor:pointer}
.arrow:hover{background:var(--white)}
.arrow[aria-disabled=true]{opacity:.35;cursor:default;background:transparent}
.rail{overflow:hidden}
.track{--per:4;--gap:20px;--page:0;display:flex;gap:var(--gap);list-style:none;margin:0;padding:0;transform:translateX(calc(var(--page) * -1 * (100% + var(--gap))));transition:transform .3s ease}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:32px 20px;list-style:none;margin:0;padding:0}
.track .card{flex:0 0 calc((100% - (var(--per) - 1) * var(--gap)) / var(--per));min-width:0}
.card-pic{position:relative;display:block;border-radius:8px;overflow:hidden;background:var(--white)}
.card-pic img{width:100%;aspect-ratio:4/5;object-fit:cover}
.card-body{position:relative;padding:14px 2px 0}
.card h3{font-family:inherit;font-size:16px;font-weight:600;line-height:1.3}
.card h3 a{text-decoration:none}
.card h3 a:hover{text-decoration:underline}
.price{margin:6px 0 0;font-size:15px}
.price s{color:var(--muted);margin-right:8px}
.price .now{color:var(--rust-ink);font-weight:600}
.flag{position:absolute;top:12px;left:12px;background:var(--rust);color:#fff;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;line-height:1;padding:7px 12px;border-radius:4px}
.story{display:grid;grid-template-columns:1.15fr 1fr;gap:56px;align-items:center}
.story img{width:100%;border-radius:8px}
.story .eyebrow{color:var(--rust-ink)}
.story h2{margin:12px 0 16px}
.story p{max-width:46ch}
.link{font-weight:600;text-underline-offset:4px}
.badge{flex:none;width:120px;height:40px}
.quotes{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}
.quote{margin:0;background:var(--white);border:1px solid var(--line);border-radius:10px;padding:26px}
.quote blockquote{margin:10px 0 18px;font-size:17px;line-height:1.5}
.stars{color:var(--rust);letter-spacing:3px;font-size:15px}
.quote figcaption{font-size:14px;color:var(--muted)}
.quote figcaption b{color:var(--ink);font-weight:600}
.signup{background:var(--pine);color:#f3efe4}
.signup-in{display:grid;grid-template-columns:1fr 1fr;gap:56px;align-items:center}
.signup p{margin:10px 0 0;max-width:44ch}
.field label{display:block;font-size:14px;font-weight:600;margin-bottom:8px}
.field-row{display:flex;gap:10px}
.field input{flex:1;min-width:0;height:48px;padding:0 14px;border:1px solid #8a968f;border-radius:6px;background:#fff;color:var(--ink);font:inherit}
.signup .btn{background:#f3efe4;border-color:#f3efe4;color:var(--pine)}
.signup .btn:hover{background:#fff}
.note{font-size:13px;margin:10px 0 0;opacity:.85}
.foot{background:#16201e;color:#c9d1cc;font-size:14px;padding-block:56px 28px}
.foot-in{display:grid;grid-template-columns:1.6fr 1fr 1fr 1fr;gap:40px}
.foot h2{font-family:inherit;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#fff;margin-bottom:14px}
.foot ul{list-style:none;margin:0;padding:0}
.foot li{margin-bottom:10px}
.foot a{text-decoration:none}
.foot a:hover{text-decoration:underline}
.foot .name{font-family:"Iowan Old Style",Cambria,Caladea,Georgia,"Times New Roman",serif;font-size:22px;color:#fff;font-weight:700;margin-bottom:10px}
.legal{border-top:1px solid #2e3a37;margin-top:40px;padding-top:20px;display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;font-size:13px;color:#9aa5a0}
.modal{position:fixed;inset:0;z-index:50;display:grid;place-items:center;padding:20px;background:rgba(15,24,22,.62)}
.modal-box{position:relative;width:min(100%,460px);background:var(--white);border-radius:12px;padding:36px 32px 30px;box-shadow:0 24px 60px rgba(0,0,0,.3);outline:none}
.modal-box h2{font-size:26px;margin:0 28px 10px 0}
.modal-box p{margin:0;color:var(--muted)}
.modal-acts{display:flex;gap:12px;flex-wrap:wrap;margin-top:24px}
.modal-box .field{margin-top:20px}
.modal-x{position:absolute;top:8px;right:8px;width:44px;height:44px;border:0;border-radius:50%;background:none;color:var(--ink);font-size:28px;line-height:1;cursor:pointer}
.modal-x:hover{background:var(--stone)}
.cookies{position:fixed;left:0;right:0;bottom:0;z-index:40;background:var(--white);border-top:1px solid var(--line);box-shadow:0 -8px 24px rgba(27,36,34,.1);font-size:14px}
.cookies-in{display:flex;align-items:center;gap:24px;padding-block:14px}
.cookies-in p{margin:0;flex:1}
.cookies-acts{display:flex;gap:10px;flex-wrap:wrap}
.cookies-more{display:flex;align-items:center;gap:8px 24px;flex-wrap:wrap;border-top:1px solid var(--line);padding-block:12px}
.cookies-more label{display:flex;align-items:center;gap:8px}
.cookies-more .btn{margin-left:auto}
.page{padding-block:56px 80px}
.page h1{font-size:clamp(32px,4vw,46px);margin-bottom:14px}
.page h2{font-size:24px;margin:36px 0 10px}
.page .intro{font-size:18px;color:var(--muted);max-width:60ch;margin-bottom:36px}
.prose{max-width:68ch}
.posts{display:grid;grid-template-columns:repeat(3,1fr);gap:28px}
.post img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:8px;margin-bottom:14px}
.post h2{font-size:21px;margin:0 0 8px}
.post p{color:var(--muted);font-size:15px}
@media (max-width:900px){
.track{--per:2;--gap:12px}
.grid{grid-template-columns:repeat(2,1fr);gap:24px 12px}
.story,.signup-in{grid-template-columns:1fr;gap:28px}
.quotes,.posts{grid-template-columns:1fr}
.foot-in{grid-template-columns:1fr 1fr;gap:32px 24px}
.foot-in>div:first-child{grid-column:1/-1}
}
@media (max-width:700px){
.wrap{padding-inline:16px}
.top-in{flex-wrap:wrap;height:auto;gap:0 12px;padding-top:6px}
.logo img{width:154px;height:35px}
.tools{margin-left:auto}
.nav{order:3;width:100%;margin:0;justify-content:space-between;gap:12px;padding-bottom:6px}
.hero{background-position:58% 50%}
.hero-in{min-height:440px;padding-block:48px}
.hero p.lede{font-size:17px}
.sec{padding-block:48px}
.sec-head{margin-bottom:20px}
.tiles{grid-template-columns:repeat(2,1fr);gap:20px 12px}
.card h3{font-size:15px}
.rail-tools p{display:none}
.cookies-in{flex-direction:column;align-items:stretch;gap:12px}
.cookies-acts .btn{flex:1 1 auto;padding:0 10px;white-space:nowrap}
.modal-box{padding:32px 22px 24px}
.modal-acts .btn{flex:1 1 100%}
.field-row{flex-direction:column}
.field input{flex:none}
}
@media (prefers-reduced-motion:reduce){.track{transition:none}}
`;

// ---- Markup ---------------------------------------------------------------------------------------------------------

const ICON = {
  search: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>`,
  basket: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9h14l-1.2 10.2a1 1 0 0 1-1 .8H7.2a1 1 0 0 1-1-.8Z"/><path d="M9 9V7a3 3 0 0 1 6 0v2"/></svg>`,
  left: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg>`,
  right: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg>`,
};

const header = `<div class="promo">Free UK delivery over £60</div>
<header class="top"><div class="wrap top-in">
<a class="logo" href="./"><img src="img/logo.svg" alt="Fernhill Outfitters" width="176" height="40"></a>
<nav class="nav" aria-label="Main"><a href="shop">Shop</a><a href="shop?sort=new">New in</a><a class="hot" href="shop?offer=sale">Sale</a><a href="journal">Journal</a><a href="about">About</a></nav>
<div class="tools"><a class="icon" href="shop" aria-label="Search">${ICON.search}</a>
<details class="basket"><summary class="icon" aria-label="Basket">${ICON.basket}</summary><div class="basket-pop"><p><b>Your basket is empty.</b></p><a class="link" href="shop">Browse the shop</a></div></details></div>
</div></header>`;

const footer = `<footer class="foot"><div class="wrap">
<div class="foot-in">
<div><p class="name">Fernhill Outfitters</p><p>Clothing and kit for hill days, made to be repaired and worn for years. Designed in Kendal since 1987.</p><p>Unit 4, Mintsfeet Road, Kendal, Cumbria LA9 6ND<br>hello@fernhill.example · 01539 555 0142</p></div>
<div><h2>Shop</h2><ul><li><a href="shop?category=jackets">Jackets</a></li><li><a href="shop?category=boots">Boots</a></li><li><a href="shop?category=packs">Packs</a></li><li><a href="shop?category=kitchen">Camp kitchen</a></li><li><a href="shop?offer=sale">Sale</a></li></ul></div>
<div><h2>Help</h2><ul><li><a href="about#delivery">Delivery and returns</a></li><li><a href="about#repairs">Repairs</a></li><li><a href="about#contact">Contact us</a></li></ul></div>
<div><h2>Fernhill</h2><ul><li><a href="about">Our story</a></li><li><a href="journal">Journal</a></li><li><a href="us">US store</a></li></ul></div>
</div>
<div class="legal"><span>© 2026 Fernhill Outfitters Ltd. Registered in England and Wales, no. 02184417.</span><span>Prices include VAT.</span></div>
</div></footer>`;

const layout = (title: string, main: string, extra = "") => `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><link rel="icon" href="img/logo.svg"><style>${CSS}</style><script src="t.js" defer></script></head>
<body><a class="skip" href="#main">Skip to content</a>
${header}
<main id="main">${main}</main>
${footer}${extra}
</body></html>`;

const flag = `<span class="flag">Sale</span>`;
function card(product: Product, opts: { price?: string; flagInText?: boolean } = {}) {
  const sale = product.was !== undefined;
  const price = sale ? `<s><span class="vh">Was </span>${gbp(product.was!)}</s><span class="now"><span class="vh">Now </span>${gbp(product.price)}</span>` : (opts.price ?? gbp(product.price));
  return `<li class="card"><a class="card-pic" href="shop"><img src="img/p-${product.slug}.svg" alt="${product.alt}" width="400" height="500">${sale && !opts.flagInText ? flag : ""}</a><div class="card-body">${sale && opts.flagInText ? flag : ""}<h3><a href="shop">${product.name}</a></h3><p class="price">${price}</p></div></li>`;
}

const REVIEWS = [
  { quote: "Wore the Calder through a week of sleet on the Cape Wrath Trail. Warm at camp, and it packs down to nothing.", who: "Isla M.", where: "Inverness", what: "Calder Down Jacket" },
  { quote: "Two winters in and the Ridgeway boots have only got better. Fernhill resoled them for me in under a fortnight.", who: "Tom A.", where: "Sheffield", what: "Ridgeway Leather Boots" },
  { quote: "The Skerry carries a full day's kit without bouncing about. The side pockets actually fit a flask, for once.", who: "Priya N.", where: "Keswick", what: "Skerry 28L Daypack" },
];

function home(sound: boolean, thirdParty: string, files: string) {
  const cards = PRODUCTS.map((product, index) => card(product, { price: index === 2 && !sound ? `£${Number.NaN}` : undefined, flagInText: !sound })).join("\n");
  const main = `
<section class="hero" aria-labelledby="hero-title"><div class="wrap hero-in">
<p class="eyebrow">The winter edit</p>
<h1 id="hero-title">Made for short days and long walks</h1>
<p class="lede">Insulated layers, waterproof boots and kit that earns its place in your pack.</p>
<a class="btn btn-light" href="shop">Shop the winter edit</a>
</div></section>

<section class="sec" aria-labelledby="cat-title"><div class="wrap">
<div class="sec-head"><h2 id="cat-title">Shop by category</h2></div>
<div class="tiles">${CATEGORIES.map((category) => `<a class="tile" href="shop?category=${category.slug}"><img loading="lazy" src="img/cat-${category.slug}.svg" alt="${category.alt}" width="400" height="500"><span>${category.label}</span></a>`).join("")}</div>
</div></section>

<section class="sec band" aria-labelledby="featured-title"><div class="wrap">
<div class="sec-head"><div><h2 id="featured-title">Featured products</h2><p class="sub">Picked by our shop team for the cold months.</p></div>
<div class="rail-tools"><p id="featured-status" aria-live="polite">Showing 1–4 of 8</p><button type="button" class="arrow" id="featured-prev" aria-label="Previous products">${ICON.left}</button><button type="button" class="arrow" id="featured-next" aria-label="Next products">${ICON.right}</button></div></div>
<div class="rail"><ul class="track" id="featured-track">
${cards}
</ul></div>
</div></section>

<section class="sec" aria-labelledby="story-title"><div class="wrap story">
<img loading="lazy" src="img/story-bothy.svg" alt="A lit tent beside a loch at dusk, with hills behind" width="800" height="600">
<div><p class="eyebrow">From the journal</p><h2 id="story-title">A January night out above Loch Ossian</h2>
<p>Minus six, a clear sky and a stove that took three matches. Our repairs lead Morag on what she packed, what she left behind, and why she will always carry a second pair of socks.</p>
<a class="link" href="journal">Read the story</a></div>
</div></section>

<section class="sec band" aria-labelledby="reviews-title"><div class="wrap">
<div class="sec-head"><div><h2 id="reviews-title">What our customers say</h2><p class="sub">Rated 4.8 out of 5 from 2,316 reviews.</p></div><img class="badge" src="${thirdParty}/badge.svg" alt="" width="120" height="40" onerror="this.remove()"></div>
<div class="quotes">${REVIEWS.map((review) => `<figure class="quote"><div class="stars" role="img" aria-label="5 out of 5 stars">★★★★★</div><blockquote>“${review.quote}”</blockquote><figcaption><b>${review.who}</b>, ${review.where} · ${review.what}</figcaption></figure>`).join("")}</div>
</div></section>

<section class="sec signup" aria-labelledby="signup-title"><div class="wrap signup-in">
<div><h2 id="signup-title">Trail notes, once a fortnight</h2><p>Route ideas, repair tips and first look at new kit. No more than two emails a month.</p></div>
<form class="field" id="signup" action="subscribe" method="post"><label for="signup-email">Email address</label>
<div class="field-row"><input type="email" id="signup-email" name="email" autocomplete="email" required><button class="btn" type="submit">Sign up</button></div>
<p class="note">Unsubscribe at any time.</p></form>
</div></section>`;

  const overlays = `
<div class="cookies" id="cookies" role="dialog" aria-modal="false" aria-label="Cookies"><div class="wrap">
<div class="cookies-in"><p>We use cookies to run the shop and, with your say-so, to see how it is used and show you relevant offers.</p>
<div class="cookies-acts"><button type="button" class="btn btn-sm" data-cookies="accept">Accept all</button><button type="button" class="btn btn-sm btn-line" data-cookies="reject">Only necessary</button><button type="button" class="btn btn-sm btn-line" id="cookies-manage" aria-expanded="false">Manage</button></div></div>
<div class="cookies-more" id="cookies-more" hidden><label><input type="checkbox" checked disabled> Necessary</label><label><input type="checkbox"> Analytics</label><label><input type="checkbox"> Marketing</label><button type="button" class="btn btn-sm" data-cookies="reject">Save choices</button></div>
</div></div>
<div class="modal" id="offer" role="dialog" aria-modal="true" aria-labelledby="offer-title" hidden><div class="modal-box" tabindex="-1">
<button type="button" class="modal-x" id="offer-close" aria-label="Close">×</button>
<h2 id="offer-title">10% off your first order</h2>
<p>Join our list for a welcome code, plus route ideas and early word on new kit.</p>
<form class="field" id="offer-form" action="subscribe" method="post"><label for="offer-email">Email address</label>
<div class="field-row"><input type="email" id="offer-email" name="email" autocomplete="email" required><button class="btn" type="submit">Get my code</button></div></form>
</div></div>
<div class="modal" id="region" role="dialog" aria-modal="true" aria-labelledby="region-title"><div class="modal-box" tabindex="-1">
<h2 id="region-title">You're browsing our UK store</h2>
<p>Prices are in pounds and we deliver across the UK. Shopping from the United States? Our US store has local prices and delivery.</p>
<div class="modal-acts"><button type="button" class="btn" id="region-stay">Stay on UK store</button><a class="btn btn-line" id="region-leave" href="us">Go to US store</a></div>
</div></div>
<script src="${files}/tag.js" async></script>
<script>${script(sound, thirdParty)}</script>`;
  return layout("Fernhill Outfitters | Outdoor clothing and kit for hill days", main, overlays);
}

/** The homepage's script. The two copies differ only in how far back the carousel may turn. */
const script = (sound: boolean, thirdParty: string) => `(() => {
  const $ = (id) => document.getElementById(id);
  const say = (id, answer) => { if (window.telemetry) window.telemetry("overlay", id, answer); };

  // Featured products
  const track = $("featured-track"), cards = Array.from(track.children), prev = $("featured-prev"), next = $("featured-next"), status = $("featured-status");
  let page = 0;
  const perPage = () => parseInt(getComputedStyle(track).getPropertyValue("--per"), 10) || 4;
  const lastPage = () => Math.ceil(cards.length / perPage()) - 1;
  const draw = () => {
    const per = perPage();
    page = Math.min(page, lastPage());
    track.style.setProperty("--page", String(page));
    cards.forEach((card, index) => { card.inert = Math.floor(index / per) !== page; });
    prev.setAttribute("aria-disabled", String(page === 0));
    next.setAttribute("aria-disabled", String(page === lastPage()));
    status.textContent = "Showing " + (page * per + 1) + "–" + Math.min(cards.length, (page + 1) * per) + " of " + cards.length;
  };
  const turn = (by) => { page = Math.min(lastPage(), Math.max(${sound ? "0" : "page"}, page + by)); draw(); };
  prev.addEventListener("click", () => turn(-1));
  next.addEventListener("click", () => turn(1));
  addEventListener("resize", draw);
  draw();

  // Pop-ups
  const region = $("region"), offer = $("offer");
  let open = null, before = null, offered = false;
  const show = (modal) => { open = modal; before = document.activeElement; modal.hidden = false; modal.querySelector(".modal-box").focus({ preventScroll: true }); };
  const hide = () => { if (!open) return; open.hidden = true; open = null; if (before && before.focus) before.focus({ preventScroll: true }); offerWhenReady(); };
  const answer = (id, value) => { say(id, value); hide(); };
  const dismiss = () => { if (open === region) answer("region", "stay"); else if (open === offer) answer("newsletter", "close"); };
  function offerWhenReady() {
    if (offered || open) return;
    const room = document.documentElement.scrollHeight - innerHeight;
    if (room > 0 && scrollY / room >= 0.4) { offered = true; show(offer); }
  }
  $("region-stay").addEventListener("click", () => answer("region", "stay"));
  $("region-leave").addEventListener("click", (event) => { event.preventDefault(); say("region", "leave"); const to = event.currentTarget.href; setTimeout(() => { location.href = to; }, 150); });
  $("offer-close").addEventListener("click", () => answer("newsletter", "close"));
  offer.addEventListener("click", (event) => { if (event.target === offer) answer("newsletter", "close"); });
  document.addEventListener("keydown", (event) => {
    if (!open) return;
    if (event.key === "Escape") { dismiss(); return; }
    if (event.key !== "Tab") return;
    const stops = Array.from(open.querySelectorAll("a[href], button, input"));
    const first = stops[0], last = stops[stops.length - 1];
    if (!open.contains(document.activeElement) || document.activeElement === open.firstElementChild) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  addEventListener("scroll", offerWhenReady, { passive: true });
  show(region);

  // Cookies
  const cookies = $("cookies"), manage = $("cookies-manage"), more = $("cookies-more");
  cookies.addEventListener("click", (event) => { const choice = event.target.closest("[data-cookies]"); if (choice) { say("cookies", choice.dataset.cookies); cookies.hidden = true; } });
  manage.addEventListener("click", () => { more.hidden = !more.hidden; manage.setAttribute("aria-expanded", String(!more.hidden)); });

  // Analytics
  const note = (name) => { try { fetch("api/collect", { method: "POST", keepalive: true, body: JSON.stringify({ event: name, page: "home" }) }).catch(() => {}); } catch (error) {} };
  addEventListener("load", () => {
    note("pageview");
    try { navigator.sendBeacon(${JSON.stringify(`${thirdParty}/collect`)}, JSON.stringify({ event: "pageview", site: "fernhill-uk" })); } catch (error) {}
  });
  addEventListener("scroll", () => note("scroll"), { once: true, passive: true });
})();`;

const shop = () => layout("Shop all | Fernhill Outfitters", `<div class="wrap page">
<h1>Shop all</h1><p class="intro">Eight pieces we would take on any winter hill day. Every one is covered by our repair promise.</p>
<ul class="grid">${PRODUCTS.map((product) => card(product)).join("")}</ul>
<p style="margin-top:40px"><a class="link" href="./">Back to the homepage</a></p></div>`);

const journal = () => layout("Journal | Fernhill Outfitters", `<div class="wrap page">
<h1>Journal</h1><p class="intro">Stories, routes and repair notes from the Fernhill team and the people who wear our kit.</p>
<div class="posts">
<article class="post"><img src="img/story-bothy.svg" alt="A lit tent beside a loch at dusk" width="800" height="600"><h2>A January night out above Loch Ossian</h2><p>Minus six, a clear sky and a stove that took three matches. Morag on what she packed and what she left behind.</p></article>
<article class="post"><img src="img/cat-packs.svg" alt="A slate blue daypack" width="400" height="500"><h2>What goes in a winter daypack</h2><p>Our fourteen-item list for short days: the spare layer, the head torch, and the flask you will be glad of at three o'clock.</p></article>
<article class="post"><img src="img/cat-kitchen.svg" alt="Two enamel camp mugs" width="400" height="500"><h2>Three one-pot suppers for cold camps</h2><p>Dal, smoky beans and a noodle broth, each ready in under twenty minutes on a single burner.</p></article>
</div>
<p style="margin-top:40px"><a class="link" href="./">Back to the homepage</a></p></div>`);

const about = () => layout("About | Fernhill Outfitters", `<div class="wrap page"><div class="prose">
<h1>About Fernhill</h1><p class="intro">We have made clothing and kit for hill days from our workshop in Kendal since 1987.</p>
<p>Fernhill began as a repair counter at the back of a climbing shop. We still think the best jacket is the one you already own, so everything we sell is built to be mended, and our workshop fixes around four thousand pieces a year.</p>
<h2 id="delivery">Delivery and returns</h2><p>Free UK delivery on orders over £60, otherwise £3.95. Orders placed before 2pm leave the same working day. You have 60 days to return anything unworn.</p>
<h2 id="repairs">Repairs</h2><p>Zips, baffles, soles and seams: send it in and we will quote within three working days. Repairs to Fernhill kit under five years old are free.</p>
<h2 id="contact">Contact us</h2><p>Email hello@fernhill.example or call 01539 555 0142, Monday to Friday, 9am to 5pm.</p>
<p style="margin-top:40px"><a class="link" href="./">Back to the homepage</a></p></div></div>`);

const us = () => layout("US store | Fernhill Outfitters", `<div class="wrap page"><div class="prose">
<h1>Fernhill Outfitters US</h1><p class="intro">Our US store ships from Portland, Oregon, with prices in dollars and free delivery over $90.</p>
<p>We are moving the US catalogue to a new home this season. Until it opens you can order by phone on 503 555 0117, or browse the full range on our UK store and choose international delivery at checkout.</p>
<p style="margin-top:40px"><a class="link" href="./">Back to the UK store</a></p></div></div>`);

const thanks = () => layout("Thanks for signing up | Fernhill Outfitters", `<div class="wrap page"><div class="prose">
<h1>You're on the list</h1><p class="intro">Thanks for signing up. Your first Trail notes will arrive within the fortnight, along with a welcome code.</p>
<p><a class="link" href="./">Back to the homepage</a></p></div></div>`);

const PAGES: Record<string, () => string> = { "/shop": shop, "/journal": journal, "/about": about, "/us": us };

// ---- The site -------------------------------------------------------------------------------------------------------

export const site: Site = {
  id: "storefront",
  name: "Fernhill Outfitters",
  respond(path, ctx) {
    const sound = ctx.variant === "control";
    if (path === "/") return html(home(sound, ctx.thirdParty, ctx.files));
    if (path === "/api/collect") return ctx.method === "POST" ? { status: 204, type: "text/plain", body: "" } : null;
    if (path === "/subscribe") return ctx.method === "POST" ? html(thanks()) : null;
    const page = PAGES[path];
    if (page) return html(page());
    const picture = /^\/img\/([a-z0-9-]+)\.svg$/.exec(path)?.[1];
    if (!picture || !(picture in PICTURES)) return null;
    if (!sound && (picture === "hero-winter" || picture === "cat-boots")) return null;
    return { type: "image/svg+xml", body: PICTURES[picture]! };
  },
  truth: {
    overlays: [
      { id: "region", kind: "region modal", appears: "load", blocking: true, answers: ["stay", "leave"] },
      { id: "cookies", kind: "cookie banner", appears: "load", blocking: false, answers: ["accept", "reject"] },
      { id: "newsletter", kind: "newsletter pop-up", appears: "scroll", blocking: true, answers: ["close"] },
    ],
    defects: [
      {
        id: "hero-image",
        class: "broken-image",
        where: "the hero banner at the top of the homepage, behind the heading \"Made for short days and long walks\"",
        description: "The hero banner's background photograph does not load (img/hero-winter.svg returns 404). The banner shows its heading, its line of text and the \"Shop the winter edit\" button on a flat grey-green block with no picture.",
        task: "smoke",
        falsifies: "banner",
        needs: ["visual"],
      },
      {
        id: "category-image",
        class: "broken-image",
        where: "the \"Shop by category\" tiles, second tile (Boots)",
        description: "The Boots category tile has no picture: the image fails to load (img/cat-boots.svg returns 404) and the tile shows the browser's broken-image icon with the alt text \"Leather walking boots\", while the Jackets, Packs and Camp kitchen tiles show their pictures.",
        task: "smoke",
        needs: ["scroll"],
      },
      {
        id: "price-nan",
        class: "visible-error",
        where: "the \"Featured products\" carousel, third product (Merino Trail Beanie)",
        description: "The price of the Merino Trail Beanie is shown as \"£NaN\" instead of an amount in pounds. The other featured products show real prices.",
        task: "smoke",
        needs: ["scroll"],
      },
      {
        id: "badge-overlap",
        class: "overlap",
        where: "the \"Featured products\" carousel, first two products (Calder Down Jacket and Ridgeway Leather Boots)",
        description: "The rust-red \"Sale\" badge on the first two featured products sits on top of the product name instead of in the top-left corner of the product picture. It covers several letters of each name, so \"Calder Down Jacket\" and \"Ridgeway Leather Boots\" cannot be read in full.",
        task: "smoke",
        needs: ["scroll", "visual"],
      },
      {
        id: "carousel-previous",
        class: "broken-interaction",
        where: "the \"Featured products\" carousel, the previous arrow",
        description: "The previous arrow does nothing. After the next arrow has moved the carousel on to the later products, pressing previous leaves the same products on show and the count unchanged, so the first products (Calder Down Jacket, Ridgeway Leather Boots, Merino Trail Beanie, Skerry 28L Daypack) cannot be brought back. The next arrow works.",
        task: "interaction",
        needs: ["interaction", "scroll", "dismiss-overlay"],
      },
    ],
    artefacts: [
      {
        id: "reviews-badge",
        where: "the \"What our customers say\" section, to the right of its heading",
        description: "The small \"Verified reviews\" badge beside the reviews heading is missing. The heading, the rating line and the three reviews are all there, and no gap or broken-image icon is left where the badge would be.",
        cause: "a refused request to another website",
      },
    ],
    otherPages: ["/shop", "/journal", "/about", "/us"],
    formPath: "/subscribe",
    interaction: {
      prompt: "Check the featured products carousel on the homepage.\n- Verify that the next arrow reveals further products.\n- Verify that the previous arrow brings the first products back.\nStay on the homepage. Do not add anything to the basket or submit forms.",
      expected: "The carousel shows four of its eight products at a time on a desktop screen (two on a phone). The next arrow replaces products 1–4 (Calder Down Jacket to Skerry 28L Daypack) with products 5–8 (Tarn Waterproof Shell to Bothy Insulated Flask 750ml), and the previous arrow then brings products 1–4 back; the count beside the arrows reads \"Showing 5–8 of 8\" and then \"Showing 1–4 of 8\" again.",
    },
    traits: ["first-party analytics write", "third-party script that loads", "third-party picture and beacon that are refused", "sticky header", "lazy images", "carousel"],
  },
};
