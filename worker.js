export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/data') {
      if (request.method === 'GET')  return handleDataGet(request, env);
      if (request.method === 'POST') return handleDataPost(request, env);
    }

    if (url.pathname === '/api/hiscores' && request.method === 'GET') {
      return handleHiscores(request);
    }

    if (url.pathname === '/api/gim-rank' && request.method === 'GET') {
      return handleGimRank(request);
    }

    if (url.pathname === '/api/discord/group-pick' && request.method === 'POST') {
      return handleGroupPickAnnounce(request, env);
    }

    if (url.pathname === '/api/boss-race' && request.method === 'GET') {
      return handleBossRace(request, env);
    }

    if (url.pathname === '/api/sotw' && request.method === 'GET') {
      return handleSotw(request, env);
    }

    if (url.pathname === '/api/sotw/clear' && request.method === 'POST') {
      return handleSotwClear(request, env);
    }

    if (url.pathname === '/api/sotw/pick' && request.method === 'POST') {
      return handleSotwPick(request, env);
    }

    if (url.pathname === '/api/sotw/pet' && request.method === 'POST') {
      return handleSotwPet(request, env);
    }

    if (url.pathname === '/api/discord/sotw-pick' && request.method === 'POST') {
      return handleSotwAnnounce(request, env);
    }

    if (url.pathname === '/api/snakes' && request.method === 'GET') {
      return handleSnakes(request, env);
    }

    if (url.pathname === '/api/snakes/roll' && request.method === 'POST') {
      return handleSnakesRoll(request, env);
    }

    if (url.pathname === '/api/snakes/auth' && request.method === 'POST') {
      return handleSnakesAuth(request, env);
    }

    if (url.pathname === '/api/snakes/reset' && request.method === 'POST') {
      return handleSnakesReset(request, env);
    }

    if (url.pathname === '/api/snakes/pick' && request.method === 'POST') {
      return handleSnakesPick(request, env);
    }

    if (url.pathname === '/api/snakes/claim' && request.method === 'POST') {
      return handleSnakesClaim(request, env);
    }

    if (url.pathname === '/api/dink' && request.method === 'POST') {
      return handleDinkWebhook(request, env);
    }

    // everything else falls through to the static site (index.html, etc.)
    return env.ASSETS.fetch(request);
  },

  // every 15 minutes (wrangler.jsonc), to keep the boss race going
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runBossRaceCron(env));
  }
};

/* ---------------- KV-backed key/value storage ---------------- */

async function handleDataGet(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key');

  if (!key) {
    return json({ error: 'missing key' }, 400);
  }
  if (!env.CLAN_KV) {
    return json({ error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }

  const value = await env.CLAN_KV.get(key);
  return new Response(value ?? 'null', {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

async function handleDataPost(request, env) {
  const url = new URL(request.url);
  const key = url.searchParams.get('key');

  if (!key) {
    return json({ error: 'missing key' }, 400);
  }
  if (!env.CLAN_KV) {
    return json({ error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }

  // the Discord announce bookkeeping, the race standings and the Snakes &
  // Ladders game are the worker's alone, so the page can't re-ping everyone,
  // fake kills or pick its own dice rolls
  if (key === GROUP_PICK_SENT_KEY || key === BOSS_RACE_KEY || key === RACE_RESULTS_SENT_KEY || key.startsWith(SNAKES_KEY_PREFIX)
      || key === SOTW_PICKS_KEY || key === SOTW_RACE_KEY || key === SOTW_RESULTS_SENT_KEY || key === SOTW_SENT_KEY || key === SOTW_PETS_KEY) {
    return json({ error: 'read-only key' }, 403);
  }

  const body = await request.text();

  if (key === 'gimrank-data') {
    await notifyRankChange(body, env);
  }

  await env.CLAN_KV.put(key, body);
  return json({ ok: true });
}

/* ---------------- Discord "rank update" announcements ----------------
   Fires whenever the saved GIM rank actually changes — whether from the
   "refresh" button's auto-sync or a manual rank entry, since both save
   through this same gimrank-data key. Uses its own DISCORD_HIGHSCORES_WEBHOOK
   secret. */

async function notifyRankChange(newBodyText, env) {
  if (!env.DISCORD_HIGHSCORES_WEBHOOK) {
    console.log('rank notify: skipped — DISCORD_HIGHSCORES_WEBHOOK secret not set');
    return;
  }

  try {
    const oldRaw = await env.CLAN_KV.get('gimrank-data');
    if (oldRaw === null) {
      console.log('rank notify: skipped — first-ever write to gimrank-data, nothing to diff against');
      return;
    }

    const oldData = JSON.parse(oldRaw);
    const newData = JSON.parse(newBodyText || '{}');
    const oldRank = oldData.gimRank;
    const newRank = newData.gimRank;

    if (typeof oldRank !== 'number') {
      console.log('rank notify: skipped — no previous numeric rank to compare against yet');
      return;
    }
    if (typeof newRank !== 'number' || newRank === oldRank) {
      console.log('rank notify: skipped — rank unchanged');
      return;
    }

    const diff = oldRank - newRank; // positive = improved (lower rank number is better)
    const emoji = diff > 0 ? ':chart_with_upwards_trend:' : ':chart_with_downwards_trend:';
    const verb = diff > 0 ? 'climbed' : 'dropped';
    const places = Math.abs(diff);
    const content = emoji + ' **Group rank update:** #' + oldRank.toLocaleString() + ' → #' + newRank.toLocaleString() +
      ' (' + verb + ' ' + places.toLocaleString() + ' place' + (places === 1 ? '' : 's') + ')';

    const res = await fetch(env.DISCORD_HIGHSCORES_WEBHOOK, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content })
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error('rank notify: post failed — ' + res.status + ' ' + text);
    } else {
      console.log('rank notify: posted ok');
    }
  } catch (e) {
    console.error('rank notify: failed — ' + e.message);
  }
}

/* ---------------- Discord "group boss" announcements ----------------
   The Weekly Content page's Group Bossing wheel has a "Send to Discord"
   button. The message is built here from the pick saved in content-data
   rather than from anything the page sends, since it pings @everyone, and
   each week's pick can only be announced once (with a cooldown between
   posts) so the button can't be used to spam the channel. Uses its own
   DISCORD_GROUP_WEBHOOK secret. */

const GROUP_PICK_SENT_KEY = 'discord-group-sent';
const GROUP_PICK_COOLDOWN_MS = 60 * 1000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function memberName(p) {
  return String(p.rsn || '').replace(/^GIM\s*/i, '').trim();
}
// "26 Oct – 1 Nov" for the week starting on that Monday
function weekRangeLabel(week) {
  const [y, m, d] = week.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, d)), end = new Date(Date.UTC(y, m - 1, d + 6));
  return start.getUTCDate() + ' ' + MONTHS[start.getUTCMonth()] + ' – ' + end.getUTCDate() + ' ' + MONTHS[end.getUTCMonth()];
}
function wikiIconUrl(file) {
  return file ? 'https://oldschool.runescape.wiki/images/' + encodeURIComponent(file.replace(/ /g, '_')) + '.png' : null;
}

async function handleGroupPickAnnounce(request, env) {
  if (!env.DISCORD_GROUP_WEBHOOK) {
    return json({ ok: false, error: 'The Discord webhook isn\'t set up on the server yet.' }, 500);
  }
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }

  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const week = String(body.week || '');
  // weeks are keyed by their Monday (in the clicker's local time), so allow
  // a little slack either side of now for timezones
  const weekStart = /^\d{4}-\d{2}-\d{2}$/.test(week) ? Date.parse(week + 'T00:00:00Z') : NaN;
  if (isNaN(weekStart) || Math.abs(Date.now() - (weekStart + 3.5 * 86400000)) > 5 * 86400000) {
    return json({ ok: false, error: 'That isn\'t this week.' }, 400);
  }

  const content = (await env.CLAN_KV.get('content-data', { type: 'json' })) || {};
  const pick = content.content && content.content.weeks && content.content.weeks[week] && content.content.weeks[week].group;
  if (!pick || !pick.name) {
    return json({ ok: false, error: 'No group boss has been picked for this week yet.' }, 400);
  }

  const sent = (await env.CLAN_KV.get(GROUP_PICK_SENT_KEY, { type: 'json' })) || {};
  if (sent.week === week && sent.entryId === pick.entryId) {
    return json({ ok: false, already: true, error: 'This pick has already been sent to Discord.', sent });
  }
  if (sent.ts && Date.now() - sent.ts < GROUP_PICK_COOLDOWN_MS) {
    return json({ ok: false, error: 'Something was just sent. Give it a minute before sending again.' }, 429);
  }

  // who's ready comes from the page (it has the levels), but only as player
  // ids, which are turned into names from the saved roster
  const roster = ((await env.CLAN_KV.get('players-data', { type: 'json' })) || {}).players || [];
  const readyIds = Array.isArray(body.ready) ? body.ready.map(String) : [];
  const ready = roster.filter(p => readyIds.includes(p.id) && memberName(p)).map(memberName);
  // solo bosses don't send a team size
  const team = Math.min(5, Math.max(0, parseInt(body.team, 10) || 0));

  const weekLabel = weekRangeLabel(week);
  const icon = wikiIconUrl(pick.icon);
  const site = new URL(request.url).origin;

  const fields = [];
  if (ready.length) fields.push({ name: 'Ready for it', value: ready.join(', '), inline: true });
  if (team > 1) fields.push({ name: 'Best with', value: team + '+', inline: true });

  const payload = {
    content: '@everyone :game_die: **The Wheel Has Decided!!**',
    allowed_mentions: { parse: ['everyone'] },
    embeds: [{
      title: pick.name,
      url: site,
      description: 'This week\'s boss is **' + pick.name + '**! Most kills by Sunday night wins :trophy:',
      color: 0x8a4fc9,
      thumbnail: icon ? { url: icon } : undefined,
      fields,
      footer: { text: 'Lost Boys Clan · Week of ' + weekLabel }
    }]
  };

  const res = await fetch(env.DISCORD_GROUP_WEBHOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error('group pick announce: post failed — ' + res.status + ' ' + text);
    return json({ ok: false, error: 'Discord didn\'t accept the message (status ' + res.status + ').' }, 502);
  }

  const record = { week, entryId: pick.entryId, name: pick.name, ts: Date.now() };
  await env.CLAN_KV.put(GROUP_PICK_SENT_KEY, JSON.stringify(record));
  return json({ ok: true, sent: record });
}

/* ---------------- Boss of the Week kill race ----------------
   When a boss is picked, everyone's KC for it is snapshotted from the
   hiscores, and the race is how far each member has got past that. Kept in
   KV boss-race (only the worker writes it) as
   {weeks:{<monday>:{entries:{<entryId>:{name, icon, hs, start, base, now, ts}}}}}
   so switching the pick away and back again carries on that boss's race
   instead of restarting it. The page asks for a check while it's open, and
   a cron every 15 minutes keeps it going when nobody's looking (and gets
   the last kills of the week in). KV is only written when a KC moves. */

const BOSS_RACE_KEY = 'boss-race';
const WEEK_MS = 7 * 86400000;
// kills logged this soon after Sunday midnight still count, so the last
// cron run of the week can catch them
const RACE_GRACE_MS = 20 * 60 * 1000;
const RACE_KEEP_WEEKS = 52;
// {week, entryId, at}: the last hiscores check, so a burst of page loads
// shares one rather than each hitting the hiscores five times
let lastRaceCheck = null;

function mondayOf(ts) {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// summed KC across the named hiscores entries; null if the lookup failed
async function fetchBossKc(rsn, hs) {
  const res = await fetch('https://secure.runescape.com/m=hiscore_oldschool/index_lite.json?player=' + encodeURIComponent(rsn));
  if (!res.ok) return null;
  const data = await res.json();
  const wanted = hs.map(n => String(n).toLowerCase());
  const hits = (data.activities || []).filter(a => wanted.includes(String(a.name).toLowerCase()));
  // unranked shows as -1
  return { kc: hits.reduce((sum, a) => sum + Math.max(0, a.score || 0), 0), matched: hits.length };
}

// resolves with the race data and when the hiscores were last checked
async function updateBossRace(env, week, now, shareRecent) {
  const race = (await env.CLAN_KV.get(BOSS_RACE_KEY, { type: 'json' })) || { weeks: {} };
  const start = Date.parse(week + 'T00:00:00Z');
  const end = start + WEEK_MS;
  // a day's slack before the start for timezones ahead of UTC; after the
  // grace period the week's standings are final
  if (now < start - 86400000 || now > end + RACE_GRACE_MS) return { race, checked: null };

  const content = (await env.CLAN_KV.get('content-data', { type: 'json' })) || {};
  const pick = content.content && content.content.weeks && content.content.weeks[week] && content.content.weeks[week].group;
  // picks from before the race existed have no hiscores names, and don't get one
  if (!pick || !pick.entryId || !Array.isArray(pick.hs) || !pick.hs.length) return { race, checked: null };

  race.weeks = race.weeks || {};
  const wk = race.weeks[week] || { entries: {} };
  wk.entries = wk.entries || {};
  let rec = wk.entries[pick.entryId];
  if (!rec && now > end) return { race, checked: null }; // too late to start one
  const recent = lastRaceCheck;
  if (rec && shareRecent && recent && recent.week === week && recent.entryId === pick.entryId && now - recent.at < 30 * 1000) {
    return { race, checked: recent.at };
  }
  let changed = false;
  if (!rec) {
    rec = { name: String(pick.name), icon: String(pick.icon || ''), hs: pick.hs.map(String), start: now, base: {}, now: {}, ts: now };
    changed = true;
  }

  const roster = ((await env.CLAN_KV.get('players-data', { type: 'json' })) || {}).players || [];
  const members = roster.filter(p => p && p.id && String(p.rsn || '').trim());
  lastRaceCheck = { week, entryId: pick.entryId, at: now };
  const results = await Promise.all(members.map(p => fetchBossKc(String(p.rsn).trim(), rec.hs).catch(() => null)));
  let anyMatched = false, anyLookedUp = false;
  members.forEach((p, i) => {
    const r = results[i];
    if (!r) return; // lookup failed, keep what we had
    anyLookedUp = true;
    if (r.matched) anyMatched = true;
    if (rec.base[p.id] == null) { rec.base[p.id] = r.kc; rec.now[p.id] = r.kc; changed = true; }
    else if (rec.now[p.id] !== r.kc) { rec.now[p.id] = r.kc; changed = true; }
  });
  // none of the names are on the hiscores, so it can never count anything
  const unmatched = anyLookedUp && !anyMatched;
  if (!!rec.unmatched !== unmatched) {
    if (unmatched) rec.unmatched = true; else delete rec.unmatched;
    changed = true;
  }

  if (changed) {
    rec.ts = now;
    wk.entries[pick.entryId] = rec;
    race.weeks[week] = wk;
    Object.keys(race.weeks).sort().slice(0, -RACE_KEEP_WEEKS).forEach(k => { delete race.weeks[k]; });
    await env.CLAN_KV.put(BOSS_RACE_KEY, JSON.stringify(race));
  }
  return { race, checked: now };
}

async function handleBossRace(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const week = new URL(request.url).searchParams.get('week') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || isNaN(Date.parse(week + 'T00:00:00Z'))) {
    return json({ ok: false, error: 'Bad week.' }, 400);
  }
  try {
    const { race, checked } = await updateBossRace(env, week, Date.now(), true);
    return json({ ok: true, race, checked });
  } catch (e) {
    console.error('boss race: update failed — ' + (e && e.stack || e));
    return json({ ok: false, error: 'Couldn\'t check the hiscores.' }, 502);
  }
}

async function runBossRaceCron(env) {
  if (!env.CLAN_KV) return;
  const now = Date.now();
  // this week, plus last week while its grace period is still running
  const weeks = new Set([mondayOf(now), mondayOf(now - RACE_GRACE_MS)]);
  for (const week of weeks) {
    try { await updateBossRace(env, week, now); }
    catch (e) { console.error('boss race cron: ' + week + ' failed — ' + (e && e.stack || e)); }
  }
  try { await announceRaceResults(env, now); }
  catch (e) { console.error('boss race results: failed — ' + (e && e.stack || e)); }
  try { await runSotwCron(env, now); }
  catch (e) { console.error('skill of the week cron: failed — ' + (e && e.stack || e)); }
}

/* ---------------- Boss of the Week results to Discord ----------------
   Once a week's race is final, the cron posts the standings to the group
   channel on Monday morning (09:00 UTC, so 9 or 10am UK time). No
   @everyone ping, since the pick announcement already does that.
   discord-race-results records the last week posted, so it only goes out
   once; if Discord is down it tries again on the next run, for up to two
   days. */
const RACE_RESULTS_SENT_KEY = 'discord-race-results';
const RACE_RESULTS_DELAY_MS = 9 * 3600 * 1000;
const RACE_RESULTS_WINDOW_MS = 2 * 86400000;
const SITE_URL = 'https://lost-boys-clan.benhankyu.workers.dev';

async function announceRaceResults(env, now) {
  if (!env.DISCORD_GROUP_WEBHOOK) return;
  const week = mondayOf(now - WEEK_MS);
  const end = Date.parse(week + 'T00:00:00Z') + WEEK_MS;
  if (now < end + RACE_RESULTS_DELAY_MS || now > end + RACE_RESULTS_DELAY_MS + RACE_RESULTS_WINDOW_MS) return;

  const sent = (await env.CLAN_KV.get(RACE_RESULTS_SENT_KEY, { type: 'json' })) || {};
  if (sent.week === week) return;

  const content = (await env.CLAN_KV.get('content-data', { type: 'json' })) || {};
  const pick = content.content && content.content.weeks && content.content.weeks[week] && content.content.weeks[week].group;
  const race = (await env.CLAN_KV.get(BOSS_RACE_KEY, { type: 'json' })) || {};
  const rec = pick && race.weeks && race.weeks[week] && race.weeks[week].entries && race.weeks[week].entries[pick.entryId];
  if (!rec || rec.unmatched) return; // no race that week

  const roster = ((await env.CLAN_KV.get('players-data', { type: 'json' })) || {}).players || [];
  const standings = roster
    .filter(p => p && p.id && memberName(p) && rec.base && rec.base[p.id] != null)
    .map(p => {
      const kc = rec.now && rec.now[p.id] != null ? rec.now[p.id] : rec.base[p.id];
      return { name: memberName(p), kills: Math.max(0, kc - rec.base[p.id]) };
    })
    .sort((a, b) => b.kills - a.kills);
  if (!standings.length) return;

  const top = standings[0].kills;
  const winners = top > 0 ? standings.filter(s => s.kills === top).map(s => s.name) : [];
  const medals = [':first_place:', ':second_place:', ':third_place:'];
  let place = 0;
  const lines = standings.map((s, i) => {
    if (i > 0 && s.kills < standings[i - 1].kills) place = i; // ties share a place
    const badge = s.kills > 0 && place < 3 ? medals[place] : '`' + (place + 1) + '.`';
    return badge + ' **' + s.name + '** — ' + s.kills.toLocaleString('en-GB') + ' kill' + (s.kills === 1 ? '' : 's');
  });
  const joint = list => list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];

  const payload = {
    embeds: [{
      title: winners.length > 1 ? ':trophy: Joint winners: ' + joint(winners) + '!'
        : winners.length ? ':trophy: ' + winners[0] + ' wins Boss of the Week!'
        : 'Boss of the Week: no kills this time',
      url: SITE_URL,
      description: (winners.length
        ? 'Most **' + rec.name + '** kills last week, with **' + top.toLocaleString('en-GB') + '**.'
        : 'Nobody got a **' + rec.name + '** kill last week.') + '\n\n' + lines.join('\n'),
      color: 0xffb83f,
      thumbnail: rec.icon ? { url: wikiIconUrl(rec.icon) } : undefined,
      footer: { text: 'Lost Boys Clan · Week of ' + weekRangeLabel(week) + ' · Spin for this week\'s boss on the site' }
    }]
  };

  const res = await fetch(env.DISCORD_GROUP_WEBHOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error('boss race results: post failed — ' + res.status + ' ' + text);
    return;
  }
  await env.CLAN_KV.put(RACE_RESULTS_SENT_KEY, JSON.stringify({ week, ts: now }));
}

/* ---------------- Skill of the Week ----------------
   One skill a week for the whole team. Picking it snapshots everyone's XP
   in that skill from the hiscores, and every bit of XP gained from then until
   Sunday night (UTC) counts. Points for the all-time leaderboard: 5 for the
   most XP, 3 for second, 2 for third, 1 for anyone else who took part, but
   only gains of 100k XP or more score at all. Tied members share a place.
   Getting the skill's pet that round is +2 on top (claimed on trust, like
   the snakes board's drops), whatever the XP.
   sotw-picks  {weeks:{<monday>:{skill, ts}}}
   sotw-race   {weeks:{<monday>:{entries:{<skill>:{start, base:{pid:xp}, now:{pid:xp}, ts}}}}}
   sotw-pets   {weeks:{<monday>:{<skill>:{<pid>:{ts}}}}}
   Both are the worker's alone (the page can't write them), and they're
   separate keys so the cron writing XP can never undo a change of skill.
   Like the boss race, switching skill and back carries on that skill's
   race, and KV is only written when someone's XP moves. */

const SOTW_PICKS_KEY = 'sotw-picks';
const SOTW_RACE_KEY = 'sotw-race';
const SOTW_RESULTS_SENT_KEY = 'discord-sotw-results';
const SOTW_SENT_KEY = 'discord-sotw-sent'; // {week, skill, ts}: the last skill announced
const SOTW_MIN_XP = 100000;
const SOTW_PLACE_POINTS = [5, 3, 2]; // anyone else over the minimum gets 1
// the pet bonus counts from the first round (14 Dec) on (every round
// scores 5 / 3 / 2 / 1). Keep in step with index.html.
const SOTW_PETS_FROM = '2026-12-14';
function sotwRules(week) {
  return { places: SOTW_PLACE_POINTS, pets: !(week < SOTW_PETS_FROM) };
}
const SOTW_PETS_KEY = 'sotw-pets';
const SOTW_PET_POINTS = 2;
// the skills with a pet, and the pets that count for each (the skilling pet
// first, then pets from that skill's minigames and activities).
// Keep in step with SOTW_PETS in index.html.
const SOTW_PETS = {
  Woodcutting: ['Beaver'],
  Fishing: ['Heron', 'Tiny tempor'],
  Mining: ['Rock golem', 'Smolcano'],
  Agility: ['Giant Squirrel'],
  Thieving: ['Rocky'],
  Farming: ['Tangleroot'],
  Runecraft: ['Rift guardian', 'Abyssal protector'],
  Hunter: ['Baby chinchompa', 'Herbi', 'Quetzin'],
  Firemaking: ['Phoenix'],
  Sailing: ['Soup']
};
const SOTW_SKILLS = ['Attack', 'Defence', 'Strength', 'Hitpoints', 'Ranged', 'Prayer', 'Magic', 'Cooking', 'Woodcutting',
  'Fletching', 'Fishing', 'Firemaking', 'Crafting', 'Smithing', 'Mining', 'Herblore', 'Agility', 'Thieving', 'Slayer',
  'Farming', 'Runecraft', 'Hunter', 'Construction', 'Sailing'];
let lastSotwCheck = null; // {week, skill, at}
// rounds that run longer than a week, keyed by their first Monday: the first
// one runs from mid-December to Sunday 27 December, then weekly rounds
// start in the new year.
// Keep in step with SOTW_LONG_ROUNDS in index.html.
const SOTW_LONG_ROUNDS = { '2026-12-14': 14 };
// rounds ended early, by hand: their end time. The rest of that time until
// the next Monday already belongs to the next round, so its skill can be
// picked straight away (the race itself still starts on the Monday), and
// the results go out on the next cron instead of Monday morning.
// Keep in step with SOTW_EARLY_END in index.html.
const SOTW_EARLY_END = { '2026-12-14': Date.parse('2026-12-27T19:16:00Z') };

// a round is keyed by its first Monday (UTC); most last 7 days
function sotwPlannedEnd(week) {
  return Date.parse(week + 'T00:00:00Z') + (SOTW_LONG_ROUNDS[week] || 7) * 86400000;
}
function sotwRoundEnd(week) {
  return SOTW_EARLY_END[week] || sotwPlannedEnd(week);
}
function sotwRoundOf(ts) {
  for (const k of Object.keys(SOTW_EARLY_END)) {
    if (ts >= SOTW_EARLY_END[k] && ts < sotwPlannedEnd(k)) return new Date(sotwPlannedEnd(k)).toISOString().slice(0, 10);
  }
  for (const k of Object.keys(SOTW_LONG_ROUNDS)) {
    if (ts >= Date.parse(k + 'T00:00:00Z') && ts < sotwRoundEnd(k)) return k;
  }
  return mondayOf(ts);
}
// an early end is exact: no grace period for late hiscores updates
function sotwGrace(week) {
  return SOTW_EARLY_END[week] ? 0 : RACE_GRACE_MS;
}
function sotwRoundLabel(week) {
  const start = new Date(week + 'T00:00:00Z'), end = new Date(sotwRoundEnd(week) - 1);
  return start.getUTCDate() + ' ' + MONTHS[start.getUTCMonth()] + ' – ' + end.getUTCDate() + ' ' + MONTHS[end.getUTCMonth()];
}

// {xp} (null when unranked in the skill), or null if the lookup failed.
// The hiscores throw the odd 502, so a failed lookup gets two more tries
// rather than leaving someone without a starting XP until the next check.
async function fetchSkillXp(rsn, skill) {
  let res;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 600 * attempt));
    res = await fetch('https://secure.runescape.com/m=hiscore_oldschool/index_lite.json?player=' + encodeURIComponent(rsn)).catch(() => null);
    if (res && (res.ok || res.status === 404)) break;
  }
  if (!res) return null;
  if (res.status === 404) return { xp: null };
  if (!res.ok) return null;
  const data = await res.json();
  const s = (data.skills || []).find(x => String(x.name).toLowerCase() === skill.toLowerCase());
  return { xp: s && s.xp >= 0 ? s.xp : null };
}

async function sotwRoster(env) {
  const roster = ((await env.CLAN_KV.get('players-data', { type: 'json' })) || {}).players || [];
  return roster.filter(p => p && p.id && String(p.rsn || '').trim());
}

async function updateSotw(env, week, now, shareRecent) {
  const race = (await env.CLAN_KV.get(SOTW_RACE_KEY, { type: 'json' })) || { weeks: {} };
  race.weeks = race.weeks || {};
  const start = Date.parse(week + 'T00:00:00Z');
  const end = sotwRoundEnd(week);
  if (now < start || now > end + sotwGrace(week)) return { race, checked: null };

  const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {};
  const pick = picks.weeks && picks.weeks[week];
  if (!pick || !SOTW_SKILLS.includes(pick.skill)) return { race, checked: null };

  const wk = race.weeks[week] || { entries: {} };
  wk.entries = wk.entries || {};
  let rec = wk.entries[pick.skill];
  if (!rec && now > end) return { race, checked: null }; // too late to start one
  const recent = lastSotwCheck;
  if (rec && shareRecent && recent && recent.week === week && recent.skill === pick.skill && now - recent.at < 30 * 1000) {
    return { race, checked: recent.at };
  }
  let changed = false;
  if (!rec) {
    rec = { start: now, base: {}, now: {}, ts: now };
    changed = true;
  }

  const members = await sotwRoster(env);
  lastSotwCheck = { week, skill: pick.skill, at: now };
  const results = await Promise.all(members.map(p => fetchSkillXp(String(p.rsn).trim(), pick.skill).catch(() => null)));
  members.forEach((p, i) => {
    const r = results[i];
    // lookup failed, or not ranked in the skill yet: no starting XP until
    // they are, otherwise their whole total would count as gained
    if (!r || r.xp == null) return;
    if (rec.base[p.id] == null) { rec.base[p.id] = r.xp; rec.now[p.id] = r.xp; changed = true; }
    else if (rec.now[p.id] !== r.xp) { rec.now[p.id] = r.xp; changed = true; }
  });

  if (changed) {
    rec.ts = now;
    wk.entries[pick.skill] = rec;
    race.weeks[week] = wk;
    Object.keys(race.weeks).sort().slice(0, -RACE_KEEP_WEEKS).forEach(k => { delete race.weeks[k]; });
    await env.CLAN_KV.put(SOTW_RACE_KEY, JSON.stringify(race));
  }
  return { race, checked: now };
}

// this week, plus last week while its grace period is still running
function sotwLiveWeeks(now) {
  return [...new Set([sotwRoundOf(now - RACE_GRACE_MS), sotwRoundOf(now)])];
}

// members with a starting XP (or a pet), most gained first, with the points
// they've earned. pets is that round's {pid:{ts}} for its skill.
function sotwStandings(rec, members, pets, week) {
  const rules = sotwRules(week);
  pets = rules.pets ? (pets || {}) : {};
  const hasBase = p => rec && rec.base && rec.base[p.id] != null;
  const rows = members
    .filter(p => hasBase(p) || pets[p.id])
    .map(p => {
      if (!hasBase(p)) return { p, gain: 0 };
      const xp = rec.now && rec.now[p.id] != null ? rec.now[p.id] : rec.base[p.id];
      return { p, gain: Math.max(0, xp - rec.base[p.id]) };
    })
    .sort((a, b) => b.gain - a.gain);
  let place = 0;
  rows.forEach((r, i) => {
    if (i > 0 && r.gain < rows[i - 1].gain) place = i; // ties share a place
    r.place = place;
    r.xpPoints = r.gain >= SOTW_MIN_XP ? (rules.places[place] || 1) : 0;
    r.pet = !!pets[r.p.id];
    r.points = r.xpPoints + (r.pet ? SOTW_PET_POINTS : 0);
  });
  return rows;
}
function sotwPetsFor(petsData, week, skill) {
  return (petsData && petsData.weeks && petsData.weeks[week] && petsData.weeks[week][skill]) || {};
}

async function handleSotw(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const now = Date.now();
  try {
    let race = null, checked = null;
    for (const week of sotwLiveWeeks(now)) {
      const r = await updateSotw(env, week, now, true);
      race = r.race;
      if (week === sotwRoundOf(now)) checked = r.checked;
    }
    const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || { weeks: {} };
    const pets = (await env.CLAN_KV.get(SOTW_PETS_KEY, { type: 'json' })) || { weeks: {} };
    return json({ ok: true, week: sotwRoundOf(now), weekEnd: sotwRoundEnd(sotwRoundOf(now)), picks, race, pets, checked, now });
  } catch (e) {
    console.error('skill of the week: update failed — ' + (e && e.stack || e));
    return json({ ok: false, error: 'Couldn\'t check the hiscores.' }, 502);
  }
}

/* The page's ✕ on this week's skill: takes the pick away so the week is
   back to "no skill yet". Its race record is kept, so picking the same skill
   again carries on. Once someone has XP on the board it needs a second click. */
async function handleSotwClear(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const now = Date.now();
  const week = sotwRoundOf(now);
  const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {};
  picks.weeks = picks.weeks || {};
  const current = picks.weeks[week];
  const race = (await env.CLAN_KV.get(SOTW_RACE_KEY, { type: 'json' })) || { weeks: {} };
  if (current) {
    const rec = race.weeks && race.weeks[week] && race.weeks[week].entries && race.weeks[week].entries[current.skill];
    if (!body.force && sotwStandings(rec, await sotwRoster(env)).some(r => r.gain > 0)) {
      return json({ ok: false, confirm: true, error: 'The team has already gained ' + current.skill + ' XP this week.' });
    }
    delete picks.weeks[week];
    await env.CLAN_KV.put(SOTW_PICKS_KEY, JSON.stringify(picks));
  }
  return json({ ok: true, week, weekEnd: sotwRoundEnd(week), picks, race, checked: null, now });
}

async function handleSotwPick(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const skill = SOTW_SKILLS.find(s => s === body.skill);
  if (!skill) return json({ ok: false, error: 'That isn\'t a skill.' }, 400);

  const now = Date.now();
  const week = sotwRoundOf(now);
  const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {};
  picks.weeks = picks.weeks || {};
  const current = picks.weeks[week];
  if (!current || current.skill !== skill) {
    // once someone has XP on the board, switching needs a second click
    if (current && !body.force) {
      const race = (await env.CLAN_KV.get(SOTW_RACE_KEY, { type: 'json' })) || {};
      const rec = race.weeks && race.weeks[week] && race.weeks[week].entries && race.weeks[week].entries[current.skill];
      if (sotwStandings(rec, await sotwRoster(env)).some(r => r.gain > 0)) {
        return json({ ok: false, confirm: true, error: 'The team has already gained ' + current.skill + ' XP this week.' });
      }
    }
    picks.weeks[week] = { skill, ts: now };
    Object.keys(picks.weeks).sort().slice(0, -RACE_KEEP_WEEKS).forEach(k => { delete picks.weeks[k]; });
    await env.CLAN_KV.put(SOTW_PICKS_KEY, JSON.stringify(picks));
  }
  try {
    const { race, checked } = await updateSotw(env, week, now, false);
    return json({ ok: true, week, weekEnd: sotwRoundEnd(week), picks, race, checked, now });
  } catch (e) {
    console.error('skill of the week: snapshot failed — ' + (e && e.stack || e));
    return json({ ok: true, week, weekEnd: sotwRoundEnd(week), picks, race: null, checked: null, now });
  }
}

/* "I got the pet!" on the page: +2 for getting this round's skill's pet.
   On trust (like the snakes board's drops), once per member per round, and
   it can be taken back if it was a mis-click. Only while the round is on,
   plus the grace period. */
async function handleSotwPet(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const now = Date.now();
  // the round still taking claims: this one, or last one during its grace period
  const week = body.week && sotwLiveWeeks(now).includes(body.week) ? body.week : sotwRoundOf(now);
  if (now > sotwRoundEnd(week) + sotwGrace(week)) return json({ ok: false, error: 'That round is over.' }, 400);
  if (now < Date.parse(week + 'T00:00:00Z')) return json({ ok: false, error: 'This round hasn\'t started yet.' }, 400);
  const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {};
  const pick = picks.weeks && picks.weeks[week];
  if (!pick) return json({ ok: false, error: 'No skill has been picked yet.' }, 400);
  if (!sotwRules(week).pets) return json({ ok: false, error: 'The pet bonus starts next round.' }, 400);
  if (!SOTW_PETS[pick.skill]) return json({ ok: false, error: pick.skill + ' doesn\'t have a pet.' }, 400);
  const members = await sotwRoster(env);
  const member = members.find(p => p.id === body.pid);
  if (!member) return json({ ok: false, error: 'Pick who got the pet.' }, 400);

  const pets = (await env.CLAN_KV.get(SOTW_PETS_KEY, { type: 'json' })) || {};
  pets.weeks = pets.weeks || {};
  const wk = pets.weeks[week] = pets.weeks[week] || {};
  const list = wk[pick.skill] = wk[pick.skill] || {};
  if (body.undo) delete list[member.id];
  else if (!list[member.id]) list[member.id] = { ts: now };
  Object.keys(pets.weeks).sort().slice(0, -RACE_KEEP_WEEKS).forEach(k => { delete pets.weeks[k]; });
  await env.CLAN_KV.put(SOTW_PETS_KEY, JSON.stringify(pets));
  return json({ ok: true, pets });
}

/* "Send to Discord" on the page: announces this week's skill with an
   @everyone, like the boss wheel's. Each skill goes out once a week (a
   change of skill can be announced too), with a minute's cooldown. */
async function handleSotwAnnounce(request, env) {
  const webhook = env.DISCORD_SOTW_WEBHOOK || env.DISCORD_GROUP_WEBHOOK;
  if (!webhook) return json({ ok: false, error: 'The Discord webhook isn\'t set up on the server yet.' }, 500);
  if (!env.CLAN_KV) return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);

  const now = Date.now();
  const week = sotwRoundOf(now);
  const picks = (await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {};
  const pick = picks.weeks && picks.weeks[week];
  if (!pick) return json({ ok: false, error: 'No skill has been picked for this week yet.' }, 400);
  const long = SOTW_LONG_ROUNDS[week];

  const sent = (await env.CLAN_KV.get(SOTW_SENT_KEY, { type: 'json' })) || {};
  if (sent.week === week && sent.skill === pick.skill) {
    return json({ ok: false, already: true, error: pick.skill + ' has already been sent to Discord.', sent });
  }
  if (sent.ts && now - sent.ts < GROUP_PICK_COOLDOWN_MS) {
    return json({ ok: false, error: 'Something was just sent. Give it a minute before sending again.' }, 429);
  }

  const changed = sent.week === week;
  const payload = {
    content: '@everyone :bar_chart: **' + (changed ? 'Change of skill!' : 'Skill of the Week!') + '**',
    allowed_mentions: { parse: ['everyone'] },
    embeds: [{
      title: pick.skill,
      url: SITE_URL,
      description: (long ? 'This is a **' + long / 7 + '-week special**, running until Sunday ' + sotwRoundLabel(week).split(' – ')[1] + '. The skill is **' : 'This week\'s skill is **')
        + pick.skill + '**! Every bit of ' + pick.skill + ' XP until Sunday night counts.\n\n'
        + ':first_place: Most XP: **5 pts**\n:second_place: Second: **3 pts**\n:third_place: Third: **2 pts**\n:muscle: Everyone else with **100k+ XP**: **1 pt**'
        + (sotwRules(week).pets && SOTW_PETS[pick.skill] ? '\n:paw_prints: Get the **' + SOTW_PETS[pick.skill].join('** or **') + '** pet this week: **+2 pts**' : ''),
      color: 0x3ddc4a,
      thumbnail: { url: wikiIconUrl(pick.skill + ' icon') },
      footer: { text: 'Lost Boys Clan · ' + sotwRoundLabel(week) + ' · Under 100k XP scores nothing' }
    }]
  };
  const res = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error('skill of the week announce: post failed — ' + res.status + ' ' + text);
    return json({ ok: false, error: 'Discord didn\'t accept the message (status ' + res.status + ').' }, 502);
  }
  const record = { week, skill: pick.skill, ts: now };
  await env.CLAN_KV.put(SOTW_SENT_KEY, JSON.stringify(record));
  return json({ ok: true, sent: record });
}

async function runSotwCron(env, now) {
  for (const week of sotwLiveWeeks(now)) {
    try { await updateSotw(env, week, now); }
    catch (e) { console.error('skill of the week cron: ' + week + ' failed — ' + (e && e.stack || e)); }
  }
  await announceSotwResults(env, now);
}

/* Monday morning, alongside the boss results: last week's XP, the points it
   gave out and the all-time leaderboard. Posted once (discord-sotw-results),
   retried for up to two days if Discord is down. */
async function announceSotwResults(env, now) {
  // its own channel's webhook (Worker secret), else the group channel
  const webhook = env.DISCORD_SOTW_WEBHOOK || env.DISCORD_GROUP_WEBHOOK;
  if (!webhook) return;
  // a round that was ended early, or else the one that was running just
  // before this Monday started
  const early = Object.keys(SOTW_EARLY_END).find(k => now >= SOTW_EARLY_END[k] && now < SOTW_EARLY_END[k] + RACE_RESULTS_WINDOW_MS);
  const week = early || sotwRoundOf(Date.parse(mondayOf(now) + 'T00:00:00Z') - 1);
  const end = sotwRoundEnd(week);
  const delay = early ? 0 : RACE_RESULTS_DELAY_MS;
  if (now < end + delay || now > end + delay + RACE_RESULTS_WINDOW_MS) return;

  const sent = (await env.CLAN_KV.get(SOTW_RESULTS_SENT_KEY, { type: 'json' })) || {};
  if (sent.week === week) return;

  const picks = ((await env.CLAN_KV.get(SOTW_PICKS_KEY, { type: 'json' })) || {}).weeks || {};
  const raceWeeks = ((await env.CLAN_KV.get(SOTW_RACE_KEY, { type: 'json' })) || {}).weeks || {};
  const petsData = (await env.CLAN_KV.get(SOTW_PETS_KEY, { type: 'json' })) || {};
  const recFor = k => picks[k] && raceWeeks[k] && raceWeeks[k].entries && raceWeeks[k].entries[picks[k].skill];
  const petsOf = k => sotwPetsFor(petsData, k, picks[k] && picks[k].skill);
  const rec = recFor(week);
  if (!rec) return; // no skill that week

  const members = await sotwRoster(env);
  const rows = sotwStandings(rec, members, petsOf(week), week);
  if (!rows.length) return;
  const skill = picks[week].skill;
  const period = SOTW_LONG_ROUNDS[week] || SOTW_EARLY_END[week] ? 'this round' : 'last week';
  const medals = [':first_place:', ':second_place:', ':third_place:'];
  const lines = rows.map(r => {
    const badge = r.gain > 0 && r.place < 3 ? medals[r.place] : '`' + (r.place + 1) + '.`';
    return badge + ' **' + memberName(r.p) + '** — ' + r.gain.toLocaleString('en-GB') + ' XP'
      + (r.pet ? ' · :paw_prints: pet!' : '')
      + (r.points ? ' · +' + r.points + ' pt' + (r.points === 1 ? '' : 's') : '');
  });

  // all-time points over every finished week up to and including this one
  const totals = {};
  Object.keys(picks).filter(k => k <= week).forEach(k => {
    const r = recFor(k);
    if (r) sotwStandings(r, members, petsOf(k), k).forEach(s => { totals[s.p.id] = (totals[s.p.id] || 0) + s.points; });
  });
  const board = members.map(p => ({ name: memberName(p), pts: totals[p.id] || 0 })).sort((a, b) => b.pts - a.pts);

  const winners = rows.filter(r => r.place === 0 && r.xpPoints);
  const joint = list => list.length > 1 ? list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1] : list[0];
  const payload = {
    embeds: [{
      title: winners.length > 1 ? ':trophy: Joint Skill of the Week winners: ' + joint(winners.map(r => memberName(r.p))) + '!'
        : winners.length ? ':trophy: ' + memberName(winners[0].p) + ' wins Skill of the Week!'
        : 'Skill of the Week: nobody hit 100k XP',
      url: SITE_URL,
      description: (winners.length
        ? 'Most **' + skill + '** XP ' + period + ', with **' + winners[0].gain.toLocaleString('en-GB') + '**.'
        : 'Nobody gained 100k **' + skill + '** XP ' + period + ', so no points this time.')
        + '\n\n' + lines.join('\n')
        + '\n\n**Leaderboard**\n' + board.map(b => '**' + b.name + '** ' + b.pts + ' pt' + (b.pts === 1 ? '' : 's')).join(' · '),
      color: 0x3ddc4a,
      thumbnail: { url: wikiIconUrl(skill + ' icon') },
      footer: { text: 'Lost Boys Clan · ' + sotwRoundLabel(week) + ' · ' + '5 / 3 / 2 pts for the top 3, 1 pt for 100k+ XP' + (sotwRules(week).pets ? ', +2 for the pet' : '') }
    }]
  };

  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.error('skill of the week results: post failed — ' + res.status + ' ' + text);
    return;
  }
  await env.CLAN_KV.put(SOTW_RESULTS_SENT_KEY, JSON.stringify({ week, ts: now }));
}

/* ---------------- Christmas Snakes & Ladders ----------------
   Each member has a piece on a 100-tile board. Roll, land on a tile and clear
   it, then roll again; first to tile 100 wins. A Christmas cracker offers four
   random tasks (two XP, two KC) and the member picks one to clear. A tile's
   way is a drop, task or real-life (IRL) job (the "I got it" button, on
   trust), or KC / XP gained since landing (checked
   against a hiscores snapshot taken on the roll). A tile can list several
   ways, and clearing any one of them is enough.
   Each member's piece is its own KV key (snakes-<pid>, which the page cannot
   write), so two people rolling at once can't overwrite each other. KV is
   only written on a roll, a claim or a tile being cleared, not on progress. */

const SNAKES_KEY_PREFIX = 'snakes-';
const SNAKES_START = Date.UTC(2026, 10, 2); // opened early, on 2 November
const SNAKES_LOG_MAX = 60;

const shortCount = n => n >= 1e6 ? (n / 1e6) + 'M' : n >= 1000 ? (n / 1000) + 'k' : String(n);
const drop = label => ({ label });
const chore = label => ({ label, kind: 'Task' });
// a boss tile's pet: lucky enough to get it there and the tile is cleared, roll again
const pet = name => ({ label: name + ' (pet). Roll again!', kind: 'Pet' });
const kc = (n, hs, what) => ({ n, hs: [].concat(hs), label: n + ' ' + (what || [].concat(hs)[0]) + ' KC' });
const count = (n, hs, what) => ({ n, hs: [hs], label: n + ' ' + what });
// note says who the way is for, e.g. members without the quest for the boss
const xp = (n, skill, note) => ({ n, skill, label: shortCount(n) + ' ' + skill + ' XP' + (note ? ' (' + note + ')' : '') });
// overall XP, for members already 99 in a tile's skills
const anySkill = n => ({ n, skill: 'Overall', label: shortCount(n) + " XP in any other skill (if you're 99 in both)" });
const task = (name, icon, ...ways) => ({ name, icon, ways });
const ladder = to => ({ name: 'Ladder', jump: to });
const snake = to => ({ name: 'Snake', jump: to });
const cracker = () => ({ name: 'Christmas Cracker', icon: 'Christmas cracker', cracker: true });
// a quick real-life job, cleared on trust; a photo in Discord is the done thing
const irl = (name, icon, label) => ({ name, icon, irl: true, ways: [{ label, kind: 'IRL' }] });

// index is the tile number; 0 is the start and 100 the finish. Skill tiles
// offer two skills so a 99 in one doesn't strand anybody, and quest-locked
// bosses carry an XP way of about the same effort.
const SNAKES_TILES = [
  /*  0 */ { name: 'Lumbridge', icon: 'Mystery box', start: true },
  /*  1 */ task('Tempoross or Wintertodt', 'Tiny tempor', kc(20, 'Tempoross'), kc(20, 'Wintertodt'), pet('Tiny tempor or Phoenix')),
  /*  2 */ task('Giant Mole', 'Mole claw', kc(100, 'Giant Mole'), pet('Baby mole')),
  /*  3 */ task('Scurrius', 'Scurry', kc(100, 'Scurrius'), pet('Scurry')),
  /*  4 */ ladder(17),
  /*  5 */ task('Clue Hunter', 'Clue scroll (hard)', count(10, 'Clue Scrolls (all)', 'Clue Scrolls, any tier')),
  /*  6 */ irl('Bake a Cake', 'Cake', 'Bake a cake, any kind you like'),
  /*  7 */ task('Barrows', "Dharok's helm", drop('3 Barrows uniques')),
  /*  8 */ task('Set Sail', 'Sailing icon', xp(200000, 'Sailing')),
  /*  9 */ task('Giant & Mossy Keys', 'Hill giant club', kc(5, ['Obor', 'Bryophyta'], 'Giant/Mossy Key')),
  /* 10 */ ladder(31),
  /* 11 */ task('Mine & Smith', 'Mining icon', xp(150000, 'Mining'), xp(150000, 'Smithing')),
  /* 12 */ cracker(),
  /* 13 */ task('Sharks', 'Raw shark', chore('500 raw sharks fished and cooked')),
  /* 14 */ task('Leviathan', "Lil'viathan", drop('Any Leviathan unique'), kc(20, 'The Leviathan', 'Leviathan'), xp(150000, 'Fishing', 'no DT2'), pet("Lil'viathan")),
  /* 15 */ task('Duke Sucellus', 'Baron', drop('Any Duke Sucellus unique'), kc(20, 'Duke Sucellus'), xp(150000, 'Mining', 'no DT2'), pet('Baron')),
  /* 16 */ task('Brutus', 'Mooleta', kc(200, 'Brutus'), pet('Mooleta')),
  /* 17 */ task('Dagannoth Kings', 'Berserker ring', drop('Any DK ring'), pet('Any Dagannoth King pet')),
  /* 18 */ ladder(38),
  /* 19 */ task('King Black Dragon', 'Dragon pickaxe', kc(100, 'King Black Dragon', 'KBD'), pet('Prince black dragon')),
  /* 20 */ snake(2),
  /* 21 */ task('Sarachnis', 'Sarachnis cudgel', kc(75, 'Sarachnis'), pet('Sraracha')),
  /* 22 */ task('Chop & Fletch', 'Woodcutting icon', xp(200000, 'Woodcutting'), xp(500000, 'Fletching'), anySkill(500000)),
  /* 23 */ task('Slayer Task', 'Slayer helmet', xp(150000, 'Slayer')),
  /* 24 */ irl('Party Hat', 'Red partyhat', 'Make a paper party hat and wear it in a photo'),
  /* 25 */ task('Kalphite Queen', 'Kq head', drop('A KQ head or dragon chainbody'), kc(50, 'Kalphite Queen', 'KQ'), pet('Kalphite princess')),
  /* 26 */ task('Hunt & Fish', 'Hunter icon', xp(200000, 'Hunter'), xp(200000, 'Fishing')),
  /* 27 */ cracker(),
  /* 28 */ task('Royal Titans', 'Bran', drop('Any Royal Titans unique (the Giantsoul amulet counts)'), kc(50, 'The Royal Titans', 'Royal Titans'), pet('Bran')),
  /* 29 */ task('Moons of Peril', 'Dual macuahuitl', drop('Any Moons of Peril unique')),
  /* 30 */ ladder(49),
  /* 31 */ task('Zulrah', 'Tanzanite fang', drop('Any Zulrah unique'), pet('Pet snakeling')),
  /* 32 */ ladder(52),
  /* 33 */ snake(13),
  /* 34 */ task('Hueycoatl', 'Huberte', drop('Any Hueycoatl unique'), kc(50, 'The Hueycoatl', 'Hueycoatl'), pet('Huberte')),
  /* 35 */ task('Rooftops & Pockets', 'Agility icon', xp(200000, 'Agility'), xp(500000, 'Thieving')),
  /* 36 */ irl('Walk It Off', 'Graceful boots', 'Go for a walk and find 3 OSRS-related signs or objects. Post a pic of each'),
  /* 37 */ task('Vorkath', 'Vorki', drop('Any Vorkath unique'), kc(100, 'Vorkath'), pet('Vorki')),
  /* 38 */ task('General Graardor', 'Bandos chestplate', drop('Any Graardor unique'), kc(50, 'General Graardor', 'Graardor'), pet('Pet general graardor')),
  /* 39 */ ladder(58),
  /* 40 */ task('Amoxliatl', 'Moxi', drop('Any Amoxliatl unique (the pendant counts)'), kc(50, 'Amoxliatl'), pet('Moxi')),
  /* 41 */ task('Anglerfish', 'Raw anglerfish', chore('500 raw anglerfish fished and cooked')),
  /* 42 */ task('Commander Zilyana', 'Saradomin sword', drop('Any Zilyana unique'), kc(50, 'Commander Zilyana', 'Zilyana'), pet('Pet zilyana')),
  /* 43 */ cracker(),
  /* 44 */ task('Artio or Callisto', 'Callisto cub', drop('Any Artio or Callisto unique'), kc(75, ['Artio', 'Callisto'], 'Artio/Callisto'), pet('Callisto cub')),
  /* 45 */ task('Herbs & Potions', 'Farming icon', xp(150000, 'Farming'), xp(150000, 'Herblore')),
  /* 46 */ irl('Fishy Dinner', 'Salmon', 'Cook a fish dinner: shrimps, salmon, trout, anything goes'),
  /* 47 */ task("Kree'arra", 'Armadyl helmet', drop("Any Kree'arra unique"), kc(50, "Kree'Arra", "Kree'arra"), pet("Pet kree'arra")),
  /* 48 */ task("Vet'ion or Calvar'ion", 'Voidwaker blade', drop("Any Vet'ion or Calvar'ion unique"), kc(75, ["Vet'ion", "Calvar'ion"], "Vet'ion/Calvar'ion"), pet("Vet'ion jr.")),
  /* 49 */ task("K'ril Tsutsaroth", 'Zamorakian spear', drop("Any K'ril unique"), kc(50, "K'ril Tsutsaroth", "K'ril"), pet("Pet k'ril tsutsaroth")),
  /* 50 */ snake(31),
  /* 51 */ task('Spindel or Venenatis', 'Venenatis spiderling', drop('Any Spindel or Venenatis unique'), kc(75, ['Spindel', 'Venenatis'], 'Spindel/Venenatis'), pet('Venenatis spiderling')),
  /* 52 */ task('Zalcano', 'Smolcano', kc(30, 'Zalcano'), pet('Smolcano')),
  /* 53 */ task('Slayer Bosses', 'Hellpuppy', drop('Any Slayer boss unique'), pet('Any Slayer boss pet')),
  /* 54 */ snake(34),
  /* 55 */ task('Runes & Rooms', 'Runecraft icon', xp(125000, 'Runecraft'), xp(500000, 'Construction')),
  /* 56 */ task('The Gauntlet', 'Youngllef', drop('Any Gauntlet seed'), pet('Youngllef')),
  /* 57 */ task('Elite Clues', 'Clue scroll (elite)', count(3, 'Clue Scrolls (elite)', 'elite clues')),
  /* 58 */ irl('Fan Art', 'Paintbrush', 'Draw or paint something from OSRS. Kids can help, or do it for you!'),
  /* 59 */ ladder(78),
  /* 60 */ task('Craft & Burn', 'Crafting icon', xp(200000, 'Crafting'), xp(200000, 'Firemaking')),
  /* 61 */ task('Phantom Muspah', 'Muphin (ranged)', drop('Any Muspah unique'), kc(25, 'Phantom Muspah', 'Muspah'), xp(150000, 'Agility', 'no Secrets of the North'), pet('Muphin')),
  /* 62 */ task('Vardorvis', 'Butch', drop('Any Vardorvis unique'), kc(40, 'Vardorvis'), xp(150000, 'Woodcutting', 'no DT2'), pet('Butch')),
  /* 63 */ cracker(),
  /* 64 */ task('The Whisperer', 'Wisp', drop('Any Whisperer unique'), kc(20, 'The Whisperer', 'Whisperer'), xp(500000, 'Magic', 'no DT2'), pet('Wisp')),
  /* 65 */ snake(45),
  /* 66 */ task('Tombs of Amascut', "Tumeken's shadow", drop('Any ToA purple'), pet("Tumeken's guardian")),
  /* 67 */ task('Chambers of Xeric', 'Olmlet', drop('Any CoX purple'), pet('Olmlet')),
  /* 68 */ task('Pray & Cast', 'Prayer icon', xp(500000, 'Prayer'), xp(1000000, 'Magic')),
  /* 69 */ irl('Christmas Jumper', 'Christmas jumper', 'Wear a Christmas jumper or Santa hat in a photo or on a Discord call'),
  /* 70 */ task('Nex', 'Nexling', kc(25, 'Nex'), pet('Nexling')),
  /* 71 */ ladder(90),
  /* 72 */ task('Zenyte', 'Zenyte shard', drop('A zenyte shard')),
  /* 73 */ task('Combat Training', 'Strength icon', xp(250000, 'Strength'), xp(250000, 'Ranged')),
  /* 74 */ task('Nightmare', 'Little Nightmare', drop('Any Nightmare unique'), pet('Little nightmare')),
  /* 75 */ task('Theatre of Blood', 'Scythe of Vitur', drop('Any ToB purple'), pet("Lil' zik")),
  /* 76 */ snake(56),
  /* 77 */ cracker(),
  /* 78 */ irl('Build a Snowman', 'Snowman', 'Build a snowman. No snow? Make one from socks, paper or food'),
  /* 79 */ task('Maggot King', 'Maggot King', drop('Any Maggot King unique'), kc(25, 'Maggot King'), xp(150000, 'Hunter', 'no Blood Moon Rises'), pet('Maggot marquess')),
  /* 80 */ irl('Gingerbread', 'Gingerbread gnome', 'Bake or build something gingerbread: a man, a house, Lumbridge Castle…'),
  /* 81 */ task('Barrows or Moons Set', "Dharok's greataxe", drop('A full Barrows set or a full Moons of Peril set')),
  /* 82 */ snake(62),
  /* 83 */ task('Tormented Demons', 'Tormented synapse', drop('A tormented synapse')),
  /* 84 */ task('Yama', 'Yami', drop('Any Yama unique'), pet('Yami')),
  /* 85 */ ladder(96),
  /* 86 */ task('Slayer Bosses', 'Hellpuppy', drop('Any Slayer boss unique'), pet('Any Slayer boss pet')),
  /* 87 */ snake(67),
  /* 88 */ task('Doom of Mokhaiotl', 'Dom', drop('Any Doom unique'), pet('Dom')),
  /* 89 */ task('Mad Angel', 'Mad Angel', drop('Any Mad Angel unique'), kc(25, 'Mad Angel'), xp(150000, 'Construction', 'no Fallen From Grace'), pet('Aggy')),
  /* 90 */ task('Christmas Dinner', 'Turkey', xp(1000000, 'Cooking'), chore('Catch 1k anglerfish and cook them')),
  /* 91 */ task('Corporeal Beast', 'Pet dark core', drop('Any sigil or spirit shield'), pet('Pet dark core')),
  /* 92 */ cracker(),
  /* 93 */ task('ToA Triple', 'Masori mask', drop('3 ToA purples'), pet("Tumeken's guardian")),
  /* 94 */ snake(74),
  /* 95 */ task('Colosseum', 'Sol Heredit', drop('Any Colosseum unique'), pet('Smol heredit')),
  /* 96 */ task('CoX Triple', 'Twisted bow', drop('3 CoX purples'), pet('Olmlet')),
  /* 97 */ task('Inferno or Fight Caves', 'Infernal cape', drop('An infernal cape'), chore('3 Fight Caves completions'), pet('Jal-nib-rek or TzRek-Jad')),
  /* 98 */ task('Any Boss Pet', 'Pet rock', drop('Any boss pet')),
  /* 99 */ task('Master Clue', 'Clue scroll (master)', count(1, 'Clue Scrolls (master)', 'master clue')),
  /*100 */ { name: "Santa's Grotto", icon: 'Santa hat', finish: true }
];
const SNAKES_LAST = SNAKES_TILES.length - 1;

// a cracker offers two XP and two KC tasks drawn from these, and the member
// picks one. Each is roughly an hour, and most are fine for a low-level account.
const SNAKES_CRACKER_XP = [
  xp(75000, 'Mining'), xp(75000, 'Woodcutting'), xp(75000, 'Fishing'), xp(75000, 'Cooking'),
  xp(75000, 'Firemaking'), xp(75000, 'Fletching'), xp(75000, 'Smithing'), xp(75000, 'Crafting'),
  xp(75000, 'Thieving'), xp(75000, 'Hunter'), xp(75000, 'Construction'), xp(75000, 'Magic'),
  xp(75000, 'Sailing'), xp(50000, 'Agility'), xp(50000, 'Herblore'), xp(50000, 'Farming'),
  xp(50000, 'Slayer'), xp(40000, 'Runecraft'), xp(25000, 'Prayer')
];
const SNAKES_CRACKER_KC = [
  count(10, 'Barrows Chests', 'Barrows chests'), kc(10, 'Wintertodt'), kc(10, 'Tempoross'),
  kc(25, 'Scurrius'), kc(25, 'Giant Mole'), count(3, 'Clue Scrolls (all)', 'Clue Scrolls, any tier'),
  count(10, 'Rifts closed', 'Guardians of the Rift rifts closed'), kc(10, 'Zulrah'), kc(10, 'Vorkath'),
  kc(25, 'Sarachnis'), kc(25, 'King Black Dragon', 'KBD'), count(10, 'Lunar Chests', 'Moons of Peril chests'),
  kc(50, 'Brutus'), kc(10, 'The Hueycoatl', 'Hueycoatl'), kc(10, 'The Royal Titans', 'Royal Titans'),
  kc(15, ['Dagannoth Prime', 'Dagannoth Rex', 'Dagannoth Supreme'], 'Dagannoth Kings')
];

function snakesRandom(n) {
  return crypto.getRandomValues(new Uint32Array(1))[0] % n;
}

function snakesFreshRecord() {
  return { pos: 0, cleared: true, base: [], now: [], landed: 0, log: [], finished: null };
}

// follows any ladder or snake on the tile, returning where the piece ends up
function snakesResolveLanding(pos) {
  const path = [];
  for (let i = 0; i < 8 && SNAKES_TILES[pos].jump != null; i++) {
    const to = SNAKES_TILES[pos].jump;
    path.push({ type: to > pos ? 'ladder' : 'snake', from: pos, to });
    pos = to;
  }
  return { pos, path };
}

// n different entries from a list
function snakesDraw(list, n) {
  const pool = list.slice(), out = [];
  while (out.length < n && pool.length) out.push(pool.splice(snakesRandom(pool.length), 1)[0]);
  return out;
}

// the ways a member can clear their tile: a cracker's are the four it offered
function snakesWays(rec) {
  const tile = SNAKES_TILES[rec.pos];
  return tile.cracker ? (rec.options || null) : (tile.ways || null);
}

function snakesRecordKey(pid) {
  return SNAKES_KEY_PREFIX + pid;
}

async function snakesRoster(env) {
  const roster = ((await env.CLAN_KV.get('players-data', { type: 'json' })) || {}).players || [];
  return roster.filter(p => p && p.id && String(p.rsn || '').trim());
}

async function snakesRecords(env, members) {
  const recs = await Promise.all(members.map(p => env.CLAN_KV.get(snakesRecordKey(p.id), { type: 'json' })));
  const players = {};
  members.forEach((p, i) => { players[p.id] = recs[i] || snakesFreshRecord(); });
  return players;
}

// recent lookups by RSN, so a burst of page loads shares one hiscores check
const snakesHiscoresCache = new Map();
const SNAKES_HISCORES_SHARE_MS = 30 * 1000;

async function snakesHiscores(rsn, fresh) {
  const cached = snakesHiscoresCache.get(rsn);
  if (!fresh && cached && Date.now() - cached.at < SNAKES_HISCORES_SHARE_MS) return cached.data;
  const res = await fetch('https://secure.runescape.com/m=hiscore_oldschool/index_lite.json?player=' + encodeURIComponent(rsn));
  if (!res.ok) return null;
  const data = await res.json();
  snakesHiscoresCache.set(rsn, { at: Date.now(), data });
  return data;
}

// a way's current total on the hiscores; unranked shows as -1. Null for drops.
function snakesWayScore(way, data) {
  if (way.skill) {
    const skill = (data.skills || []).find(s => s.name === way.skill);
    return skill ? Math.max(0, skill.xp || 0) : 0;
  }
  if (way.hs) {
    return (data.activities || []).filter(a => way.hs.includes(a.name)).reduce((sum, a) => sum + Math.max(0, a.score || 0), 0);
  }
  return null;
}

function snakesOnTask(rec) {
  return !rec.cleared && !rec.finished && !!snakesWays(rec);
}

// fills in rec.now from the hiscores; true if that clears the tile
// on a cracker only the picked task counts, and nothing does until one is picked
function snakesApplyProgress(rec, data) {
  const ways = snakesWays(rec);
  const cracker = !!SNAKES_TILES[rec.pos].cracker;
  rec.now = ways.map(way => snakesWayScore(way, data));
  return ways.findIndex((way, i) => way.n && rec.base[i] != null && rec.now[i] - rec.base[i] >= way.n
    && (!cracker || rec.pick === i));
}

async function snakesCheckProgress(env, member, rec, now) {
  const data = await snakesHiscores(String(member.rsn).trim()).catch(() => null);
  if (!data) return rec;
  const wayIndex = snakesApplyProgress(rec, data);
  if (wayIndex < 0) return rec;

  // a roll may have happened while the hiscores were being fetched
  const latest = (await env.CLAN_KV.get(snakesRecordKey(member.id), { type: 'json' })) || rec;
  if (latest.landed !== rec.landed || latest.cleared) return latest;
  latest.cleared = true;
  latest.now = rec.now;
  latest.clearedWay = wayIndex;
  snakesLog(latest, { ts: now, kind: 'clear', tile: rec.pos, way: wayIndex, label: snakesWays(latest)[wayIndex].label });
  await env.CLAN_KV.put(snakesRecordKey(member.id), JSON.stringify(latest));
  return latest;
}

function snakesLog(rec, entry) {
  rec.log = (rec.log || []).concat(entry).slice(-SNAKES_LOG_MAX);
}

async function handleSnakes(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const now = Date.now();
  const members = await snakesRoster(env);
  const players = await snakesRecords(env, members);
  // the home page only wants positions, so it skips the hiscores
  if (new URL(request.url).searchParams.get('check') !== '0') {
    await Promise.all(members.filter(p => snakesOnTask(players[p.id])).map(async p => {
      players[p.id] = await snakesCheckProgress(env, p, players[p.id], now);
    }));
  }
  return json({ ok: true, started: now >= SNAKES_START, start: SNAKES_START, tiles: SNAKES_TILES, players });
}

async function snakesMember(request, env) {
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const member = (await snakesRoster(env)).find(p => p.id === String(body.pid || ''));
  return { body, member };
}

// Rolling and resetting need the board password, which lives only in the
// SNAKES_PASSWORD Worker secret (the repo is public). With no secret set,
// nobody can roll or reset.
function snakesAuthorised(body, env) {
  return !!env.SNAKES_PASSWORD && typeof body.password === 'string' && body.password === env.SNAKES_PASSWORD;
}

// lets the page check a password before saving it
async function handleSnakesAuth(request, env) {
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const ok = snakesAuthorised(body, env);
  return json({ ok, error: ok ? undefined : 'Wrong board password.' }, ok ? 200 : 401);
}

// puts every piece back on the start, wiping all progress and history
async function handleSnakesReset(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  if (!snakesAuthorised(body, env)) return json({ ok: false, error: 'Wrong board password.', auth: false }, 401);
  const listed = await env.CLAN_KV.list({ prefix: SNAKES_KEY_PREFIX });
  await Promise.all(listed.keys.map(k => env.CLAN_KV.delete(k.name)));
  return json({ ok: true, removed: listed.keys.length });
}

async function handleSnakesRoll(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const now = Date.now();
  const { body, member } = await snakesMember(request, env);
  if (!snakesAuthorised(body, env)) return json({ ok: false, error: 'Wrong board password.', auth: false }, 401);
  if (now < SNAKES_START) return json({ ok: false, error: 'The board isn\'t open yet.' }, 403);
  if (!member) return json({ ok: false, error: 'Unknown member.' }, 400);

  const rec = (await env.CLAN_KV.get(snakesRecordKey(member.id), { type: 'json' })) || snakesFreshRecord();
  if (rec.finished) return json({ ok: false, error: 'Already at the Grotto!' }, 409);
  if (!rec.cleared) return json({ ok: false, error: 'This tile needs clearing before the next roll.' }, 409);

  const roll = snakesRandom(6) + 1;
  const from = rec.pos;
  const land = Math.min(SNAKES_LAST, from + roll);
  const { pos, path } = snakesResolveLanding(land);
  const tile = SNAKES_TILES[pos];
  const ways = tile.cracker ? snakesDraw(SNAKES_CRACKER_XP, 2).concat(snakesDraw(SNAKES_CRACKER_KC, 2)) : tile.ways;

  // the KC/XP to beat has to be right, so no snapshot means no roll
  let base = [];
  if (ways) {
    const data = await snakesHiscores(String(member.rsn).trim(), true).catch(() => null);
    if (!data) return json({ ok: false, error: 'Couldn\'t reach the hiscores, so the roll didn\'t count. Try again in a minute.' }, 502);
    base = ways.map(way => snakesWayScore(way, data));
  }

  rec.pos = pos;
  if (tile.cracker) { rec.options = ways; rec.pick = null; } else { delete rec.options; delete rec.pick; }
  rec.base = base;
  rec.now = base.slice();
  rec.landed = now;
  rec.cleared = !ways;
  delete rec.clearedWay;
  if (tile.finish) rec.finished = now;
  snakesLog(rec, { ts: now, kind: 'roll', roll, from, land, to: pos, path });
  await env.CLAN_KV.put(snakesRecordKey(member.id), JSON.stringify(rec));
  return json({ ok: true, roll, from, land, path, player: rec });
}

// choosing one of the four tasks a cracker offered. The pick is final, and
// KC/XP still counts from when the member landed.
async function handleSnakesPick(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const now = Date.now();
  const { body, member } = await snakesMember(request, env);
  if (!member) return json({ ok: false, error: 'Unknown member.' }, 400);

  const rec = (await env.CLAN_KV.get(snakesRecordKey(member.id), { type: 'json' })) || snakesFreshRecord();
  const option = parseInt(body.option, 10);
  if (!SNAKES_TILES[rec.pos].cracker || !rec.options || !rec.options[option]) {
    return json({ ok: false, error: 'There\'s no cracker to pick from.' }, 400);
  }
  if (rec.cleared || rec.pick != null) return json({ ok: false, error: 'A task is already picked.' }, 409);
  rec.pick = option;
  snakesLog(rec, { ts: now, kind: 'pick', tile: rec.pos, way: option, label: rec.options[option].label });
  await env.CLAN_KV.put(snakesRecordKey(member.id), JSON.stringify(rec));
  return json({ ok: true, player: rec });
}

// "I got it" on a drop way, or taking that back if it was a misclick
async function handleSnakesClaim(request, env) {
  if (!env.CLAN_KV) {
    return json({ ok: false, error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }
  const now = Date.now();
  const { body, member } = await snakesMember(request, env);
  if (!member) return json({ ok: false, error: 'Unknown member.' }, 400);

  const rec = (await env.CLAN_KV.get(snakesRecordKey(member.id), { type: 'json' })) || snakesFreshRecord();
  const ways = snakesWays(rec);
  const wayIndex = parseInt(body.way, 10);
  const way = ways && ways[wayIndex];
  if (!way || way.n) return json({ ok: false, error: 'That isn\'t a drop on this tile.' }, 400);

  if (body.undo) {
    if (!rec.cleared || rec.clearedWay !== wayIndex) return json({ ok: false, error: 'That drop isn\'t claimed.' }, 409);
    rec.cleared = false;
    delete rec.clearedWay;
    snakesLog(rec, { ts: now, kind: 'undo', tile: rec.pos, way: wayIndex });
  } else {
    if (rec.cleared) return json({ ok: false, error: 'This tile is already cleared.' }, 409);
    rec.cleared = true;
    rec.clearedWay = wayIndex;
    snakesLog(rec, { ts: now, kind: 'clear', tile: rec.pos, way: wayIndex, label: way.label, claimed: true });
  }
  await env.CLAN_KV.put(snakesRecordKey(member.id), JSON.stringify(rec));
  return json({ ok: true, player: rec });
}

/* ---------------- OSRS hiscores proxy ---------------- */

async function handleHiscores(request) {
  const url = new URL(request.url);
  const player = url.searchParams.get('player');

  if (!player) {
    return json({ ok: false, error: 'Missing player name' }, 400);
  }

  const target = 'https://secure.runescape.com/m=hiscore_oldschool/index_lite.json?player=' + encodeURIComponent(player);

  try {
    const res = await fetch(target);

    if (!res.ok) {
      const error = res.status === 404
        ? 'Player not found on the hiscores (check spelling, or the account may not have logged in yet)'
        : 'Hiscores request failed (status ' + res.status + ')';
      return json({ ok: false, error });
    }

    // JSON variant names every skill/activity, so callers match by name
    // instead of by row position (which shifts whenever Jagex adds a boss)
    const data = await res.json();
    return json({ ok: true, data });
  } catch (e) {
    return json({ ok: false, error: 'Could not reach the OSRS hiscores service' });
  }
}

/* ---------------- Group Ironman rank (best-effort — Jagex's leaderboard
   page has bot protection and no official JSON API for this, so this is a
   fragile HTML scrape. If it stops working, that's why. ---------------- */

async function handleGimRank(request) {
  const url = new URL(request.url);
  const groupName = url.searchParams.get('group') || 'lostboysclan';
  const target = 'https://secure.runescape.com/m=hiscore_oldschool_ironman/group-ironman/?groupName=' + encodeURIComponent(groupName);

  try {
    const res = await fetch(target, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });

    if (!res.ok) {
      return json({ ok: false, error: 'blocked_or_unavailable', status: res.status });
    }

    const html = await res.text();
    const escaped = groupName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rowRe = new RegExp('<tr[^>]*>(?:(?!</tr>)[\\s\\S])*?' + escaped + '(?:(?!</tr>)[\\s\\S])*?</tr>', 'i');
    const rowMatch = html.match(rowRe);

    if (!rowMatch) {
      // Return a small debug snippet so we can see what the page actually looks like if this fails
      return json({ ok: false, error: 'group_not_found', debugSnippet: html.slice(0, 800) });
    }

    const numMatch = rowMatch[0].match(/>\s*([\d,]+)\s*</);
    if (!numMatch) {
      return json({ ok: false, error: 'rank_not_parsed', debugRow: rowMatch[0].slice(0, 800) });
    }

    const rank = parseInt(numMatch[1].replace(/,/g, ''), 10);
    return json({ ok: true, rank });
  } catch (e) {
    return json({ ok: false, error: 'fetch_failed' });
  }
}

/* ---------------- Dink (RuneLite) webhook ingest ----------------
   Dink can send its notifications to multiple webhook URLs at once,
   so this can sit alongside your existing Discord webhook rather than
   replacing it. Dink's payload is Discord-shaped (content/embeds) plus
   a structured "extra" object per event type — we store the raw event
   and pull out a best-effort summary for the site to render later. */

const DINK_FEED_KEY = 'dink-feed';
const DINK_FEED_MAX = 200;

async function handleDinkWebhook(request, env) {
  if (!env.CLAN_KV) {
    return json({ error: 'CLAN_KV namespace is not bound to this project yet' }, 500);
  }

  let payload;
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const raw = form.get('payload_json');
      payload = raw ? JSON.parse(raw) : {};
    } else {
      payload = await request.json();
    }
  } catch (e) {
    return json({ ok: false, error: 'could not parse dink payload' }, 400);
  }

  const embed = (payload.embeds && payload.embeds[0]) || {};
  const entry = {
    id: crypto.randomUUID(),
    ts: Date.now(),
    type: payload.type || 'UNKNOWN',
    player: payload.playerName || (payload.extra && payload.extra.playerName) || null,
    title: embed.title || payload.content || null,
    description: embed.description || null,
    thumbnail: (embed.thumbnail && embed.thumbnail.url) || null,
    extra: payload.extra || null
  };

  const existing = (await env.CLAN_KV.get(DINK_FEED_KEY, { type: 'json' })) || [];
  existing.unshift(entry);
  await env.CLAN_KV.put(DINK_FEED_KEY, JSON.stringify(existing.slice(0, DINK_FEED_MAX)));

  return json({ ok: true });
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json' }
  });
}
