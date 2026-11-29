import { useEffect, useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  Download, FolderOpen, Heart, LogIn, Play, Plus, Radio, Shuffle, Trash2, UserCheck, UserPlus, BookmarkPlus, BookmarkCheck, WifiOff,
} from "lucide-react";
import * as yt from "../api/yt";
import { localThumbUrl, native, type DownloadEntry } from "../api/ipc";
import { navigate, playTracks, toast, useStore } from "../player/store";
import { playPlaylistId, startRadio } from "../player/engine";
import { download, playBrowse } from "../player/actions";
import { SectionView, TrackList } from "../components/media";
import { Img, openModal, Prompt, Skeleton } from "../components/ui";
import { useInfinite, usePage } from "./hooks";
import { LoginPrompt } from "./Settings";

function ErrorBox({ error, retry }: { error: string; retry: () => void }) {
  const offline = /network|dns|connect|timed out/i.test(error);
  return (
    <div className="error-box">
      {offline ? <WifiOff size={40} /> : null}
      <h2>{offline ? "You're offline" : "Something went wrong"}</h2>
      <code>{error}</code>
      <div className="actions" style={{ justifyContent: "center" }}>
        <button className="btn" onClick={retry}>Try again</button>
        {offline && <button className="btn primary" onClick={() => navigate({ name: "downloads" })}>Open downloads</button>}
      </div>
    </div>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Late night listening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function HomePage({ explore = false }: { explore?: boolean }) {
  const loggedIn = useStore((s) => s.loggedIn);
  const name = useStore((s) => s.account?.name);
  const { page, error, reload, loadMore, loadingMore } = usePage(() => (explore ? yt.explore() : yt.home()), [explore, loggedIn]);
  const sentinel = useInfinite(loadMore, !!page);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!page) return <Skeleton />;
  return (
    <div className="page">
      <h1 className="title">{explore ? "Explore" : `${greeting()}${name ? `, ${name.split(" ")[0]}` : ""}`}</h1>
      {page.sections.map((s, i) => <SectionView key={i} s={s} />)}
      <div ref={sentinel} style={{ height: 1 }} />
      {loadingMore && <div className="skeleton" style={{ height: 220, marginTop: 24 }} />}
    </div>
  );
}

const FILTERS: [yt.SearchFilter, string][] = [["all", "All"], ["songs", "Songs"], ["videos", "Videos"], ["albums", "Albums"], ["artists", "Artists"], ["playlists", "Playlists"]];

export function SearchPage({ q }: { q: string }) {
  const [filter, setFilter] = useState<yt.SearchFilter>("all");
  useEffect(() => setFilter("all"), [q]);
  const { page, error, reload, loadMore, loadingMore } = usePage(() => yt.search(q, filter), [q, filter]);
  const sentinel = useInfinite(loadMore, !!page && filter !== "all");
  return (
    <div className="page">
      <h1 className="title">Results for “{q}”</h1>
      <div className="chips">{FILTERS.map(([f, l]) => <button key={f} className={`chip${filter === f ? " active" : ""}`} onClick={() => setFilter(f)}>{l}</button>)}</div>
      {error ? <ErrorBox error={error} retry={reload} /> : !page ? <div className="skeleton" style={{ height: 400 }} /> : (
        <>
          {page.sections.map((s, i) => <SectionView key={i} s={filter === "all" ? s : { ...s, title: undefined, layout: s.items.some((x) => x.track && x.kind !== "video") ? "list" : "grid" }} />)}
          {!page.sections.length && <div className="empty">No results.</div>}
          <div ref={sentinel} style={{ height: 1 }} />
          {loadingMore && <div className="skeleton" style={{ height: 120, marginTop: 12 }} />}
        </>
      )}
    </div>
  );
}

export function BrowsePage({ id, params }: { id: string; params?: string }) {
  const loggedIn = useStore((s) => s.loggedIn);
  const { page, error, reload, loadMore, loadingMore, setPage } = usePage(() => yt.browse(id, params), [id, params, loggedIn]);
  const sentinel = useInfinite(loadMore, !!page);
  const [descOpen, setDescOpen] = useState(false);
  const allTracks = useMemo(() => page?.sections.flatMap((s) => s.items).filter((i) => i.track).map((i) => i.track!) ?? [], [page]);
  if (error) return <ErrorBox error={error} retry={reload} />;
  if (!page) return <Skeleton rows={10} />;
  const h = page.header;
  const isArtist = id.startsWith("UC") && !params;
  const isAlbum = id.startsWith("MPRE");
  const isPlaylist = id.startsWith("VL");
  const playlistId = isPlaylist ? id.slice(2) : undefined;
  const isCollection = isAlbum || isPlaylist;

  const toggleSave = async () => {
    if (!loggedIn) return toast("Sign in to save to your library", "error");
    const pid = h?.libraryPlaylistId ?? page.audioPlaylistId ?? playlistId;
    if (!pid) return;
    try { await yt.savePlaylist(pid, !h?.saved); setPage({ ...page, header: { ...h!, saved: !h?.saved } }); toast(h?.saved ? "Removed from library" : "Saved to library"); }
    catch (e) { toast(String(e), "error"); }
  };
  const toggleSub = async () => {
    if (!loggedIn) return toast("Sign in to subscribe", "error");
    try { await yt.subscribe(h!.channelId!, !h?.subscribed); setPage({ ...page, header: { ...h!, subscribed: !h?.subscribed } }); }
    catch (e) { toast(String(e), "error"); }
  };
  const del = () => openModal(
    <Prompt title="Delete playlist?" message={`Type the playlist name to confirm: ${h?.title}`} confirm="Delete" onSubmit={async (v) => {
      if (v !== h?.title) throw new Error("Name doesn't match");
      await yt.deletePlaylist(playlistId!);
      toast("Playlist deleted");
      window.dispatchEvent(new Event("fors:playlists-changed"));
      navigate({ name: "library", tab: "playlists" });
    }} />,
  );

  const ctx = { playlistId, owned: h?.owned, onRemoved: reload };
  const playAll = (shuffle = false) => (allTracks.length ? playTracks(allTracks, 0, { shuffle }) : playBrowse(id, shuffle));

  return (
    <div className="page">
      {h && isArtist ? (
        <div className="artist-hero">
          {h.thumbnail && <img src={yt.sizedThumb(h.thumbnail, 1440)} alt="" />}
          <div className="meta">
            <h1>{h.title}</h1>
            <div className="sub">{[h.monthlyListeners, h.subscriberText && `${h.subscriberText} subscribers`].filter(Boolean).join(" · ")}</div>
          </div>
        </div>
      ) : h ? (
        <div className="hdr">
          <Img src={yt.sizedThumb(h.thumbnail, 600)} className="cover" />
          <div className="meta">
            <div className="kind">{isAlbum ? (h.subtitle?.split("•")[0]?.trim() || "Album") : isPlaylist ? "Playlist" : ""}</div>
            <h1>{h.title}</h1>
            <div className="sub">
              {h.artists?.map((a, i) => <span key={i}>{i > 0 && ", "}{a.id ? <a href="#" onClick={(e) => { e.preventDefault(); navigate({ name: "browse", id: a.id! }); }}><b>{a.name}</b></a> : <b>{a.name}</b>}</span>)}
              {h.artists?.length ? " · " : ""}{isAlbum ? h.subtitle?.split("•").slice(1).join("•").trim() : h.subtitle}
              {h.secondSubtitle && <span className="dim"> · {h.secondSubtitle}</span>}
            </div>
            {h.description && <div className={`desc${descOpen ? " open" : ""}`} onClick={() => setDescOpen(!descOpen)}>{h.description}</div>}
          </div>
        </div>
      ) : null}

      {(isCollection || isArtist) && (
        <div className="actions">
          {isArtist ? (
            <>
              <button className="btn primary" onClick={() => h?.shufflePlaylistId ? playPlaylistId(h.shufflePlaylistId, true) : playAll(true)}><Shuffle size={16} /> Shuffle</button>
              {h?.radioPlaylistId && <button className="btn" onClick={() => playPlaylistId(h.radioPlaylistId!)}><Radio size={16} /> Radio</button>}
              {h?.channelId && <button className="btn" onClick={toggleSub}>{h.subscribed ? <><UserCheck size={16} /> Subscribed</> : <><UserPlus size={16} /> Subscribe</>}</button>}
            </>
          ) : (
            <>
              <button className="fab lg" onClick={() => playAll(false)} aria-label="Play"><Play size={24} fill="currentColor" /></button>
              <button className="btn" onClick={() => playAll(true)}><Shuffle size={16} /> Shuffle</button>
              {allTracks[0] && <button className="btn" onClick={() => startRadio(allTracks[0])}><Radio size={16} /> Radio</button>}
              {!h?.owned && id !== "VLLM" && <button className="btn" onClick={toggleSave}>{h?.saved ? <><BookmarkCheck size={16} /> In library</> : <><BookmarkPlus size={16} /> Save</>}</button>}
              <button className="btn" onClick={() => download(allTracks)} disabled={!allTracks.length}><Download size={16} /> Download</button>
              {h?.owned && id !== "VLLM" && <button className="btn danger" onClick={del}><Trash2 size={16} /> Delete</button>}
            </>
          )}
        </div>
      )}

      {page.sections.map((s, i) => (
        isCollection && s.layout === "list" && s.items.every((x) => x.track)
          ? <section className="section" key={i}>{s.title && i > 0 && <div className="section-head"><h2>{s.title}</h2></div>}<TrackList tracks={s.items.map((x) => x.track!)} numbered={isAlbum} showAlbum={!isAlbum} ctx={ctx} /></section>
          : <SectionView key={i} s={s} ctx={ctx} />
      ))}
      {!page.sections.length && <div className="empty">Nothing here yet.</div>}
      <div ref={sentinel} style={{ height: 1 }} />
      {loadingMore && <div className="skeleton" style={{ height: 120, marginTop: 12 }} />}
    </div>
  );
}

const LIB_TABS: [string, string, string][] = [
  ["playlists", "Playlists", "FEmusic_liked_playlists"],
  ["songs", "Songs", "FEmusic_liked_videos"],
  ["albums", "Albums", "FEmusic_liked_albums"],
  ["artists", "Artists", "FEmusic_library_corpus_track_artists"],
  ["subscriptions", "Subscriptions", "FEmusic_library_corpus_artists"],
  ["history", "History", "FEmusic_history"],
];

export function LibraryPage({ tab = "playlists" }: { tab?: string }) {
  const loggedIn = useStore((s) => s.loggedIn);
  const def = LIB_TABS.find((t) => t[0] === tab) ?? LIB_TABS[0];
  const { page, error, reload, loadMore, loadingMore } = usePage(() => (loggedIn ? yt.browse(def[2]) : Promise.resolve({ sections: [] })), [def[2], loggedIn]);
  const sentinel = useInfinite(loadMore, !!page);
  useEffect(() => {
    const r = () => def[0] === "playlists" && reload();
    window.addEventListener("fors:playlists-changed", r);
    return () => window.removeEventListener("fors:playlists-changed", r);
  }, [def, reload]);
  if (!loggedIn) return <div className="page"><h1 className="title">Library</h1><LoginPrompt /></div>;
  const newPlaylist = () => openModal(
    <Prompt title="New playlist" placeholder="Playlist name" confirm="Create" onSubmit={async (name) => {
      const id = await yt.createPlaylist(name);
      window.dispatchEvent(new Event("fors:playlists-changed"));
      navigate({ name: "browse", id: `VL${id}` });
    }} />,
  );
  return (
    <div className="page">
      <h1 className="title">Library</h1>
      <div className="chips">
        {LIB_TABS.map(([k, l]) => <button key={k} className={`chip${k === def[0] ? " active" : ""}`} onClick={() => navigate({ name: "library", tab: k })}>{l}</button>)}
        <button className="chip" onClick={() => navigate({ name: "browse", id: "VLLM" })}><Heart size={13} style={{ verticalAlign: -2 }} /> Liked songs</button>
        {def[0] === "playlists" && <button className="chip" onClick={newPlaylist}><Plus size={13} style={{ verticalAlign: -2 }} /> New playlist</button>}
      </div>
      {error ? <ErrorBox error={error} retry={reload} /> : !page ? <div className="skeleton" style={{ height: 400 }} /> : (
        <>
          {page.sections.map((s, i) => <SectionView key={i} s={{ ...s, items: s.items.filter((x) => x.browseId || x.track || x.playlistId), title: def[0] === "history" ? s.title : undefined }} />)}
          {!page.sections.some((s) => s.items.length) && <div className="empty">Nothing in your library here yet.</div>}
          <div ref={sentinel} style={{ height: 1 }} />
          {loadingMore && <div className="skeleton" style={{ height: 120 }} />}
        </>
      )}
    </div>
  );
}

export function entryToTrack(e: DownloadEntry): yt.Track {
  return {
    videoId: e.id, title: e.title, artists: [{ name: e.artist, id: e.artistId ?? undefined }],
    album: e.album ? { name: e.album, id: e.albumId ?? undefined } : undefined,
    duration: e.duration ?? undefined, thumbnail: e.thumbFile ? localThumbUrl(e.id) : e.thumbnail ?? undefined, local: true,
  };
}

export function DownloadsPage() {
  const [list, setList] = useState<DownloadEntry[] | null>(null);
  const [dir, setDir] = useState("");
  const downloads = useStore((s) => s.downloads);
  const [q, setQ] = useState("");
  const refresh = () => { native.downloads().then(setList); native.downloadsDir().then(setDir); };
  useEffect(refresh, []);
  const doneCount = Object.values(downloads).filter((d) => d.state === "done" || d.state === "removed").length;
  useEffect(refresh, [doneCount]);
  const active = Object.entries(downloads).filter(([, d]) => d.state === "queued" || d.state === "downloading");
  const tracks = useMemo(() => (list ?? []).filter((e) => !q || `${e.title} ${e.artist} ${e.album}`.toLowerCase().includes(q.toLowerCase())).map(entryToTrack), [list, q]);
  const total = (list ?? []).reduce((a, e) => a + e.size, 0);
  const changeDir = async () => {
    const picked = await openDialog({ directory: true, title: "Choose download folder" });
    if (typeof picked !== "string") return;
    const s = await native.getSettings();
    await native.setSettings({ ...s, downloadDir: picked });
    setDir(picked);
    toast("New downloads will be saved there");
  };
  return (
    <div className="page">
      <h1 className="title">Downloads</h1>
      <div className="actions">
        <button className="fab lg" disabled={!tracks.length} onClick={() => playTracks(tracks)} aria-label="Play all"><Play size={24} fill="currentColor" /></button>
        <button className="btn" disabled={!tracks.length} onClick={() => playTracks(tracks, 0, { shuffle: true })}><Shuffle size={16} /> Shuffle</button>
        <button className="btn" onClick={() => dir && openPath(dir)}><FolderOpen size={16} /> Open folder</button>
        <button className="btn" onClick={changeDir}>Change folder…</button>
        <span className="dim" style={{ marginLeft: 8 }}>{list?.length ?? 0} tracks · {(total / 1048576).toFixed(0)} MB</span>
        <input className="field" style={{ width: 240, margin: "0 0 0 auto" }} placeholder="Filter downloads" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {active.length > 0 && <div className="dim" style={{ margin: "0 0 10px" }}>Downloading {active.length} track{active.length > 1 ? "s" : ""}…</div>}
      {list == null ? <div className="skeleton" style={{ height: 300 }} /> : tracks.length ? <TrackList tracks={tracks} /> : (
        <div className="empty"><Download size={40} /><div>Downloaded music plays offline. Use the download button on any song, album or playlist.</div></div>
      )}
    </div>
  );
}

export function LibraryLoginButton() {
  return <button className="btn primary" onClick={() => native.login()}><LogIn size={16} /> Sign in</button>;
}
