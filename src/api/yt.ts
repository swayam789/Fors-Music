// YouTube Music InnerTube client: high-level calls + resilient parsers.
// Parsers walk responses generically (by renderer name) instead of hard-coding full paths,
// so small layout changes on Google's side don't break whole pages.

import { ytApi } from "./ipc";

export interface Artist { name: string; id?: string }
export interface Track {
  videoId: string;
  title: string;
  artists: Artist[];
  album?: { name: string; id?: string };
  duration?: number;
  thumbnail?: string;
  isVideo?: boolean;
  explicit?: boolean;
  setVideoId?: string;
  likeStatus?: string;
  libraryAdd?: string;
  libraryRemove?: string;
  local?: boolean;
}
export type Kind = "song" | "video" | "album" | "artist" | "playlist" | "station" | "episode" | "podcast" | "unknown";
export interface Item {
  kind: Kind;
  title: string;
  subtitle: string;
  thumbnail?: string;
  browseId?: string;
  params?: string;
  playlistId?: string;
  videoId?: string;
  track?: Track;
  label?: string;
}
export interface MoreLink { browseId: string; params?: string }
export interface Cont { token: string; style: "ctoken" | "command"; endpoint: string }
export interface Section {
  title?: string;
  layout: "list" | "carousel" | "grid" | "card";
  items: Item[];
  more?: MoreLink;
  cont?: Cont;
}
export interface Header {
  title: string;
  subtitle?: string;
  secondSubtitle?: string;
  description?: string;
  thumbnail?: string;
  artists?: Artist[];
  channelId?: string;
  subscribed?: boolean;
  subscriberText?: string;
  monthlyListeners?: string;
  libraryPlaylistId?: string;
  saved?: boolean;
  radioPlaylistId?: string;
  shufflePlaylistId?: string;
  owned?: boolean;
}
export interface Page { header?: Header; sections: Section[]; cont?: Cont; audioPlaylistId?: string }

// ------------------------------------------------------------------ helpers

export const runsText = (o: any): string =>
  o?.runs ? o.runs.map((r: any) => r.text).join("") : o?.simpleText ?? "";

export function sizedThumb(url: string | undefined, size = 544): string | undefined {
  if (!url) return url;
  if (url.startsWith("//")) url = "https:" + url;
  if (/googleusercontent|ggpht/.test(url)) {
    if (/=w\d+-h\d+/.test(url)) return url.replace(/=w\d+-h\d+[^&?#]*/, `=w${size}-h${size}-l90-rj`);
    if (/=s\d+/.test(url)) return url.replace(/=s\d+[^&?#]*/, `=s${size}`);
  }
  return url;
}

function thumbOf(o: any): string | undefined {
  const list =
    o?.musicThumbnailRenderer?.thumbnail?.thumbnails ??
    o?.thumbnail?.thumbnails ??
    o?.thumbnails ??
    o?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ??
    o?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
  if (!Array.isArray(list) || !list.length) return undefined;
  return sizedThumb(list[list.length - 1].url);
}

const pageTypeOf = (ep: any): string | undefined =>
  ep?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
const videoTypeOf = (ep: any): string | undefined =>
  ep?.watchEndpoint?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType;

export function parseDuration(s?: string): number | undefined {
  if (!s || !/^\d+(:\d{1,2}){1,2}$/.test(s.trim())) return undefined;
  return s.trim().split(":").reduce((acc, p) => acc * 60 + Number(p), 0);
}

export function fmtTime(sec?: number): string {
  if (sec == null || !isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

const SEP = /^\s*[•·]\s*$/;
const TYPE_LABELS = new Set(["Song", "Video", "Album", "Artist", "Playlist", "Single", "EP", "Episode", "Podcast", "Profile", "Station"]);

function deepFind(node: any, key: string, depth = 0): any {
  if (!node || typeof node !== "object" || depth > 40) return undefined;
  if (Array.isArray(node)) {
    for (const n of node) { const r = deepFind(n, key, depth + 1); if (r !== undefined) return r; }
    return undefined;
  }
  if (key in node) return node[key];
  for (const k in node) {
    if (k === "frameworkUpdates" || k === "responseContext") continue;
    const r = deepFind(node[k], key, depth + 1);
    if (r !== undefined) return r;
  }
  return undefined;
}

function deepCollect(node: any, pred: (k: string, v: any) => boolean, out: any[] = [], depth = 0): any[] {
  if (!node || typeof node !== "object" || depth > 40) return out;
  if (Array.isArray(node)) { node.forEach((n) => deepCollect(n, pred, out, depth + 1)); return out; }
  for (const k in node) {
    if (pred(k, node[k])) out.push(node[k]);
    deepCollect(node[k], pred, out, depth + 1);
  }
  return out;
}

function menuInfo(menu: any): Partial<Track> {
  const r: Partial<Track> = {};
  const mr = menu?.menuRenderer;
  for (const b of mr?.topLevelButtons ?? []) {
    if (b.likeButtonRenderer) r.likeStatus = b.likeButtonRenderer.likeStatus;
  }
  for (const it of mr?.items ?? []) {
    const t = it.toggleMenuServiceItemRenderer;
    if (!t) continue;
    const icon = t.defaultIcon?.iconType;
    const def = t.defaultServiceEndpoint?.feedbackEndpoint?.feedbackToken;
    const tog = t.toggledServiceEndpoint?.feedbackEndpoint?.feedbackToken;
    if (icon === "LIBRARY_ADD" || icon === "BOOKMARK_BORDER") { r.libraryAdd = def; r.libraryRemove = tog; }
    if (icon === "LIBRARY_SAVED" || icon === "LIBRARY_REMOVE" || icon === "BOOKMARK") { r.libraryRemove = def; r.libraryAdd = tog; }
  }
  return r;
}

/** Splits subtitle/byline runs into artists, album, duration and a type label. */
function splitRuns(runs: any[]) {
  const artists: Artist[] = [];
  let album: { name: string; id?: string } | undefined;
  let duration: number | undefined;
  let label: string | undefined;
  const plain: string[] = [];
  runs.forEach((r, i) => {
    const text: string = r.text ?? "";
    if (SEP.test(text) || text === " & " || text === ", " || text === " and ") return;
    const pt = pageTypeOf(r.navigationEndpoint);
    const id = r.navigationEndpoint?.browseEndpoint?.browseId;
    if (pt === "MUSIC_PAGE_TYPE_ARTIST" || pt === "MUSIC_PAGE_TYPE_USER_CHANNEL" || pt === "MUSIC_PAGE_TYPE_LIBRARY_ARTIST") artists.push({ name: text, id });
    else if (pt === "MUSIC_PAGE_TYPE_ALBUM") album = { name: text, id };
    else if (parseDuration(text) != null) duration = parseDuration(text);
    else if (i === 0 && TYPE_LABELS.has(text.trim())) label = text.trim();
    else if (text.trim()) plain.push(text.trim());
  });
  return { artists, album, duration, label, plain };
}

const looksLikeMeta = (s: string) => /\b(views?|plays?|songs?|tracks?|subscribers?|monthly|listeners?|likes?|minutes?|hours?)\b/i.test(s) || /^\d{4}$/.test(s);

// ------------------------------------------------------------------ item parsers

function parseResponsive(r: any): Item | null {
  const cols: any[][] = (r.flexColumns ?? []).map((c: any) => c.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? []);
  const first = cols[0]?.[0];
  if (!first) return null;
  const title = cols[0].map((x: any) => x.text).join("");
  const titleNav = first.navigationEndpoint;
  const playNav = r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint;
  const videoId: string | undefined = r.playlistItemData?.videoId ?? titleNav?.watchEndpoint?.videoId ?? playNav?.watchEndpoint?.videoId;
  const nav = r.navigationEndpoint ?? titleNav;
  const browseId: string | undefined = nav?.browseEndpoint?.browseId;
  const pageType = pageTypeOf(nav);
  const restRuns = cols.slice(1).flat();
  const sp = splitRuns(restRuns);
  const fixed = r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text;
  const duration = parseDuration(runsText(fixed)) ?? sp.duration;
  if (!sp.artists.length && sp.plain.length && !looksLikeMeta(sp.plain[0])) sp.artists.push({ name: sp.plain[0] });
  const thumbnail = thumbOf(r.thumbnail);
  const explicit = (r.badges ?? []).some((b: any) => b.musicInlineBadgeRenderer?.icon?.iconType === "MUSIC_EXPLICIT_BADGE");
  const subtitle = restRuns.map((x: any) => x.text).join("").replace(/^\s*•\s*/, "");

  if (videoId && !pageType) {
    const vt = videoTypeOf(titleNav) ?? videoTypeOf(playNav);
    const isVideo = sp.label === "Video" || (vt != null && vt !== "MUSIC_VIDEO_TYPE_ATV");
    const kind: Kind = sp.label === "Episode" || vt === "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" ? "episode" : isVideo ? "video" : "song";
    const track: Track = {
      videoId, title, artists: sp.artists, album: sp.album, duration, thumbnail, isVideo, explicit,
      setVideoId: r.playlistItemData?.playlistSetVideoId, ...menuInfo(r.menu),
    };
    return { kind, title, subtitle, thumbnail, videoId, track, label: sp.label };
  }
  if (!browseId) return null;
  return { kind: kindFromPage(pageType, sp.label), title, subtitle, thumbnail, browseId, label: sp.label };
}

function kindFromPage(pt?: string, label?: string): Kind {
  switch (pt) {
    case "MUSIC_PAGE_TYPE_ALBUM": case "MUSIC_PAGE_TYPE_AUDIOBOOK": return "album";
    case "MUSIC_PAGE_TYPE_ARTIST": case "MUSIC_PAGE_TYPE_USER_CHANNEL": case "MUSIC_PAGE_TYPE_LIBRARY_ARTIST": return "artist";
    case "MUSIC_PAGE_TYPE_PLAYLIST": return "playlist";
    case "MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE": return "podcast";
    case "MUSIC_PAGE_TYPE_NON_MUSIC_AUDIO_TRACK_PAGE": return "episode";
  }
  if (label === "Album" || label === "Single" || label === "EP") return "album";
  return "unknown";
}

function parseTwoRow(r: any): Item | null {
  const title = runsText(r.title);
  const nav = r.navigationEndpoint ?? r.title?.runs?.[0]?.navigationEndpoint;
  const subRuns = r.subtitle?.runs ?? [];
  const subtitle = runsText(r.subtitle);
  const thumbnail = thumbOf(r.thumbnailRenderer);
  const sp = splitRuns(subRuns);
  const browseId = nav?.browseEndpoint?.browseId;
  const videoId = nav?.watchEndpoint?.videoId;
  const playlistId = nav?.watchEndpoint?.playlistId ?? nav?.watchPlaylistEndpoint?.playlistId;
  if (videoId) {
    const vt = videoTypeOf(nav);
    const isVideo = vt != null && vt !== "MUSIC_VIDEO_TYPE_ATV";
    if (!sp.artists.length && sp.plain.length && !looksLikeMeta(sp.plain[0])) sp.artists.push({ name: sp.plain[0] });
    const track: Track = { videoId, title, artists: sp.artists, album: sp.album, thumbnail, isVideo, ...menuInfo(r.menu) };
    return { kind: isVideo ? "video" : "song", title, subtitle, thumbnail, videoId, track };
  }
  if (!browseId && playlistId) return { kind: "station", title, subtitle, thumbnail, playlistId };
  if (!browseId) return null;
  return {
    kind: kindFromPage(pageTypeOf(nav), sp.label), title, subtitle, thumbnail, browseId,
    params: nav?.browseEndpoint?.params, label: sp.label,
  };
}

function parsePanelVideo(r: any): Track | null {
  const videoId = r.videoId ?? r.navigationEndpoint?.watchEndpoint?.videoId;
  if (!videoId) return null;
  const sp = splitRuns(r.longBylineText?.runs ?? r.shortBylineText?.runs ?? []);
  if (!sp.artists.length && sp.plain.length) sp.artists.push({ name: sp.plain[0] });
  const vt = videoTypeOf(r.navigationEndpoint);
  return {
    videoId, title: runsText(r.title), artists: sp.artists, album: sp.album,
    duration: parseDuration(runsText(r.lengthText)), thumbnail: thumbOf(r.thumbnail),
    isVideo: vt != null && vt !== "MUSIC_VIDEO_TYPE_ATV",
    explicit: (r.badges ?? []).some((b: any) => b.musicInlineBadgeRenderer?.icon?.iconType === "MUSIC_EXPLICIT_BADGE"),
    ...menuInfo(r.menu),
  };
}

function parseAny(x: any): Item | null {
  if (x.musicResponsiveListItemRenderer) return parseResponsive(x.musicResponsiveListItemRenderer);
  if (x.musicTwoRowItemRenderer) return parseTwoRow(x.musicTwoRowItemRenderer);
  if (x.musicMultiRowListItemRenderer) {
    const r = x.musicMultiRowListItemRenderer;
    const videoId = r.onTap?.watchEndpoint?.videoId;
    const title = runsText(r.title);
    if (!videoId) return null;
    const track: Track = { videoId, title, artists: [{ name: runsText(r.secondTitle) || runsText(r.subtitle) }], thumbnail: thumbOf(r.thumbnail) };
    return { kind: "episode", title, subtitle: runsText(r.subtitle), thumbnail: track.thumbnail, videoId, track };
  }
  const pv = x.playlistPanelVideoRenderer ?? x.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
  if (pv) {
    const t = parsePanelVideo(pv);
    return t ? { kind: t.isVideo ? "video" : "song", title: t.title, subtitle: t.artists.map((a) => a.name).join(", "), thumbnail: t.thumbnail, videoId: t.videoId, track: t } : null;
  }
  return null;
}

function contOf(list: any[] | undefined, continuations: any, endpoint: string): Cont | undefined {
  const c = continuations?.[0];
  const tok = c?.nextContinuationData?.continuation ?? c?.nextRadioContinuationData?.continuation;
  if (tok) return { token: tok, style: "ctoken", endpoint };
  const last = list?.[list.length - 1]?.continuationItemRenderer;
  const cmd = last?.continuationEndpoint?.continuationCommand?.token;
  if (cmd) return { token: cmd, style: "command", endpoint };
  return undefined;
}

function parseShelf(key: string, s: any, endpoint: string): Section {
  const hdr = s.header?.musicCarouselShelfBasicHeaderRenderer ?? s.header?.musicImmersiveCarouselShelfBasicHeaderRenderer ?? s.header?.gridHeaderRenderer ?? s.header?.musicSideAlignedItemRenderer;
  const title = runsText(s.title) || runsText(hdr?.title) || undefined;
  const list = s.contents ?? s.items ?? [];
  const items = list.map(parseAny).filter(Boolean) as Item[];
  const moreEp =
    s.bottomEndpoint?.browseEndpoint ??
    hdr?.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint ??
    s.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint ??
    hdr?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
  const layout: Section["layout"] = key === "gridRenderer" ? "grid" : key === "musicShelfRenderer" || key === "musicPlaylistShelfRenderer" ? "list" : "carousel";
  return {
    title, layout, items,
    more: moreEp?.browseId ? { browseId: moreEp.browseId, params: moreEp.params } : undefined,
    cont: contOf(list, s.continuations, endpoint),
  };
}

function parseCardShelf(s: any): Section {
  const items: Item[] = [];
  const nav = s.title?.runs?.[0]?.navigationEndpoint ?? s.onTap;
  const title = runsText(s.title);
  const sp = splitRuns(s.subtitle?.runs ?? []);
  const thumbnail = thumbOf(s.thumbnail);
  const vid = nav?.watchEndpoint?.videoId;
  if (vid) {
    const vt = videoTypeOf(nav);
    const track: Track = { videoId: vid, title, artists: sp.artists, album: sp.album, duration: sp.duration, thumbnail, isVideo: vt != null && vt !== "MUSIC_VIDEO_TYPE_ATV" };
    items.push({ kind: track.isVideo ? "video" : "song", title, subtitle: runsText(s.subtitle), thumbnail, videoId: vid, track, label: sp.label });
  } else if (nav?.browseEndpoint?.browseId) {
    items.push({ kind: kindFromPage(pageTypeOf(nav), sp.label), title, subtitle: runsText(s.subtitle), thumbnail, browseId: nav.browseEndpoint.browseId, label: sp.label });
  }
  for (const c of s.contents ?? []) { const it = parseAny(c); if (it) items.push(it); }
  return { title: runsText(s.header?.musicCardShelfHeaderBasicRenderer?.title) || "Top result", layout: "card", items };
}

const SHELF_KEYS = new Set(["musicShelfRenderer", "musicPlaylistShelfRenderer", "musicCarouselShelfRenderer", "musicImmersiveCarouselShelfRenderer", "gridRenderer"]);
const SKIP_KEYS = new Set(["responseContext", "frameworkUpdates", "header", "trackingParams", "microformat", "background", "playerOverlays"]);

function collectSections(node: any, endpoint: string, out: Section[] = [], depth = 0): Section[] {
  if (!node || typeof node !== "object" || depth > 40) return out;
  if (Array.isArray(node)) { node.forEach((n) => collectSections(n, endpoint, out, depth + 1)); return out; }
  for (const k in node) {
    if (SKIP_KEYS.has(k)) continue;
    if (SHELF_KEYS.has(k)) { const s = parseShelf(k, node[k], endpoint); if (s.items.length || s.cont) out.push(s); continue; }
    if (k === "musicCardShelfRenderer") { const s = parseCardShelf(node[k]); if (s.items.length) out.push(s); continue; }
    collectSections(node[k], endpoint, out, depth + 1);
  }
  return out;
}

function parseHeader(resp: any): Header | undefined {
  const hdrSrc = { a: resp.header, b: resp.contents };
  const keys = ["musicResponsiveHeaderRenderer", "musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer", "musicDetailHeaderRenderer", "musicHeaderRenderer"];
  let h: any;
  for (const k of keys) { h = deepFind(hdrSrc, k); if (h) break; }
  if (!h) return undefined;
  const owned = deepFind(hdrSrc, "musicEditablePlaylistDetailHeaderRenderer") != null;
  const desc = h.description?.musicDescriptionShelfRenderer?.description ?? h.description;
  const strap = h.straplineTextOne?.runs ?? [];
  const artists = splitRuns(strap).artists;
  if (!artists.length && strap.length) artists.push({ name: runsText(h.straplineTextOne) });
  const sub = h.subscriptionButton?.subscribeButtonRenderer;
  const header: Header = {
    title: runsText(h.title),
    subtitle: runsText(h.subtitle) || undefined,
    secondSubtitle: runsText(h.secondSubtitle) || undefined,
    description: runsText(desc) || undefined,
    thumbnail: thumbOf(h.thumbnail) ?? thumbOf(h.foregroundThumbnail),
    artists: artists.length ? artists : undefined,
    channelId: sub?.channelId,
    subscribed: sub?.subscribed,
    subscriberText: runsText(sub?.subscriberCountText) || undefined,
    monthlyListeners: runsText(h.monthlyListenerCount) || undefined,
    owned,
  };
  // Save-to-library state: like button or toggle button pointing at a playlistId.
  const like = deepFind(h, "likeButtonRenderer");
  if (like?.target?.playlistId) { header.libraryPlaylistId = like.target.playlistId; header.saved = like.likeStatus === "LIKE"; }
  const toggles = deepCollect(h, (k) => k === "toggleButtonRenderer");
  for (const t of toggles) {
    const pid = t.defaultServiceEndpoint?.likeEndpoint?.target?.playlistId ?? t.toggledServiceEndpoint?.likeEndpoint?.target?.playlistId;
    if (pid) { header.libraryPlaylistId = pid; header.saved = !!t.isToggled; }
  }
  const watchPl = deepCollect(h, (k) => k === "watchPlaylistEndpoint" || k === "watchEndpoint").map((e) => e.playlistId).filter(Boolean) as string[];
  header.radioPlaylistId = watchPl.find((p) => p.startsWith("RD"));
  header.shufflePlaylistId = watchPl.find((p) => !p.startsWith("RD"));
  return header;
}

function parsePage(resp: any, endpoint = "browse"): Page {
  const sections = collectSections(resp.contents, endpoint);
  const sl = deepFind(resp.contents, "sectionListRenderer");
  const header = parseHeader(resp);
  let audioPlaylistId: string | undefined;
  deepCollect(resp, (k, v) => {
    if (!audioPlaylistId && k === "playlistId" && typeof v === "string" && v.startsWith("OLAK5uy_")) audioPlaylistId = v;
    return false;
  });
  return { header, sections, cont: contOf(sl?.contents, sl?.continuations, endpoint), audioPlaylistId };
}

// ------------------------------------------------------------------ continuations

export interface ContResult { items: Item[]; sections: Section[]; next?: Cont }

export async function continuation(c: Cont, extraBody: object = {}): Promise<ContResult> {
  const resp = c.style === "ctoken"
    ? await ytApi(c.endpoint, extraBody, `ctoken=${encodeURIComponent(c.token)}&continuation=${encodeURIComponent(c.token)}&type=next`)
    : await ytApi(c.endpoint, { ...extraBody, continuation: c.token });
  const cc = resp.continuationContents;
  if (cc) {
    const key = Object.keys(cc)[0];
    const body = cc[key];
    if (key === "sectionListContinuation") {
      return { items: [], sections: collectSections(body.contents, c.endpoint), next: contOf(body.contents, body.continuations, c.endpoint) };
    }
    const list = body.contents ?? body.items ?? [];
    return { items: list.map(parseAny).filter(Boolean), sections: [], next: contOf(list, body.continuations, c.endpoint) };
  }
  const actions = resp.onResponseReceivedActions ?? resp.onResponseReceivedEndpoints ?? [];
  const list = actions.flatMap((a: any) => a.appendContinuationItemsAction?.continuationItems ?? a.reloadContinuationItemsCommand?.continuationItems ?? []);
  const shelves = collectSections(list, c.endpoint);
  if (shelves.length) return { items: [], sections: shelves, next: contOf(list, undefined, c.endpoint) };
  return { items: list.map(parseAny).filter(Boolean), sections: [], next: contOf(list, undefined, c.endpoint) };
}

// ------------------------------------------------------------------ public API

export async function browse(browseId: string, params?: string): Promise<Page> {
  const resp = await ytApi("browse", params ? { browseId, params } : { browseId });
  const page = parsePage(resp);
  // Album tracks often omit artist/cover; inherit from header.
  if (browseId.startsWith("MPRE") && page.header) {
    const h = page.header;
    for (const s of page.sections) for (const it of s.items) {
      if (!it.track) continue;
      if (!it.track.artists.length && h.artists) it.track.artists = h.artists;
      if (!it.track.album) it.track.album = { name: h.title, id: browseId };
      if (!it.track.thumbnail) { it.track.thumbnail = h.thumbnail; it.thumbnail = h.thumbnail; }
    }
  }
  return page;
}

export const home = () => browse("FEmusic_home");
export const explore = () => browse("FEmusic_explore");

export type SearchFilter = "all" | "songs" | "videos" | "albums" | "artists" | "playlists";
const FILTER_PARAMS: Record<Exclude<SearchFilter, "all">, string> = {
  songs: "EgWKAQIIAWoMEA4QChADEAQQCRAF",
  videos: "EgWKAQIQAWoMEA4QChADEAQQCRAF",
  albums: "EgWKAQIYAWoMEA4QChADEAQQCRAF",
  artists: "EgWKAQIgAWoMEA4QChADEAQQCRAF",
  playlists: "EgeKAQQoAEABagwQDhAKEAMQBBAJEAU%3D",
};

export async function search(query: string, filter: SearchFilter = "all"): Promise<Page> {
  const body: any = { query };
  if (filter !== "all") body.params = decodeURIComponent(FILTER_PARAMS[filter]);
  const resp = await ytApi("search", body);
  return parsePage(resp, "search");
}

export async function suggestions(input: string): Promise<string[]> {
  if (!input.trim()) return [];
  const resp = await ytApi("music/get_search_suggestions", { input });
  return deepCollect(resp, (k) => k === "searchSuggestionRenderer").map((s) => runsText(s.suggestion)).slice(0, 8);
}

export interface WatchQueue { tracks: Track[]; cont?: Cont; lyricsId?: string; relatedId?: string; playlistId?: string; likeStatus?: string }

export async function watchQueue(opts: { videoId?: string; playlistId?: string; params?: string; radio?: boolean }): Promise<WatchQueue> {
  const body: any = { isAudioOnly: true, enablePersistentPlaylistPanel: true, tunerSettingValue: "AUTOMIX_SETTING_NORMAL" };
  if (opts.videoId) body.videoId = opts.videoId;
  if (opts.radio && opts.videoId) { body.playlistId = `RDAMVM${opts.videoId}`; body.params = "wAEB"; }
  else if (opts.playlistId) body.playlistId = opts.playlistId;
  if (opts.params) body.params = opts.params;
  const resp = await ytApi("next", body);
  const panel = deepFind(resp.contents, "playlistPanelRenderer");
  const list = panel?.contents ?? [];
  const tracks = list.map((x: any) => parsePanelVideo(x.playlistPanelVideoRenderer ?? x.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer ?? {})).filter(Boolean) as Track[];
  const tabs = deepFind(resp.contents, "tabs") ?? [];
  let lyricsId: string | undefined, relatedId: string | undefined;
  for (const t of tabs) {
    const id = t.tabRenderer?.endpoint?.browseEndpoint?.browseId;
    if (id?.startsWith("MPLYt")) lyricsId = id;
    if (id?.startsWith("MPTRt")) relatedId = id;
  }
  const likes = deepCollect(resp, (k) => k === "likeButtonRenderer");
  const like = likes.find((l) => l.target?.videoId === opts.videoId);
  const c = contOf(list, panel?.continuations, "next");
  return { tracks, cont: c, lyricsId, relatedId, playlistId: panel?.playlistId, likeStatus: like?.likeStatus };
}

export async function watchContinuation(c: Cont): Promise<{ tracks: Track[]; next?: Cont }> {
  const r = await continuation(c, { isAudioOnly: true, enablePersistentPlaylistPanel: true });
  return { tracks: r.items.map((i) => i.track!).filter(Boolean), next: r.next };
}

export async function ytLyrics(browseId: string): Promise<{ text: string; source?: string } | null> {
  const resp = await ytApi("browse", { browseId });
  const d = deepFind(resp.contents, "musicDescriptionShelfRenderer");
  if (!d) return null;
  return { text: runsText(d.description), source: runsText(d.footer) || undefined };
}

export async function accountInfo(): Promise<{ name: string; avatar?: string; handle?: string } | null> {
  const resp = await ytApi("account/account_menu", {});
  const h = deepFind(resp, "activeAccountHeaderRenderer");
  if (!h) return null;
  return { name: runsText(h.accountName), avatar: thumbOf(h.accountPhoto), handle: runsText(h.channelHandle) || undefined };
}

// library mutations
export const rate = (videoId: string, status: "LIKE" | "DISLIKE" | "INDIFFERENT") =>
  ytApi(status === "LIKE" ? "like/like" : status === "DISLIKE" ? "like/dislike" : "like/removelike", { target: { videoId } });
export const savePlaylist = (playlistId: string, save: boolean) =>
  ytApi(save ? "like/like" : "like/removelike", { target: { playlistId } });
export const subscribe = (channelId: string, sub: boolean) =>
  ytApi(sub ? "subscription/subscribe" : "subscription/unsubscribe", { channelIds: [channelId] });
export const libraryFeedback = (token: string) => ytApi("feedback", { feedbackTokens: [token] });
export async function createPlaylist(title: string, description = "", privacyStatus = "PRIVATE", videoIds?: string[]): Promise<string> {
  const body: any = { title, description, privacyStatus };
  if (videoIds?.length) body.videoIds = videoIds;
  const r = await ytApi("playlist/create", body);
  return r.playlistId;
}
export const deletePlaylist = (playlistId: string) => ytApi("playlist/delete", { playlistId: playlistId.replace(/^VL/, "") });
export const addToPlaylist = (playlistId: string, videoIds: string[]) =>
  ytApi("browse/edit_playlist", {
    playlistId: playlistId.replace(/^VL/, ""),
    actions: videoIds.map((v) => ({ action: "ACTION_ADD_VIDEO", addedVideoId: v, dedupeOption: "DEDUPE_OPTION_SKIP" })),
  });
export const removeFromPlaylist = (playlistId: string, items: { videoId: string; setVideoId: string }[]) =>
  ytApi("browse/edit_playlist", {
    playlistId: playlistId.replace(/^VL/, ""),
    actions: items.map((i) => ({ action: "ACTION_REMOVE_VIDEO", setVideoId: i.setVideoId, removedVideoId: i.videoId })),
  });

export async function myPlaylists(): Promise<Item[]> {
  const p = await browse("FEmusic_liked_playlists");
  return p.sections.flatMap((s) => s.items).filter((i) => i.kind === "playlist" && i.browseId && i.browseId !== "VLLM");
}

export const artistNames = (t: { artists: Artist[] }) => t.artists.map((a) => a.name).join(", ") || "Unknown artist";

/** Exposed for unit tests. */
export const __test = { parsePage, parseResponsive, parseTwoRow, parsePanelVideo, splitRuns };
