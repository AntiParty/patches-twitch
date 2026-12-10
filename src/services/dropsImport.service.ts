// dropsImport.service.ts
// Finds Twitch Drops campaigns in THE FINALS patch notes on reachthefinals.com
// and keeps one pending draft for admins to review in /admin/drops. Nothing is
// published automatically: admins load the draft into the Drops form and save
// it, or dismiss it.
//
// The source is the site's RSS feed, which has the full text of the latest 20
// posts. (Embark's Steam announcements are sometimes only a summary without the
// drops, and robots.txt rules out the site's ?format=json.) A drops section:
//   <hr /><p class="sqsrte-large"><strong>TWITCH DROPS </strong>| HOLIDAY GIFTS ‘26</p>
//   <figure><img data-image="https://images.squarespace-cdn.com/…/BANNER.jpg" …></figure>
//   <ul><li><p>Watch <strong>1 hour</strong> to get the <strong>Fir the Record Spray</strong></p></li>…</ul>
//   <p><em>Available now until December 26th, 2026. Terms and conditions on </em>…</p>
// A post can hold more than one campaign; they are merged into one draft.
import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import logger from '@/util/logger';
import { sendInfoToDiscord } from '@/handlers/discordHandler';
import { normalizeDropsConfig, type DropConfigItem, type DropsConfig } from './dropsConfig.service';

export const PATCH_NOTES_FEED_URL = 'https://www.reachthefinals.com/patchnotes?format=rss';
const USER_AGENT = 'FinalsRS drops importer (+https://finalsrs.com)';
const MAX_FEED_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_HANDLED = 50;
/** A post with drops but no readable end date stops being offered after this long. */
const UNDATED_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const WEB_BASE_URL = (process.env.PUBLIC_BASE_URL || process.env.BASE_URL || '').replace(/\/$/, '');

// ---------- the feed ----------

export interface PatchNotesPost {
  /** The post's URL, which is unique and stable. */
  id: string;
  title: string;
  url: string;
  postedAt: Date;
  html: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

function stripCdata(s: string): string {
  return s.replace(/<!\[CDATA\[|\]\]>/g, '');
}

/** Reads the posts out of the Squarespace RSS feed. */
export function parsePatchNotesFeed(xml: string): PatchNotesPost[] {
  const field = (item: string, name: string) => {
    const m = item.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
    return m ? stripCdata(m[1]).trim() : '';
  };
  return [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
    .map((m) => {
      const item = m[1];
      const url = decodeEntities(field(item, 'link'));
      return {
        id: url,
        title: decodeEntities(field(item, 'title')),
        url,
        postedAt: new Date(field(item, 'pubDate')),
        html: field(item, 'content:encoded'),
      };
    })
    .filter((post) => post.url && post.html && Number.isFinite(post.postedAt.getTime()));
}

export async function fetchPatchNotesPosts(): Promise<PatchNotesPost[]> {
  const response = await axios.get<string>(PATCH_NOTES_FEED_URL, {
    responseType: 'text',
    timeout: 20000,
    maxContentLength: MAX_FEED_BYTES,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml' },
  });
  const posts = parsePatchNotesFeed(String(response.data));
  if (posts.length === 0) throw new Error('The patch notes feed had no readable posts');
  return posts;
}

// ---------- parsing a post ----------

export interface DropsCampaign {
  /** Section heading as written, e.g. "TWITCH DROPS | HOLIDAY GIFTS ‘26". */
  heading: string;
  /** The heading without the generic "TWITCH DROPS" part, e.g. "HOLIDAY GIFTS ‘26"; '' if nothing is left. */
  name: string;
  drops: DropConfigItem[];
  /** ISO end time, or '' when no date could be read. */
  endsAt: string;
  /** The sentence the end date came from, for admins to check against. */
  endsAtText: string;
  /** Absolute https URL of the section's banner, or ''. */
  imageUrl: string;
}

export interface ParsedDropsPost {
  /** Headings of all campaigns, joined. */
  heading: string;
  /** Every campaign's rewards. With more than one campaign, each reward's category is its campaign's name. */
  drops: DropConfigItem[];
  /** The latest end date of any campaign, or ''. */
  endsAt: string;
  endsAtText: string;
  /** The first campaign's banner. */
  imageUrl: string;
  campaigns: DropsCampaign[];
}

type Block =
  | { kind: 'rule' }
  | { kind: 'heading'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string };

// "Watch [for] 1 hour to get [the] X" and "Watch for 2 hour and claim the X".
const REWARD_RE = /^watch\s+(?:for\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)\s+(?:to\s+(?:get|earn|unlock|receive)|and\s+(?:claim|get|earn))\s+(?:the\s+)?(.+?)[.!]?$/i;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?!\d)/gi;

const GENERIC_HEADING_PART = /^(?:new\s+)?(?:twitch(?:\s+drops?)?|drops?|rewards?)$/i;

/** Parses one "Watch N hours to get X" line. */
export function parseRewardLine(line: string): DropConfigItem | null {
  const m = line.replace(/\s+/g, ' ').trim().match(REWARD_RE);
  if (!m) return null;
  const amount = Number(m[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = /^h/i.test(m[2]) ? 'hour' : 'minute';
  const name = m[3].trim();
  if (!name) return null;
  return { name, category: '', duration: `${m[1]} ${unit}${amount === 1 ? '' : 's'}` };
}

/**
 * Reads the campaign end from a sentence like "Available now until October 15th, 2026".
 * The posts give no time or timezone, so the end is 23:59 UTC on that day. A date
 * with no year takes the post's year, or the next one if it would fall before the post.
 */
export function parseEndDate(text: string, postedAt: Date): string {
  const matches = [...text.matchAll(DATE_RE)];
  if (matches.length === 0) return '';
  const last = matches[matches.length - 1];
  const month = MONTHS.indexOf(last[1].slice(0, 3).toLowerCase());
  const day = Number(last[2]);
  let year = last[3] ? Number(last[3]) : postedAt.getUTCFullYear();
  const at = (y: number) => Date.UTC(y, month, day, 23, 59, 0);
  if (!last[3] && at(year) < postedAt.getTime() - 24 * 60 * 60 * 1000) year += 1;
  const end = new Date(at(year));
  if (month < 0 || end.getUTCDate() !== day) return '';
  return end.toISOString();
}

function htmlText(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function attribute(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`\\s${name}="([^"]*)"`, 'i'));
  return m ? decodeEntities(m[1]) : '';
}

function resolveImageUrl(src: string): string {
  try {
    const url = new URL(src.trim());
    if (url.protocol !== 'https:' || !/(^|\.)squarespace-cdn\.com$/i.test(url.hostname)) return '';
    url.search = ''; // ?format=1000w is a resized copy; the bare URL is the original.
    return url.toString();
  } catch {
    return '';
  }
}

/** Flattens a post's HTML into rules, headings, text and images, in order. */
function htmlBlocks(html: string): Block[] {
  const token = /<hr\b[^>]*>|<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>|<li\b[^>]*>([\s\S]*?)<\/li>|<p\b([^>]*)>([\s\S]*?)<\/p>|<img\b([^>]*)>/gi;
  const blocks: Block[] = [];
  for (const m of html.matchAll(token)) {
    if (m[0].toLowerCase().startsWith('<hr')) {
      blocks.push({ kind: 'rule' });
    } else if (m[2] !== undefined) {
      const text = htmlText(m[2]);
      if (text) blocks.push({ kind: 'heading', text });
    } else if (m[3] !== undefined) {
      const text = htmlText(m[3]);
      if (text) blocks.push({ kind: 'text', text });
    } else if (m[5] !== undefined) {
      const text = htmlText(m[5]);
      // Squarespace headings are large-text paragraphs, not <h> tags.
      if (text) blocks.push({ kind: /\bsqsrte-large\b/.test(attribute(m[4] ?? '', 'class')) ? 'heading' : 'text', text });
    } else if (m[6] !== undefined) {
      const src = resolveImageUrl(attribute(m[6], 'data-image') || attribute(m[6], 'src'));
      if (src) blocks.push({ kind: 'image', src });
    }
  }
  return blocks;
}

/** Splits blocks at each rule and heading, which is how Embark separates topics. */
function sections(blocks: Block[]): Array<{ heading: string; blocks: Block[] }> {
  const result: Array<{ heading: string; blocks: Block[] }> = [];
  let current = { heading: '', blocks: [] as Block[] };
  for (const block of blocks) {
    if (block.kind === 'rule' || block.kind === 'heading') {
      if (current.heading || current.blocks.length) result.push(current);
      current = { heading: block.kind === 'heading' ? block.text : '', blocks: [] };
    } else {
      current.blocks.push(block);
    }
  }
  if (current.heading || current.blocks.length) result.push(current);
  return result;
}

function campaignName(heading: string): string {
  return heading
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part && !GENERIC_HEADING_PART.test(part))
    .join(' | ');
}

function parseCampaign(section: { heading: string; blocks: Block[] }, postedAt: Date): DropsCampaign | null {
  const texts = section.blocks.flatMap((b, index) => (b.kind === 'text' ? [{ text: b.text, index }] : []));
  const rewards = texts
    .map((t) => ({ index: t.index, reward: parseRewardLine(t.text) }))
    .filter((r): r is { index: number; reward: DropConfigItem } => r.reward !== null);
  if (rewards.length === 0) return null;

  const seen = new Set<string>();
  const drops = rewards
    .map((r) => r.reward)
    .filter((d) => {
      const key = d.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const image = section.blocks
    .slice(0, rewards[0].index)
    .find((b): b is { kind: 'image'; src: string } => b.kind === 'image');

  const nonRewards = texts.filter((t) => !parseRewardLine(t.text));
  const dated = nonRewards.find((t) => /\b(available|until)\b/i.test(t.text) && parseEndDate(t.text, postedAt));
  const availability = dated ?? nonRewards.find((t) => /\bavailable\b/i.test(t.text));
  const endsAtText = availability
    ? (availability.text.split(/(?<=[.!?])\s+(?=[A-Z])/).find((s) => /\b(available|until)\b/i.test(s)) ?? availability.text).trim()
    : '';

  return {
    heading: section.heading,
    name: campaignName(section.heading),
    drops,
    endsAt: dated ? parseEndDate(dated.text, postedAt) : '',
    endsAtText,
    imageUrl: image?.src ?? '',
  };
}

/** Finds every drops campaign in a post and merges them. Returns null when the post has none. */
export function parseDropsPost(html: string, postedAt: Date): ParsedDropsPost | null {
  const campaigns = sections(htmlBlocks(html))
    .map((section) => parseCampaign(section, postedAt))
    .filter((c): c is DropsCampaign => c !== null);
  if (campaigns.length === 0) return null;

  const merged = campaigns.length > 1;
  const seen = new Set<string>();
  const drops = campaigns.flatMap((c) => c.drops
    .filter((d) => {
      const key = d.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((d) => ({ ...d, category: merged ? c.name : d.category })));

  // The merged campaign runs until the last one ends.
  const latest = campaigns
    .filter((c) => c.endsAt)
    .sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt))[0];

  return {
    heading: campaigns.map((c) => c.heading).filter(Boolean).join(' + '),
    drops,
    endsAt: latest?.endsAt ?? '',
    endsAtText: latest?.endsAtText ?? campaigns.find((c) => c.endsAtText)?.endsAtText ?? '',
    imageUrl: campaigns.find((c) => c.imageUrl)?.imageUrl ?? '',
    campaigns,
  };
}

// ---------- draft store ----------

export interface DropsDraft {
  /** The post's URL. */
  id: string;
  title: string;
  url: string;
  postedAt: string;
  heading: string;
  /** How many campaigns from the post were merged into this draft. */
  campaignCount: number;
  drops: DropConfigItem[];
  endsAt: string;
  endsAtText: string;
  /** Where the banner came from. */
  imageSourceUrl: string;
  /** Our copy under /uploads, or '' when there was no banner or the download failed. */
  featuredImage: string;
  foundAt: string;
}

export interface DropsDraftStore {
  draft: DropsDraft | null;
  /** Posts admins already applied or dismissed, newest last. */
  handled: string[];
}

export type DropsImportStatus =
  | 'created'    // a new draft is waiting for review
  | 'pending'    // the draft for this post is already waiting
  | 'handled'    // admins already applied or dismissed this post
  | 'published'  // the live drops already list these rewards
  | 'ended'      // the newest campaign is over (or undated and old)
  | 'none';      // no recent post lists drops

export interface DropsImportResult {
  status: DropsImportStatus;
  title?: string;
  /** When the newest post in the feed (with or without drops) was published, ISO. */
  latestPostAt?: string;
}

export interface DropsImporterDependencies {
  fetchPosts: () => Promise<PatchNotesPost[]>;
  readStore: () => Promise<DropsDraftStore>;
  writeStore: (store: DropsDraftStore) => Promise<void>;
  readPublished: () => Promise<DropsConfig | null>;
  /** Copies the banner to our uploads and returns its public path. */
  saveImage: (url: string) => Promise<string>;
  notify: (draft: DropsDraft) => Promise<void>;
  now: () => number;
}

function sameRewards(a: DropConfigItem[], b: DropConfigItem[]): boolean {
  const names = (list: DropConfigItem[]) => list.map((d) => d.name.trim().toLowerCase()).filter(Boolean).sort().join('\n');
  return names(a) !== '' && names(a) === names(b);
}

function remember(store: DropsDraftStore, id: string): DropsDraftStore {
  const handled = [...store.handled.filter((h) => h !== id), id].slice(-MAX_HANDLED);
  return { draft: store.draft?.id === id ? null : store.draft, handled };
}

export function createDropsImporter(deps: DropsImporterDependencies) {
  // The watcher and the admin "Check now" button can overlap; run one check at a time.
  let running: Promise<DropsImportResult> | null = null;

  async function check(): Promise<DropsImportResult> {
    const posts = [...await deps.fetchPosts()].sort((a, b) => b.postedAt.getTime() - a.postedAt.getTime());
    const latestPostAt = posts[0]?.postedAt.toISOString();
    const result = await checkPosts(posts);
    return latestPostAt ? { ...result, latestPostAt } : result;
  }

  async function checkPosts(posts: PatchNotesPost[]): Promise<DropsImportResult> {
    for (const post of posts) {
      const parsed = parseDropsPost(post.html, post.postedAt);
      if (!parsed) continue;
      // Only the newest post with drops matters; older ones are older campaigns.
      const title = post.title.trim();
      const store = await deps.readStore();
      const now = deps.now();
      const ended = parsed.endsAt
        ? Date.parse(parsed.endsAt) <= now
        : now - post.postedAt.getTime() > UNDATED_DRAFT_MAX_AGE_MS;
      if (ended) {
        // A draft nobody acted on before the campaign ended is no longer useful.
        if (store.draft?.id === post.id) await deps.writeStore({ ...store, draft: null });
        return { status: 'ended', title };
      }
      if (store.draft?.id === post.id) return { status: 'pending', title };
      if (store.handled.includes(post.id)) return { status: 'handled', title };

      const published = await deps.readPublished();
      if (published && sameRewards(published.drops, parsed.drops)) {
        await deps.writeStore(remember(store, post.id));
        return { status: 'published', title };
      }

      let featuredImage = '';
      if (parsed.imageUrl) {
        try {
          featuredImage = await deps.saveImage(parsed.imageUrl);
        } catch (error) {
          logger.warn(`[drops] Could not copy the banner for "${title}":`, error);
        }
      }

      const draft: DropsDraft = {
        id: post.id,
        title,
        url: post.url,
        postedAt: post.postedAt.toISOString(),
        heading: parsed.heading,
        campaignCount: parsed.campaigns.length,
        drops: parsed.drops,
        endsAt: parsed.endsAt,
        endsAtText: parsed.endsAtText,
        imageSourceUrl: parsed.imageUrl,
        featuredImage,
        foundAt: new Date(now).toISOString(),
      };
      await deps.writeStore({ ...store, draft });
      await deps.notify(draft).catch((error) => logger.warn('[drops] Discord notify failed:', error));
      return { status: 'created', title };
    }
    return { status: 'none' };
  }

  async function resolve(id: string): Promise<boolean> {
    const store = await deps.readStore();
    if (store.draft?.id !== id) return false;
    await deps.writeStore(remember(store, id));
    return true;
  }

  return {
    /** Looks for a new drops campaign in the patch notes and stores it as the pending draft. */
    check(): Promise<DropsImportResult> {
      if (!running) running = check().finally(() => { running = null; });
      return running;
    },
    async getDraft(): Promise<DropsDraft | null> {
      return (await deps.readStore()).draft;
    },
    /** Admins saved the drops form from this draft. */
    markApplied: resolve,
    /** Admins decided not to use this draft. */
    dismiss: resolve,
  };
}

// ---------- production wiring ----------

const STORE_PATH = path.join(process.cwd(), 'data', 'drops-draft.json');
const PUBLISHED_PATH = path.join(process.cwd(), 'frontend', 'public', 'drops.json');
const UPLOAD_DIR = path.join(process.cwd(), 'frontend', 'public', 'uploads');
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

async function readStore(): Promise<DropsDraftStore> {
  try {
    const parsed = JSON.parse(await fs.readFile(STORE_PATH, 'utf8'));
    return {
      draft: parsed?.draft && typeof parsed.draft.id === 'string' ? parsed.draft : null,
      handled: Array.isArray(parsed?.handled) ? parsed.handled.filter((h: unknown) => typeof h === 'string') : [],
    };
  } catch (error: any) {
    if (error?.code !== 'ENOENT') logger.warn('[drops] Unreadable drafts file, starting fresh:', error);
    return { draft: null, handled: [] };
  }
}

async function writeStore(store: DropsDraftStore): Promise<void> {
  await fs.mkdir(path.dirname(STORE_PATH), { recursive: true });
  const temp = `${STORE_PATH}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(store, null, 2), 'utf8');
  await fs.rename(temp, STORE_PATH);
}

async function readPublished(): Promise<DropsConfig | null> {
  try {
    return normalizeDropsConfig(JSON.parse(await fs.readFile(PUBLISHED_PATH, 'utf8')));
  } catch (error: any) {
    if (error?.code !== 'ENOENT') logger.warn('[drops] Could not read the published drops:', error);
    return null;
  }
}

async function saveImage(url: string): Promise<string> {
  if (!resolveImageUrl(url)) throw new Error(`Refusing to download a banner from ${url}`);
  const response = await axios.get<ArrayBuffer>(url, {
    responseType: 'arraybuffer',
    timeout: 20000,
    maxRedirects: 0,
    maxContentLength: MAX_IMAGE_BYTES,
    headers: { 'User-Agent': USER_AGENT },
  });
  const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const extension = IMAGE_EXTENSIONS[type];
  if (!extension) throw new Error(`Banner is not a supported image (${type || 'no content type'})`);
  const body = Buffer.from(response.data);
  if (body.length === 0 || body.length > MAX_IMAGE_BYTES) throw new Error('Banner has an unexpected size');
  const name = `drop-notes-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 16)}${extension}`;
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, name), body);
  return `/uploads/${name}`;
}

async function notify(draft: DropsDraft): Promise<void> {
  const rewards = `${draft.drops.length} ${draft.drops.length === 1 ? 'reward' : 'rewards'}`;
  const campaigns = draft.campaignCount > 1 ? ` from ${draft.campaignCount} campaigns` : '';
  await sendInfoToDiscord(
    `New Twitch Drops found in ${draft.title}`,
    `${rewards}${campaigns}${draft.endsAtText ? `, "${draft.endsAtText}"` : ', no end date found'}. Review: ${WEB_BASE_URL}/admin/drops`,
  );
}

export const dropsImporter = createDropsImporter({
  fetchPosts: fetchPatchNotesPosts,
  readStore,
  writeStore,
  readPublished,
  saveImage,
  notify,
  now: Date.now,
});
