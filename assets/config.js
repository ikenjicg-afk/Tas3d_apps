// TAS3D 2026 — check-in by QR. Shared settings for hi/ (guests' phones) and live/ (the screen on stage). English only.
// No server of our own: check-ins go through free public MQTT brokers (no account, no keys).
// A phone sends its answer to every broker at once; the screen listens to all of them, so one broker being down is fine.
// Each answer is kept on the broker ("retained"), so the screen gets everything back after a reload.
// room: random part of the topic, so other people's tests on these public brokers do not mix with ours.
// Topics: <base>/c/<phone id> = answer of one phone, <base>/s = total for phones, <base>/r = current round (changes on Reset),
//   <base>/x = reactions (not kept; text "fire:2,clap:1"), <base>/q/<question id> = anonymous question (kept),
//   <base>/show = the question shown over the slides (kept; plain text, empty = nothing shown),
//   <base>/now = the current poll (kept; {k:'poll', id, q, o:[options], open, at} or {k:'none'}),
//   <base>/v/<poll id>/<phone id> = one vote (kept; {o: option index, t, g: round}), <base>/pr = poll results for phones,
//   <base>/cfg = what the host shows on the screen (kept; {scene: blank|logo|qr|checkin|poll|slides, qr: QR on/off, rx: reactions on/off,
//     deck: which speaker's folder the slides scene shows, live: the speaker the host has started (only they control the screen), at}).
// Presentations (encrypted with the slides key, see deck.js): <base>/dk = the speakers' folders and files (kept, from the screen),
//   <base>/pv/<folder id> = where one folder is: slide number, file, video state (kept; small, sent at once),
//   <base>/px/<folder id>/c and /n = the pictures of the current and the next slide (kept; big, so they go apart, over
//   connections of their own), <base>/sa = "the screen is on" (every 8 s),
//   <base>/sk = commands from the speakers' page and the host panel (next, prev, show on screen ...).
// The game: <base>/game = {id, st: off|ready|run|hang|boot|bsod|done, target, per, pk, ph, t1, at, w} (kept, from the host and the screen;
//   target = the samples needed: the screen sets it again once it knows the hall's pace — see game.time below);
//   pk = the prank is on (always, unless game.prank.on is false), ph = which render of the prank
//   (1: "Insufficient Memory" when 50% of the noise is left, 2: a blue screen when 1% of the noise is left),
//   hang = the error window, the game stands still; boot = the host's "Fake reset" (a new game id: everything starts from zero);
//   bsod = the blue screen, the results come by themselves after `prank.results` seconds.
//   <base>/gt/<game>/<phone> = "role:taps so far" (every second while tapping); <base>/gs = the score (kept, from the screen).
// <base>/ph = the polls of this round with their results (kept until Reset).
// <base>/day = the day in numbers from the screen (kept; {g, rx: {reaction: n}, q: questions asked, gm: the last game, nw: pairs}).
// Networking: <base>/nw/<phone> = a guest who takes part (kept; {n: first name, w: what they look for, r, t, g, i: 1 = not
//   looking now, a / m / x: the pair this phone has shown / met / left}; empty = left);
//   <base>/nm/<phone> = that guest's match from the screen (kept; {g, p: pair, k: number, st: on | met | off, y: why, n, r, w: the other one});
//   <base>/ns = how many take part (kept); <base>/nc = "this screen makes the pairs" (of two screens the one opened first does).
// <base>/an = the host's announcement to the guests' phones (kept; {id, i: id of the programme item, at, w}; id '' = taken off).
//   The texts are not in the message: a phone shows the item of its own config.js, so nobody can put words of their own on the phones.
window.TAS3D_CHECKIN = {
  room: '24s57u4s6z',
  topic: 'testtopic/tas3d2026',
  // Checked from Tashkent on 06.11.2026: both EMQX addresses work. HiveMQ and Mosquitto did not open there, so they are not used.
  brokers: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker-cn.emqx.io:8084/mqtt'
  ],
  // the teams of the chosen guests (host: Random tab → Teams): their colours, team 1 to 4 — on the screen, the phones, the panel
  teamColors: ['#f05a28', '#2f7cf6', '#1fb57a', '#a35cf0'],
  roles: [
    ['vis', 'Visualiser'],
    ['arch', 'Architect'],
    ['dev', 'Developer'],
    ['stud', 'Student'],
    ['teach', 'Teacher'],
    ['other', 'Other']
  ],
  // Host password: only its salted hash is here (PBKDF2-SHA256). It keeps guests out of the host panel; it is not strong security.
  host: { salt: 'edaa75343e03677b0559f9c0f6e435ab', iterations: 150000, hash: '8954e5646d38bb5d211581f1b8c99e1cdc5cb5da114af8b9ca5c51e8ec775902' },
  // Slides key (made by tools/make_slide_keys.js; no password is written here): the speakers' password gives the key,
  // the host password opens it too ("wrap"). Previews and commands of the presentations are encrypted with it.
  // the opening game: the hall renders TAS3D 2026 out of noise together.
  // time: for how many seconds the hall taps in the whole game (with the prank: both renders together) — 150 = 2.5 minutes,
  //   whatever the number of guests and however fast they tap. How: the first guess of the samples needed is
  //   checked-in guests × per (at least min); after `cal` seconds of tapping the screen measures the hall's real pace
  //   (samples a second) and sets the amount so that the render lasts its share of `time` at that pace. With the prank the
  //   1st render (to NOISE 50%) is about 30% of the time and the 2nd (to NOISE 1%) about 70%; each one is measured once.
  //   time: 0 = no measuring, the amount stays guests × per.
  // one phone counts at most cap taps a second
  // prank (part of the game; on: false takes it out): hang and bsod are the NOISE left on the screen's meter.
  // The 1st render stops with "Insufficient Memory" when the meter shows `hang` (0.5 = NOISE 50%); the host presses
  // Fake reset, the restart takes `boot` seconds; the 2nd render crashes with a blue screen at `bsod` (0.01 = NOISE 1%),
  // and the results come `results` seconds later.
  // (the meter: noise = (1 − rendered)^1.3, so NOISE 50% is 41% of the samples and NOISE 1% is 97%)
  game: { time: 150, cal: 10, per: 330, min: 150, cap: 12, prank: { on: true, hang: 0.5, bsod: 0.01, boot: 9, results: 10 } },
  slides: {
    iterations: 150000,
    ssalt: '4564344c5f5c5d59c48e5cfb395f3c52',
    check: 'b15a99081a9a4f15e15206b9833109d88978775d1b920ce986e55011cd5bea40bd52aee9200dc8bd',
    hsalt: 'd6c48d2d9d4b939d25b712c6a483ce87',
    wrap: '129ddf7e4e4b9bbda771f54a7a8b1c6678470a4bacb9fe137ca89db27c46342419c898bf56b9f73b804c2036ef0477b64b55d7b4bc13c4bb67407163',
    // open: the slides key itself (64 hex) — the speakers' page then opens with no password for anybody who has its address
    // (1.12, the organizer: "remove the speakers' password"). '' = the password (or the host's QR / link) is needed.
    open: '7cfafaab8e811a6507e1eac50f39162e723641011190a899ec08a8a6bee6e808'
  },
  // ready-made polls in the host panel, numbered in this order (the host can also write a new one). [question, answers (2–8),
  // way]: way.m — how many answers each guest may choose (2–4; without it one); way.x — the number of the answer (from 0)
  // that comes with a typed text, way.xp — the hint in that field (what the guests type is listed for the host and goes on
  // the screen only when the host says so); way.en — [the question, [the answers]] in English, shown small under the
  // Russian ones on the phones and the screen; way.by — whose slide the poll goes with (a note in the host panel only).
  // 30.11, 23:20–23:35: the organizer's list in his words and order, in Russian with English under it; the speaker's two
  // slide polls in English only, last.
  polls: [
    ['Сколько лет ты в профессии?', ['Ещё учусь', 'До 2 лет', '2–5 лет', '5–10 лет', 'Руководитель или владелец студии'],
      { en: ['How many years have you been in the profession?', ['Still studying', 'Up to 2 years', '2–5 years', '5–10 years', 'Studio head or owner']] }],
    ['Откуда вы?', ['Узбекистан', 'Россия', 'Казахстан', 'Беларусь', 'Другое'],
      { x: 4, xp: 'Город или страна · City or country', en: ['Where are you from?', ['Uzbekistan', 'Russia', 'Kazakhstan', 'Belarus', 'Other']] }],
    ['Английский доклад без перевода понимаете?', ['Да, полностью', 'Наполовину', 'Жду перевод', 'Киваю с умным видом'],
      { en: ['Do you understand a talk in English without translation?', ['Yes, completely', 'About half', 'Waiting for the translation', 'I nod and look smart']] }],
    ['Как часто используешь ИИ в работе?', ['Каждый день', 'Иногда — для идей и референсов', 'Пока присматриваюсь', 'Не использую', 'Боюсь, что это он использует меня'],
      { en: ['How often do you use AI in your work?', ['Every day', 'Sometimes — for ideas and references', 'Still checking it out', 'I don’t use it', 'I’m afraid it’s using me']] }],
    ['ИИ заменит архитекторов и визуализаторов?', ['Да, и скоро', 'Частично — заберёт рутину', 'Нет, без человека никак', 'Только если научится понимать правки клиента'],
      { en: ['Will AI replace architects and visualisers?', ['Yes, and soon', 'Partly — it will take the routine', 'No, not without a human', 'Only if it learns to understand client revisions']] }],
    ['Что хочешь получить от TAS3D?', ['Новые ИИ-инструменты', 'Понять, куда движется индустрия', 'Сотрудников или партнёров', 'Знакомство со спикерами', 'Я пришёл за кофе и 2 сендвича с пирожком'],
      { en: ['What do you want to get from TAS3D?', ['New AI tools', 'To see where the industry is going', 'Employees or partners', 'To meet the speakers', 'I came for the coffee, two sandwiches and a pie']] }],
    ['Каким рендером пользуешься чаще всего?', ['Corona', 'V-Ray', 'D5 Render', 'Unreal Engine', 'Twinmotion', 'Другой'],
      { en: ['Which renderer do you use most?', ['Corona', 'V-Ray', 'D5 Render', 'Unreal Engine', 'Twinmotion', 'Other']] }],
    ['Ты впервые на TAS3D?', ['Да, впервые', 'Нет, я был здесь в 2025'],
      { en: ['Is this your first TAS3D?', ['Yes, first time', 'No, I was here in 2025']] }],
    ['Как тебе доклад?', ['Очень понравился', 'Хороший', 'Так себе'],
      { en: ['How was this talk?', ['Loved it', 'It was good', 'So-so']] }],
    ['Which of you speak English as a second language?', ['English is not my first language', 'English is my first language'], { by: 'Wellington Franzão' }],
    ['In sketches, what should you prioritize? (Choose 2 answers)', ['Modeling', 'Lighting', 'High-res render', 'Exploration'], { m: 2, by: 'Wellington Franzão' }]
  ],

  // Meet (the guests' tab; 1.12, 12:20 — the organizer: "only those who look for employees or interns, those who look for a
  // job or an internship, and the clients"). A board on the phones only, nothing on the screen or in the host panel: a guest
  // posts one card (first name, a few words about themselves and the work, a contact if they like) and sees the others'
  // cards — those who hire see who looks for work first, and the other way round. No pairs, nobody waits, the screen
  // does not have to be open. kinds: [key, Russian, English, the board's name for them in Russian, in English,
  // the hint in the text field (Russian · English)] — the keys are in the messages, do not rename them.
  // look: which kind each kind sees first on the board ('' = all). refresh: every how many minutes a phone with the page open
  // sends its own card to every server again (a server that restarted and lost it gets it back; the others see nothing new).
  meet: { on: true,
    kinds: [
      ['hire', 'Ищу сотрудников или стажёров', 'Hiring: staff or interns', 'Нанимают', 'Hiring', 'Компания, кого ищете, условия · Company, who you need, terms'],
      ['job', 'Ищу работу или стажировку', 'Looking for a job or an internship', 'Ищут работу', 'Looking for work', 'Что умеешь, опыт, какую работу ищешь · Your skills, experience, what you look for'],
      ['client', 'Ищу клиентов', 'Looking for clients', 'Ищут клиентов', 'Looking for clients', 'Что делаешь и для кого · What you do and for whom']
    ],
    look: { hire: 'job', job: 'hire', client: '' }, refresh: 10 },
  // the automatic pairs made by the screen (1.12 morning) — replaced by meet above; off
  network: { on: false },
  // the talk timer (host: under Start; the speaker's page: the same row): after `glow` minutes of a running talk the row
  // glows softly in orange (a slow pulse, nothing jumps) — on the speaker's phone and in the host panel. 0 = never.
  timer: { glow: 30 },
  // announcements: the host announces an item of the programme (Slides tab → "Announce to the guests"); every guest's phone
  // with the page open shows it over the remote — who is on stage and a request to listen.
  // show: for how many seconds after the host's tap a phone still brings the notice up (a phone that opens the page later
  //   only marks the item "Now" in its programme); now: for how many minutes the item stays marked "Now" if nothing else is announced.
  // talk / pause: the request under a talk and under a break when the item has no `say` of its own ({to} = the item's end time).
  announce: { show: 120, now: 60,
    talk: 'Please listen carefully: this talk is full of useful and important things.',
    pause: 'We start again at {to}.' },
  // the programme of the day: the guests' tab "Programme" and the host's announcements.
  // people: who is on stage. name; role = title / company (one line); bio = the text about them (\n\n between paragraphs);
  //   photo = a file name in media/speakers/ (square, about 800 px) or a full address (https://…); ig = the Instagram name
  //   (without @). No photo: the initials. Neither role nor bio: "More about the speaker will be here soon."
  // items, in the order of the day: id (letters and digits; do not change one after the forum has started), from, to ('HH:MM'),
  //   kind: talk | break | info, title, by: [keys of people], lang: 'EN' = the talk is in English,
  //   note = a small line for the guests, say = the request on the phones when it is announced, ann: false = not in the host's list.
  // 28.11.2026: times and names from the organizer's programme sheet "TAS3D 2026 — Programme" (28.11); the titles of the
  //   talks are translated from Russian — check them. Roles, photos and Instagram: from https://tas3d.uz/en/ as it was on
  //   28.11.2026 (the photos are the files on that site, by address — they are not copied here). The site has no longer
  //   texts about the speakers. Bloom Arch Studio: Islambek Urazbayev, PromptX: Isfandiyor Juraboev — the spelling, roles and times of the organizer's agenda (30.11, 17:35); the PromptX photo and text from the organizer (28.11).
  program: {
    day: '3 December 2026',
    note: 'Every talk: 25 minutes and 5 minutes for questions.',
    people: {
      kenji: { name: 'KENJI', role: 'Host · Lead 3D Artist at Apex Development', bio: '', photo: 'https://tas3d.uz/media/speakers/kenji.jpg', ig: 'knji.knji' },
      artem: { name: 'Artem Kupriianenko', role: 'Founder of the international studio OMEGA', bio: '', photo: 'https://tas3d.uz/media/speakers/artem-kupriianenko.jpg', ig: 'kupriianenko_art' },
      vlad: { name: 'Vlad Sidorenko', role: 'Creative Director of Omegarender', bio: '', photo: 'https://tas3d.uz/media/speakers/vlad-sidorenko.jpg', ig: 'vsdrnko' },
      daniel: { name: 'Daniel Nagaets', role: 'Founder of Render.Camp and FORTES.VISION', bio: '', photo: 'https://tas3d.uz/media/speakers/daniel-nagaets-hq.jpg', ig: 'danielnagaets' },
      bloom: { name: 'Islambek Urazbayev', role: 'Co-founder and COO of Bloom Arch Studio', bio: '', photo: 'https://tas3d.uz/media/speakers/islambek-urazbaev.jpg', ig: 'iurazbaevv' },
      promptx: { name: 'Isfandiyor Juraboev', role: 'Co-founder and CTO of PromptX, an Uzbek AI Platform',
        bio: 'The history of artificial intelligence, how it works and where it is going — and then AI in architecture in practice, on real cases of the PromptX platform.',
        photo: 'isfandiyor-jurabaev.jpg', ig: '' },
      wellington: { name: 'Wellington Franzão', role: 'Creative Director, Podcast Host, and Three-Time Award-Winning CG Artist', bio: '', photo: 'https://tas3d.uz/media/speakers/wellington-franzao.jpg', ig: 'franzao.f' },
      zach: { name: 'Zach Bai', role: 'Co-founder of D5 Render', bio: '', photo: 'https://tas3d.uz/media/speakers/zach-bai.jpg', ig: 'd5officialaccount' }
    },
    // 30.11.2026, 17:35: the organizer's new agenda (the PDF "TAS3D 2026 - Programme"); the panel stays without names (his rule)
    items: [
      { id: 'doors', from: '14:00', to: '15:00', kind: 'info', title: 'Registration', ann: false },
      { id: 'opening', from: '15:00', to: '15:20', kind: 'talk', by: ['kenji'], title: 'Intro Video and Official Opening by Host',
        say: 'We are starting. Please take your seats.' },
      { id: 'artem', from: '15:20', to: '15:50', kind: 'talk', by: ['artem'], title: 'AI and Content: The Beautiful Picture Has Lost Its Value — How to Stay in Demand' },
      { id: 'vlad', from: '15:55', to: '16:25', kind: 'talk', by: ['vlad'], title: 'An AI Pipeline on a Real Project' },
      { id: 'daniel', from: '16:25', to: '16:55', kind: 'talk', by: ['daniel'], title: 'Archviz Is Marketing: What to Learn and What Level to Aim For' },
      { id: 'bloom', from: '17:00', to: '17:30', kind: 'talk', by: ['bloom'], title: 'Beyond Rendering: AI & the Future of Masterplanning' },
      { id: 'coffee', from: '17:30', to: '17:50', kind: 'break', title: 'Coffee Break', note: 'The PromptX giveaway is right after the break.',
        say: 'We start again at {to} with PromptX and the giveaway. Do not be late.' },
      { id: 'promptx', from: '17:50', to: '18:20', kind: 'talk', by: ['promptx'], title: 'AI Explained: From Fundamentals to Practical Applications — The PromptX Experience + Giveaway' },
      { id: 'wellington', from: '18:25', to: '18:55', kind: 'talk', by: ['wellington'], lang: 'EN', title: 'Sketches Art' },
      { id: 'zach', from: '18:55', to: '19:25', kind: 'talk', by: ['zach'], lang: 'EN', title: 'AI Agents Take a Project from First Idea to Final Delivery' },
      { id: 'panel', from: '19:25', to: '20:00', kind: 'talk', by: [], lang: 'EN', title: 'Panel Discussion',
        say: 'The panel discussion is on. Please listen carefully.' },
      { id: 'closing', from: '20:00', to: '20:10', kind: 'info', title: 'Closing Remarks and Group Photo', say: 'Thank you for this day. Please stay for the photo.' }
    ]
  },
  // the guests' photo feed (tab Photos): the Google Apps Script web app in the organizer's account (ikenji.cg@gmail.com),
  //   project "TAS3D Photos", folder "TAS3D 2026 Photos" in his Drive; see tools/photos-apps-script/. Empty url = no tab.
  //   The host hides a photo with the admin code (script property ADMIN), typed once in the host panel — not kept here.
  photos: { url: 'https://script.google.com/macros/s/AKfycbw3yOfo30QfB7kLG7kK3Z8dk3eLXMzhAgxmwavKs9ZiJ8yEtxV0FdBp821__oJPMQka4w/exec' },
  // the quiz "Render or photo?": seconds for one picture
  quiz: { sec: 15 },
  // how many reactions one guest may send: max in every `per` seconds (the phone stops there, the screen ignores the rest)
  rx: { max: 3, per: 10 },
  // reactions on the guests' remote: [key, emoji, label]. 'tas3d' is the logo.
  reactions: [
    ['tas3d', '', 'TAS3D'],                       // the TAS3D logo instead of an emoji
    ['fire', '\uD83D\uDD25', 'Fire'],
    ['clap', '\uD83D\uDC4F', 'Applause'],
    ['wow', '\uD83D\uDE2E', 'Wow'],
    ['love', '\u2764\uFE0F', 'Love'],
    ['haha', '\uD83D\uDE02', 'Haha'],
    ['like', '\uD83D\uDC4D', 'Like']
  ]
};
// For tests: ?broker=ws://localhost:9001/mqtt (comma-separated) replaces the list above;
// ?game=time:0,min:1000 replaces numbers of `game` on that page (a short game for a test).
(function (c) {
  try {
    var P = new URLSearchParams(location.search), b = P.get('broker'), g = P.get('game');
    if (b) c.brokers = b.split(',').filter(function (u) { return /^wss?:\/\//.test(u); });
    if (g) g.split(',').forEach(function (kv) { var m = /^(time|cal|per|min|cap):(\d+(?:\.\d+)?)$/.exec(kv); if (m) c.game[m[1]] = +m[2]; });
  } catch (e) {}
  c.base = c.topic + '/' + c.room;
})(window.TAS3D_CHECKIN);
// A new version of the site was published: fn(newBuild). TAS3D_BUILD is put into each page by tools/build_checkin.py.
(function () {
  // quick (the screen and the host panel: 5000): every `quick` ms the tiny file build.txt next to the pages is asked for
  // the build id, so those two take a new version within seconds and nobody has to press anything. The guests' phones do
  // not do it: hundreds of them asking every 5 s would be too many requests.
  window.TasUpdate = function (fn, first, quick) {
    var mine = window.TAS3D_BUILD;
    if (!mine || location.protocol === 'file:') return;
    if (quick) setInterval(function () {
      fetch(new URL('../build.txt', location.href.split(/[?#]/)[0]).href + '?u=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
        t = (t || '').trim();
        if (!/^[a-z0-9]{6,20}$/.test(t) || t === mine) return;
        // this page has just loaded itself again for that build and is still not it (the page is not out yet): not at once again
        var m = null; try { m = /^([a-z0-9]+)\|(\d+)$/.exec(sessionStorage.getItem('tas3d-upd') || ''); } catch (e) {}
        if (m && m[1] === t && Date.now() - +m[2] < 60000) return;
        fn(t);
      }).catch(function () {});
    }, quick);
    function check() {
      fetch(location.pathname + '?u=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (h) {
        var m = /TAS3D_BUILD\s*=\s*'([a-z0-9]+)'/.exec(h);
        if (m && m[1] !== mine) fn(m[1]);
      }).catch(function () {});
    }
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
    setInterval(check, 120000);
    setTimeout(check, first || 20000);
    return check;
  };
  // open the new version: a new address, so no cached copy of the old page is used
  window.TasUpdate.reload = function (build) {
    try { sessionStorage.setItem('tas3d-upd', build + '|' + Date.now()); } catch (e) {}
    try { var u = new URL(location.href); u.searchParams.set('v', build); location.replace(u.toString()); } catch (e) { location.reload(); }
  };
})();
