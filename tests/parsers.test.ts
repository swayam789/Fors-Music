// Run: node tests/run.mjs  — fixtures mirror real InnerTube shapes with invented content.
import { __test, parseDuration, sizedThumb } from "../src/api/yt";
import { parseLrc } from "../src/api/lyrics";

let fails = 0;
const eq = (a: any, b: any, msg: string) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) { fails++; console.error("FAIL", msg, "\n  got", JSON.stringify(a), "\n  exp", JSON.stringify(b)); } else console.log("ok  ", msg); };

const browse = (id: string, pt: string) => ({ browseEndpoint: { browseId: id, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: pt } } } });
const watch = (v: string, vt = "MUSIC_VIDEO_TYPE_ATV") => ({ watchEndpoint: { videoId: v, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: vt } } } });
const thumbs = { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj" }, { url: "https://lh3.googleusercontent.com/abc=w120-h120-l90-rj" }] } } };

const songRow = { musicResponsiveListItemRenderer: {
  thumbnail: thumbs,
  flexColumns: [
    { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Paper Lanterns", navigationEndpoint: watch("vid00000001") }] } } },
    { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [
      { text: "Song" }, { text: " • " }, { text: "The Quiet Hours", navigationEndpoint: browse("UCartist1", "MUSIC_PAGE_TYPE_ARTIST") },
      { text: " & " }, { text: "Mira Vale", navigationEndpoint: browse("UCartist2", "MUSIC_PAGE_TYPE_ARTIST") },
      { text: " • " }, { text: "Night Garden", navigationEndpoint: browse("MPREb_album1", "MUSIC_PAGE_TYPE_ALBUM") }, { text: " • " }, { text: "3:41" } ] } } },
  ],
  badges: [{ musicInlineBadgeRenderer: { icon: { iconType: "MUSIC_EXPLICIT_BADGE" } } }],
  menu: { menuRenderer: { items: [{ toggleMenuServiceItemRenderer: { defaultIcon: { iconType: "LIBRARY_ADD" }, defaultServiceEndpoint: { feedbackEndpoint: { feedbackToken: "ADD" } }, toggledServiceEndpoint: { feedbackEndpoint: { feedbackToken: "REM" } } } }], topLevelButtons: [{ likeButtonRenderer: { likeStatus: "LIKE" } }] } },
} };

const albumRow = { musicResponsiveListItemRenderer: {
  navigationEndpoint: browse("MPREb_album2", "MUSIC_PAGE_TYPE_ALBUM"),
  flexColumns: [
    { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Low Tide" }] } } },
    { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "EP" }, { text: " • " }, { text: "Harbor Kids", navigationEndpoint: browse("UCh", "MUSIC_PAGE_TYPE_ARTIST") }, { text: " • " }, { text: "2024" }] } } },
  ],
} };

const albumTrackRow = { musicResponsiveListItemRenderer: {
  playlistItemData: { videoId: "vid00000002" },
  flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Undertow", navigationEndpoint: watch("vid00000002") }] } } }, { musicResponsiveListItemFlexColumnRenderer: { text: {} } }],
  fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: { runs: [{ text: "4:05" }] } } }],
} };

const twoRow = { musicTwoRowItemRenderer: {
  title: { runs: [{ text: "Evening Mix" }] }, subtitle: { runs: [{ text: "Playlist" }, { text: " • " }, { text: "YouTube Music" }] },
  navigationEndpoint: browse("VLRDCLAK5uy_x", "MUSIC_PAGE_TYPE_PLAYLIST"), thumbnailRenderer: thumbs,
} };
const videoCard = { musicTwoRowItemRenderer: {
  title: { runs: [{ text: "Lighthouse (Live)" }] }, subtitle: { runs: [{ text: "Harbor Kids", navigationEndpoint: browse("UCh", "MUSIC_PAGE_TYPE_ARTIST") }, { text: " • " }, { text: "2.1M views" }] },
  navigationEndpoint: watch("vid00000003", "MUSIC_VIDEO_TYPE_OMV"), thumbnailRenderer: thumbs,
} };
const station = { musicTwoRowItemRenderer: { title: { runs: [{ text: "My Supermix" }] }, subtitle: { runs: [{ text: "Mix" }] }, navigationEndpoint: { watchPlaylistEndpoint: { playlistId: "RDTMAK5uy_mix" } } } };

const homeResp = { contents: { singleColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: {
  contents: [
    { musicCarouselShelfRenderer: { header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: "Quick picks" }] } } }, contents: [songRow, albumTrackRow] } },
    { musicCarouselShelfRenderer: { header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: "Mixed for you" }] }, moreContentButton: { buttonRenderer: { navigationEndpoint: { browseEndpoint: { browseId: "FEmusic_mixed_for_you" } } } } } }, contents: [twoRow, videoCard, station] } },
    { musicShelfRenderer: { title: { runs: [{ text: "Albums" }] }, contents: [albumRow] } },
  ],
  continuations: [{ nextContinuationData: { continuation: "CTOKEN1" } }],
} } } }] } } };

const p = __test.parsePage(homeResp);
eq(p.sections.length, 3, "home: 3 sections");
eq(p.sections.map((s) => [s.title, s.layout]), [["Quick picks", "carousel"], ["Mixed for you", "carousel"], ["Albums", "list"]], "home: titles/layouts");
eq(p.cont, { token: "CTOKEN1", style: "ctoken", endpoint: "browse" }, "home: continuation");
eq(p.sections[1].more, { browseId: "FEmusic_mixed_for_you", params: undefined }, "home: see-all link");
const song = p.sections[0].items[0];
eq([song.kind, song.track?.title, song.track?.artists.map((a) => a.name), song.track?.album, song.track?.duration, song.track?.explicit], ["song", "Paper Lanterns", ["The Quiet Hours", "Mira Vale"], { name: "Night Garden", id: "MPREb_album1" }, 221, true], "song row");
eq([song.track?.likeStatus, song.track?.libraryAdd, song.track?.libraryRemove], ["LIKE", "ADD", "REM"], "song menu tokens");
eq(song.thumbnail, "https://lh3.googleusercontent.com/abc=w544-h544-l90-rj", "thumbnail upsized");
const at = p.sections[0].items[1];
eq([at.kind, at.track?.videoId, at.track?.duration, at.track?.artists], ["song", "vid00000002", 245, []], "album track row (fixed col duration)");
eq(p.sections[1].items.map((i) => i.kind), ["playlist", "video", "station"], "two-row kinds");
eq(p.sections[1].items[1].track?.artists, [{ name: "Harbor Kids", id: "UCh" }], "video card artists");
eq([p.sections[2].items[0].kind, p.sections[2].items[0].label], ["album", "EP"], "album row kind");

// album page with responsive header + inheritance handled by browse(); header parse here
const albumResp = { contents: { twoColumnBrowseResultsRenderer: {
  tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicResponsiveHeaderRenderer: {
    title: { runs: [{ text: "Night Garden" }] }, subtitle: { runs: [{ text: "Album" }, { text: " • " }, { text: "2023" }] },
    straplineTextOne: { runs: [{ text: "The Quiet Hours", navigationEndpoint: browse("UCartist1", "MUSIC_PAGE_TYPE_ARTIST") }] },
    secondSubtitle: { runs: [{ text: "10 songs" }, { text: " • " }, { text: "38 minutes" }] }, thumbnail: thumbs,
    buttons: [{ toggleButtonRenderer: { isToggled: true, defaultServiceEndpoint: { likeEndpoint: { target: { playlistId: "OLAK5uy_abc" } } } } },
              { musicPlayButtonRenderer: { playNavigationEndpoint: { watchEndpoint: { playlistId: "OLAK5uy_abc", videoId: "vid00000002" } } } }],
  } }] } } } }],
  secondaryContents: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: [albumTrackRow] } }] } },
} } };
const ap = __test.parsePage(albumResp);
eq([ap.header?.title, ap.header?.artists?.[0]?.name, ap.header?.secondSubtitle, ap.header?.saved, ap.header?.libraryPlaylistId, ap.audioPlaylistId], ["Night Garden", "The Quiet Hours", "10 songs • 38 minutes", true, "OLAK5uy_abc", "OLAK5uy_abc"], "album header");
eq(ap.sections.length, 1, "album: header not treated as shelf");

// playlist panel (watch queue)
const pv = __test.parsePanelVideo({ videoId: "vid9", title: { runs: [{ text: "Undertow" }] }, lengthText: { runs: [{ text: "4:05" }] },
  longBylineText: { runs: [{ text: "Harbor Kids", navigationEndpoint: browse("UCh", "MUSIC_PAGE_TYPE_ARTIST") }, { text: " • " }, { text: "Low Tide", navigationEndpoint: browse("MPREb_album2", "MUSIC_PAGE_TYPE_ALBUM") }, { text: " • " }, { text: "2024" }] },
  thumbnail: { thumbnails: [{ url: "https://i.ytimg.com/vi/vid9/hqdefault.jpg" }] }, navigationEndpoint: watch("vid9") });
eq([pv?.title, pv?.artists[0].name, pv?.album?.name, pv?.duration, pv?.isVideo], ["Undertow", "Harbor Kids", "Low Tide", 245, false], "panel video");

eq([parseDuration("3:41"), parseDuration("1:02:03"), parseDuration("2.1M views")], [221, 3723, undefined], "durations");
eq(sizedThumb("https://yt3.ggpht.com/x=s88-c-k"), "https://yt3.ggpht.com/x=s544", "ggpht resize");

// LRC — invented lines
const lrc = "[ar:Test]\n[00:01.00]first line here\n[00:04.50][00:20.00]repeated hook\n[00:09.25]<00:09.25>word <00:09.80>by <00:10.40>word\n[00:12.00]";
const lines = parseLrc(lrc, 30);
eq(lines.map((l) => [l.time, l.text]), [[1, "first line here"], [4.5, "repeated hook"], [9.25, "word by word"], [12, ""], [20, "repeated hook"]], "lrc lines sorted + multi-stamp");
eq(lines[2].words?.map((w) => [w.time, w.text.trim()]), [[9.25, "word"], [9.8, "by"], [10.4, "word"]], "enhanced lrc words");
eq([lines[0].end, lines[4].end], [4.5, 30], "line end times");

if (fails) { console.error(`\n${fails} failing`); process.exit(1); } else console.log("\nall parser tests passed");
