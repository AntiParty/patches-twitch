import { strict as assert } from 'assert';
import {
  createDropsImporter,
  parseDropsPost,
  parseEndDate,
  parsePatchNotesFeed,
  parseRewardLine,
  type DropsImportStore,
  type PatchNotesPost,
  type PublishedDrops,
} from '@/services/dropsImport.service';
import type { DropsConfig } from '@/services/dropsConfig.service';
import { shouldCheckDropsNow } from '@/jobs/patchNotesWatcher';

const CDN = 'https://images.squarespace-cdn.com/content/v1/62d66fa29e72c560f8efc020';

const img = (file: string) =>
  `<figure class="sqs-block-image-figure intrinsic" ><img data-stretch="false" data-image="${CDN}/${file}" data-image-dimensions="1500x488" alt="" src="${CDN}/${file}?format=1000w" width="1500" height="488" loading="lazy"></figure>`;
const heading = (strong: string, rest: string) =>
  `<p data-rte-preserve-empty="true" class="sqsrte-large"><strong>${strong} </strong>| ${rest}</p>`;

// Trimmed from Update 12.7.0 on reachthefinals.com: a store section with its own
// banner, two drops campaigns, then a game update section with a banner.
const UPDATE_12_7 = `<p data-rte-preserve-empty="true"><strong>The Baron Jalovec Set </strong>comes with a full outfit and 2400 Multibucks.</p><hr />`
  + heading('TWITCH DROPS', 'HOLIDAY GIFTS ‘26') + img('4e236866/S12_TWITCH_DROPS_12.7_CHRISTMAS_WIDE_BANNER.jpg')
  + `<p data-rte-preserve-empty="true"><strong>We know you’ve been good in the Arena, Contestants<br><br></strong>Tune in now to anyone playing THE FINALS with Drops Enabled!<br></p>`
  + `<ul data-rte-list="default"><li><p data-rte-preserve-empty="true">Watch <strong>1 hour</strong> to get the <strong>Fir the Record Spray</strong></p></li>`
  + `<li><p data-rte-preserve-empty="true">Watch <strong>2 hours</strong> to get the <strong>Ring Responsibly Charm</strong></p></li>`
  + `<li><p data-rte-preserve-empty="true">Watch <strong>4 hours</strong> to get the <strong>Plaid Company Lower Back&nbsp;</strong><br></p></li></ul>`
  + `<p data-rte-preserve-empty="true"><em>Available now until December 26th, 2026. Terms and conditions on </em><a href="http://twitch.tv"><u><em>twitch.tv</em></u></a></p><hr />`
  + heading('TWITCH DROPS', 'THE FINALS x NVIDIA') + img('20ab5bf4/S12_TWITCH_DROP_NVIDIA_CHARM_INGAME_MAILBOX.jpg')
  + `<p data-rte-preserve-empty="true">Make sure to tune in to <a target="_blank" href="https://www.twitch.tv/nvidia"><strong><u>NVIDIA’s Twitch channel</u></strong></a> at 10PM CET.</p>`
  + `<ul data-rte-list="default"><li><p data-rte-preserve-empty="true">Watch <strong>30 minutes</strong> to get the <strong>NVIDIA Charm</strong></p></li></ul>`
  + `<p data-rte-preserve-empty="true"><em>Terms and conditions on </em><a href="http://twitch.tv"><u><em>twitch.tv</em></u></a></p><hr />`
  + heading('GAME UPDATE', 'NVIDIA REFLEX 2') + img('ec108ebf/-kv-1920x700-bow-2.jpg')
  + `<p data-rte-preserve-empty="true">When every shot comes down to a split-second flick, every millisecond counts.</p>`;

// Trimmed from Update 12.5.0: one campaign with a date range.
const UPDATE_12_5 = `<p data-rte-preserve-empty="true"><strong><em>SEE YOU IN STOCKHOLM.</em></strong></p><hr />`
  + heading('TWITCH DROPS', 'GRAND MAJOR 2026') + img('68c8182c/S12_TWITCH_TGM26_DROPS_INGAME_MAILBOX_C.jpg')
  + `<ul data-rte-list="default"><li><p data-rte-preserve-empty="true">Watch <strong>1 hour</strong> to get the <strong>TGM26 Box of Glory Charm</strong>&nbsp;</p></li>`
  + `<li><p data-rte-preserve-empty="true">Watch <strong>2 hours</strong> to get the <strong>TGM26 Throwing Knives&nbsp;</strong></p></li>`
  + `<li><p data-rte-preserve-empty="true">Watch <strong>3 hours</strong> to get the <strong>TGM26 R.357</strong></p></li></ul>`
  + `<p data-rte-preserve-empty="true"><em>Available from November 27 to November 29, 2026. Terms and conditions on </em><a href="http://twitch.tv"><u><em>twitch.tv</em></u></a></p>`;

const POSTED_12_7 = new Date('2026-12-10T10:01:47Z');
const POSTED_12_5 = new Date('2026-11-26T09:59:48Z');

describe('Drops import: parsing', () => {
  it('reads reward lines in each wording Embark has used', () => {
    assert.deepEqual(parseRewardLine('Watch 1 hour to get the Fir the Record Spray'),
      { name: 'Fir the Record Spray', category: '', duration: '1 hour' });
    assert.deepEqual(parseRewardLine('Watch 30 minutes to get the NVIDIA Charm'),
      { name: 'NVIDIA Charm', category: '', duration: '30 minutes' });
    assert.deepEqual(parseRewardLine('Watch 4 hours to get Meteor Tips Earrings'),
      { name: 'Meteor Tips Earrings', category: '', duration: '4 hours' });
    assert.deepEqual(parseRewardLine('Watch for 2 hour and claim the Tangerine Blades'),
      { name: 'Tangerine Blades', category: '', duration: '2 hours' });
    assert.equal(parseRewardLine('Watch out for the new FCAR recoil'), null);
  });

  it('reads end dates with and without a year', () => {
    assert.equal(parseEndDate('Available from November 27 to November 29, 2026.', POSTED_12_5), '2026-11-29T23:59:00.000Z');
    assert.equal(parseEndDate('Available now until December 26th, 2026.', POSTED_12_7), '2026-12-26T23:59:00.000Z');
    assert.equal(parseEndDate('Available until Feb 26', new Date('2026-02-12T15:00:00Z')), '2026-02-26T23:59:00.000Z');
    // A month earlier than the post means next year.
    assert.equal(parseEndDate('Available until January 8', new Date('2026-12-17T15:00:00Z')), '2027-01-08T23:59:00.000Z');
    assert.equal(parseEndDate('Available until the end of Season 11!', POSTED_12_5), '');
    assert.equal(parseEndDate('Available until February 30, 2026', POSTED_12_5), '');
  });

  it('reads one campaign with its banner and date range', () => {
    const parsed = parseDropsPost(UPDATE_12_5, POSTED_12_5);
    assert.ok(parsed);
    assert.equal(parsed.heading, 'TWITCH DROPS | GRAND MAJOR 2026');
    assert.deepEqual(parsed.drops, [
      { name: 'TGM26 Box of Glory Charm', category: '', duration: '1 hour' },
      { name: 'TGM26 Throwing Knives', category: '', duration: '2 hours' },
      { name: 'TGM26 R.357', category: '', duration: '3 hours' },
    ]);
    assert.equal(parsed.endsAt, '2026-11-29T23:59:00.000Z');
    assert.equal(parsed.endsAtText, 'Available from November 27 to November 29, 2026.');
    assert.equal(parsed.imageUrl, `${CDN}/68c8182c/S12_TWITCH_TGM26_DROPS_INGAME_MAILBOX_C.jpg`);
  });

  it('merges two campaigns, naming each reward after its campaign (Update 12.7.0)', () => {
    const parsed = parseDropsPost(UPDATE_12_7, POSTED_12_7);
    assert.ok(parsed);
    assert.equal(parsed.campaigns.length, 2);
    assert.equal(parsed.heading, 'TWITCH DROPS | HOLIDAY GIFTS ‘26 + TWITCH DROPS | THE FINALS x NVIDIA');
    assert.deepEqual(parsed.drops, [
      { name: 'Fir the Record Spray', category: 'HOLIDAY GIFTS ‘26', duration: '1 hour' },
      { name: 'Ring Responsibly Charm', category: 'HOLIDAY GIFTS ‘26', duration: '2 hours' },
      { name: 'Plaid Company Lower Back', category: 'HOLIDAY GIFTS ‘26', duration: '4 hours' },
      { name: 'NVIDIA Charm', category: 'THE FINALS x NVIDIA', duration: '30 minutes' },
    ]);
    // NVIDIA's one-night stream has no date, so the holiday end date wins.
    assert.equal(parsed.endsAt, '2026-12-26T23:59:00.000Z');
    assert.equal(parsed.endsAtText, 'Available now until December 26th, 2026.');
    // The first campaign's banner, not the store's or the game update's.
    assert.equal(parsed.imageUrl, `${CDN}/4e236866/S12_TWITCH_DROPS_12.7_CHRISTMAS_WIDE_BANNER.jpg`);
  });

  it('uses the latest end date when both campaigns have one', () => {
    const html = heading('TWITCH DROPS', 'EARLY') + `<ul><li><p>Watch 1 hour to get the A Charm</p></li></ul><p>Available until December 20, 2026.</p><hr />`
      + heading('TWITCH DROPS', 'LATE') + `<ul><li><p>Watch 1 hour to get the B Charm</p></li></ul><p>Available until January 5, 2027.</p>`;
    assert.equal(parseDropsPost(html, POSTED_12_7)?.endsAt, '2027-01-05T23:59:00.000Z');
  });

  it('keeps generic headings out of the reward category', () => {
    const html = heading('REWARDS', 'TWITCH DROPS') + `<ul><li><p>Watch 1 hour to get the A Charm</p></li></ul><hr />`
      + heading('TWITCH DROPS', 'NVIDIA') + `<ul><li><p>Watch 1 hour to get the B Charm</p></li></ul>`;
    assert.deepEqual(parseDropsPost(html, POSTED_12_7)?.drops.map((d) => d.category), ['', 'NVIDIA']);
  });

  it('keeps rewards but no date or banner when the post has none', () => {
    const parsed = parseDropsPost(
      heading('TWITCH DROPS', 'SONIA') + '<ul><li><p>Watch 1 hour to get the Trip Report Sticker</p></li></ul><p><em>Available until the end of Season 11!</em></p>',
      POSTED_12_5,
    );
    assert.ok(parsed);
    assert.equal(parsed.endsAt, '');
    assert.equal(parsed.endsAtText, 'Available until the end of Season 11!');
    assert.equal(parsed.imageUrl, '');
  });

  it('ignores banners that are not on the Squarespace image host', () => {
    const parsed = parseDropsPost(
      heading('TWITCH DROPS', 'X') + '<img data-image="https://example.com/x.jpg"><ul><li><p>Watch 1 hour to get the X Charm</p></li></ul>',
      POSTED_12_5,
    );
    assert.equal(parsed?.imageUrl, '');
  });

  it('returns null for a post without drops', () => {
    assert.equal(parseDropsPost(heading('STORE', 'MARSHAL METEOR') + '<p>Pick up your shift.</p>', POSTED_12_5), null);
  });

  it('reads posts from the RSS feed', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
      <title>Patch Notes</title>
      <item><title>Update 12.7.0</title><link>https://www.reachthefinals.com/patchnotes/12-70</link>
        <pubDate>Thu, 10 Dec 2026 10:01:47 +0000</pubDate><description><![CDATA[]]></description>
        <content:encoded><![CDATA[${UPDATE_12_7}]]></content:encoded></item>
      <item><title>CASHOUT CHANGES &amp; MORE</title><link>https://www.reachthefinals.com/patchnotes/s12-cashout-changes</link>
        <pubDate>Wed, 09 Dec 2026 15:25:31 +0000</pubDate><content:encoded><![CDATA[<p>Cashout tuning.</p>]]></content:encoded></item>
      <item><title>No body</title><link>https://www.reachthefinals.com/patchnotes/empty</link><pubDate>Wed, 09 Dec 2026 15:25:31 +0000</pubDate></item>
    </channel></rss>`;
    const posts = parsePatchNotesFeed(xml);
    assert.deepEqual(posts.map((p) => [p.id, p.title, p.postedAt.toISOString()]), [
      ['https://www.reachthefinals.com/patchnotes/12-70', 'Update 12.7.0', '2026-12-10T10:01:47.000Z'],
      ['https://www.reachthefinals.com/patchnotes/s12-cashout-changes', 'CASHOUT CHANGES & MORE', '2026-12-09T15:25:31.000Z'],
    ]);
    assert.equal(parseDropsPost(posts[0].html, posts[0].postedAt)?.drops.length, 4);
  });
});

function post(slug: string, html: string, postedAt: Date, title = `Update ${slug}`): PatchNotesPost {
  const url = `https://www.reachthefinals.com/patchnotes/${slug}`;
  return { id: url, title, url, postedAt, html };
}

function harness(options: {
  posts: PatchNotesPost[];
  now: string;
  store?: DropsImportStore;
  live?: DropsConfig | null;
  saveImage?: (url: string) => Promise<string>;
  publish?: () => Promise<void>;
}) {
  let store: DropsImportStore = options.store ?? { handled: [] };
  let live = options.live ?? null;
  const notified: PublishedDrops[] = [];
  const saved: string[] = [];
  const importer = createDropsImporter({
    fetchPosts: async () => options.posts,
    readStore: async () => store,
    writeStore: async (next) => { store = next; },
    readPublished: async () => live,
    publish: async (config) => { await options.publish?.(); live = config; },
    saveImage: options.saveImage ?? (async (url) => { saved.push(url); return '/uploads/drop-notes-test.jpg'; }),
    notify: async (published) => { notified.push(published); },
    now: () => Date.parse(options.now),
  });
  return { importer, notified, saved, store: () => store, live: () => live };
}

const liveDrops = (names: string[], endsAt = ''): DropsConfig => ({
  lastUpdated: '', featuredImage: '/uploads/manual.webp', endsAt,
  drops: names.map((name) => ({ name, category: '', duration: '' })),
});

const ID_12_7 = 'https://www.reachthefinals.com/patchnotes/12-70';

describe('Drops import: publishing', () => {
  it('publishes the newest post with drops, replacing the old ones, and notifies once', async () => {
    const h = harness({
      posts: [
        post('12-50', UPDATE_12_5, POSTED_12_5),
        post('12-70', UPDATE_12_7, POSTED_12_7, 'Update 12.7.0'),
        post('cashout', '<p>Cashout tuning.</p>', new Date('2026-12-09T15:25:31Z')),
      ],
      now: '2026-12-10T12:00:00Z',
      live: liveDrops(['Old Drop']),
    });

    assert.deepEqual(await h.importer.check(), { status: 'published', title: 'Update 12.7.0', latestPostAt: '2026-12-10T10:01:47.000Z' });
    assert.deepEqual(h.live()?.drops.map((d) => [d.name, d.duration]), [
      ['Fir the Record Spray', '1 hour'], ['Ring Responsibly Charm', '2 hours'],
      ['Plaid Company Lower Back', '4 hours'], ['NVIDIA Charm', '30 minutes'],
    ]);
    assert.equal(h.live()?.endsAt, '2026-12-26T23:59:00.000Z');
    assert.equal(h.live()?.featuredImage, '/uploads/drop-notes-test.jpg');
    assert.deepEqual(h.saved, [`${CDN}/4e236866/S12_TWITCH_DROPS_12.7_CHRISTMAS_WIDE_BANNER.jpg`]);
    assert.deepEqual(h.store().handled, [ID_12_7]);
    assert.equal(h.notified.length, 1);
    assert.equal(h.notified[0].campaignCount, 2);
    assert.equal(h.notified[0].bannerFailed, false);
  });

  it('never overwrites edits made after publishing', async () => {
    const edited = liveDrops(['Corrected name']);
    const h = harness({
      posts: [post('12-70', UPDATE_12_7, POSTED_12_7)], now: '2026-12-10T12:00:00Z',
      store: { handled: [ID_12_7] }, live: edited,
    });
    assert.equal((await h.importer.check()).status, 'handled');
    assert.equal(h.live(), edited);
    assert.equal(h.notified.length, 0);
  });

  it('leaves the live drops alone when the newest campaign has ended', async () => {
    const live = liveDrops(['Something manual']);
    const h = harness({ posts: [post('12-50', UPDATE_12_5, POSTED_12_5)], now: '2026-12-01T00:00:00Z', live });
    assert.equal((await h.importer.check()).status, 'ended');
    assert.equal(h.live(), live);
    assert.equal(h.notified.length, 0);
  });

  it('skips a campaign admins already published by hand', async () => {
    const live = liveDrops(['Fir the Record Spray', 'ring responsibly charm', 'Plaid Company Lower Back', 'NVIDIA Charm']);
    const h = harness({ posts: [post('12-70', UPDATE_12_7, POSTED_12_7)], now: '2026-12-10T12:00:00Z', live });
    assert.equal((await h.importer.check()).status, 'current');
    assert.equal(h.live(), live);
    assert.deepEqual(h.store().handled, [ID_12_7]);
    assert.equal(h.notified.length, 0);
  });

  it('still publishes when the banner download fails, and says so', async () => {
    const h = harness({
      posts: [post('12-70', UPDATE_12_7, POSTED_12_7)],
      now: '2026-12-10T12:00:00Z',
      saveImage: async () => { throw new Error('timeout'); },
    });
    assert.equal((await h.importer.check()).status, 'published');
    assert.equal(h.live()?.featuredImage, '');
    assert.equal(h.live()?.drops.length, 4);
    assert.equal(h.notified[0].bannerFailed, true);
  });

  it('tries again after a failed publish', async () => {
    let fail = true;
    const h = harness({
      posts: [post('12-70', UPDATE_12_7, POSTED_12_7)], now: '2026-12-10T12:00:00Z',
      publish: async () => { if (fail) throw new Error('disk full'); },
    });
    await assert.rejects(h.importer.check(), /disk full/);
    assert.deepEqual(h.store().handled, []);
    assert.equal(h.notified.length, 0);
    fail = false;
    assert.equal((await h.importer.check()).status, 'published');
  });

  it('takes an undated campaign down after a month, unless an admin set an end date', async () => {
    const undated = heading('TWITCH DROPS', 'SONIA') + '<ul><li><p>Watch 1 hour to get the Trip Report Sticker</p></li></ul>';
    const posts = [post('11-00', undated, new Date('2026-07-09T15:00:00Z'))];
    const h = harness({ posts, now: '2026-07-20T00:00:00Z' });
    assert.equal((await h.importer.check()).status, 'published');
    assert.equal(h.live()?.endsAt, '');

    const later = harness({ posts, now: '2026-08-20T00:00:00Z', store: h.store(), live: h.live() });
    assert.equal((await later.importer.check()).status, 'ended');
    assert.deepEqual(later.live()?.drops, []);

    const dated = liveDrops(['Trip Report Sticker'], '2026-09-01T00:00:00.000Z');
    const kept = harness({ posts, now: '2026-08-20T00:00:00Z', store: h.store(), live: dated });
    await kept.importer.check();
    assert.equal(kept.live(), dated);
  });

  it('reports none when no recent post lists drops', async () => {
    const h = harness({ posts: [post('a', '<p>Sale</p>', POSTED_12_7)], now: '2026-12-10T12:00:00Z' });
    assert.deepEqual(await h.importer.check(), { status: 'none', latestPostAt: '2026-12-10T10:01:47.000Z' });
  });
});

describe('drops check schedule', () => {
  const at = (iso: string) => new Date(iso);
  const ms = (iso: string) => Date.parse(iso);
  // Thursday 2026-12-17; the patch notes go up at 10:00 UTC (3:00 AM MST).

  it('waits for 10:20 UTC on Thursday when the last check was recent', () => {
    const state = { lastCheckAt: ms('2026-12-17T09:30:00Z'), latestPostDay: '2026-12-16' };
    assert.equal(shouldCheckDropsNow(at('2026-12-17T10:19:00Z'), state), false);
    assert.equal(shouldCheckDropsNow(at('2026-12-17T10:20:00Z'), state), true);
  });

  it('is the same UTC time in summer and winter', () => {
    // 10:20 UTC is 4:20 AM MDT in October and 3:20 AM MST in December.
    const state = { lastCheckAt: ms('2026-10-08T09:00:00Z'), latestPostDay: null };
    assert.equal(shouldCheckDropsNow(at('2026-10-08T10:20:00Z'), state), true);
  });

  it('retries every 15 minutes until that day\'s post appears', () => {
    const state = { lastCheckAt: ms('2026-12-17T10:20:00Z'), latestPostDay: '2026-12-10' };
    assert.equal(shouldCheckDropsNow(at('2026-12-17T10:30:00Z'), state), false);
    assert.equal(shouldCheckDropsNow(at('2026-12-17T10:35:00Z'), state), true);
  });

  it('stops retrying once that day\'s post is in the feed', () => {
    const state = { lastCheckAt: ms('2026-12-17T10:20:00Z'), latestPostDay: '2026-12-17' };
    assert.equal(shouldCheckDropsNow(at('2026-12-17T10:40:00Z'), state), false);
  });

  it('stops retrying after 15:00 UTC', () => {
    const state = { lastCheckAt: ms('2026-12-17T14:50:00Z'), latestPostDay: '2026-12-10' };
    assert.equal(shouldCheckDropsNow(at('2026-12-17T15:05:00Z'), state), false);
  });

  it('checks every 6 hours on other days, and right away after a restart', () => {
    const state = { lastCheckAt: ms('2026-12-15T06:00:00Z'), latestPostDay: '2026-12-10' };
    assert.equal(shouldCheckDropsNow(at('2026-12-15T11:59:00Z'), state), false);
    assert.equal(shouldCheckDropsNow(at('2026-12-15T12:00:00Z'), state), true);
    assert.equal(shouldCheckDropsNow(at('2026-12-15T12:00:00Z'), { lastCheckAt: null, latestPostDay: null }), true);
  });
});
