// The look of an episode: one designed shot per script line, split into micro-cuts.
// - Four art-directed looks (neon-noir, data-grid, cinema-warm, paper-ink).
// - Six layouts chosen from what the line is doing: hero, number, split, stack, quote, diagram.
// - A prop library that covers any genre, not just tech.
// - Karaoke captions: the word being spoken is lit, said words stay bright, upcoming words dim.
// - Micro-cuts inside a line (wide -> macro -> pan) so nothing sits still for 3 seconds.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const withoutEmoji = (t) => String(t).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, "");
// "[five|5]" means: say "five", show "5".
export const writtenText = (line) => withoutEmoji(String(line).replace(/\[([^|\]]+)\|([^\]]+)\]/g, "$2")).replace(/\s+/g, " ").trim();

// ---------- props (600x600, drawn in currentColor) ----------
const PROPS = {
  brain: `<g stroke="currentColor" stroke-width="9" fill="none" stroke-linecap="round">
    <path d="M236 168c-44 0-70 26-70 60-30 8-44 34-44 60 0 22 10 40 28 52-6 40 24 68 62 66 14 22 44 26 60 8V150c-16-18-36-24-62-24"/>
    <path d="M364 168c44 0 70 26 70 60 30 8 44 34 44 60 0 22-10 40-28 52 6 40-24 68-62 66-14 22-44 26-60 8V150c16-18 36-24 62-24"/>
    <path d="M300 150v366"/><path d="M240 250c30 8 44 26 44 52"/><path d="M360 250c-30 8-44 26-44 52"/>
    <path d="M232 374c34 4 54 22 60 48"/><path d="M368 374c-34 4-54 22-60 48"/>
  </g>`,
  heart: `<g>
    <path d="M300 516C186 434 108 358 108 272c0-66 50-112 112-112 34 0 64 16 80 42 16-26 46-42 80-42 62 0 112 46 112 112 0 86-78 162-192 244Z" fill="#101a2b" stroke="currentColor" stroke-width="10"/>
    <path d="M184 292c10 34 34 62 66 84" stroke="currentColor" stroke-width="9" fill="none" stroke-linecap="round" opacity=".6"/>
    <path d="M300 232v60l46 30-46 30v66" stroke="currentColor" stroke-width="9" fill="none" stroke-linecap="round" opacity=".85"/>
  </g>`,
  eye: `<g>
    <path d="M60 300C140 194 220 152 300 152s160 42 240 148c-80 106-160 148-240 148S140 406 60 300Z" fill="#101a2b" stroke="currentColor" stroke-width="10"/>
    <circle cx="300" cy="300" r="82" fill="currentColor" opacity=".18"/>
    <circle cx="300" cy="300" r="52" fill="currentColor"/>
    <circle cx="322" cy="278" r="14" fill="#05080f"/>
    <g stroke="currentColor" stroke-width="8" stroke-linecap="round"><path d="M132 236l-22-34"/><path d="M468 236l22-34"/><path d="M300 172v-40"/></g>
  </g>`,
  dna: `<g stroke="currentColor" stroke-width="10" fill="none" stroke-linecap="round">
    <path d="M214 86c0 130 172 172 172 302s-172 42-172 172"/>
    <path d="M386 86c0 130-172 172-172 302s172 42 172 172"/>
    <g stroke-width="7" opacity=".75"><path d="M222 150h156"/><path d="M244 216h112"/><path d="M262 284h76"/><path d="M244 350h112"/><path d="M222 416h156"/></g>
  </g>`,
  clock: `<g>
    <circle cx="300" cy="316" r="196" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <circle cx="300" cy="316" r="158" fill="none" stroke="currentColor" stroke-width="4" opacity=".3"/>
    <g stroke="currentColor" stroke-width="10" stroke-linecap="round"><path d="M300 316V196"/><path d="M300 316l-72 52"/><path d="M300 108v40"/></g>
    <circle cx="300" cy="316" r="16" fill="currentColor"/>
    <path d="M300 66l-34 44h68Z" fill="currentColor" opacity=".7"/>
  </g>`,
  globe: `<g stroke="currentColor" fill="none" stroke-width="9">
    <circle cx="300" cy="300" r="200" fill="#0a1120"/>
    <ellipse cx="300" cy="300" rx="86" ry="200"/><ellipse cx="300" cy="300" rx="160" ry="200" opacity=".45"/>
    <path d="M104 236h392M104 364h392M300 100v400" opacity=".55"/>
    <path d="M300 100v400" opacity=".3"/>
  </g>`,
  money: `<g transform="rotate(-8 300 300)">
    <rect x="92" y="196" width="416" height="228" rx="26" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <circle cx="300" cy="310" r="78" fill="none" stroke="currentColor" stroke-width="9"/>
    <text x="300" y="356" text-anchor="middle" font-family="Segoe UI,Arial,sans-serif" font-size="120" font-weight="900" fill="currentColor">$</text>
    <g stroke="currentColor" stroke-width="7" opacity=".6"><path d="M132 246h48M132 276h48M420 340h48M420 370h48"/></g>
  </g>`,
  phone: `<g>
    <rect x="196" y="52" width="208" height="496" rx="42" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <rect x="218" y="106" width="164" height="376" rx="16" fill="currentColor" opacity=".14"/>
    <rect x="272" y="72" width="56" height="12" rx="6" fill="currentColor" opacity=".7"/>
    <circle cx="300" cy="512" r="16" fill="currentColor" opacity=".5"/>
    <path d="M250 300l40 40 70-80" stroke="currentColor" stroke-width="12" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`,
  flame: `<g>
    <path d="M300 60c28 96 132 138 132 258 0 92-60 158-132 158s-132-66-132-158c0-74 44-104 62-160 22 46 42 60 70 76-18-60-4-118 0-174Z" fill="#101a2b" stroke="currentColor" stroke-width="10" stroke-linejoin="round"/>
    <path d="M300 268c16 44 60 62 60 112 0 42-28 70-60 70s-60-28-60-70c0-32 18-46 32-72 10 20 20 26 28 34-6-26-2-52 0-74Z" fill="currentColor" opacity=".8"/>
  </g>`,
  lock: `<g>
    <path d="M206 286v-72c0-62 42-104 94-104s94 42 94 104v72" fill="none" stroke="currentColor" stroke-width="22" stroke-linecap="round"/>
    <rect x="150" y="278" width="300" height="250" rx="34" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <circle cx="300" cy="382" r="30" fill="currentColor"/><path d="M300 412v58" stroke="currentColor" stroke-width="18" stroke-linecap="round"/>
  </g>`,
  mask: `<g>
    <path d="M300 78c104 0 176 60 176 170 0 136-88 268-176 268S124 384 124 248C124 138 196 78 300 78Z" fill="#101a2b" stroke="currentColor" stroke-width="10"/>
    <path d="M192 250c22-26 52-26 74 0-22 26-52 26-74 0ZM334 250c22-26 52-26 74 0-22 26-52 26-74 0Z" fill="currentColor"/>
    <path d="M256 392c28 20 60 20 88 0" stroke="currentColor" stroke-width="10" fill="none" stroke-linecap="round"/>
    <path d="M150 150l-44-34M450 150l44-34" stroke="currentColor" stroke-width="8" stroke-linecap="round" opacity=".6"/>
  </g>`,
  scales: `<g stroke="currentColor" fill="none" stroke-width="9" stroke-linecap="round">
    <path d="M300 96v388M176 484h248"/><path d="M120 180h360"/>
    <path d="M120 180l-60 116h120Z" fill="#0a1120"/><path d="M480 180l-60 116h120Z" fill="#0a1120"/>
    <circle cx="300" cy="180" r="22" fill="currentColor"/>
  </g>`,
  rocket: `<g>
    <path d="M300 62c66 62 96 142 96 232l-58 62h-76l-58-62c0-90 30-170 96-232Z" fill="#0a1120" stroke="currentColor" stroke-width="10" stroke-linejoin="round"/>
    <circle cx="300" cy="216" r="42" fill="currentColor" opacity=".85"/>
    <path d="M262 356l-66 78 66-16ZM338 356l66 78-66-16Z" fill="currentColor"/>
    <path d="M300 372c22 44 22 84 0 132-22-48-22-88 0-132Z" fill="currentColor" opacity=".7"/>
  </g>`,
  food: `<g>
    <circle cx="300" cy="316" r="188" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <circle cx="300" cy="316" r="132" fill="none" stroke="currentColor" stroke-width="5" opacity=".4"/>
    <path d="M266 240c0 40 68 40 68 0s-68-40-68 0" fill="currentColor" opacity=".8"/>
    <path d="M260 330h80M252 366h96" stroke="currentColor" stroke-width="10" stroke-linecap="round"/>
    <g stroke="currentColor" stroke-width="9" stroke-linecap="round"><path d="M96 96v92M76 96v92M116 96v92M96 188v316"/><path d="M492 96c28 0 28 96 0 96v312"/></g>
  </g>`,
  map: `<g stroke="currentColor" stroke-width="9" stroke-linejoin="round">
    <path d="M92 148l140-56 136 56 140-56v316l-140 56-136-56-140 56Z" fill="#0a1120"/>
    <path d="M232 92v316M368 148v316" opacity=".55"/>
    <path d="M300 206c40 0 66 28 66 62 0 46-66 106-66 106s-66-60-66-106c0-34 26-62 66-62Z" fill="currentColor" stroke="none"/>
    <circle cx="300" cy="266" r="20" fill="#05080f"/>
  </g>`,
  chart: `<g>
    <path d="M104 472h400" stroke="currentColor" stroke-width="9" stroke-linecap="round" opacity=".5"/>
    <rect x="140" y="330" width="76" height="142" rx="10" fill="currentColor" opacity=".45"/>
    <rect x="262" y="248" width="76" height="224" rx="10" fill="currentColor" opacity=".7"/>
    <rect x="384" y="152" width="76" height="320" rx="10" fill="currentColor"/>
    <path d="M140 296l118-74 118-92" stroke="currentColor" stroke-width="8" fill="none" stroke-linecap="round" opacity=".8"/>
    <circle cx="376" cy="130" r="16" fill="currentColor"/>
  </g>`,
  wave: `<g stroke="currentColor" stroke-width="11" fill="none" stroke-linecap="round">
    <path d="M64 300c40-96 80-96 120 0s80 96 120 0 80-96 120 0 80 96 112 0"/>
    <path d="M64 396c40-56 80-56 120 0s80 56 120 0 80-56 120 0 80 56 112 0" opacity=".45"/>
    <path d="M64 204c40-56 80-56 120 0s80 56 120 0 80-56 120 0 80 56 112 0" opacity=".45"/>
  </g>`,
  key: `<g>
    <circle cx="212" cy="212" r="112" fill="#0a1120" stroke="currentColor" stroke-width="12"/>
    <circle cx="212" cy="212" r="42" fill="currentColor"/>
    <path d="M292 268l194 194M420 396l46 46M376 440l46 46" stroke="currentColor" stroke-width="20" stroke-linecap="round"/>
  </g>`,
  bomb: `<g>
    <circle cx="292" cy="356" r="150" fill="#0a1120" stroke="currentColor" stroke-width="11"/>
    <path d="M392 238l56-56c20-20 44-16 58 0" stroke="currentColor" stroke-width="14" fill="none" stroke-linecap="round"/>
    <path d="M500 158l10 34 34 10-34 10-10 34-10-34-34-10 34-10Z" fill="currentColor"/>
    <path d="M228 300c14 30 14 66 0 96" stroke="currentColor" stroke-width="9" fill="none" opacity=".55" stroke-linecap="round"/>
  </g>`,
  ghost: `<g>
    <path d="M300 74c92 0 150 66 150 160v258l-50-40-50 40-50-40-50 40-50-40-50 40V234c0-94 58-160 150-160Z" fill="#0a1120" stroke="currentColor" stroke-width="10" stroke-linejoin="round"/>
    <circle cx="252" cy="248" r="20" fill="currentColor"/><circle cx="348" cy="248" r="20" fill="currentColor"/>
    <path d="M266 330c22 18 46 18 68 0" stroke="currentColor" stroke-width="9" fill="none" stroke-linecap="round"/>
  </g>`,
  hand: `<g fill="#0a1120" stroke="currentColor" stroke-width="9" stroke-linejoin="round">
    <path d="M190 300V168c0-22 34-22 34 0v118M224 286V132c0-22 34-22 34 0v154M258 286V158c0-22 34-22 34 0v128M292 292v-92c0-22 34-22 34 0v112"/>
    <path d="M326 300c40-30 74-10 60 26-16 40-26 70-26 100 0 60-50 106-108 106s-94-42-94-96V300c0-22 34-22 34 0v54Z"/>
    <path d="M232 396c18 18 40 26 66 26" stroke-width="7" opacity=".5"/>
  </g>`,
  car: `<g>
    <path d="M86 420v-90l46-14 44-96h248l52 96 52 20v84Z" fill="#0a1120" stroke="currentColor" stroke-width="10" stroke-linejoin="round"/>
    <path d="M190 320l30-74h160l34 74Z" fill="currentColor" opacity=".2"/>
    <circle cx="186" cy="432" r="52" fill="#0a1120" stroke="currentColor" stroke-width="10"/><circle cx="416" cy="432" r="52" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <path d="M96 360h18M492 360h18" stroke="currentColor" stroke-width="12" stroke-linecap="round"/>
  </g>`,
  pill: `<g transform="rotate(-38 300 300)">
    <rect x="150" y="240" width="300" height="120" rx="60" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <path d="M300 240v120" stroke="currentColor" stroke-width="10"/>
    <path d="M150 300a60 60 0 0 0 60 60h90v-120h-90a60 60 0 0 0-60 60Z" fill="currentColor" opacity=".55"/>
  </g>`,
  leaf: `<g>
    <path d="M300 520C190 470 96 380 96 258 96 162 178 90 300 90c122 0 204 72 204 168 0 122-94 212-204 262Z" fill="#0a1120" stroke="currentColor" stroke-width="10"/>
    <path d="M300 500V150M300 260l-96-72M300 340l104-76M300 412l-84-58" stroke="currentColor" stroke-width="9" fill="none" stroke-linecap="round" opacity=".8"/>
  </g>`,
  crack: `<g stroke="currentColor" fill="none" stroke-width="10" stroke-linecap="round">
    <path d="M300 60v130l-56 74 96 70-64 84 92 66-46 96"/>
    <path d="M244 190l-88-24M340 264l96-28M276 354l-96 20M368 420l84 26"/>
    <path d="M176 96l52 66M470 166l-74 60M150 456l86-48M470 480l-80-40" opacity=".55"/>
  </g>`,
  orb: `<g fill="none" stroke="currentColor">
    <circle cx="300" cy="300" r="178" stroke-width="6" opacity=".22"/>
    <circle cx="300" cy="300" r="122" stroke-width="8" opacity=".45"/>
    <circle cx="300" cy="300" r="70" stroke-width="10" opacity=".75"/>
  </g><circle cx="300" cy="300" r="34" fill="currentColor"/>`,
  usb: `<g transform="rotate(-14 300 300)">
    <rect x="238" y="92" width="124" height="102" rx="14" fill="#dbe4f0"/>
    <rect x="264" y="128" width="28" height="28" rx="5" fill="#080d17"/><rect x="308" y="128" width="28" height="28" rx="5" fill="#080d17"/>
    <rect x="204" y="188" width="192" height="318" rx="34" fill="#101a2b" stroke="currentColor" stroke-width="9"/>
    <rect x="240" y="232" width="120" height="16" rx="8" fill="currentColor"/><circle cx="300" cy="432" r="17" fill="currentColor"/>
  </g>`,
  laptop: `<g>
    <rect x="126" y="146" width="348" height="244" rx="18" fill="#0a1120" stroke="currentColor" stroke-width="9"/>
    <rect x="152" y="172" width="296" height="192" rx="8" fill="currentColor" opacity=".14"/>
    <path d="M170 300 L246 246 L318 300 L436 214" stroke="currentColor" stroke-width="8" stroke-linecap="round" fill="none" opacity=".9"/>
    <path d="M84 402 H516 L558 476 H42 Z" fill="#101a2b" stroke="currentColor" stroke-width="9" stroke-linejoin="round"/>
    <rect x="252" y="420" width="96" height="14" rx="7" fill="currentColor" opacity=".55"/>
  </g>`,
  bolt: `<g><path d="M336 66 L168 336 H272 L232 546 L432 258 H322 Z" fill="currentColor"/>
    <circle cx="300" cy="300" r="196" stroke="currentColor" stroke-width="6" opacity=".22" fill="none"/></g>`,
  spark: `<g stroke="currentColor" stroke-linecap="round" fill="none">
    <path d="M300 96 V206" stroke-width="11"/><path d="M300 394 V504" stroke-width="11"/><path d="M96 300 H206" stroke-width="11"/><path d="M394 300 H504" stroke-width="11"/>
    <path d="M156 156 L234 234" stroke-width="10"/><path d="M366 366 L444 444" stroke-width="10"/><path d="M444 156 L366 234" stroke-width="10"/><path d="M234 366 L156 444" stroke-width="10"/>
    <circle cx="300" cy="300" r="128" stroke-width="7" opacity=".4"/>
  </g><circle cx="300" cy="300" r="54" fill="currentColor"/>`,
  chip: `<g stroke="currentColor" fill="none">
    <rect x="186" y="186" width="228" height="228" rx="28" fill="#101a2b" stroke-width="9"/>
    <rect x="240" y="240" width="120" height="120" rx="12" fill="currentColor" opacity=".22" stroke="none"/>
    <g stroke-width="9" stroke-linecap="round"><path d="M232 186 V136"/><path d="M300 186 V136"/><path d="M368 186 V136"/><path d="M232 414 V464"/><path d="M300 414 V464"/><path d="M368 414 V464"/><path d="M186 232 H136"/><path d="M186 300 H136"/><path d="M186 368 H136"/><path d="M414 232 H464"/><path d="M414 300 H464"/><path d="M414 368 H464"/></g>
  </g>`,
  price: `<g transform="rotate(-10 300 300)">
    <path d="M118 306 L306 118 H462 A34 34 0 0 1 496 152 V308 L308 496 Z" fill="#101a2b" stroke="currentColor" stroke-width="9" stroke-linejoin="round"/>
    <circle cx="404" cy="208" r="24" fill="currentColor"/>
    <text x="196" y="372" font-family="Segoe UI,Arial,sans-serif" font-size="180" font-weight="900" fill="currentColor">$</text>
  </g>`,
  warn: `<g><path d="M300 92 L528 492 H72 Z" fill="#101a2b" stroke="currentColor" stroke-width="11" stroke-linejoin="round"/>
    <path d="M300 214 V364" stroke="currentColor" stroke-width="28" stroke-linecap="round"/><circle cx="300" cy="428" r="19" fill="currentColor"/></g>`,
  code: `<g><rect x="96" y="146" width="408" height="316" rx="22" fill="#0a1120" stroke="currentColor" stroke-width="9"/>
    <circle cx="138" cy="186" r="11" fill="currentColor"/><circle cx="174" cy="186" r="11" fill="currentColor" opacity=".55"/><circle cx="210" cy="186" r="11" fill="currentColor" opacity=".28"/>
    <g stroke="currentColor" stroke-width="14" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M206 292 L152 344 L206 396"/><path d="M394 292 L448 344 L394 396"/><path d="M336 262 L264 424"/></g></g>`,
};

// Words that decide what the picture is. First match wins, so order matters.
const RULES = [
  [/brain|mind|psych|think|thought|memory|remember|bias|manipulat|persuad|behaviou?r|habit|emotion|feel|attention|focus/i, "brain"],
  [/heart|blood|body|muscle|breath|lung|sleep|health|stress|immune/i, "heart"],
  [/eye|watch|look|see|seen|visible|attention|witness|stare/i, "eye"],
  [/dna|gene|evolution|species|born|inherit|cell|bacteria|virus|biology/i, "dna"],
  [/year|decade|centur|history|ancient|old|past|time|clock|hour|minute|deadline|198|199|20\d\d|18\d\d/i, "clock"],
  [/countr|world|globe|earth|border|map|place|city|ocean|island|continent|miles|kilomet/i, "globe"],
  [/money|cash|dollar|price|cost|pay|paid|salary|bank|rich|poor|profit|fee|billion|million|worth|tax|\$|₹|€/i, "money"],
  [/phone|iphone|android|app|screen|scroll|feed|camera|selfie|notification/i, "phone"],
  [/fire|burn|heat|flame|hot|smoke|wildfire|explod/i, "flame"],
  [/lock|password|secret|private|hidden|encrypt|secure|vault|key/i, "lock"],
  [/mask|fake|lie|liar|pretend|hide|identity|two face|persona|scam/i, "mask"],
  [/law|legal|illegal|justice|court|fair|rights|rule|ban|banned|fine/i, "scales"],
  [/space|rocket|launch|orbit|nasa|mars|moon|planet|astronaut/i, "rocket"],
  [/food|eat|taste|sugar|salt|fat|drink|coffee|meal|recipe|ingredient/i, "food"],
  [/border|map|route|travel|country|distance|drive|road|city|village/i, "map"],
  [/data|number|percent|statistic|study|average|growth|record|survey|rate/i, "chart"],
  [/sound|noise|wave|signal|frequency|music|voice|hear/i, "wave"],
  [/key|unlock|access|door|open|entry/i, "key"],
  [/bomb|explode|danger|destroy|kill|dead|death|fatal|weapon/i, "bomb"],
  [/ghost|haunt|dead|spirit|invisible|missing|vanish|disappear/i, "ghost"],
  [/hand|touch|hold|grab|steal|pick|point|grip/i, "hand"],
  [/car|drive|road|traffic|engine|speed|crash|brake/i, "car"],
  [/pill|drug|medicine|dose|vitamin|cure|doctor/i, "pill"],
  [/plant|tree|leaf|nature|animal|forest|grow|farm/i, "leaf"],
  [/broken|crack|fail|collapse|shatter|split|fracture/i, "crack"],
  [/battery|power|electric|volt|energy|charge|current|magnet/i, "bolt"],
  [/hack|code|software|virus|algorithm|computer|update/i, "code"],
  [/usb|flash ?drive|pendrive|plug|port|cable/i, "usb"],
  [/laptop|computer|desktop|monitor|keyboard/i, "laptop"],
  [/chip|processor|gpu|memory|pixel|circuit/i, "chip"],
];

export function sceneKind(line, prevKind) {
  const t = writtenText(line);
  const hits = [];
  for (const [re, k] of RULES) if (re.test(t)) hits.push(k);
  const first = hits.find((k) => k !== prevKind) || hits[0] || "orb";
  return first;
}

// ---------- looks ----------
const LOOKS = {
  "neon-noir": {
    bg: "radial-gradient(1200px 980px at 78% 4%,#1a2c4f 0%,#0a1120 46%,#04070d 100%)",
    ink: "#f4f9ff", accent: "#38bdf8", accent2: "#a78bfa", tex: "dots", dark: true,
  },
  "data-grid": {
    bg: "radial-gradient(1200px 900px at 22% 0%,#073632 0%,#041a1c 55%,#020c0e 100%)",
    ink: "#e9fffb", accent: "#2dd4bf", accent2: "#fbbf24", tex: "grid", dark: true,
  },
  "cinema-warm": {
    bg: "radial-gradient(1000px 940px at 60% 2%,#3d2011 0%,#1c0f09 50%,#0a0503 100%)",
    ink: "#fff5ea", accent: "#fb923c", accent2: "#f43f5e", tex: "vign", dark: true,
  },
  "paper-ink": {
    bg: "radial-gradient(1100px 900px at 70% 2%,#fdf6e8 0%,#f4e8d5 55%,#e9d9c1 100%)",
    ink: "#151009", accent: "#c2410c", accent2: "#0f766e", tex: "lines", dark: false,
  },
};
export const LOOK_NAMES = Object.keys(LOOKS);

// ---------- layout choice ----------
const BEAT_LABEL = {
  hook: "WATCH THIS", stakes: "THIS IS YOU", escalate: "KEEPS GOING",
  interrupt: "BUT", mechanism: "HOW", payoff: "THE ANSWER", twist: "THE TWIST", loop: "AGAIN",
};

const NUM_RE = /(\d[\d,]*(?:\.\d+)?)\s*(million|billion|thousand|trillion|k|m|b|x|%|percent|years?|days?|hours?|seconds?|minutes?|people|deaths?|times?)?/i;

function bigNumber(text) {
  const m = String(text).match(NUM_RE);
  if (!m) return null;
  const raw = m[1].replace(/,/g, "");
  const value = Number(raw);
  if (!isFinite(value) || value === 0) return null;
  const unit = (m[2] || "").toLowerCase();
  const suffix = /million/.test(unit) ? "M" : /billion/.test(unit) ? "B" : /trillion/.test(unit) ? "T"
    : /thousand/.test(unit) || unit === "k" ? "K" : unit === "m" ? "M" : unit === "b" ? "B" : unit === "x" ? "x"
    : unit === "%" || unit === "percent" ? "%" : "";
  const prefix = /[$₹€£]/.test(String(text)) ? (String(text).match(/[$₹€£]/) || [""])[0] : "";
  const decimals = raw.includes(".") ? Math.min(2, raw.split(".")[1].length) : 0;
  return { value, suffix, prefix, decimals };
}

function splitHalves(text) {
  const m = String(text).match(/\b(vs\.?|versus|but|instead|than|while|yet|however|except)\b/i);
  if (!m) return null;
  const at = m.index;
  const left = text.slice(0, at).replace(/[,.\s]+$/, "").trim();
  const right = text.slice(at + m[0].length).replace(/^[,.\s]+/, "").trim();
  if (left.split(/\s+/).length < 2 || right.split(/\s+/).length < 2) return null;
  return { left, right, joiner: m[0].toUpperCase() };
}

// A contrasting prop for the right half of a split: the two sides must LOOK different.
const CONTRAST = { phone: "code", money: "price", brain: "mask", heart: "pill", globe: "map", clock: "crack", rocket: "globe", dna: "heart", food: "money", car: "wrench", lock: "key", eye: "mask", flame: "bomb", leaf: "flame", chart: "money", wave: "key", hand: "lock", bomb: "warn", ghost: "eye", mask: "brain", scales: "warn", pill: "heart", map: "globe", key: "lock", crack: "warn", laptop: "phone", chip: "bolt", usb: "warn", code: "lock", bolt: "flame", spark: "crack", price: "money", warn: "bomb", orb: "spark" };

// Pick the layout that adds information instead of repeating the caption.
export function pickLayout(text, beat, kind) {
  const t = writtenText(text);
  if (beat === "payoff" && bigNumber(t)) return "number";
  if (beat === "hook") return "hero";
  if (splitHalves(t)) return "split";
  if (bigNumber(t) && t.split(/\s+/).length <= 12) return "number";
  if (t.split(/\s+/).length <= 4 && t.length <= 26) return "quote";
  return "hero";
}

// ---------- html ----------
const IMPACT = /\d|kill|dead|death|never|nobody|zero|free|secret|hidden|fake|lie|banned|illegal|million|billion|worst|best|first|last|only|every|nothing|everything|always|wrong|true|real|most/i;

const wordSpans = (words) => words.map((w) => {
  const loud = w.loud || IMPACT.test(w.w) || (w.w.length > 2 && w.w === w.w.toUpperCase());
  return `<span class="w" data-s="${w.s.toFixed(4)}" data-e="${w.e.toFixed(4)}" data-state="todo"${loud ? ' data-loud="1"' : ""}>${esc(w.w)}</span>`;
}).join(" ");

function visualHtml(scene) {
  const { kind, layout, text } = scene;
  const svg = `<svg viewBox="0 0 600 600" fill="none">${PROPS[kind] || PROPS.orb}</svg>`;
  if (layout === "number") {
    const n = bigNumber(text);
    if (n) return `<div class="visual v-number">
      <div class="prop small">${svg}</div>
      <div class="bignum" data-to="${n.value}" data-dec="${n.decimals}" data-prefix="${esc(n.prefix)}" data-suffix="${esc(n.suffix)}">${esc(n.prefix)}0${esc(n.suffix)}</div>
    </div>`;
  }
  if (layout === "split") {
    const h = splitHalves(text) || { left: text, right: text, joiner: "VS" };
    const rightKind = sceneKind(h.right, kind) === kind ? CONTRAST[kind] || "orb" : sceneKind(h.right, kind);
    const rightSvg = `<svg viewBox="0 0 600 600" fill="none">${PROPS[rightKind] || PROPS.orb}</svg>`;
    return `<div class="visual v-split">
      <div class="panel"><div class="panelProp">${svg}</div></div>
      <div class="vs">${esc(h.joiner)}</div>
      <div class="panel alt"><div class="panelProp flip">${rightSvg}</div></div>
    </div>`;
  }
  if (layout === "quote") {
    return `<div class="visual v-quote"><div class="quoteProp">${svg}</div><span class="qmark">“</span></div>`;
  }
  return `<div class="visual v-hero"><div class="prop">${svg}</div><div class="ring"></div></div>`;
}

function slideHtml(scene, i, total, { channel, episode, look }) {
  const beat = scene.beat || "escalate";
  const layout = scene.layout || "hero";
  const words = scene.words && scene.words.length ? scene.words : [{ w: writtenText(scene.text), s: 0, e: 1 }];
  const cuts = (scene.cuts || []).map((c) => c.toFixed(3)).join(",");
  return `<section class="slide L-${layout} lk-${look}" data-beat="${esc(beat)}" data-cuts="${cuts}" data-dur="${scene.seconds.toFixed(3)}" data-start="${(scene.start || 0).toFixed(3)}">
  <div class="bg"><div class="tex"></div><div class="wash"></div><div class="beam"></div></div>
  <div class="top">
    <span class="brand"><i></i>${esc(channel)}</span>
    <span class="beat">${esc(BEAT_LABEL[beat] || "KEEP UP")}</span>
  </div>
  ${visualHtml(scene)}
  <div class="copy"><p class="cap" style="font-size:${sizeFor(writtenText(scene.text))}px">${wordSpans(words)}</p></div>
  ${i === total - 1 ? `<div class="cta"><b>FOLLOW</b><span>for the next one</span></div>` : ""}
  <div class="streak"></div>
  <div class="shock"></div>
  <div class="flash"></div>
  <div class="ep">${esc(episode)}</div>
</section>`;
}

// Caption size: big enough to read on a phone, small enough to fit in three lines.
const sizeFor = (t) => (t.length <= 20 ? 132 : t.length <= 30 ? 118 : t.length <= 42 ? 104 : t.length <= 56 ? 92 : t.length <= 72 ? 84 : t.length <= 90 ? 76 : 68);

const CSPROPS = `
.slide{--ink:#f4f9ff;--accent:#38bdf8;--accent2:#a78bfa;--bg:radial-gradient(1200px 980px at 78% 4%,#1a2c4f 0%,#0a1120 46%,#04070d 100%);
  position:absolute;left:0;top:0;width:1080px;height:1920px;overflow:hidden;display:none;background:var(--bg);color:var(--ink);font-family:"Segoe UI","Inter",system-ui,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.bg{position:absolute;inset:0}
.tex{position:absolute;inset:-10%;opacity:.55;will-change:transform}
.tex.dots{background-image:radial-gradient(var(--accent) 1.7px,transparent 1.7px);background-size:64px 64px;opacity:.16;-webkit-mask-image:radial-gradient(72% 58% at 50% 34%,#000 8%,transparent 76%)}
.tex.grid{background-image:linear-gradient(var(--accent) 1px,transparent 1px),linear-gradient(90deg,var(--accent) 1px,transparent 1px);background-size:90px 90px;opacity:.12;-webkit-mask-image:radial-gradient(80% 70% at 50% 40%,#000 10%,transparent 82%)}
.tex.lines{background-image:repeating-linear-gradient(0deg,transparent 0 62px,rgba(21,16,9,.08) 62px 64px);opacity:.9}
.tex.vign{background:radial-gradient(60% 50% at 50% 45%,transparent 30%,rgba(0,0,0,.55) 100%);opacity:1}
.wash{position:absolute;inset:0;background:linear-gradient(to bottom,rgba(0,0,0,.5) 0%,transparent 24%,transparent 60%,rgba(0,0,0,.82) 100%);opacity:.9}
.lk-paper-ink .wash{background:linear-gradient(to bottom,rgba(253,246,232,.75) 0%,rgba(253,246,232,.05) 24%,rgba(233,217,193,.25) 60%,rgba(233,217,193,.92) 100%)}
.beam{position:absolute;left:-20%;top:-30%;width:140%;height:90%;background:radial-gradient(closest-side,var(--accent),transparent 72%);opacity:.14;filter:blur(10px);will-change:transform}
.top{position:absolute;left:88px;right:88px;top:72px;display:flex;justify-content:space-between;align-items:center;z-index:6}
.brand{display:flex;align-items:center;gap:16px;font-size:36px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
.brand i{width:11px;height:40px;border-radius:6px;background:linear-gradient(var(--accent),var(--accent2));display:block}
.beat{font-size:26px;font-weight:900;letter-spacing:.16em;padding:12px 24px;border-radius:999px;background:var(--accent);color:#05080f;opacity:.95}
.lk-paper-ink .beat{color:#fdf6e8;background:#c2410c}
.ep{position:absolute;right:88px;bottom:96px;font-size:24px;letter-spacing:.24em;opacity:.5;font-weight:700}

.visual{position:absolute;left:0;right:0;top:150px;height:820px;display:flex;align-items:center;justify-content:center;transform-origin:50% 42%;will-change:transform;z-index:2}
.prop{position:relative;width:590px;height:590px;color:var(--accent);filter:drop-shadow(0 26px 60px rgba(0,0,0,.5))}
.prop svg{width:100%;height:100%;display:block}
.prop.medium{width:420px;height:420px}
.prop.small{width:280px;height:280px;position:absolute;right:70px;top:40px;opacity:.5}
.ring{position:absolute;width:760px;height:760px;border-radius:50%;border:2px solid var(--accent);opacity:.16}
.ring:after{content:"";position:absolute;inset:90px;border-radius:50%;border:2px solid var(--accent2);opacity:.2}

.v-number .bignum{font-size:300px;font-weight:900;letter-spacing:-14px;line-height:.9;color:var(--ink);text-align:center;text-shadow:0 18px 60px rgba(0,0,0,.45)}
.lk-paper-ink .v-number .bignum{text-shadow:none}
.v-number .bignum span{color:var(--accent)}

.v-split{gap:0}
.v-split .panel{flex:1;display:flex;flex-direction:column;align-items:center;gap:26px}
.v-split .panelProp{width:330px;height:330px;color:var(--accent);opacity:.95}
.v-split .panelProp.flip{color:var(--accent2);transform:scaleX(-1)}
.v-split .panelProp svg{width:100%;height:100%}
.v-split .vs{font-size:44px;font-weight:900;padding:18px 26px;border-radius:999px;background:var(--accent);color:#05080f}

.v-quote .quoteProp{width:660px;height:660px;color:var(--accent);opacity:.16;position:absolute}
.v-quote .quoteProp svg{width:100%;height:100%}
.v-quote .qmark{position:relative;font-size:440px;line-height:.7;color:var(--accent2);opacity:.35;font-family:Georgia,serif;top:-60px}

.copy{position:absolute;left:88px;right:96px;top:1000px;height:420px;z-index:4;transform-origin:50% 30%;will-change:transform}
.cap{font-weight:900;line-height:1.02;letter-spacing:-2px;text-wrap:balance;text-shadow:0 12px 40px rgba(0,0,0,.6)}
.lk-paper-ink .cap{text-shadow:none}
.cap .w{display:inline-block;margin-right:.14em;opacity:.52;transform:translateY(6px);transition:opacity .09s linear,color .09s linear}
.cap .w[data-state="said"]{opacity:1;color:var(--ink)}
.cap .w[data-state="on"]{opacity:1;color:var(--accent)}
.cap .w[data-state="on"][data-loud="1"]{color:var(--accent2)}

.cta{position:absolute;left:88px;bottom:250px;display:flex;align-items:center;gap:22px;opacity:0;z-index:5}
.cta b{background:var(--accent);color:#05080f;font-weight:900;letter-spacing:.16em;padding:20px 40px;border-radius:999px;font-size:34px}
.cta span{font-size:28px;letter-spacing:.04em;opacity:.8}
.streak{position:absolute;inset:-10% -20%;background:linear-gradient(100deg,transparent 32%,var(--accent) 50%,transparent 68%);opacity:0;will-change:transform,opacity;z-index:5}
.shock{position:absolute;left:50%;top:500px;width:430px;height:430px;margin-left:-215px;border-radius:50%;border:6px solid var(--accent2);opacity:0;z-index:1}
.flash{position:absolute;inset:0;background:#fff;opacity:0;z-index:7}

.progress{position:absolute;left:0;bottom:0;width:1080px;height:8px;background:rgba(255,255,255,.14);z-index:9}
.progress i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--accent),var(--accent2))}
`;

const SEEK = `<script>
(function(){
  var slides=[].slice.call(document.querySelectorAll('.slide'));
  var pbar=document.getElementById('pbar');
  function cl(v){return v<0?0:v>1?1:v}
  function ease(x){return 1-Math.pow(1-x,3)}
  var CAM=[[1.04,0,0],[1.26,-2,-1.4],[1.10,3,1.6],[1.34,0,3]];
  window.__seek=function(i,t,dur,gt,total){
    for(var k=0;k<slides.length;k++) slides[k].style.display=(k===i?'block':'none');
    var s=slides[i]; if(!s) return;
    var p=dur>0?cl(t/dur):0;
    var cuts=(s.dataset.cuts||'').split(',').filter(function(x){return x!==''}).map(parseFloat);
    var shot=0,cutAt=0,c;
    for(c=0;c<cuts.length;c++){ if(p>=cuts[c]){shot=c+1;cutAt=cuts[c];} }
    var next=cuts[shot]!==undefined?cuts[shot]:1;
    var lp=cl((p-cutAt)/Math.max(0.001,next-cutAt));
    var cam=CAM[shot%CAM.length];
    var enter=ease(cl(t/0.5));
    var vis=s.querySelector('.visual');
    if(vis){
      var sc=cam[0]*(0.95+0.05*enter)+0.035*lp;
      vis.style.transform='translate('+cam[1]+'%,'+cam[2]+'%) scale('+sc.toFixed(3)+')';
      vis.style.opacity=(0.35+0.65*enter).toFixed(2);
    }
    var st=s.querySelector('.streak');
    var sinceCut=(p-cutAt)*dur;
    if(st){
      if(shot>0&&sinceCut<0.22){var q=1-sinceCut/0.22;
        st.style.opacity=(0.5*q).toFixed(2);
        st.style.transform='translateX('+((shot%2?-1:1)*(1-q)*95)+'%) skewX(-14deg)';
      } else st.style.opacity=0;
    }
    var shock=s.querySelector('.shock');
    if(shock){
      var beat=s.dataset.beat;
      if(beat==='payoff'||beat==='twist'){
        var q2=cl((p-0.42)/0.45);
        shock.style.opacity=(q2>0?(0.75*(1-q2)).toFixed(2):0);
        shock.style.transform='scale('+(0.2+1.7*q2).toFixed(2)+')';
      } else shock.style.opacity=0;
    }
    var fl=s.querySelector('.flash');
    if(fl) fl.style.opacity=(i>0&&t<0.08?(0.3*(1-t/0.08)).toFixed(2):0);
    var tex=s.querySelector('.tex');
    if(tex) tex.style.transform='translate('+(-6*lp).toFixed(2)+'px,'+(-8*lp).toFixed(2)+'px) scale('+(1+0.02*lp).toFixed(3)+')';

    var bn=s.querySelector('.bignum');
    if(bn){
      var to=parseFloat(bn.dataset.to)||0, dec=parseInt(bn.dataset.dec||'0',10);
      var pre=bn.dataset.prefix||'', suf=bn.dataset.suffix||'';
      var grow=ease(cl(t/Math.max(0.4,dur*0.5)));
      var val=to*grow;
      var shown=dec?val.toFixed(dec):Math.round(val).toLocaleString('en-US');
      bn.textContent=pre+shown+suf;
    }
    var cap=s.querySelector('.cap');
    if(cap){
      var ws=[].slice.call(cap.querySelectorAll('.w'));
      var punch=1;
      for(var wi=0;wi<ws.length;wi++){
        var w=ws[wi];
        var a=parseFloat(w.dataset.s)*dur, b=parseFloat(w.dataset.e)*dur;
        var state=(t<a?'todo':(t>b?'said':'on'));
        if(w.dataset.state!==state) w.dataset.state=state;
        if(state==='on'&&w.dataset.loud==='1') punch=1.06;
      }
      cap.style.transform='scale('+punch.toFixed(3)+')';
    }
    var cta=s.querySelector('.cta');
    if(cta){var q3=cl((p-0.55)/0.25);cta.style.opacity=q3.toFixed(2);cta.style.transform='translateY('+((1-q3)*22).toFixed(1)+'px)';}
    if(pbar) pbar.style.width=(100*cl(gt/total)).toFixed(2)+'%';
  };
})();
</script>`;

export function pageHtml({ scenes, channel, episode, look }) {
  const total = scenes.reduce((a, s) => a + s.seconds, 0) || 1;
  const lookKey = LOOKS[look] ? look : "neon-noir";
  const L = LOOKS[lookKey];
  const perSlide = scenes.map((s) => {
    const isPaper = L === LOOKS["paper-ink"];
    return `.slide:nth-of-type(${s.index + 1}){--ink:${L.ink};--accent:${isPaper ? (s.index % 2 ? "#0f766e" : "#c2410c") : L.accent};--accent2:${isPaper ? "#b45309" : L.accent2};--bg:${L.bg}}`;
  }).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
${CSPROPS}
${perSlide}
.slide{--texop:.5}
.tex{opacity:${L.tex === "lines" ? ".9" : ".55"}}
</style></head><body>
${scenes.map((s, i) => slideHtml(s, i, scenes.length, { channel, episode, look: lookKey })).join("\n")}
<div class="progress"><i id="pbar"></i></div>
${SEEK}
</body></html>`;
}

export { PROPS, LOOKS };
